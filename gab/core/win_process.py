# -*- coding: utf-8 -*-
"""
Windows 进程创建标志、PE 子系统探测、安全 CLI 探针与进程树强杀/优雅退出 (Windows Process Utilities)
从 win_utils.py 拆出，专注进程启停、控制台编码解码、CLI 安全探针及退出调度。
"""

import ctypes
import os
import re
import shlex
import subprocess
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

NO_WINDOW_FLAGS: int = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
DETACHED_FLAGS: int = (0x00000008 | 0x00000200) if os.name == "nt" else 0

GENERIC_INTERPRETER_EXES = frozenset({"python.exe", "pythonw.exe", "py.exe", "node.exe", "uv.exe"})

GENERIC_SHELL_EXES = GENERIC_INTERPRETER_EXES | frozenset({
    "cmd.exe", "powershell.exe", "pwsh.exe",
    "conhost.exe", "autohotkey.exe", "autohotkey64.exe", "autohotkeyu64.exe",
    "autohotkey32.exe", "wscript.exe", "cscript.exe", "explorer.exe",
})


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


_SHUTDOWN_CALLBACK: Optional[Callable[[], None]] = None


def register_shutdown_callback(cb: Optional[Callable[[], None]]) -> None:
    """注册由主服务 (Uvicorn Server) 提供的优雅退出回调"""
    global _SHUTDOWN_CALLBACK
    _SHUTDOWN_CALLBACK = cb


def request_graceful_shutdown(delay_sec: float = 0.5, force_fallback_sec: float = 4.0) -> None:
    """触发优雅关闭服务进程；若超时未能退出则兜底强制退出"""
    def _worker() -> None:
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


def taskkill_by_pid(pid: int, tree: bool = False, timeout: float = 8.0) -> bool:
    """使用无 shell 列表参数强杀指定 PID（可选进程树），带超时保护避免僵死进程阻塞"""
    if os.name != "nt":
        return False
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return False
    cmd = ["taskkill", "/F"]
    if tree:
        cmd.append("/T")
    cmd.extend(["/PID", str(pid)])
    try:
        res = subprocess.run(
            cmd,
            shell=False,
            capture_output=True,
            timeout=timeout,
            creationflags=NO_WINDOW_FLAGS,
        )
        return res.returncode == 0
    except Exception:
        return False


def taskkill_by_image(image_name: str, timeout: float = 8.0) -> bool:
    """使用无 shell 列表参数按镜像名强杀进程，严格校验文件名并带超时保护"""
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
            timeout=timeout,
            creationflags=NO_WINDOW_FLAGS,
        )
        return res.returncode == 0
    except Exception:
        return False


def snapshot_descendant_processes(pid: int) -> List[Tuple[int, float]]:
    """在终止父进程前快照其所有递归子孙进程的 (pid, create_time)，避免父进程先退出导致孤儿漏杀"""
    if isinstance(pid, bool) or not isinstance(pid, int) or pid <= 0:
        return []
    try:
        import psutil

        parent = psutil.Process(pid)
        snapshot: List[Tuple[int, float]] = []
        for child in parent.children(recursive=True):
            try:
                snapshot.append((child.pid, float(child.create_time())))
            except Exception:
                pass
        return snapshot
    except Exception:
        return []


def cleanup_descendant_snapshot(
    snapshot: List[Tuple[int, float]],
    emit_log: Optional[Callable[[str], None]] = None,
) -> int:
    """清理快照中仍存活且 create_time 一致的遗留子孙进程（防止 PID 复用误杀），返回清理数量"""
    if not snapshot:
        return 0
    killed = 0
    try:
        import psutil
    except Exception:
        return 0

    for child_pid, expected_ct in snapshot:
        if child_pid <= 0:
            continue
        try:
            proc = psutil.Process(child_pid)
            if not proc.is_running():
                continue
            if abs(float(proc.create_time()) - expected_ct) > 1.0:
                continue
            proc.kill()
            killed += 1
        except psutil.NoSuchProcess:
            continue
        except Exception as e:
            if emit_log:
                emit_log(f"清理遗留子进程 (PID={child_pid}) 时遇到异常: {e}")
    return killed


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
