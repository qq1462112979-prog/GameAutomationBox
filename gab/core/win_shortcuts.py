# -*- coding: utf-8 -*-
"""
Windows 快捷方式 (.lnk) 目标、参数与图标资源解析 (Windows Shortcuts)
"""

import os
from typing import Tuple


def resolve_shortcut_target(lnk_path: str) -> Tuple[str, str, str]:
    """解析 Windows .lnk 快捷方式的目标路径、参数与工作目录"""
    if os.name != "nt" or not lnk_path or not os.path.isfile(lnk_path):
        return lnk_path, "", ""
    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        try:
            shell = win32com.client.Dispatch("WScript.Shell")
            sc = shell.CreateShortcut(lnk_path)
            return (sc.TargetPath or "").strip(), (sc.Arguments or "").strip(), (sc.WorkingDirectory or "").strip()
        finally:
            pythoncom.CoUninitialize()
    except Exception:
        return "", "", ""


def resolve_shortcut_or_self(path: str) -> str:
    """若为存在目标的 Windows .lnk 快捷方式则返回其真实目标，否则返回原路径"""
    if not path or os.path.splitext(path)[1].lower() != ".lnk":
        return path
    sc_target, _, _ = resolve_shortcut_target(path)
    return sc_target if (sc_target and os.path.exists(sc_target)) else path


def resolve_shortcut_icon_target(lnk_path: str) -> Tuple[str, int]:
    """解析 Windows .lnk 快捷方式，优先返回有效图标位置，其次返回目标程序路径"""
    if os.name != "nt" or not lnk_path or not os.path.isfile(lnk_path):
        return lnk_path, 0
    try:
        import pythoncom
        import win32com.client

        pythoncom.CoInitialize()
        try:
            shell = win32com.client.Dispatch("WScript.Shell")
            sc = shell.CreateShortcut(lnk_path)
            icon_loc = (sc.IconLocation or "").strip()
            target = (sc.TargetPath or "").strip()

            if icon_loc:
                parts = icon_loc.rsplit(",", 1)
                icon_file = os.path.expandvars(parts[0].strip())
                icon_idx = 0
                if len(parts) == 2:
                    try:
                        icon_idx = int(parts[1].strip())
                    except ValueError:
                        icon_idx = 0
                if icon_file and os.path.isfile(icon_file):
                    return icon_file, icon_idx

            if target and os.path.isfile(target):
                return target, 0
        finally:
            pythoncom.CoUninitialize()
    except Exception:
        pass
    return lnk_path, 0
