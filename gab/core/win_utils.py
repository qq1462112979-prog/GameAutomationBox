# -*- coding: utf-8 -*-
"""
Windows 静默进程与 Python 解释器探测工具 (Windows Process Utilities)
负责：
1. 统一提供 CREATE_NO_WINDOW / DETACHED 进程创建标志，防止无控制台后台拉起子进程时弹出黑框
2. 在 python.exe 与 pythonw.exe 之间安全切换解析同源解释器路径
"""

import os
import re
import shlex
import sys
import ctypes
import shutil
import subprocess
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

NO_WINDOW_FLAGS: int = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
DETACHED_FLAGS: int = (0x00000008 | 0x00000200) if os.name == "nt" else 0


def allow_set_foreground_any() -> None:
    """允许当前或后续派生子进程接管 Windows 前台窗口焦点（兼容后台无窗服务启动 GUI）"""
    if os.name != "nt":
        return
    try:
        ctypes.windll.user32.AllowSetForegroundWindow(0xFFFFFFFF)
    except Exception:
        pass


def build_gui_startupinfo(show_cmd: int = 1) -> Optional[Any]:
    """构造显式 STARTUPINFO，避免从静默 pythonw 派生的子 GUI 继承 SW_HIDE=0"""
    if os.name != "nt":
        return None
    startupinfo_cls = getattr(subprocess, "STARTUPINFO", None)
    startf_flag = getattr(subprocess, "STARTF_USESHOWWINDOW", 0x00000001)
    if startupinfo_cls is None:
        return None
    si = startupinfo_cls()
    si.dwFlags |= int(startf_flag)
    si.wShowWindow = show_cmd
    return si


def resolve_show_cmd_for_post_state(post_launch_state: str, apply_control: bool = True) -> int:
    """将 WindowControlConfig.post_launch_state 映射为 Win32 ShowWindow 初始值"""
    if not apply_control:
        return 1  # SW_SHOWNORMAL
    state = (post_launch_state or "normal").strip().lower()
    if state == "minimize":
        return 7  # SW_SHOWMINNOACTIVE
    if state == "no_activate":
        return 4  # SW_SHOWNOACTIVATE
    return 1  # SW_SHOWNORMAL


def launch_detached_process(
    cmd: List[str],
    cwd: Optional[str] = None,
    show_cmd: int = 1,
    allow_foreground: bool = True,
) -> subprocess.Popen:
    """以独立进程组安全拉起游戏/模拟器进程，并注入前台焦点许可与显式显示状态"""
    if allow_foreground:
        allow_set_foreground_any()
    kwargs: Dict[str, Any] = {
        "cwd": cwd,
        "creationflags": DETACHED_FLAGS,
        "close_fds": True,
    }
    si = build_gui_startupinfo(show_cmd=show_cmd)
    if si is not None:
        kwargs["startupinfo"] = si
    return subprocess.Popen(cmd, **kwargs)

GENERIC_INTERPRETER_EXES = frozenset({"python.exe", "pythonw.exe", "py.exe", "node.exe", "uv.exe"})

GENERIC_SHELL_EXES = GENERIC_INTERPRETER_EXES | frozenset({
    "cmd.exe", "powershell.exe", "pwsh.exe",
    "conhost.exe", "autohotkey.exe", "autohotkey64.exe", "autohotkeyu64.exe",
    "autohotkey32.exe", "wscript.exe", "cscript.exe", "explorer.exe",
})


def decode_console_bytes(raw: bytes) -> str:
    """兼容 Windows 中文环境下的 UTF-8 与 GBK/CP936 双编码自适应解码"""
    if not raw:
        return ""
    for enc in ("utf-8", "gbk"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def is_gui_executable(file_path: str) -> bool:
    """
    通过解析 Windows PE 文件头，安全判断可执行文件是否为纯图形界面程序 (IMAGE_SUBSYSTEM_WINDOWS_GUI)。
    若是纯 GUI 程序 (Subsystem == 2)，坚决禁止在后台无控制台探测 (--help / --version) 时盲目拉起，
    彻底从底层杜绝在后台探测时在桌面瞬间弹窗并超时强杀闪退的恶劣体验。
    """
    if not file_path or not os.path.isfile(file_path):
        return False
    ext = os.path.splitext(file_path)[1].lower()
    if ext != ".exe":
        return False
    try:
        with open(file_path, "rb") as f:
            dos_hdr = f.read(64)
            if len(dos_hdr) < 64 or dos_hdr[:2] != b"MZ":
                return False
            import struct
            pe_offset = struct.unpack_from("<I", dos_hdr, 0x3C)[0]
            f.seek(pe_offset)
            if f.read(4) != b"PE\0\0":
                return False
            f.seek(pe_offset + 4 + 20)  # 跳过 FileHeader 20 字节进入 OptionalHeader
            magic = struct.unpack("<H", f.read(2))[0]
            if magic not in (0x10B, 0x20B):  # 0x10B = PE32, 0x20B = PE32+
                return False
            # Subsystem 字段在 OptionalHeader 偏移 68 字节处 (UINT16)
            f.seek(pe_offset + 4 + 20 + 68)
            subsystem = struct.unpack("<H", f.read(2))[0]
            return subsystem == 2  # 2: IMAGE_SUBSYSTEM_WINDOWS_GUI, 3: IMAGE_SUBSYSTEM_WINDOWS_CUI
    except Exception:
        return False


def run_safe_cli_probe(
    cmd: List[str],
    *,
    cwd: Optional[str] = None,
    timeout: int = 4,
    check_target: Optional[str] = None,
    combine_stderr: bool = False,
    stdout_only: bool = False,
    run_fn: Callable[..., Any] = subprocess.run,
    is_gui_fn: Callable[[str], bool] = is_gui_executable,
) -> Tuple[Optional[int], str]:
    """在确认 PE 子系统非纯 GUI 后执行静默 CLI 探测，返回 (returncode, decoded_text)"""
    target = check_target or (cmd[0] if cmd else "")
    if not target or not os.path.isfile(target) or is_gui_fn(target):
        return None, ""
    try:
        res = run_fn(cmd, cwd=cwd, capture_output=True, timeout=timeout, creationflags=NO_WINDOW_FLAGS)
        if combine_stderr:
            raw = (res.stdout or b"") + (res.stderr or b"")
        elif stdout_only:
            raw = res.stdout or b""
        else:
            raw = res.stdout or res.stderr or b""
        rc = getattr(res, "returncode", 0)
        return (int(rc) if rc is not None else 0), decode_console_bytes(raw).strip()
    except Exception:
        return None, ""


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
        # 探测 .install/python/*/python*.exe (如 嵌入式 Python / 独立虚拟环境)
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


_SHUTDOWN_CALLBACK = None


def register_shutdown_callback(cb) -> None:
    """注册由主服务 (Uvicorn Server) 提供的优雅退出回调"""
    global _SHUTDOWN_CALLBACK
    _SHUTDOWN_CALLBACK = cb


def request_graceful_shutdown(delay_sec: float = 0.5, force_fallback_sec: float = 4.0) -> None:
    """触发优雅关闭服务进程；若超时未能退出则兜底强制退出"""
    import threading
    import time

    def _worker():
        if delay_sec > 0:
            time.sleep(delay_sec)
        cb = _SHUTDOWN_CALLBACK
        if callable(cb):
            try:
                cb()
            except Exception:
                pass
            time.sleep(force_fallback_sec)
        os._exit(0)

    threading.Thread(target=_worker, daemon=True).start()


_SAFE_IMAGE_NAME_RE = re.compile(r"^[A-Za-z0-9._\- ]+$")


def taskkill_by_pid(pid: int, tree: bool = False) -> bool:
    """使用无 shell 列表参数强杀指定 PID（可选进程树），避免命令拼接风险"""
    if os.name != "nt":
        return False
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return False
    cmd = ["taskkill", "/F"]
    if tree:
        cmd.append("/T")
    cmd.extend(["/PID", str(pid)])
    try:
        res = subprocess.run(cmd, shell=False, capture_output=True, creationflags=NO_WINDOW_FLAGS)
        return res.returncode == 0
    except Exception:
        return False


def taskkill_by_image(image_name: str) -> bool:
    """使用无 shell 列表参数按镜像名强杀进程，严格校验文件名避免注入"""
    if os.name != "nt":
        return False
    clean_name = os.path.basename((image_name or "").strip())
    if not clean_name or not _SAFE_IMAGE_NAME_RE.match(clean_name):
        return False
    try:
        res = subprocess.run(
            ["taskkill", "/F", "/IM", clean_name],
            shell=False,
            capture_output=True,
            creationflags=NO_WINDOW_FLAGS,
        )
        return res.returncode == 0
    except Exception:
        return False


def split_safe_command(raw_cmd: str) -> List[str]:
    """将用户配置的命令行拆分为安全的参数列表，避免通过系统命令壳拼接执行"""
    text = (raw_cmd or "").strip()
    if not text:
        return []
    tokens = shlex.split(text, posix=(os.name != "nt"))
    cleaned: List[str] = []
    for tok in tokens:
        if len(tok) >= 2 and ((tok[0] == '"' and tok[-1] == '"') or (tok[0] == "'" and tok[-1] == "'")):
            cleaned.append(tok[1:-1])
        else:
            cleaned.append(tok)
    if cleaned and os.name == "nt" and cleaned[0].lower().endswith((".bat", ".cmd")):
        return ["cmd.exe", "/d", "/c", *cleaned]
    return cleaned



