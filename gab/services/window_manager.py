# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 极简桌面窗口控制服务 (Window Manager)
负责：
提供原生桌面客户端与备选浏览器模式下的窗口基础控制（最小化、最大化/还原、关闭）。
"""

import os
import ctypes
from typing import Dict, Any

try:
    import win32gui
    import win32con
    HAS_WIN32 = True
except ImportError:
    HAS_WIN32 = False


class WindowManager:
    """Windows 桌面窗口极简控制服务"""

    def find_gab_window_hwnd(self) -> Optional_HWND:
        if not HAS_WIN32 or os.name != "nt":
            return None
        target_hwnd = None

        def _enum_cb(hwnd, _):
            nonlocal target_hwnd
            if win32gui.IsWindowVisible(hwnd):
                title = win32gui.GetWindowText(hwnd)
                if "GameAutomationBox" in title or "二游自动化日常" in title:
                    target_hwnd = hwnd
                    return False
            return True

        try:
            win32gui.EnumWindows(_enum_cb, None)
        except Exception:
            pass
        return target_hwnd

    def get_display_metrics(self) -> Dict[str, Any]:
        """获取当前工作区基础指标"""
        return {
            "screen_w": 1920,
            "screen_h": 1080,
            "logical_work_w": 1920,
            "logical_work_h": 1080,
            "dpi": 96,
            "scale": 1.0
        }

    def set_window_geometry(self, width: int, height: int, center: bool = True) -> Dict[str, Any]:
        """精简占位兼容接口"""
        return {"success": True}

    def minimize(self) -> Dict[str, Any]:
        """最小化 GAB 桌面窗口"""
        if not HAS_WIN32 or os.name != "nt":
            return {"success": False, "error": "不支持"}
        hwnd = self.find_gab_window_hwnd()
        if not hwnd:
            return {"success": False, "error": "未找到窗口句柄"}
        try:
            win32gui.ShowWindow(hwnd, win32con.SW_MINIMIZE)
            return {"success": True}
        except Exception as e:
            return {"success": False, "error": str(e)}

    def toggle_maximize(self) -> Dict[str, Any]:
        """切换 GAB 桌面窗口的最大化 / 还原状态"""
        if not HAS_WIN32 or os.name != "nt":
            return {"success": False, "error": "不支持"}
        hwnd = self.find_gab_window_hwnd()
        if not hwnd:
            return {"success": False, "error": "未找到窗口句柄"}
        try:
            user32 = ctypes.windll.user32
            if user32.IsZoomed(hwnd):
                win32gui.ShowWindow(hwnd, win32con.SW_RESTORE)
                state = "restored"
            else:
                win32gui.ShowWindow(hwnd, win32con.SW_MAXIMIZE)
                state = "maximized"
            return {"success": True, "state": state}
        except Exception as e:
            return {"success": False, "error": str(e)}

    def close(self) -> Dict[str, Any]:
        """关闭 GAB 桌面窗口"""
        if not HAS_WIN32 or os.name != "nt":
            return {"success": False, "error": "不支持"}
        hwnd = self.find_gab_window_hwnd()
        if not hwnd:
            return {"success": False, "error": "未找到窗口句柄"}
        try:
            win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
            return {"success": True}
        except Exception as e:
            return {"success": False, "error": str(e)}


window_manager = WindowManager()
