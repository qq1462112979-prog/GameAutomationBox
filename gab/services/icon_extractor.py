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

from gab.core.win_utils import get_app_base_dir, resolve_shortcut_icon_target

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


def _render_hicon_dib(hicon: int, size: int, bg_white: bool = False) -> bytes:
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
        ctypes.memset(bits_ptr, 0xFF if bg_white else 0x00, buf_len)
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
    raw_black = _render_hicon_dib(hicon, size, bg_white=False)
    if not raw_black:
        return None
    # DrawIconEx 在零填充 32bpp DIB 上输出预乘 alpha (BGRa)，转换为直通 RGBA
    img = Image.frombuffer("RGBa", (size, size), raw_black, "raw", "BGRa", 0, 1).convert("RGBA")

    if img.getchannel("A").getextrema() == (0, 0):
        # 兼容无 alpha 通道的旧式 1-bit 掩码图标（使用 Pillow >=10 通用 tobytes）
        raw_white = _render_hicon_dib(hicon, size, bg_white=True)
        if not raw_white:
            return None
        img_b = Image.frombuffer("RGBA", (size, size), raw_black, "raw", "BGRA", 0, 1)
        img_w = Image.frombuffer("RGBA", (size, size), raw_white, "raw", "BGRA", 0, 1)
        bytes_b = img_b.tobytes()
        bytes_w = img_w.tobytes()
        out_buf = bytearray(len(bytes_b))
        has_opaque = False
        for off in range(0, len(bytes_b), 4):
            rb, gb, bb = bytes_b[off], bytes_b[off + 1], bytes_b[off + 2]
            if rb == bytes_w[off] and gb == bytes_w[off + 1] and bb == bytes_w[off + 2]:
                out_buf[off] = rb
                out_buf[off + 1] = gb
                out_buf[off + 2] = bb
                out_buf[off + 3] = 255
                has_opaque = True
        if not has_opaque:
            return None
        img = Image.frombytes("RGBA", (size, size), bytes(out_buf))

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

    root_dir = _clean_path(getattr(tool, "root_dir", "") or "")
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


def save_package_icon_bytes(package_name: str, raw_bytes: bytes, size: int = 128) -> Optional[str]:
    """将提取到的原始图标字节规范化为透明 PNG 并持久化缓存到 data/icons/"""
    cache_path = get_package_icon_cache_path(package_name)
    if not cache_path or not raw_bytes:
        return None
    try:
        img = Image.open(io.BytesIO(raw_bytes)).convert("RGBA")
        if img.width <= 0 or img.height <= 0:
            return None
        target_size = max(32, min(256, size or 128))
        if img.width != target_size or img.height != target_size:
            img = img.resize((target_size, target_size), Image.Resampling.LANCZOS)
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        img.save(cache_path, format="PNG")
        return cache_path
    except Exception:
        return None


def load_cached_package_icon(package_name: str, size: int = 64) -> Optional[bytes]:
    """读取已缓存的包名 PNG 图标并按目标尺寸输出"""
    cache_path = get_package_icon_cache_path(package_name)
    if not cache_path or not os.path.isfile(cache_path):
        return None
    return extract_icon_png(cache_path, size=size)


def _iter_emulator_icon_candidates(emu_dir: str, safe_pkg: str):
    """按优先级生成各主流模拟器 (雷电/MuMu/夜神/逍遥/BlueStacks) 可能的宿主机图标缓存路径"""
    exts = (".png", ".ico", ".webp")
    # 1. 高频已知路径 (O(1) 命中)
    rel_dirs = (
        os.path.join("backup_ads", "appdata_cache"),  # 雷电
        "icon",                                       # 雷电 / 通用
        os.path.join("vms", "config", "icon"),        # 雷电多开配置
        os.path.join("nx_main", "icon"),              # MuMu 12
        os.path.join("nx_main", "res"),               # MuMu 12
        os.path.join("shell", "icon"),                # MuMu 9/旧版
        os.path.join("bin", "icon"),                  # 夜神
        "image",                                      # 逍遥
    )
    for rdir in rel_dirs:
        for suffix in ("", "_icon", "_icon64"):
            for ext in exts:
                yield os.path.join(emu_dir, rdir, f"{safe_pkg}{suffix}{ext}")

    # 2. 受限深度 (<= 3 层) 通用扫描，兼容各品牌新版或多开子目录变化
    skip_dirs = {"log", "logs", "log_zip", "temp", "tmp", "cache", "python", "qt", "locales"}
    base_depth = emu_dir.rstrip("\\/").count(os.sep)
    for root, dirs, files in os.walk(emu_dir):
        depth = root.rstrip("\\/").count(os.sep) - base_depth
        if depth >= 3:
            dirs[:] = []
        else:
            dirs[:] = [d for d in dirs if d.lower() not in skip_dirs]
        for fname in files:
            low = fname.lower()
            if low.startswith(safe_pkg.lower()) and low.endswith(exts):
                yield os.path.join(root, fname)


def find_local_emulator_cached_icon(emu_dir: str, package_name: str, size: int = 128) -> Optional[bytes]:
    """从模拟器宿主机安装目录的图标缓存中直读对应包名图标并持久化 (免开模拟器)"""
    emu_dir = (emu_dir or "").strip()
    safe_pkg = _sanitize_package_name(package_name)
    if not emu_dir or not safe_pkg or not os.path.isdir(emu_dir):
        return None

    seen = set()
    for cand in _iter_emulator_icon_candidates(emu_dir, safe_pkg):
        norm = os.path.normcase(cand)
        if norm in seen:
            continue
        seen.add(norm)
        if os.path.isfile(cand):
            png = extract_icon_png(cand, size=size)
            if png:
                save_package_icon_bytes(package_name, png, size=128)
                return png
    return None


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
        for attr in ("root_dir", "emulator_dir"):
            d = _clean_path(_get(t, attr))
            if d:
                allowed_dirs.append(os.path.normcase(os.path.realpath(d)))
        for attr in ("cli_exec_path", "gui_exec_path"):
            f = _clean_path(_get(t, attr))
            if f:
                allowed_files.append(os.path.normcase(os.path.realpath(f)))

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
    emu_dir: str = "",
    configured_games: Optional[list] = None,
    size: int = 64,
) -> Optional[bytes]:
    """统一解析游戏图标：本地可执行路径 -> 已缓存包名图标 -> 模拟器宿主机缓存"""
    if exec_path:
        png = extract_icon_png(exec_path, size=size)
        if png:
            return png

    pkg = (package_name or "").strip()
    if not pkg:
        return None

    cached = load_cached_package_icon(pkg, size=size)
    if cached:
        return cached

    target_emu = (emu_dir or "").strip()
    if not target_emu and configured_games:
        for g in configured_games:
            g_pkg = getattr(g, "android_package", "") if hasattr(g, "android_package") else g.get("android_package", "")
            g_emu = getattr(g, "emulator_dir", "") if hasattr(g, "emulator_dir") else g.get("emulator_dir", "")
            if g_pkg == pkg and g_emu:
                target_emu = g_emu
                break

    if target_emu:
        return find_local_emulator_cached_icon(target_emu, pkg, size=size)
    return None


def pick_best_apk_icon_entry(unzip_list_output: str) -> str:
    """从 unzip -l 输出中挑选最可能是游戏主图标的高清位图路径"""
    candidates: list[tuple[int, int, str]] = []
    dpi_weights = {
        "xxxhdpi": 60,
        "xxhdpi": 50,
        "xhdpi": 40,
        "hdpi": 30,
        "mdpi": 20,
        "ldpi": 10,
    }
    for line in unzip_list_output.splitlines():
        m = re.match(r"^\s*(\d+)\s+\S+\s+\S+\s+(.+?)\s*$", line)
        if not m:
            continue
        fsize = int(m.group(1))
        entry = m.group(2).strip()
        lower = entry.lower()
        if fsize <= 0 or lower.endswith(".9.png"):
            continue
        if not lower.endswith((".png", ".webp", ".jpg", ".jpeg")):
            continue
        if not (lower.startswith("res/") or "mipmap" in lower or "drawable" in lower):
            continue

        bname = os.path.basename(lower)
        stem = os.path.splitext(bname)[0]
        if stem in ("ic_launcher", "app_icon", "game_icon"):
            name_score = 120
        elif stem in ("ic_launcher_round", "ic_app_icon"):
            name_score = 110
        elif "ic_launcher" in stem or "app_icon" in stem:
            name_score = 90
        elif "icon" in stem and "bg" not in stem and "background" not in stem and "notification" not in stem:
            name_score = 60
        else:
            continue

        dpi_score = 0
        for dpi_tag, w in dpi_weights.items():
            if dpi_tag in lower:
                dpi_score = w
                break

        candidates.append((name_score + dpi_score, fsize, entry))

    if not candidates:
        return ""
    candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
    return candidates[0][2]


def is_valid_image_bytes(raw: bytes) -> bool:
    """校验字节流是否为有效可解码图像"""
    if not raw:
        return False
    try:
        from PIL import Image
        with Image.open(io.BytesIO(raw)) as im:
            im.verify()
        return True
    except Exception:
        return False


def _read_apk_entry_bytes(
    run_adb_fn: Any,
    adb_exe: str,
    adb_addr: str,
    unzip_parts: List[str],
    apk_path: str,
    entry: str,
) -> Optional[bytes]:
    """优先通过 exec-out 流式读取 APK 内部条目，失败时回退至设备端临时解压 + pull"""
    import shlex
    import subprocess
    import tempfile
    import uuid
    from gab.core.win_utils import NO_WINDOW_FLAGS

    try:
        res = subprocess.run(
            [adb_exe, "-s", adb_addr, "exec-out", *unzip_parts, "-p", apk_path, entry],
            capture_output=True,
            timeout=8.0,
            creationflags=NO_WINDOW_FLAGS,
        )
        if res.returncode == 0 and is_valid_image_bytes(res.stdout):
            return res.stdout
    except Exception:
        pass

    remote_tmp = f"/data/local/tmp/gab_icon_{os.getpid()}_{uuid.uuid4().hex[:6]}.bin"
    local_tmp = ""
    try:
        cmd_str = " ".join(unzip_parts)
        shell_cmd = f"{cmd_str} -p {shlex.quote(apk_path)} {shlex.quote(entry)} > {shlex.quote(remote_tmp)}"
        ok_uz, _ = run_adb_fn(adb_exe, ["-s", adb_addr, "shell", shell_cmd], timeout=8.0)
        if not ok_uz:
            return None
        fd, local_tmp = tempfile.mkstemp(prefix="gab_icon_", suffix=".bin")
        os.close(fd)
        ok_pull, _ = run_adb_fn(adb_exe, ["-s", adb_addr, "pull", remote_tmp, local_tmp], timeout=8.0)
        if ok_pull and os.path.isfile(local_tmp):
            with open(local_tmp, "rb") as f:
                data = f.read()
            if is_valid_image_bytes(data):
                return data
    except Exception:
        pass
    finally:
        run_adb_fn(adb_exe, ["-s", adb_addr, "shell", "rm", "-f", remote_tmp], timeout=3.0)
        if local_tmp and os.path.isfile(local_tmp):
            try:
                os.remove(local_tmp)
            except Exception:
                pass
    return None


def build_icon_cache_headers(version: str = "", max_age_seconds: int = 120) -> Dict[str, str]:
    """根据版本签名参数生成图标 HTTP 缓存响应头，避免无版本请求命中长期旧缓存"""
    cache_control = f"private, max-age={max(0, int(max_age_seconds))}" if (version or "").strip() else "no-cache"
    return {"Cache-Control": cache_control}


def extract_apk_package_icon_bytes(
    adb_helper_cls: Any,
    adb_addr: str,
    package_name: str,
    emu_dir: str = "",
) -> Optional[bytes]:
    """轻量化从模拟器内目标 APK 提取图标位图字节 (免全量拉取 APK)"""
    pkg = (package_name or "").strip()
    adb_exe = adb_helper_cls.resolve_adb_executable(emu_dir)
    if not pkg or not adb_exe or not adb_helper_cls.ensure_connected(adb_addr, emu_dir):
        return None

    ok_path, out_path = adb_helper_cls.run_adb(adb_exe, ["-s", adb_addr, "shell", "pm", "path", pkg], timeout=4.0)
    apk_paths = [
        line[len("package:"):].strip()
        for line in (out_path or "").splitlines()
        if line.strip().startswith("package:")
    ] if ok_path else []
    if not apk_paths:
        return None
    apk_path = next((p for p in apk_paths if p.endswith("base.apk")), apk_paths[0])

    for unzip_parts in (["unzip"], ["busybox", "unzip"]):
        ok_ls, out_ls = adb_helper_cls.run_adb(
            adb_exe, ["-s", adb_addr, "shell", *unzip_parts, "-l", apk_path], timeout=8.0
        )
        if ok_ls and out_ls:
            entry = pick_best_apk_icon_entry(out_ls)
            if entry:
                return _read_apk_entry_bytes(adb_helper_cls.run_adb, adb_exe, adb_addr, unzip_parts, apk_path, entry)
    return None
