# -*- coding: utf-8 -*-
"""
游戏与模拟器多信号进程锚定及探测辅助 (Process Anchors & Probing)
提供：
1. 路径/安装目录锚定（摆脱硬编码进程名过时问题）
2. 进程树/辅助噪声过滤
3. 游戏条目配置弹窗的一键进程探测候选采集
"""

import os
from typing import Any, Dict, List, Optional, Tuple

from gab.core.win_utils import GENERIC_SHELL_EXES

try:
    import psutil
except ImportError:
    psutil = None

GENERIC_INTERPRETER_EXES = {"python.exe", "pythonw.exe", "py.exe", "node.exe", "uv.exe"}

# 目录/进程树泛化识别时须排除的通用辅助或常驻服务进程
IGNORED_HELPER_EXES = {
    "adb.exe",
    "conhost.exe",
    "ldplayerservice.exe",
    "qtwebengineprocess.exe",
    "msedgewebview2.exe",
    "zfgamebrowser.exe",
    "crashreport.exe",
    "crashreporter.exe",
    "unitycrashhandler32.exe",
    "unitycrashhandler64.exe",
    "dxsetup.exe",
    "unins000.exe",
}

_UNSAFE_ANCHOR_BASENAMES = {
    "",
    "windows",
    "system32",
    "program files",
    "program files (x86)",
    "programdata",
    "users",
    "desktop",
    "downloads",
}


def _attr(obj: Any, key: str, default: Any = "") -> Any:
    if obj is None:
        return default
    if hasattr(obj, key):
        val = getattr(obj, key, default)
        return default if val is None else val
    if isinstance(obj, dict):
        val = obj.get(key, default)
        return default if val is None else val
    return default


def norm_posix_path(path_str: str) -> str:
    raw = (path_str or "").strip().strip('"').strip("'")
    if not raw:
        return ""
    return os.path.normcase(os.path.abspath(raw)).replace("\\", "/").rstrip("/")


def is_ignored_helper_exe(pname: str) -> bool:
    low = (pname or "").strip().lower()
    if not low or low in GENERIC_SHELL_EXES or low in GENERIC_INTERPRETER_EXES or low in IGNORED_HELPER_EXES:
        return True
    if low.startswith("unins") or "setup" in low or "crashhandler" in low or "crashreport" in low:
        return True
    return False


def is_safe_anchor_dir(dir_posix: str) -> bool:
    """防止将盘符根目录或 C:/Program Files 等公共父目录误作为游戏专属锚点"""
    if not dir_posix:
        return False
    clean = dir_posix.rstrip("/")
    parts = [p for p in clean.split("/") if p]
    if len(parts) < 2:
        return False
    if parts[-1].lower() in _UNSAFE_ANCHOR_BASENAMES:
        return False
    return True


def extract_game_and_emu_anchors(
    configured_games: Optional[list] = None,
    configured_tools: Optional[list] = None,
) -> Dict[str, Any]:
    """从已配置的游戏与工具条目中提取目录与精确可执行路径锚点"""
    emu_dirs: List[str] = []
    emu_dir_prefixes: List[str] = []
    emu_seen = set()

    def _add_emu_dir(raw_dir: str) -> None:
        d = (raw_dir or "").strip()
        if not d:
            return
        p = norm_posix_path(d)
        if not p or p in emu_seen:
            return
        emu_seen.add(p)
        emu_dirs.append(d)
        if is_safe_anchor_dir(p):
            emu_dir_prefixes.append(p)

    game_exec_map: Dict[str, str] = {}
    dir_owners: Dict[str, List[str]] = {}

    for g in configured_games or []:
        g_name = str(_attr(g, "name", "游戏") or "游戏")
        plat = str(_attr(g, "platform", "emulator") or "emulator").lower()
        _add_emu_dir(str(_attr(g, "emulator_dir", "") or ""))

        if plat == "pc":
            g_exec = str(_attr(g, "game_exec_path", "") or "").strip()
            if g_exec and g_exec.lower().endswith(".exe"):
                ep = norm_posix_path(g_exec)
                if ep:
                    game_exec_map[ep] = g_name
                    parent = os.path.dirname(ep).rstrip("/")
                    if is_safe_anchor_dir(parent):
                        dir_owners.setdefault(parent, [])
                        if g_name not in dir_owners[parent]:
                            dir_owners[parent].append(g_name)

    for t in configured_tools or []:
        _add_emu_dir(str(_attr(t, "emulator_dir", "") or ""))

    try:
        from gab.core.config import config_manager
        _add_emu_dir(getattr(config_manager.config.settings, "default_emulator_dir", "") or "")
    except Exception:
        pass

    # 若多个不同游戏共享同一个目录，不启用目录级泛化归属以免串台
    game_dir_map = {d: owners[0] for d, owners in dir_owners.items() if len(owners) == 1}
    return {
        "emu_dirs": emu_dirs,
        "emu_dir_prefixes": emu_dir_prefixes,
        "game_exec_map": game_exec_map,
        "game_dir_map": game_dir_map,
    }


def match_game_or_emu_by_path(
    exe_posix: str,
    pname: str,
    anchors: Dict[str, Any],
) -> Optional[Tuple[str, str]]:
    """根据精确可执行路径或安装目录归属判断是否为已知游戏或模拟器进程"""
    if not exe_posix:
        return None
    game_exec_map: Dict[str, str] = anchors.get("game_exec_map") or {}
    if exe_posix in game_exec_map:
        return "game", f"{game_exec_map[exe_posix]} 游戏客户端"

    if is_ignored_helper_exe(pname):
        return None

    for g_dir, g_name in (anchors.get("game_dir_map") or {}).items():
        if exe_posix.startswith(g_dir + "/"):
            return "game", f"{g_name} 游戏客户端"

    for e_dir in anchors.get("emu_dir_prefixes") or []:
        if exe_posix.startswith(e_dir + "/"):
            return "emulator", "模拟器进程 (目录匹配)"

    return None


def probe_game_process_candidates(
    platform: str = "emulator",
    exec_path: str = "",
    emu_dir: str = "",
    configured_tools: Optional[list] = None,
) -> Dict[str, Any]:
    """为游戏条目配置弹窗探测候选宿主机进程（结合驱动实名、目录锚定与运行态扫描）"""
    plat = (platform or "emulator").strip().lower()
    candidates: List[Dict[str, Any]] = []
    seen_names = set()
    recommended: List[str] = []

    def _add_candidate(
        name: str,
        label: str,
        source: str,
        running: bool = False,
        pid: int = 0,
        memory_mb: float = 0.0,
        is_recommended: bool = False,
    ) -> None:
        clean = os.path.basename((name or "").strip())
        low = clean.lower()
        if not low or not low.endswith(".exe") or is_ignored_helper_exe(low):
            return
        if low not in seen_names:
            seen_names.add(low)
            candidates.append({
                "name": clean,
                "label": label,
                "source": source,
                "running": running,
                "pid": pid,
                "memory_mb": round(memory_mb, 1),
            })
        if is_recommended and clean not in recommended:
            recommended.append(clean)

    tool_exes = set()
    for t in configured_tools or []:
        for attr in ("cli_exec_path", "gui_exec_path"):
            p = str(_attr(t, attr, "") or "")
            if p:
                tool_exes.add(os.path.basename(p).lower())

    running_procs: List[Dict[str, Any]] = []
    curr_pid = os.getpid()
    if psutil is not None:
        try:
            for proc in psutil.process_iter(["pid", "name", "exe", "memory_info"]):
                try:
                    pinfo = proc.info
                    pid = int(pinfo.get("pid") or 0)
                    raw_name = pinfo.get("name") or ""
                    low = raw_name.lower()
                    if pid <= 0 or pid == curr_pid or not low.endswith(".exe"):
                        continue
                    exe_posix = norm_posix_path(pinfo.get("exe") or "")
                    mem_mb = (pinfo["memory_info"].rss / (1024 * 1024)) if pinfo.get("memory_info") else 0.0
                    running_procs.append({
                        "pid": pid,
                        "name": raw_name,
                        "low": low,
                        "exe_posix": exe_posix,
                        "mem_mb": mem_mb,
                    })
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    continue
        except Exception:
            pass

    if plat == "emulator":
        from gab.services.emulator_driver import emulator_driver_manager

        emu_clean = (emu_dir or "").strip()
        driver = emulator_driver_manager.get_driver(emu_clean) if emu_clean else None
        driver_pids = driver.get_running_pids() if driver else {}
        emu_prefix = norm_posix_path(emu_clean) if emu_clean else ""

        for rp in running_procs:
            if rp["pid"] in driver_pids:
                _add_candidate(
                    rp["name"], driver_pids[rp["pid"]], "driver_live",
                    running=True, pid=rp["pid"], memory_mb=rp["mem_mb"], is_recommended=True,
                )
            elif driver and rp["low"] in driver.process_roles:
                _add_candidate(
                    rp["name"], driver.process_roles[rp["low"]], "driver_role",
                    running=True, pid=rp["pid"], memory_mb=rp["mem_mb"], is_recommended=True,
                )
            elif emu_prefix and is_safe_anchor_dir(emu_prefix) and rp["exe_posix"].startswith(emu_prefix + "/"):
                _add_candidate(
                    rp["name"], "模拟器目录运行中进程", "emu_dir",
                    running=True, pid=rp["pid"], memory_mb=rp["mem_mb"], is_recommended=True,
                )

        if driver:
            for exe_low, desc in driver.process_roles.items():
                if exe_low not in ("ldconsole.exe", "dnmultiplayer.exe", "memuconsole.exe"):
                    _add_candidate(exe_low, f"{desc} (驱动声明)", "driver_spec", running=False)

        return {
            "success": True,
            "platform": "emulator",
            "driver": driver.driver_name if driver else "",
            "recommended": recommended,
            "candidates": candidates,
        }

    # PC 客户端探测：目标 exe -> 同目录运行中进程 -> 高内存桌面进程
    exec_clean = (exec_path or "").strip().strip('"').strip("'")
    exec_posix = norm_posix_path(exec_clean)
    exec_dir = os.path.dirname(exec_posix).rstrip("/") if exec_posix else ""
    target_bname = os.path.basename(exec_clean).lower() if exec_clean.lower().endswith(".exe") else ""

    if exec_clean.lower().endswith(".exe"):
        matched_live = next((rp for rp in running_procs if rp["exe_posix"] == exec_posix or rp["low"] == target_bname), None)
        _add_candidate(
            os.path.basename(exec_clean),
            "配置入口程序 (运行中)" if matched_live else "配置入口程序",
            "exec_path",
            running=bool(matched_live),
            pid=matched_live["pid"] if matched_live else 0,
            memory_mb=matched_live["mem_mb"] if matched_live else 0.0,
            is_recommended=True,
        )

    if exec_dir and is_safe_anchor_dir(exec_dir):
        for rp in sorted(running_procs, key=lambda x: x["mem_mb"], reverse=True):
            if rp["exe_posix"].startswith(exec_dir + "/") and rp["low"] not in tool_exes:
                _add_candidate(
                    rp["name"], "同目录运行中进程", "game_dir",
                    running=True, pid=rp["pid"], memory_mb=rp["mem_mb"], is_recommended=True,
                )

    # 补充高内存非系统桌面进程（处理启动器与游戏本体跨目录的场景）
    sys_win = norm_posix_path(os.environ.get("SystemRoot", r"C:\Windows"))
    desktop_procs = [
        rp for rp in running_procs
        if rp["mem_mb"] >= 80.0
        and rp["low"] not in tool_exes
        and not is_ignored_helper_exe(rp["low"])
        and (not sys_win or not rp["exe_posix"].startswith(sys_win + "/"))
    ]
    for rp in sorted(desktop_procs, key=lambda x: x["mem_mb"], reverse=True)[:12]:
        _add_candidate(rp["name"], "当前运行中桌面进程", "running_desktop", running=True, pid=rp["pid"], memory_mb=rp["mem_mb"])

    return {
        "success": True,
        "platform": "pc",
        "driver": "",
        "recommended": recommended,
        "candidates": candidates,
    }

