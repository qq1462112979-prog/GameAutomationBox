# -*- coding: utf-8 -*-
"""
Windows 底层运行环境、解释器与路径解析门面 (Windows Utilities Facade)
负责：
1. UAC 权限判定、Python / AutoHotkey / 工具可执行路径探测与打包路径基准计算
2. 向外统一重导出 win_process 与 win_shortcuts，保持既有外部导入契约
"""

import ctypes
import os
import shutil
import subprocess  # 保留导出以兼容测试对 gab.core.win_utils.subprocess.run 的 monkeypatch
import sys
from pathlib import Path
from typing import List, Optional, Tuple

from gab.core.win_process import (
    DETACHED_FLAGS,
    GENERIC_INTERPRETER_EXES,
    GENERIC_SHELL_EXES,
    NO_WINDOW_FLAGS,
    allow_set_foreground_any,
    build_gui_startupinfo,
    decode_console_bytes,
    is_gui_executable,
    launch_detached_process,
    register_shutdown_callback,
    request_graceful_shutdown,
    resolve_show_cmd_for_post_state,
    run_safe_cli_probe,
    split_safe_command,
    taskkill_by_image,
    taskkill_by_pid,
)
from gab.core.win_shortcuts import (
    resolve_shortcut_icon_target,
    resolve_shortcut_or_self,
    resolve_shortcut_target,
)

__all__ = [
    "NO_WINDOW_FLAGS",
    "DETACHED_FLAGS",
    "GENERIC_INTERPRETER_EXES",
    "GENERIC_SHELL_EXES",
    "subprocess",
    "allow_set_foreground_any",
    "build_gui_startupinfo",
    "resolve_show_cmd_for_post_state",
    "launch_detached_process",
    "decode_console_bytes",
    "is_gui_executable",
    "run_safe_cli_probe",
    "is_user_admin",
    "is_windowless_python",
    "resolve_python_executable",
    "resolve_tool_python",
    "resolve_tool_executable_path",
    "resolve_ahk_executable",
    "resolve_shortcut_target",
    "resolve_shortcut_or_self",
    "resolve_shortcut_icon_target",
    "is_frozen_app",
    "get_runtime_dir",
    "get_app_base_dir",
    "get_resource_root",
    "build_self_launch_command",
    "register_shutdown_callback",
    "request_graceful_shutdown",
    "taskkill_by_pid",
    "taskkill_by_image",
    "split_safe_command",
]


def is_user_admin() -> bool:
    """检查当前进程是否具备 Windows 管理员权限"""
    if os.name != "nt":
        return True
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def is_windowless_python() -> bool:
    """判断当前进程是否运行在无窗口模式 (pythonw.exe)"""
    if os.name != "nt":
        return False
    return Path(sys.executable).name.lower() == "pythonw.exe"


def resolve_python_executable(prefer_windowless: bool = True) -> str:
    """
    解析同源 Python 解释器路径：
    - prefer_windowless=True 时优先返回同目录下的 pythonw.exe（后台静默无控制台）
    - prefer_windowless=False 时优先返回同目录下的 python.exe（标准控制台子进程）
    """
    if os.name != "nt":
        return sys.executable

    target_name = "pythonw.exe" if prefer_windowless else "python.exe"
    curr_exe = Path(sys.executable)
    if curr_exe.name.lower() == target_name:
        return str(curr_exe)

    sibling = curr_exe.with_name(target_name)
    if sibling.exists():
        return str(sibling)

    which_cmd = shutil.which("pythonw" if prefer_windowless else "python")
    if which_cmd and os.path.exists(which_cmd) and "windowsapps" not in which_cmd.lower():
        return which_cmd

    return sys.executable


def resolve_tool_python(root_dir: str = "", prefer_windowless: bool = False) -> str:
    """
    优先探测第三方脚本工具自带的独立虚拟环境/嵌入式 Python，
    未找到时再安全回退至 GAB 同源解释器。
    """
    if root_dir and os.path.exists(root_dir):
        root = Path(root_dir)
        py_name = "pythonw.exe" if (os.name == "nt" and prefer_windowless) else ("python.exe" if os.name == "nt" else "python")
        install_py = root / ".install" / "python"
        if install_py.is_dir():
            for sub in install_py.iterdir():
                cand = sub / py_name
                if cand.is_file():
                    return str(cand)

        candidates = [
            root / ".venv" / "Scripts" / py_name,
            root / "venv" / "Scripts" / py_name,
            root / "env" / "Scripts" / py_name,
            root / "python" / py_name,
            root / "runtime" / py_name,
            root / ".venv" / "bin" / "python",
            root / "venv" / "bin" / "python",
        ]
        for cand in candidates:
            if cand.is_file():
                return str(cand)
    return resolve_python_executable(prefer_windowless=prefer_windowless)


def resolve_tool_executable_path(exec_path: str, root_dir: str = "") -> str:
    """
    智能解析工具可执行文件路径：
    1. 若填入纯解释器名 (如 pythonw / python / pythonw.exe)，自动优先探测工具目录下的专属解释器；
    2. 若填入相对路径且在 root_dir 下存在，解析为绝对路径；
    3. 若为绝对路径且存在，直接返回规范化路径。
    """
    clean_p = (exec_path or "").strip().strip('"').strip("'")
    if not clean_p:
        return ""

    low = clean_p.lower()
    if low in ("pythonw", "pythonw.exe"):
        return resolve_tool_python(root_dir, prefer_windowless=True)
    if low in ("python", "python.exe"):
        return resolve_tool_python(root_dir, prefer_windowless=False)

    if os.path.isabs(clean_p) and os.path.exists(clean_p):
        return os.path.normpath(clean_p)

    if root_dir and os.path.exists(root_dir):
        joined = os.path.normpath(os.path.join(root_dir, clean_p))
        if os.path.exists(joined):
            return joined

    return clean_p


def resolve_ahk_executable() -> str:
    """探测系统安装的 AutoHotkey 解释器"""
    if os.name != "nt":
        return ""
    for name in ("AutoHotkey64.exe", "AutoHotkeyU64.exe", "AutoHotkey.exe", "AutoHotkey32.exe"):
        found = shutil.which(name)
        if found and os.path.isfile(found):
            return found
    for base in (r"C:\Program Files\AutoHotkey", r"C:\Program Files (x86)\AutoHotkey"):
        for sub in ("v2\\AutoHotkey64.exe", "AutoHotkey64.exe", "AutoHotkeyU64.exe", "AutoHotkey.exe"):
            p = os.path.join(base, sub)
            if os.path.isfile(p):
                return p
    return ""


def is_frozen_app() -> bool:
    """判断当前是否运行在 PyInstaller 等打包冻结态"""
    return bool(getattr(sys, "frozen", False))


def get_runtime_dir() -> Path:
    """
    获取当前程序运行目录 (存放 GameAutomationBox_Server.exe、_internal/ 与 bin/ 桌面壳)：
    - 打包态：主 .exe 所在目录（版本化布局下即 <root>/versions/<ver>/）
    - 开发态：源码仓库根目录
    """
    if is_frozen_app():
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent.parent


def get_app_base_dir() -> Path:
    """
    获取外部可见的应用根目录 (用于存放 data/、current.txt、versions/ 与根启动器)：
    - 打包态：若运行在 <root>/versions/<ver>/ 下则返回 <root>，否则返回 .exe 所在目录
    - 开发态：源码仓库根目录
    """
    if is_frozen_app():
        exe_dir = Path(sys.executable).resolve().parent
        if exe_dir.parent.name.lower() == "versions":
            return exe_dir.parent.parent
        return exe_dir
    return Path(__file__).resolve().parent.parent.parent


def get_resource_root() -> Path:
    """
    获取内置只读资源根目录 (用于定位 gab/web、gab/adapters/specs 等打包资源)：
    - 打包态：PyInstaller _MEIPASS 内部目录（若无则回退至 .exe 同级目录）
    - 开发态：源码仓库根目录
    """
    if is_frozen_app():
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            return Path(meipass)
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent.parent


def build_self_launch_command(
    extra_args: Optional[List[str]] = None,
    prefer_windowless: bool = True,
    prefer_launcher: bool = True,
) -> Tuple[str, List[str]]:
    """
    统一构造用于提权重启、后台平滑重启与系统计划任务的自举命令：
    - 打包态（版本化布局且 prefer_launcher=True）：返回根启动器 (<root>/GameAutomationBox.exe, extra_args)
    - 打包态（平铺布局或 prefer_launcher=False）：返回 (sys.executable, extra_args)
    - 开发态：返回 (pythonw/python, [run_gab.py, *extra_args])
    """
    args = list(extra_args) if extra_args else []
    if is_frozen_app():
        if prefer_launcher:
            exe_dir = get_runtime_dir()
            root_dir = get_app_base_dir()
            launcher_exe = root_dir / "GameAutomationBox.exe"
            if exe_dir.parent.name.lower() == "versions" and launcher_exe.is_file():
                return str(launcher_exe), args
        return sys.executable, args

    target_exe = resolve_python_executable(prefer_windowless=prefer_windowless)
    run_script = get_app_base_dir() / "run_gab.py"
    return target_exe, [str(run_script), *args]
