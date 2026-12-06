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
from typing import Any, List, Optional, Tuple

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
    "resolve_tool_root_dir",
    "resolve_tool_executable_path",
    "get_local_tools_dir",
    "is_path_inside_local_tools",
    "to_portable_tool_root_dir",
    "to_portable_tool_subpath",
    "normalize_tool_portable_paths",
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


def resolve_tool_root_dir(root_dir: str) -> str:
    """
    将工具根目录解析为规范化绝对路径：
    - 绝对路径直接规范化返回；
    - 相对路径（如便携模式下的 tools/MaaFgo）统一基于 get_app_base_dir() 解析，
      彻底消除运行期工作目录 (CWD) 漂移导致的路径失效。
    """
    clean = (root_dir or "").strip().strip('"').strip("'")
    if not clean:
        return ""
    if os.path.isabs(clean):
        return os.path.normpath(clean)
    return os.path.normpath(str(get_app_base_dir() / clean))


def get_local_tools_dir() -> Path:
    """获取 GAB 根目录下的内置托管脚本目录 (<GAB_ROOT>/tools)"""
    return get_app_base_dir() / "tools"


def is_path_inside_local_tools(target_path: str) -> bool:
    """判断给定路径（绝对或相对）是否位于 <GAB_ROOT>/tools/ 内部子路径"""
    resolved = resolve_tool_root_dir(target_path)
    if not resolved:
        return False
    tools_root = os.path.realpath(str(get_local_tools_dir()))
    candidate = os.path.realpath(resolved)
    try:
        common = os.path.commonpath([os.path.normcase(tools_root), os.path.normcase(candidate)])
    except ValueError:
        return False
    return common == os.path.normcase(tools_root) and os.path.normcase(candidate) != os.path.normcase(tools_root)


def to_portable_tool_root_dir(root_dir: str) -> str:
    """
    若工具根目录位于 <GAB_ROOT>/tools/ 内部，转为相对 GAB 根目录的 POSIX 路径（如 tools/MaaFgo）；
    外部目录保持规范化绝对路径，确保便携迁移不失效且完全兼容外部路径。
    """
    resolved = resolve_tool_root_dir(root_dir)
    if not resolved:
        return ""
    if not is_path_inside_local_tools(resolved):
        return resolved
    base_real = os.path.realpath(str(get_app_base_dir()))
    cand_real = os.path.realpath(resolved)
    rel = os.path.relpath(cand_real, base_real)
    return rel.replace("\\", "/")


def to_portable_tool_subpath(target_path: str, root_dir: str) -> str:
    """
    将位于 root_dir 内部的可执行文件或日志路径转为相对 root_dir 的 POSIX 路径；
    纯解释器名（python / pythonw）或位于 root_dir 外部的路径原样保留。
    """
    clean = (target_path or "").strip().strip('"').strip("'")
    if not clean:
        return ""
    low = clean.lower()
    if low in ("python", "python.exe", "pythonw", "pythonw.exe"):
        return clean

    resolved_root = resolve_tool_root_dir(root_dir)
    if not resolved_root:
        return clean

    if os.path.isabs(clean):
        candidate = os.path.normpath(clean)
    else:
        joined_root = os.path.normpath(os.path.join(resolved_root, clean))
        if os.path.exists(joined_root):
            candidate = joined_root
        else:
            base_cand = resolve_tool_root_dir(clean)
            candidate = base_cand if os.path.exists(base_cand) else joined_root

    root_real = os.path.realpath(resolved_root)
    cand_real = os.path.realpath(candidate)
    try:
        common = os.path.commonpath([os.path.normcase(root_real), os.path.normcase(cand_real)])
    except ValueError:
        return os.path.normpath(clean) if os.path.isabs(clean) else clean.replace("\\", "/")

    if common == os.path.normcase(root_real) and os.path.normcase(cand_real) != os.path.normcase(root_real):
        rel = os.path.relpath(cand_real, root_real)
        return rel.replace("\\", "/")
    return os.path.normpath(clean) if os.path.isabs(clean) else clean.replace("\\", "/")


def normalize_tool_portable_paths(tool: Any) -> bool:
    """
    若工具根目录位于 <GAB_ROOT>/tools/ 内，将其 root_dir 及目录内的入口/日志路径规范化为便携相对路径。
    外部目录的工具配置保持不变。返回是否产生了字段变更。
    """
    raw_root = str(getattr(tool, "root_dir", "") or "").strip()
    if not raw_root or not is_path_inside_local_tools(raw_root):
        return False

    abs_root = resolve_tool_root_dir(raw_root)
    changed = False
    new_root = to_portable_tool_root_dir(abs_root)
    if new_root and new_root != tool.root_dir:
        tool.root_dir = new_root
        changed = True

    for attr in ("cli_exec_path", "gui_exec_path", "external_log_path"):
        val = str(getattr(tool, attr, "") or "").strip()
        if not val:
            continue
        new_val = to_portable_tool_subpath(val, abs_root)
        if new_val != val:
            setattr(tool, attr, new_val)
            changed = True

    return changed


def resolve_tool_python(root_dir: str = "", prefer_windowless: bool = False) -> str:
    """
    优先探测第三方脚本工具自带的独立虚拟环境/嵌入式 Python，
    未找到时再安全回退至 GAB 同源解释器。
    """
    resolved_root = resolve_tool_root_dir(root_dir)
    if resolved_root and os.path.exists(resolved_root):
        root = Path(resolved_root)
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
    2. 若为绝对路径，直接返回规范化路径；
    3. 若为相对路径，优先在解析后的 root_dir 下定位，其次兼容相对 GAB 根目录的路径。
    """
    clean_p = (exec_path or "").strip().strip('"').strip("'")
    if not clean_p:
        return ""

    resolved_root = resolve_tool_root_dir(root_dir)
    low = clean_p.lower()
    if low in ("pythonw", "pythonw.exe"):
        return resolve_tool_python(resolved_root, prefer_windowless=True)
    if low in ("python", "python.exe"):
        return resolve_tool_python(resolved_root, prefer_windowless=False)

    if os.path.isabs(clean_p):
        return os.path.normpath(clean_p)

    if resolved_root and os.path.exists(resolved_root):
        joined = os.path.normpath(os.path.join(resolved_root, clean_p))
        if os.path.exists(joined):
            return joined

    base_cand = resolve_tool_root_dir(clean_p)
    if base_cand and os.path.exists(base_cand):
        return base_cand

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
