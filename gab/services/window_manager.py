# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 极简桌面窗口控制服务 (Window Manager)
负责：
提供原生桌面客户端与备选浏览器模式下的窗口基础控制（最小化、最大化/还原、关闭）。
"""

import os
import ctypes
from ctypes import wintypes
from typing import Dict, Any, Optional

try:
    import win32gui
    import win32con
    HAS_WIN32 = True
except ImportError:
    HAS_WIN32 = False


class WindowManager:
    """Windows 桌面窗口极简控制服务"""

    def find_gab_window_hwnd(self) -> Optional[int]:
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
        """获取当前工作区与 DPI 缩放指标"""
        default_metrics = {
            "screen_w": 1920,
            "screen_h": 1080,
            "logical_work_w": 1920,
            "logical_work_h": 1080,
            "dpi": 96,
            "scale": 1.0,
        }
        if os.name != "nt":
            return default_metrics
        try:
            user32 = ctypes.windll.user32
            screen_w = int(user32.GetSystemMetrics(0) or 1920)
            screen_h = int(user32.GetSystemMetrics(1) or 1080)
            dpi = 96
            hwnd = self.find_gab_window_hwnd()
            if hwnd and hasattr(user32, "GetDpiForWindow"):
                dpi = int(user32.GetDpiForWindow(hwnd) or 96)
            elif hasattr(user32, "GetDpiForSystem"):
                dpi = int(user32.GetDpiForSystem() or 96)
            scale = round(dpi / 96.0, 2) if dpi > 0 else 1.0

            work_rect = wintypes.RECT()
            if user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(work_rect), 0):  # SPI_GETWORKAREA
                work_w = max(640, int((work_rect.right - work_rect.left) / scale))
                work_h = max(480, int((work_rect.bottom - work_rect.top) / scale))
            else:
                work_w = int(screen_w / scale)
                work_h = int(screen_h / scale)

            return {
                "screen_w": screen_w,
                "screen_h": screen_h,
                "logical_work_w": work_w,
                "logical_work_h": work_h,
                "dpi": dpi,
                "scale": scale,
            }
        except Exception:
            return default_metrics

    def set_window_geometry(self, width: int, height: int, center: bool = True) -> Dict[str, Any]:
        """按逻辑尺寸重设 GAB 桌面窗口并可选居中"""
        if not HAS_WIN32 or os.name != "nt":
            return {"success": False, "error": "当前环境不支持桌面窗口尺寸调整"}
        hwnd = self.find_gab_window_hwnd()
        if not hwnd:
            return {"success": False, "error": "未找到 GAB 桌面窗口句柄"}
        try:
            metrics = self.get_display_metrics()
            scale = float(metrics.get("scale", 1.0) or 1.0)
            phys_w = max(640, int(round(width * scale)))
            phys_h = max(480, int(round(height * scale)))
            if center:
                x = max(0, (int(metrics["screen_w"]) - phys_w) // 2)
                y = max(0, (int(metrics["screen_h"]) - phys_h) // 2)
                flags = win32con.SWP_NOZORDER | win32con.SWP_NOACTIVATE
            else:
                x, y = 0, 0
                flags = win32con.SWP_NOMOVE | win32con.SWP_NOZORDER | win32con.SWP_NOACTIVATE
            win32gui.SetWindowPos(hwnd, 0, x, y, phys_w, phys_h, flags)
            return {"success": True, "width": width, "height": height}
        except Exception as e:
            return {"success": False, "error": str(e)}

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
