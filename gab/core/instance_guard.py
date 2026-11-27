# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 单实例互斥与残留后端清理
"""

import ctypes
import json
import os
import socket
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

_GLOBAL_MUTEX_HANDLE = None


def normalize_dir_path(path_str: str) -> str:
    raw = (path_str or "").strip()
    return os.path.normcase(os.path.normpath(os.path.abspath(raw))) if raw else ""


def _http_request(url: str, method: str = "GET", data: Optional[bytes] = None, timeout: float = 1.5) -> Tuple[int, Dict]:
    """直连本机 HTTP（绕过系统代理），返回 (status_code, json_dict)"""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    headers = {"User-Agent": "GAB-InstanceGuard/1.0"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with opener.open(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            try:
                parsed = json.loads(body) if body else {}
            except Exception:
                parsed = {}
            return int(resp.status), parsed if isinstance(parsed, dict) else {}
    except urllib.error.HTTPError as e:
        return e.code, {}
    except Exception:
        return 0, {}


def is_port_truly_available(host: str, port: int) -> bool:
    """同时检测 loopback 连通性与 host/0.0.0.0 绑定，防止 Windows 0.0.0.0/127.0.0.1 遮蔽冲突"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.settimeout(0.15)
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            return False
    check_hosts = [host] if host in ("0.0.0.0", "::", "") else [host, "0.0.0.0"]
    for bind_host in check_hosts:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind((bind_host, port))
            except OSError:
                return False
    return True


def find_available_port(host: str, start_port: int, max_tries: int = 10) -> int:
    for p in range(start_port, start_port + max_tries):
        if is_port_truly_available(host, p):
            return p
    return start_port


def is_gab_backend_process(proc) -> bool:
    """精确匹配 run_gab.py 与 GameAutomationBox_Server.exe，避免误伤其他 Python 工具"""
    try:
        name = (proc.name() or "").lower()
    except Exception:
        return False
    if name == "gameautomationbox_server.exe":
        return True
    if name.startswith("python") or name in ("py.exe", "pyw.exe"):
        try:
            cmdline = proc.cmdline() or []
        except Exception:
            return False
        return any(os.path.basename(str(a).strip().strip("\"'")).lower() == "run_gab.py" for a in cmdline[1:])
    return False


def find_other_gab_backend_processes() -> List:
    try:
        import psutil
    except ImportError:
        return []
    excluded = {os.getpid()}
    try:
        excluded.update(p.pid for p in psutil.Process(os.getpid()).parents())
    except Exception:
        pass
    return [
        p for p in psutil.process_iter(["pid", "name"])
        if p.pid not in excluded and is_gab_backend_process(p)
    ]


def _terminate_process(proc) -> str:
    """终止单个进程，返回 'ok' | 'denied'"""
    import psutil
    try:
        if not proc.is_running():
            return "ok"
        print(f"[GAB] 正在终止残留 GAB 后端进程 (PID={proc.pid})...")
        proc.terminate()
        try:
            proc.wait(timeout=2.0)
        except psutil.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=1.0)
        return "ok"
    except psutil.NoSuchProcess:
        return "ok"
    except psutil.AccessDenied:
        return "denied"
    except Exception:
        return "ok"


def release_existing_port(port: int) -> None:
    """清理占用目标端口的残留 GAB 进程；非 GAB 进程保留交由端口自愈切换"""
    try:
        import psutil
        curr_pid = os.getpid()
        killed = False
        for conn in psutil.net_connections(kind="tcp"):
            if conn.laddr and conn.laddr.port == port and conn.status == psutil.CONN_LISTEN and conn.pid and conn.pid != curr_pid:
                try:
                    p = psutil.Process(conn.pid)
                    if is_gab_backend_process(p) and _terminate_process(p) == "ok":
                        killed = True
                except Exception:
                    pass
        if killed:
            for _ in range(15):
                if is_port_truly_available("127.0.0.1", port):
                    break
                time.sleep(0.1)
    except Exception:
        pass


def try_acquire_instance_mutex(mutex_name: str = "Global\\GameAutomationBox_SingleInstance_Mutex") -> bool:
    """获取 Windows 全局单实例互斥锁；已存在或被高权限占用 (ERROR_ACCESS_DENIED) 返回 False"""
    global _GLOBAL_MUTEX_HANDLE
    if os.name != "nt":
        return True
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateMutexW.restype = ctypes.c_void_p
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        ctypes.set_last_error(0)
        handle = kernel32.CreateMutexW(None, False, mutex_name)
        err = ctypes.get_last_error()
        if not handle:
            return False
        if err == 183:  # ERROR_ALREADY_EXISTS
            kernel32.CloseHandle(handle)
            return False
        _GLOBAL_MUTEX_HANDLE = handle
        return True
    except Exception:
        return False


def release_instance_mutex() -> None:
    global _GLOBAL_MUTEX_HANDLE
    if _GLOBAL_MUTEX_HANDLE:
        try:
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
            kernel32.CloseHandle(_GLOBAL_MUTEX_HANDLE)
        except Exception:
            pass
        _GLOBAL_MUTEX_HANDLE = None


def probe_gab_instance(host: str, port: int, timeout: float = 1.5) -> Dict:
    status, data = _http_request(f"http://{host}:{port}/api/system/instance-info", timeout=timeout)
    if status == 200:
        return {"reachable": True, "has_instance_info": True, "port": port, **data}
    if status == 404:
        st2, _ = _http_request(f"http://{host}:{port}/api/state", timeout=timeout)
        if st2 == 200:
            return {"reachable": True, "has_instance_info": False, "port": port}
    return {"reachable": False, "port": port}


def trigger_schedule_on_instance(sched_id: str, host: str, port: int) -> bool:
    status, _ = _http_request(
        f"http://{host}:{port}/api/schedules/{sched_id}/trigger?scheduled=true",
        method="POST",
        data=b"{}",
        timeout=5.0,
    )
    if status == 200:
        print(f"[GAB 单实例管理] 已将定时计划 【ID: {sched_id}】 委托给运行中的主服务。")
        return True
    return False


def focus_existing_gab_window(base_dir: Path) -> bool:
    if os.name != "nt":
        return False
    try:
        from gab.services.window_manager import window_manager

        return window_manager.focus_existing_gab_window(base_dir=base_dir)
    except Exception:
        return False


def _probe_processes(host: str, procs: List, default_port: int, timeout: float = 1.2) -> Dict:
    ports = [default_port]
    try:
        import psutil
        pids = {p.pid for p in procs}
        for c in psutil.net_connections(kind="tcp"):
            if c.status == psutil.CONN_LISTEN and c.pid in pids and c.laddr and c.laddr.port not in ports:
                ports.append(c.laddr.port)
    except Exception:
        pass
    for p in ports:
        info = probe_gab_instance(host, p, timeout=timeout)
        if info.get("reachable"):
            return info
    return {"reachable": False, "port": default_port}


def _reclaim_processes(procs: List, host: str, port: int = 0) -> List[int]:
    if port:
        status, _ = _http_request(f"http://{host}:{port}/api/system/exit", method="POST", data=b"{}", timeout=1.5)
        if status == 200:
            deadline = time.time() + 1.5
            while time.time() < deadline and any(p.is_running() for p in procs):
                time.sleep(0.1)
    return [p.pid for p in procs if _terminate_process(p) == "denied"]


def _safe_proc_create_time(proc) -> Optional[float]:
    try:
        return float(proc.create_time()) if hasattr(proc, "create_time") else None
    except Exception:
        return None


def resolve_existing_instance_conflict(
    base_dir: Path,
    sched_id: str,
    probe_host: str,
    port: int,
    open_window_fn: Callable[[str], None],
    no_browser: bool = False,
) -> str:
    """处理互斥锁冲突：同目录服务直接唤起窗口/转发计划；跨目录/失效/卡死残留进程自动清理接管。"""
    procs = find_other_gab_backend_processes()
    now_ts = time.time()
    is_booting = any((ct is not None and (now_ts - ct) < 15.0) for ct in (_safe_proc_create_time(p) for p in procs))

    info = _probe_processes(probe_host, procs, port)
    if not info.get("reachable") and is_booting:
        print("[GAB 单实例管理] 检测到并发启动的 GAB 实例正在初始化，等待就绪 (最多 10s)...")
        deadline = time.time() + 10.0
        while time.time() < deadline and procs and not info.get("reachable"):
            time.sleep(0.3)
            procs = find_other_gab_backend_processes()
            info = _probe_processes(probe_host, procs, port, timeout=1.0)

    if info.get("reachable"):
        active_port = int(info.get("port") or port)
        same_dir = (
            bool(info.get("has_instance_info"))
            and normalize_dir_path(info.get("base_dir", "")) == normalize_dir_path(str(base_dir))
            and bool(info.get("web_exists", True))
        )
        if same_dir:
            if sched_id:
                return "exit_handled" if trigger_schedule_on_instance(sched_id, probe_host, active_port) else "exit_abort"
            print("[GAB 单实例管理] 检测到同目录 GAB 主服务已在运行。")
            if not no_browser and not focus_existing_gab_window(base_dir):
                open_window_fn(f"http://{probe_host}:{active_port}")
            return "exit_handled"

        is_busy_foreign = (
            bool(info.get("has_instance_info"))
            and bool(info.get("web_exists", True))
            and (int(info.get("running_tools_count") or 0) > 0 or bool(info.get("queue_running")))
        )
        if is_busy_foreign:
            print(f"[GAB 单实例管理] 另一目录实例 ({info.get('base_dir')}) 正在执行任务，已取消接管。")
            return "exit_abort"

        print(f"[GAB 单实例管理] 检测到残留 GAB 后端 ({info.get('base_dir') or '旧版'})，正在清理接管...")
        denied = _reclaim_processes(find_other_gab_backend_processes(), probe_host, active_port)
    else:
        procs = find_other_gab_backend_processes()
        if procs:
            print(f"[GAB 单实例管理] 检测到无响应的残留后端进程 (PID={[p.pid for p in procs]})，正在清理...")
        denied = _reclaim_processes(procs, probe_host, 0)

    if denied:
        print(f"[GAB 单实例管理] 无法终止高权限残留进程 (PID={denied})，请以管理员身份运行或手动结束。")
        return "exit_abort"

    for _ in range(20):
        if try_acquire_instance_mutex():
            return "proceed_start"
        time.sleep(0.1)
    print("[GAB 单实例管理] 未能在规定时间内获取单实例互斥锁，已取消重复启动。")
    return "exit_abort"
