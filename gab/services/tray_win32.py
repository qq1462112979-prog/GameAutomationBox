# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - Windows 托盘 Win32 底层原语
封装剪贴板写入、DPI 感知、静态主图标查找及 HMENU 构建逻辑。
"""

import ctypes
import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from gab.core.win_utils import get_app_base_dir, get_resource_root


def copy_text_to_clipboard(text: str) -> bool:
    """通过 Win32 ctypes 将文本写入 Windows 剪贴板（UTF-16 Unicode，64 位句柄安全）"""
    if os.name != "nt" or not text:
        return False
    try:
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        data = text.encode("utf-16-le") + b"\x00\x00"
        if not user32.OpenClipboard(0):
            return False
        try:
            user32.EmptyClipboard()
            kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
            kernel32.GlobalAlloc.restype = ctypes.c_void_p
            kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
            kernel32.GlobalLock.restype = ctypes.c_void_p
            kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
            kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
            kernel32.GlobalFree.restype = ctypes.c_void_p
            user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
            user32.SetClipboardData.restype = ctypes.c_void_p

            h_mem = kernel32.GlobalAlloc(0x0042, len(data))  # GHND
            if not h_mem:
                return False
            ptr = kernel32.GlobalLock(h_mem)
            if not ptr:
                kernel32.GlobalFree(h_mem)
                return False
            try:
                ctypes.memmove(ptr, data, len(data))
            finally:
                kernel32.GlobalUnlock(h_mem)
            if not user32.SetClipboardData(13, h_mem):  # CF_UNICODETEXT
                kernel32.GlobalFree(h_mem)
                return False
            return True
        finally:
            user32.CloseClipboard()
    except Exception:
        return False


def get_module_handle() -> int:
    """获取当前进程实例句柄 (HMODULE)，替代 win32api.GetModuleHandle"""
    kernel32 = ctypes.windll.kernel32
    kernel32.GetModuleHandleW.argtypes = [ctypes.c_wchar_p]
    kernel32.GetModuleHandleW.restype = ctypes.c_void_p
    return int(kernel32.GetModuleHandleW(None) or 0)


def enable_native_dpi() -> None:
    """启用 Per-Monitor v2 高清 DPI 缩放感知"""
    if os.name != "nt":
        return
    try:
        user32 = ctypes.windll.user32
        dpi_ctx = ctypes.c_void_p(-4)  # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
        if hasattr(user32, "SetProcessDpiAwarenessContext"):
            user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            user32.SetProcessDpiAwarenessContext.restype = ctypes.c_bool
            user32.SetProcessDpiAwarenessContext(dpi_ctx)
        if hasattr(user32, "SetThreadDpiAwarenessContext"):
            user32.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            user32.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
            user32.SetThreadDpiAwarenessContext(dpi_ctx)
    except Exception:
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            try:
                ctypes.windll.user32.SetProcessDPIAware()
            except Exception:
                pass


def resolve_base_icon_path() -> Optional[Path]:
    """按打包态与源码态统一查找 GAB 主图标 (.ico)"""
    res_root = get_resource_root()
    app_root = get_app_base_dir()
    for path in (
        res_root / "gab" / "web" / "assets" / "icon.ico",
        app_root / "gab" / "web" / "assets" / "icon.ico",
        res_root / "src-tauri" / "icons" / "icon.ico",
        app_root / "src-tauri" / "icons" / "icon.ico",
    ):
        if path.is_file():
            return path
    return None


def populate_hmenu(
    w32gui: Any,
    w32con: Any,
    hmenu: int,
    spec_items: List[Dict[str, Any]],
    cmd_map: Dict[int, Tuple[str, Any]],
    next_id: List[int],
) -> Optional[int]:
    """递归将托盘菜单规格树填充至 Win32 HMENU"""
    default_cmd_id: Optional[int] = None
    for item in spec_items:
        kind = item.get("kind")
        if kind == "separator":
            w32gui.AppendMenu(hmenu, w32con.MF_SEPARATOR, 0, "")
        elif kind == "submenu":
            sub_menu = w32gui.CreatePopupMenu()
            try:
                populate_hmenu(w32gui, w32con, sub_menu, item.get("children") or [], cmd_map, next_id)
                w32gui.AppendMenu(hmenu, w32con.MF_POPUP, sub_menu, str(item.get("label") or ""))
            except Exception:
                try:
                    w32gui.DestroyMenu(sub_menu)
                except Exception:
                    pass
                raise
        else:
            cmd_id = next_id[0]
            next_id[0] += 1
            flags = w32con.MF_STRING | (0 if item.get("enabled", True) else w32con.MF_GRAYED)
            w32gui.AppendMenu(hmenu, flags, cmd_id, str(item.get("label") or ""))
            if item.get("action"):
                cmd_map[cmd_id] = (str(item["action"]), item.get("payload"))
            if item.get("default"):
                default_cmd_id = cmd_id
    return default_cmd_id

