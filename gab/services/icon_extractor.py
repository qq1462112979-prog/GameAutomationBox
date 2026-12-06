# -*- coding: utf-8 -*-
"""
Windows 可执行文件与快捷方式图标提取服务 (Icon Extractor)
支持直接从 .exe / .dll / .lnk / .ico / 常见图片提取高质量透明 PNG 图标
"""

import io
import os
import re
import ctypes
from ctypes import wintypes
from collections import OrderedDict
import threading
from typing import Any, Dict, List, Optional, Tuple, cast

from PIL import Image

from gab.core.win_utils import (
    get_app_base_dir,
    resolve_shortcut_icon_target,
    resolve_tool_executable_path,
    resolve_tool_root_dir,
)

ALLOWED_ICON_EXTS = {
    ".exe", ".dll", ".cpl", ".scr",
    ".lnk", ".ico", ".png", ".jpg", ".jpeg", ".webp", ".bmp"
}

_IMAGE_EXTS = {".ico", ".png", ".jpg", ".jpeg", ".webp", ".bmp"}

_CACHE_LOCK = threading.Lock()
_ICON_CACHE: "OrderedDict[Tuple[str, int, int], bytes]" = OrderedDict()
_MAX_CACHE_ITEMS = 128


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", wintypes.LONG),
        ("biHeight", wintypes.LONG),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", wintypes.LONG),
        ("biYPelsPerMeter", wintypes.LONG),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class _BITMAPINFO(ctypes.Structure):
    _fields_ = [
        ("bmiHeader", _BITMAPINFOHEADER),
        ("bmiColors", wintypes.DWORD * 3),
    ]


class _SHFILEINFOW(ctypes.Structure):
    _fields_ = [
        ("hIcon", wintypes.HICON),
        ("iIcon", ctypes.c_int),
        ("dwAttributes", wintypes.DWORD),
        ("szDisplayName", wintypes.WCHAR * 260),
        ("szTypeName", wintypes.WCHAR * 80),
    ]


if os.name == "nt":
    _user32 = ctypes.windll.user32
    _gdi32 = ctypes.windll.gdi32
    _shell32 = ctypes.windll.shell32

    _user32.GetDC.argtypes = [wintypes.HWND]
    _user32.GetDC.restype = wintypes.HDC
    _user32.ReleaseDC.argtypes = [wintypes.HWND, wintypes.HDC]
    _user32.ReleaseDC.restype = ctypes.c_int

    _gdi32.CreateCompatibleDC.argtypes = [wintypes.HDC]
    _gdi32.CreateCompatibleDC.restype = wintypes.HDC
    _gdi32.DeleteDC.argtypes = [wintypes.HDC]
    _gdi32.DeleteDC.restype = wintypes.BOOL
    _gdi32.CreateDIBSection.argtypes = [
        wintypes.HDC,
        ctypes.c_void_p,
        wintypes.UINT,
        ctypes.POINTER(ctypes.c_void_p),
        wintypes.HANDLE,
        wintypes.DWORD,
    ]
    _gdi32.CreateDIBSection.restype = wintypes.HBITMAP
    _gdi32.SelectObject.argtypes = [wintypes.HDC, wintypes.HGDIOBJ]
    _gdi32.SelectObject.restype = wintypes.HGDIOBJ
    _gdi32.DeleteObject.argtypes = [wintypes.HGDIOBJ]
    _gdi32.DeleteObject.restype = wintypes.BOOL

    _user32.DrawIconEx.argtypes = [
        wintypes.HDC,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.HICON,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.UINT,
        wintypes.HBRUSH,
        wintypes.UINT,
    ]
    _user32.DrawIconEx.restype = wintypes.BOOL

    _user32.PrivateExtractIconsW.argtypes = [
        wintypes.LPCWSTR,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.POINTER(wintypes.HICON),
        ctypes.POINTER(wintypes.UINT),
        wintypes.UINT,
        wintypes.UINT,
    ]
    _user32.PrivateExtractIconsW.restype = wintypes.UINT

    _user32.DestroyIcon.argtypes = [wintypes.HICON]
    _user32.DestroyIcon.restype = wintypes.BOOL

    _shell32.SHGetFileInfoW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        ctypes.POINTER(_SHFILEINFOW),
        wintypes.UINT,
        wintypes.UINT,
    ]
    _shell32.SHGetFileInfoW.restype = ctypes.c_size_t


def _clean_path(raw_path: str) -> str:
    p = (raw_path or "").strip()
    if len(p) >= 2 and ((p[0] == '"' and p[-1] == '"') or (p[0] == "'" and p[-1] == "'")):
        p = p[1:-1].strip()
    return os.path.expandvars(p)


def _render_hicon_dib(hicon: int, size: int) -> bytes:
    """将 HICON 绘制到 32-bit 自顶向下 DIB 内存缓冲（带完整 GDI 空句柄与异常清理保护）"""
    hdc_screen = _user32.GetDC(0)
    if not hdc_screen:
        return b""
    hdc_mem = None
    hbmp = None
    old_bmp = None
    try:
        hdc_mem = _gdi32.CreateCompatibleDC(hdc_screen)
        if not hdc_mem:
            return b""

        bmi = _BITMAPINFO()
        bmi.bmiHeader.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth = size
        bmi.bmiHeader.biHeight = -size
        bmi.bmiHeader.biPlanes = 1
        bmi.bmiHeader.biBitCount = 32
        bmi.bmiHeader.biCompression = 0  # BI_RGB

        bits_ptr = ctypes.c_void_p()
        hbmp = _gdi32.CreateDIBSection(hdc_mem, ctypes.byref(bmi), 0, ctypes.byref(bits_ptr), None, 0)
        if not hbmp or not bits_ptr.value:
            return b""

        old_bmp = _gdi32.SelectObject(hdc_mem, hbmp)
        buf_len = size * size * 4
        ctypes.memset(bits_ptr, 0x00, buf_len)
        _user32.DrawIconEx(hdc_mem, 0, 0, hicon, size, size, 0, None, 0x0003)  # DI_NORMAL
        return ctypes.string_at(bits_ptr, buf_len)
    finally:
        if hdc_mem and old_bmp:
            _gdi32.SelectObject(hdc_mem, old_bmp)
        if hbmp:
            _gdi32.DeleteObject(hbmp)
        if hdc_mem:
            _gdi32.DeleteDC(hdc_mem)
        _user32.ReleaseDC(0, hdc_screen)


def _hicon_to_png_bytes(hicon: int, size: int) -> Optional[bytes]:
    raw_black = _render_hicon_dib(hicon, size)
    if not raw_black:
        return None
    # DrawIconEx 在零填充 32bpp DIB 上输出预乘 alpha (BGRa)，转换为直通 RGBA
    img = Image.frombuffer("RGBa", (size, size), raw_black, "raw", "BGRa", 0, 1).convert("RGBA")

    out = io.BytesIO()
    img.save(out, format="PNG")
    return out.getvalue()


def _extract_from_pe(target_path: str, icon_index: int, size: int) -> Optional[bytes]:
    if os.name != "nt":
        return None

    hicons = (wintypes.HICON * 1)()
    icon_ids = (wintypes.UINT * 1)()
    count = _user32.PrivateExtractIconsW(target_path, icon_index, size, size, hicons, icon_ids, 1, 0)
    hicon = hicons[0] if (count > 0 and hicons[0]) else 0

    if not hicon:
        shfi = _SHFILEINFOW()
        flags = 0x000000100 | 0x000000000  # SHGFI_ICON | SHGFI_LARGEICON
        res = _shell32.SHGetFileInfoW(target_path, 0, ctypes.byref(shfi), ctypes.sizeof(shfi), flags)
        if res and shfi.hIcon:
            hicon = shfi.hIcon

    if not hicon:
        return None

    try:
        return _hicon_to_png_bytes(hicon, size)
    finally:
        _user32.DestroyIcon(hicon)


def _extract_from_image_file(target_path: str, size: int) -> Optional[bytes]:
    with Image.open(target_path) as im:
        rgba = im.convert("RGBA")
        if rgba.width != size or rgba.height != size:
            rgba = rgba.resize((size, size), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        rgba.save(out, format="PNG")
        return out.getvalue()


def extract_icon_png(file_path: str, size: int = 64) -> Optional[bytes]:
    """
    从给定的本地可执行文件 (.exe/.dll)、快捷方式 (.lnk) 或图标图片 (.ico/.png) 提取 PNG 字节流。
    提取失败或路径无效时返回 None。
    """
    clean = _clean_path(file_path)
    if not clean or not os.path.isfile(clean):
        return None

    size = max(16, min(256, size or 64))
    ext = os.path.splitext(clean)[1].lower()
    if ext not in ALLOWED_ICON_EXTS:
        return None

    try:
        mtime_ns = os.stat(clean).st_mtime_ns
    except OSError:
        return None

    cache_key = (os.path.normcase(os.path.abspath(clean)), mtime_ns, size)
    with _CACHE_LOCK:
        cached = _ICON_CACHE.get(cache_key)
        if cached is not None:
            _ICON_CACHE.move_to_end(cache_key)
            return cached

    target = clean
    icon_index = 0
    if ext == ".lnk":
        target, icon_index = resolve_shortcut_icon_target(clean)
        if not os.path.isfile(target):
            return None
        ext = os.path.splitext(target)[1].lower()

    png_bytes: Optional[bytes] = None
    try:
        if ext in _IMAGE_EXTS:
            png_bytes = _extract_from_image_file(target, size)
        else:
            png_bytes = _extract_from_pe(target, icon_index, size)
    except Exception:
        png_bytes = None

    if png_bytes:
        with _CACHE_LOCK:
            _ICON_CACHE[cache_key] = png_bytes
            _ICON_CACHE.move_to_end(cache_key)
            while len(_ICON_CACHE) > _MAX_CACHE_ITEMS:
                _ICON_CACHE.popitem(last=False)

    return png_bytes


def resolve_tool_icon_target(tool: Any) -> Optional[str]:
    """
    智能解析脚本卡片对应的真实可执行程序或图标资源路径。
    优先级：
    1. cli_exec_path (优先直读核心执行程序 CLI 图标)
    2. gui_exec_path (其次尝试前端图形程序 GUI 图标)
    3. 若为相对路径，自动结合 root_dir 进行解析
    4. 若为脚本类型 (如 .py, .cmd, .bat) 或未直接提供有效 exe，自动扫描 root_dir 下的同名可执行文件、快捷方式或常见图标资源
    """
    if not tool:
        return None

    root_dir = resolve_tool_root_dir(_clean_path(getattr(tool, "root_dir", "") or ""))
    cli_path = _clean_path(getattr(tool, "cli_exec_path", "") or "")
    gui_path = _clean_path(getattr(tool, "gui_exec_path", "") or "")

    def _try_resolve(raw_p: str) -> Optional[str]:
        if not raw_p:
            return None
        # 若是绝对路径
        if os.path.isabs(raw_p) and os.path.isfile(raw_p):
            return raw_p
        # 若有 root_dir，尝试拼接相对路径
        if root_dir and os.path.isdir(root_dir):
            combined = os.path.normpath(os.path.join(root_dir, raw_p))
            if os.path.isfile(combined):
                return combined
        return None

    # 1. 优先尝试核心命令行/无头执行程序 CLI
    resolved_cli = _try_resolve(cli_path)
    if resolved_cli and os.path.splitext(resolved_cli)[1].lower() in ALLOWED_ICON_EXTS:
        return resolved_cli

    # 2. 其次尝试前端图形程序 GUI
    resolved_gui = _try_resolve(gui_path)
    if resolved_gui and os.path.splitext(resolved_gui)[1].lower() in ALLOWED_ICON_EXTS:
        return resolved_gui

    # 3. 扫描 root_dir 下的同名或常见图标/可执行程序
    if root_dir and os.path.isdir(root_dir):
        tool_name = (getattr(tool, "name", "") or "").strip()
        candidates = []
        if tool_name:
            candidates.extend([f"{tool_name}.exe", f"{tool_name}.ico", f"{tool_name}.lnk"])

        candidates.extend([
            "icon.ico", "icon.png", "app.ico", "favicon.ico", "logo.png",
            "assets/icon.png", "assets/icon.ico", "resources/icon.ico", "res/icon.ico"
        ])

        for c in candidates:
            p = os.path.normpath(os.path.join(root_dir, c))
            if os.path.isfile(p):
                return p

        # 尝试查找根目录下的独立主程序 exe (排除卸载、更新等附属程序)
        try:
            exes = [
                os.path.join(root_dir, f)
                for f in os.listdir(root_dir)
                if f.lower().endswith(".exe") and not f.lower().startswith(("unins", "updater", "update", "setup", "crash"))
            ]
            if len(exes) == 1:
                return exes[0]
            elif len(exes) > 1 and tool_name:
                for e in exes:
                    if tool_name.lower() in os.path.basename(e).lower():
                        return e
                return exes[0]
        except Exception:
            pass

    return None


def extract_tool_icon_png(tool: Any, size: int = 48, fallback_game_path: Optional[str] = None) -> Optional[bytes]:
    """
    自动提取并输出脚本卡片的高清透明 PNG 图标。
    若脚本自身未配置或无法提取到执行程序图标，支持优雅降级回退到所属游戏路径。
    """
    target_path = resolve_tool_icon_target(tool)
    if target_path:
        png = extract_icon_png(target_path, size=size)
        if png:
            return png

    # 优雅降级回退到所属游戏客户端或模拟器路径
    if fallback_game_path:
        return extract_icon_png(fallback_game_path, size=size)

    return None


def _sanitize_package_name(package_name: str) -> str:
    """过滤包名中的非法路径字符，防止目录穿越"""
    raw = (package_name or "").strip()
    return re.sub(r"[^a-zA-Z0-9._-]", "_", raw)


def get_package_icon_cache_path(package_name: str) -> str:
    """返回 Android 包名对应的本地图标持久化缓存路径 (data/icons/<pkg>.png)"""
    safe_pkg = _sanitize_package_name(package_name)
    if not safe_pkg:
        return ""
    icons_dir = os.path.join(get_app_base_dir(), "data", "icons")
    return os.path.join(icons_dir, f"{safe_pkg}.png")


def load_cached_package_icon(package_name: str, size: int = 64) -> Optional[bytes]:
    """读取已缓存的包名 PNG 图标并按目标尺寸输出"""
    cache_path = get_package_icon_cache_path(package_name)
    if not cache_path or not os.path.isfile(cache_path):
        return None
    return extract_icon_png(cache_path, size=size)


def is_path_within_configured_roots(raw_path: str, games: Optional[list] = None, tools: Optional[list] = None) -> bool:
    """校验传入的宿主机路径是否属于已配置的游戏或工具合法根目录/可执行路径范围内"""
    cleaned = _clean_path(raw_path)
    if not cleaned:
        return True
    try:
        target = os.path.normcase(os.path.realpath(cleaned))
    except Exception:
        return False

    allowed_dirs: list[str] = []
    allowed_files: list[str] = []

    def _get(obj: Any, key: str) -> str:
        return str((obj.get(key) if isinstance(obj, dict) else getattr(obj, key, "")) or "").strip()

    for g in (games or []):
        for attr in ("emulator_dir",):
            d = _clean_path(_get(g, attr))
            if d:
                allowed_dirs.append(os.path.normcase(os.path.realpath(d)))
        for attr in ("game_exec_path",):
            f = _clean_path(_get(g, attr))
            if f:
                allowed_files.append(os.path.normcase(os.path.realpath(f)))
                parent = os.path.dirname(f)
                if parent:
                    allowed_dirs.append(os.path.normcase(os.path.realpath(parent)))

    for t in (tools or []):
        t_root = resolve_tool_root_dir(_clean_path(_get(t, "root_dir")))
        if t_root:
            allowed_dirs.append(os.path.normcase(os.path.realpath(t_root)))
        emu_d = _clean_path(_get(t, "emulator_dir"))
        if emu_d:
            allowed_dirs.append(os.path.normcase(os.path.realpath(emu_d)))
        for attr in ("cli_exec_path", "gui_exec_path"):
            f = _clean_path(_get(t, attr))
            if f:
                resolved_f = resolve_tool_executable_path(f, t_root)
                if resolved_f:
                    allowed_files.append(os.path.normcase(os.path.realpath(resolved_f)))

    if target in allowed_files:
        return True
    for root in allowed_dirs:
        if not root:
            continue
        try:
            if os.path.commonpath([root, target]) == root:
                return True
        except ValueError:
            continue
    return False


def resolve_game_icon_png(
    exec_path: str = "",
    package_name: str = "",
    size: int = 64,
) -> Optional[bytes]:
    """统一解析游戏图标：本地可执行路径 -> 已缓存包名图标"""
    if exec_path:
        png = extract_icon_png(exec_path, size=size)
        if png:
            return png

    pkg = (package_name or "").strip()
    if not pkg:
        return None

    return load_cached_package_icon(pkg, size=size)


def build_icon_cache_headers(version: str = "", max_age_seconds: int = 120) -> Dict[str, str]:
    """根据版本签名参数生成图标 HTTP 缓存响应头，避免无版本请求命中长期旧缓存"""
    cache_control = f"private, max-age={max(0, max_age_seconds)}" if version.strip() else "no-cache"
    return {"Cache-Control": cache_control}
