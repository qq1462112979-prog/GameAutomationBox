# -*- coding: utf-8 -*-
"""
游戏与自动化进程监控服务 (Game & Automation Process Monitor)
跨进程探测：模拟器 (雷电/MuMu/夜神等)、游戏客户端 (ZenlessZoneZero, FGO等)、自动化辅助工具
提供进程状态查询、内存与运行时长统计，以及安全与强制终止功能
"""

import os
import re
import time
import threading
import subprocess
from typing import List, Dict, Any, Optional, Tuple

from gab.core.win_utils import (
    GENERIC_SHELL_EXES,
    NO_WINDOW_FLAGS,
    decode_console_bytes,
    taskkill_by_image,
    taskkill_by_pid,
)
from gab.services.emulator_driver import emulator_driver_manager
from gab.services.process_anchors import (
    GENERIC_INTERPRETER_EXES,
    extract_game_and_emu_anchors,
    is_ignored_helper_exe,
    match_game_or_emu_by_path,
)

try:
    import psutil
except ImportError:
    psutil = None

# 由模拟器驱动单一事实源聚合，确保启停控制与进程监控永不脱节
KNOWN_EMULATOR_EXES: Dict[str, str] = emulator_driver_manager.get_known_emulator_exes()

KNOWN_GAME_EXES: Dict[str, str] = {}
KNOWN_TOOL_EXES: Dict[str, str] = {}


class ProcessMonitorService:
    """监控当前系统中与二游及自动化相关的进程"""

    _ADB_CACHE_TTL_SEC = 8.0
    _adb_cache_lock = threading.Lock()
    # key: (adb_addr, pkg) -> (timestamp, pid_or_none)
    _adb_cache: Dict[Tuple[str, str], Tuple[float, Optional[int]]] = {}

    @classmethod
    def invalidate_adb_cache(cls, android_package: str = "") -> None:
        """使指定包名或全部 ADB 进程缓存失效（在游戏启停后立即同步）"""
        pkg = (android_package or "").strip()
        with cls._adb_cache_lock:
            if not pkg:
                cls._adb_cache.clear()
            else:
                for key in [k for k in cls._adb_cache if k[1] == pkg]:
                    cls._adb_cache.pop(key, None)

    @staticmethod
    def extract_script_signatures(configured_tools: Optional[list] = None) -> List[Dict[str, Any]]:
        """100% 委托适配器单一事实源提取面向解释器/脚本进程的高精度特征签名"""
        signatures = []
        if not configured_tools:
            return signatures

        from gab.adapters.registry import adapter_registry
        for t in configured_tools:
            aid = getattr(t, "adapter_id", "generic") if hasattr(t, "adapter_id") else (t.get("adapter_id", "generic") if isinstance(t, dict) else "generic")
            adapter = adapter_registry.get_adapter(aid)
            sig = adapter.extract_process_signature(t)
            if sig.get("root_norm") or sig.get("hints"):
                signatures.append(sig)

        return signatures

    @staticmethod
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

    @staticmethod
    def get_target_process_names(configured_tools: Optional[list] = None, configured_games: Optional[list] = None) -> Dict[str, str]:
        """汇总需要按进程名监控的模拟器、游戏客户端及工具附属关联进程"""
        targets = {**KNOWN_EMULATOR_EXES, **KNOWN_GAME_EXES, **KNOWN_TOOL_EXES}
        primary_exes = set()
        _get = ProcessMonitorService._attr

        valid_game_ids = set()
        if configured_games:
            for g in configured_games:
                gid = _get(g, "id", "")
                if gid:
                    valid_game_ids.add(gid)
                g_name = _get(g, "name", "游戏")
                for name in (_get(g, "game_process_names", []) or []):
                    low = (name or "").strip().lower()
                    if (
                        low
                        and low not in GENERIC_SHELL_EXES
                        and low not in GENERIC_INTERPRETER_EXES
                        and low not in targets
                    ):
                        targets[low] = f"{g_name} 游戏客户端"

        if configured_tools:
            from gab.adapters.registry import adapter_registry

            for t in configured_tools:
                for attr in ("cli_exec_path", "gui_exec_path"):
                    pth = _get(t, attr, "")
                    if pth:
                        b = os.path.basename(pth).lower()
                        if b and b.endswith(".exe") and b not in GENERIC_SHELL_EXES and b not in GENERIC_INTERPRETER_EXES:
                            primary_exes.add(b)

            for t in configured_tools:
                t_name = _get(t, "name", "脚本")
                game_id = _get(t, "game_id", "")
                # 兼容极早期未绑定 GameEntry 的孤立工具；已绑定游戏条目时以 GameEntry 为单一事实源
                if not game_id or game_id not in valid_game_ids:
                    wd = _get(t, "watchdog", None)
                    game_label = _get(t, "game_name", "") or t_name
                    for name in (_get(wd, "game_process_names", []) or []):
                        low = (name or "").strip().lower()
                        if (
                            low
                            and low not in GENERIC_SHELL_EXES
                            and low not in GENERIC_INTERPRETER_EXES
                            and low not in primary_exes
                            and low not in targets
                        ):
                            targets[low] = f"{game_label} 游戏客户端"

                ad = adapter_registry.get_adapter(_get(t, "adapter_id", "generic"))
                for pname in (ad.spec.runtime.associated_processes or []):
                    low = (pname or "").strip().lower()
                    if (
                        low
                        and low not in GENERIC_SHELL_EXES
                        and low not in GENERIC_INTERPRETER_EXES
                        and low not in primary_exes
                        and low not in targets
                    ):
                        targets[low] = f"{t_name} 关联进程"

        return targets

    @staticmethod
    def _collect_listening_ports_by_pid() -> Dict[int, List[int]]:
        """采集宿主机当前处于 LISTEN 状态的本地端口 -> PID 映射"""
        ports_by_pid: Dict[int, List[int]] = {}
        if psutil is None:
            return ports_by_pid
        try:
            for conn in psutil.net_connections(kind="inet"):
                if getattr(conn, "status", "") != psutil.CONN_LISTEN or not conn.laddr:
                    continue
                pid = getattr(conn, "pid", 0) or 0
                port = getattr(conn.laddr, "port", 0) or 0
                if pid > 0 and port > 0:
                    bucket = ports_by_pid.setdefault(pid, [])
                    if port not in bucket:
                        bucket.append(port)
        except Exception:
            pass
        return ports_by_pid

    @staticmethod
    def _score_signature_for_process(
        sig: Dict[str, Any],
        pname: str,
        exe_posix: str,
        cmdline_posix: str,
        cmdline_list: List[str],
        listening_ports: List[int],
    ) -> Tuple[int, str, List[int]]:
        """计算单个进程对工具签名的匹配权重得分，避免同目录多工具抢占"""
        web_ports = list(sig.get("web_ports") or [])
        configured_port = sig.get("configured_web_port")
        matched_ports = [p for p in listening_ports if p in web_ports]
        entry_label = ""

        if pname in GENERIC_INTERPRETER_EXES:
            score = 0
            root_matched = False
            args_posix = [a.strip("\"'").replace("\\", "/").lower() for a in cmdline_list[1:]]
            root_posix = (sig.get("root_posix") or "").rstrip("/")

            if root_posix:
                root_prefix = root_posix + "/"
                if any(a == root_posix or a.startswith(root_prefix) for a in args_posix) or (root_prefix in cmdline_posix):
                    root_matched = True
                    score += 10

            for ep in sig.get("entry_paths_norm") or []:
                if ep and (any(a == ep for a in args_posix) or ep in cmdline_posix):
                    score += 300
                    entry_label = os.path.basename(ep)
                    break

            for rel in sig.get("entry_rel_posix") or []:
                if not rel:
                    continue
                # 裸文件名（如 main.py）严禁脱离 root_dir 独立得分，避免误杀宿主机其他 Python 进程
                if root_matched and any(a == rel or a.endswith("/" + rel) for a in args_posix):
                    score += 250
                    if not entry_label:
                        entry_label = os.path.basename(rel)
                    break
                if "/" in rel and any(a == rel or a.endswith("/" + rel) for a in args_posix):
                    score += 250
                    if not entry_label:
                        entry_label = os.path.basename(rel)
                    break

            for hint in sig.get("hints") or []:
                h_low = (hint or "").lower().replace("\\", "/")
                if h_low and h_low in cmdline_posix:
                    score += 60

            if configured_port and configured_port in listening_ports:
                score += 180
            elif matched_ports:
                score += 120
            elif configured_port and re.search(rf"(?:--port|-p)(?:=|\s+){configured_port}(?:\b|$)", cmdline_posix):
                score += 140
            else:
                for wp in web_ports:
                    if re.search(rf"(?:--port(?:=|\s+)|:){wp}(?:\b|$)", cmdline_posix):
                        score += 80
                        break

            if score < 60 and not root_matched:
                return 0, "", []

            if not entry_label:
                for arg in cmdline_list[1:]:
                    low_arg = arg.lower()
                    if low_arg.endswith((".py", ".js", ".mjs", ".bat", ".cmd")):
                        entry_label = os.path.basename(arg)
                        break

            return score, entry_label, matched_ports

        if pname in (sig.get("primary_exe_names") or []):
            score = 100
            entry_label = os.path.basename(exe_posix) if exe_posix else pname
            root_posix = (sig.get("root_posix") or "").rstrip("/")
            if exe_posix:
                if exe_posix in (sig.get("entry_paths_norm") or []) or (
                    root_posix and (exe_posix == root_posix or exe_posix.startswith(root_posix + "/"))
                ):
                    score += 200
                elif root_posix:
                    # 明确路径在不同目录的同名 exe 不互认
                    return 0, "", []
            if configured_port and configured_port in listening_ports:
                score += 100
            elif matched_ports:
                score += 50
            return score, entry_label, matched_ports

        return 0, "", []

    @staticmethod
    def _match_best_signature(
        script_signatures: List[Dict[str, Any]],
        pname: str,
        exe_posix: str,
        cmdline_posix: str,
        cmdline_raw: List[str],
        listening_ports: List[int],
    ) -> Tuple[int, Optional[Dict[str, Any]], str, List[int]]:
        """在全部已配置工具签名中为指定进程选出最高得分匹配"""
        best_score = 0
        best_sig: Optional[Dict[str, Any]] = None
        best_entry = ""
        best_ports: List[int] = []
        for sig in script_signatures:
            sc, ent, mports = ProcessMonitorService._score_signature_for_process(
                sig, pname, exe_posix, cmdline_posix, cmdline_raw, listening_ports
            )
            if sc > best_score:
                best_score = sc
                best_sig = sig
                best_entry = ent
                best_ports = mports
        return best_score, best_sig, best_entry, best_ports

    @staticmethod
    def expand_process_tree_pids(pids: List[int]) -> List[int]:
        """展开给定 PID 列表的整棵子进程树（去重保序）"""
        expanded: List[int] = []
        seen = set()
        for raw_pid in pids or []:
            pid = raw_pid
            if pid <= 0 or pid in seen:
                continue
            seen.add(pid)
            expanded.append(pid)
            if psutil is None:
                continue
            try:
                proc = psutil.Process(pid)
                for ch in proc.children(recursive=True):
                    cpid = ch.pid
                    if cpid > 0 and cpid not in seen:
                        seen.add(cpid)
                        expanded.append(cpid)
            except Exception:
                continue
        return expanded

    @staticmethod
    def find_tool_process_pids(
        configured_tools: list,
        target_tool_id: str,
        running_tools_summary: Optional[Dict[str, Any]] = None,
    ) -> List[int]:
        """基于统一适配器签名评分查找属于目标 tool_id 的活跃进程 PID（按优先级排序）"""
        if not target_tool_id:
            return []

        ordered: List[int] = []
        seen = set()

        def _append_pid(pid_val: Any) -> None:
            try:
                p = int(pid_val)
            except (TypeError, ValueError):
                return
            if p > 0 and p not in seen:
                seen.add(p)
                ordered.append(p)

        if running_tools_summary and target_tool_id in running_tools_summary:
            _append_pid((running_tools_summary[target_tool_id] or {}).get("pid"))

        if psutil is None or not configured_tools:
            return ordered

        script_signatures = ProcessMonitorService.extract_script_signatures(configured_tools=configured_tools)
        if not script_signatures:
            return ordered

        primary_exe_set = {
            exe for s in script_signatures for exe in (s.get("primary_exe_names") or [])
        }
        ports_by_pid = ProcessMonitorService._collect_listening_ports_by_pid()
        curr_gab_pid = os.getpid()
        scored_matches: List[Tuple[int, int]] = []

        try:
            for proc in psutil.process_iter(["pid", "name", "exe", "cmdline"]):
                try:
                    pinfo = proc.info
                    pid = int(pinfo.get("pid") or 0)
                    if pid <= 0 or pid == curr_gab_pid:
                        continue
                    pname = (pinfo.get("name") or "").lower()
                    if pname not in GENERIC_INTERPRETER_EXES and pname not in primary_exe_set:
                        continue
                    exe_posix = os.path.normcase(os.path.abspath(pinfo["exe"])).replace("\\", "/") if pinfo.get("exe") else ""
                    cmdline_raw = [str(arg) for arg in (pinfo.get("cmdline") or [])]
                    cmdline_posix = " ".join(arg.lower() for arg in cmdline_raw).replace("\\", "/")
                    listening_ports = ports_by_pid.get(pid, [])
                    best_score, best_sig, _, _ = ProcessMonitorService._match_best_signature(
                        script_signatures, pname, exe_posix, cmdline_posix, cmdline_raw, listening_ports
                    )
                    if best_sig and best_score > 0 and best_sig.get("tool_id") == target_tool_id:
                        scored_matches.append((best_score, pid))
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    continue
        except Exception:
            pass

        scored_matches.sort(key=lambda item: item[0], reverse=True)
        for _, pid in scored_matches:
            _append_pid(pid)
        return ordered

    @staticmethod
    def _ensure_presence_bucket(presence: Dict[str, Dict[str, Any]], tool_id: str) -> Dict[str, Any]:
        return presence.setdefault(tool_id, {
            "task_running": False,
            "web_running": False,
            "gui_running": False,
            "web_ports": [],
            "pids": [],
        })

    @staticmethod
    def _record_process_item(
        results: Dict[str, Any],
        item: Dict[str, Any],
        pname: str,
        matched_desc: str,
        mem_mb: float,
        is_script_tool: bool = False,
        category: Optional[str] = None,
    ) -> None:
        results["summary"]["total_running"] += 1
        results["summary"]["total_memory_mb"] = round(results["summary"]["total_memory_mb"] + mem_mb, 1)
        if category == "tool" or is_script_tool or pname in KNOWN_TOOL_EXES or "脚本" in matched_desc:
            results["tools"].append(item)
        elif category == "emulator" or pname in KNOWN_EMULATOR_EXES:
            results["emulators"].append(item)
        elif category == "game" or pname in KNOWN_GAME_EXES or "游戏客户端" in matched_desc:
            results["games"].append(item)
        else:
            results["others"].append(item)

    @staticmethod
    def _emit_matched_snapshot(
        results: Dict[str, Any],
        snap: Dict[str, Any],
        matched_desc: str,
        matched_tool_meta: Optional[Dict[str, Any]] = None,
        is_script_tool: bool = False,
        category: Optional[str] = None,
    ) -> None:
        mem_mb = snap["mem_mb"]
        uptime_sec = snap["uptime_sec"]
        uptime_str = f"{uptime_sec // 60}m {uptime_sec % 60}s" if uptime_sec >= 60 else f"{uptime_sec}s"
        item = {
            "pid": snap["pid"],
            "name": snap["raw_name"],
            "display_name": matched_desc,
            "memory_mb": mem_mb,
            "uptime_sec": uptime_sec,
            "uptime_str": uptime_str,
            "status": "running",
            **(matched_tool_meta or {}),
        }
        ProcessMonitorService._record_process_item(
            results,
            item,
            snap["pname"],
            matched_desc,
            mem_mb,
            is_script_tool=is_script_tool,
            category=category,
        )

    @staticmethod
    def scan_active_processes(
        target_names: Optional[Dict[str, str]] = None,
        configured_tools: Optional[list] = None,
        configured_games: Optional[list] = None,
        running_tools_summary: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        全面扫描系统中运行中的目标进程（包含宿主机进程与模拟器内部 ADB Android 游戏进程）
        返回结构化分类：emulators, games, tools, others 及按工具聚合的 tool_presence
        """
        if target_names is None:
            target_names = ProcessMonitorService.get_target_process_names(
                configured_tools=configured_tools,
                configured_games=configured_games,
            )

        if running_tools_summary is None:
            try:
                from gab.services.runner import runner_service
                running_tools_summary = runner_service.get_running_tools_summary()
            except Exception:
                running_tools_summary = {}

        script_signatures = ProcessMonitorService.extract_script_signatures(configured_tools=configured_tools)
        sig_by_tool_id = {s["tool_id"]: s for s in script_signatures if s.get("tool_id")}
        primary_exe_set = {
            exe for s in script_signatures for exe in (s.get("primary_exe_names") or [])
        }
        target_lower_keys = {k.lower(): (k, desc) for k, desc in target_names.items()}
        anchors = extract_game_and_emu_anchors(configured_games=configured_games, configured_tools=configured_tools)
        driver_emu_pids = emulator_driver_manager.collect_running_emulator_pids(anchors.get("emu_dirs") or [])
        current_gab_pid = os.getpid()
        ports_by_pid = ProcessMonitorService._collect_listening_ports_by_pid()

        active_pid_map: Dict[int, Dict[str, Any]] = {}
        tool_presence: Dict[str, Dict[str, Any]] = {}
        for tid, info in (running_tools_summary or {}).items():
            if not tid:
                continue
            bucket = ProcessMonitorService._ensure_presence_bucket(tool_presence, tid)
            run_kind = info.get("run_kind") or ("service" if info.get("trigger_source") == "webui_takeover" else "task")
            if run_kind == "service":
                bucket["web_running"] = True
                wp = info.get("web_port")
                if wp and wp not in bucket["web_ports"]:
                    bucket["web_ports"].append(int(wp))
            else:
                bucket["task_running"] = True
            apid = int(info.get("pid") or 0)
            if apid > 0:
                if apid not in bucket["pids"]:
                    bucket["pids"].append(apid)
                active_pid_map[apid] = {**info, "run_kind": run_kind}

        results = {
            "summary": {"total_running": 0, "total_memory_mb": 0.0},
            "emulators": [],
            "games": [],
            "tools": [],
            "others": [],
            "tool_presence": tool_presence,
        }

        if psutil is not None:
            matched_emu_pids = set(driver_emu_pids.keys())
            unmatched_snaps: List[Dict[str, Any]] = []
            now_ts = time.time()
            try:
                for proc in psutil.process_iter(['pid', 'ppid', 'name', 'exe', 'memory_info', 'create_time', 'cmdline']):
                    try:
                        pinfo = proc.info
                        pid = int(pinfo.get('pid') or 0)
                        if pid <= 0 or pid == current_gab_pid:
                            continue

                        raw_name = pinfo.get('name') or ''
                        pname = raw_name.lower()
                        exe_posix = os.path.normcase(os.path.abspath(pinfo['exe'])).replace("\\", "/") if pinfo.get('exe') else ""
                        cmdline_raw = [str(arg) for arg in (pinfo.get('cmdline') or [])]
                        cmdline_posix = " ".join(arg.lower() for arg in cmdline_raw).replace("\\", "/")
                        mem_bytes = pinfo.get('memory_info').rss if pinfo.get('memory_info') else 0
                        c_time = pinfo.get('create_time') or now_ts
                        snap = {
                            "pid": pid,
                            "ppid": int(pinfo.get('ppid') or 0),
                            "raw_name": raw_name,
                            "pname": pname,
                            "exe_posix": exe_posix,
                            "mem_mb": round(mem_bytes / (1024 * 1024), 1),
                            "uptime_sec": int(max(0.0, now_ts - c_time)),
                        }
                        listening_ports = ports_by_pid.get(pid, [])

                        matched_desc = None
                        is_script_tool = False
                        matched_category: Optional[str] = None
                        matched_tool_meta: Dict[str, Any] = {}

                        if pid in active_pid_map:
                            act = active_pid_map[pid]
                            tid = act.get("tool_id", "")
                            tname = act.get("tool_name") or "脚本"
                            sig = sig_by_tool_id.get(tid, {})
                            sig_web_ports = sig.get("web_ports") or []
                            matched_ports = [p for p in listening_ports if p in sig_web_ports]
                            if not matched_ports and act.get("web_port"):
                                matched_ports = [int(act["web_port"])]

                            if act.get("run_kind") == "service":
                                role = "web_service"
                                matched_desc = f"{tname} · Web 服务后端"
                            else:
                                role = "task"
                                matched_desc = f"{tname} · 任务执行中"

                            entry_label = ""
                            if pname in GENERIC_INTERPRETER_EXES:
                                _, entry_label, _ = ProcessMonitorService._score_signature_for_process(
                                    sig, pname, exe_posix, cmdline_posix, cmdline_raw, listening_ports
                                )
                            is_script_tool = True
                            matched_category = "tool"
                            matched_tool_meta = {
                                "tool_id": tid,
                                "role": role,
                                "entry_label": entry_label,
                                "ports": matched_ports,
                            }
                        elif (pname in GENERIC_INTERPRETER_EXES or pname in primary_exe_set) and script_signatures:
                            best_score, best_sig, best_entry, best_ports = ProcessMonitorService._match_best_signature(
                                script_signatures, pname, exe_posix, cmdline_posix, cmdline_raw, listening_ports
                            )
                            if best_sig and best_score > 0:
                                tid = best_sig.get("tool_id", "")
                                tname = best_sig.get("tool_name") or "脚本"
                                if pname in primary_exe_set and pname not in GENERIC_INTERPRETER_EXES:
                                    role = "gui"
                                    matched_desc = f"{tname} · 客户端 (GUI)"
                                elif best_ports or (best_sig.get("web_enabled") and best_sig.get("web_launch_mode") == "cli"):
                                    role = "web_service"
                                    matched_desc = f"{tname} · Web 服务后端"
                                else:
                                    role = "script"
                                    matched_desc = f"{tname} · 脚本进程"

                                is_script_tool = True
                                matched_category = "tool"
                                matched_tool_meta = {
                                    "tool_id": tid,
                                    "role": role,
                                    "entry_label": best_entry,
                                    "ports": best_ports or (best_sig.get("web_ports")[:1] if role == "web_service" and best_sig.get("web_ports") else []),
                                }
                                if tid:
                                    bucket = ProcessMonitorService._ensure_presence_bucket(tool_presence, tid)
                                    if pid not in bucket["pids"]:
                                        bucket["pids"].append(pid)
                                    if role == "gui":
                                        bucket["gui_running"] = True
                                    elif role == "web_service":
                                        bucket["web_running"] = True
                                    if best_ports:
                                        bucket["web_running"] = True
                                        for mp in best_ports:
                                            if mp not in bucket["web_ports"]:
                                                bucket["web_ports"].append(mp)

                        if not matched_desc:
                            if pid in driver_emu_pids:
                                matched_desc = driver_emu_pids[pid]
                                matched_category = "emulator"
                            elif pname in KNOWN_EMULATOR_EXES:
                                matched_desc = KNOWN_EMULATOR_EXES[pname]
                                matched_category = "emulator"
                            elif pname in KNOWN_GAME_EXES:
                                matched_desc = KNOWN_GAME_EXES[pname]
                                matched_category = "game"
                            else:
                                path_match = match_game_or_emu_by_path(exe_posix, pname, anchors)
                                if path_match:
                                    matched_category, matched_desc = path_match
                                elif pname in target_lower_keys:
                                    _, matched_desc = target_lower_keys[pname]

                        if matched_desc:
                            if matched_category == "emulator" or pname in KNOWN_EMULATOR_EXES:
                                matched_emu_pids.add(pid)
                            ProcessMonitorService._emit_matched_snapshot(
                                results, snap, matched_desc, matched_tool_meta,
                                is_script_tool=is_script_tool, category=matched_category,
                            )
                        elif not is_ignored_helper_exe(pname):
                            unmatched_snaps.append(snap)
                    except (psutil.NoSuchProcess, psutil.AccessDenied):
                        continue
            except Exception:
                pass

            # 二次扫描进程树：将由已知模拟器拉起的跨目录虚拟内核子进程归入 emulators
            changed = True
            while changed and unmatched_snaps:
                changed = False
                remaining: List[Dict[str, Any]] = []
                for snap in unmatched_snaps:
                    if snap["ppid"] in matched_emu_pids:
                        matched_emu_pids.add(snap["pid"])
                        ProcessMonitorService._emit_matched_snapshot(
                            results, snap, "模拟器进程 (虚拟内核/子进程)", category="emulator",
                        )
                        changed = True
                    else:
                        remaining.append(snap)
                unmatched_snaps = remaining
        else:
            try:
                raw_out = subprocess.check_output(["tasklist", "/FO", "CSV", "/NH"], shell=False, creationflags=NO_WINDOW_FLAGS)
                out = decode_console_bytes(raw_out)
                for line in out.strip().splitlines():
                    parts = [p.strip('"') for p in line.split('","')]
                    if len(parts) < 5:
                        continue
                    pname = parts[0].lower()
                    if pname not in target_lower_keys:
                        continue
                    _, desc = target_lower_keys[pname]
                    pid = int(parts[1]) if parts[1].isdigit() else 0
                    mem_str = parts[4].replace(',', '').replace(' K', '').replace('K', '').strip()
                    mem_mb = round(float(mem_str) / 1024, 1) if mem_str.isdigit() else 0.0
                    item = {
                        "pid": pid, "name": parts[0], "display_name": desc,
                        "memory_mb": mem_mb, "uptime_sec": 0, "uptime_str": "-", "status": "running",
                    }
                    ProcessMonitorService._record_process_item(results, item, pname, desc, mem_mb)
            except Exception:
                pass

        # 若存在配置了 android_package 的模拟器游戏且本机有活跃模拟器，补充探测模拟器内部游戏进程
        if configured_games:
            ProcessMonitorService._append_adb_game_processes(results, configured_games)

        return results

    @staticmethod
    def _append_adb_game_processes(
        results: Dict[str, Any],
        configured_games: list,
        use_cache: bool = True,
    ) -> None:
        """通过 ADB 探测已运行模拟器实例内部的目标游戏进程并混入 games 分类（带短 TTL 缓存防高频轮询风暴）"""
        from gab.services.emulator_driver import AdbHelper, emulator_driver_manager

        has_host_emu = len(results.get("emulators", [])) > 0
        seen_adb_pkg = set()
        now = time.monotonic()

        _get = ProcessMonitorService._attr
        for g in configured_games:
            if _get(g, "platform", "emulator") != "emulator":
                continue
            pkg = (_get(g, "android_package", "") or "").strip()
            if not pkg:
                continue

            emu_dir = (_get(g, "emulator_dir", "") or "").strip()
            emu_idx = int(_get(g, "emulator_index", 0) or 0)
            custom_adb = (_get(g, "adb_address", "") or "").strip()
            g_name = _get(g, "name", "游戏")

            if not has_host_emu and not custom_adb:
                continue

            adb_addr = emulator_driver_manager.resolve_adb_address(emu_dir, emu_idx, custom_adb)
            if not adb_addr:
                continue
            dedup_key = (adb_addr, pkg)
            if dedup_key in seen_adb_pkg:
                continue
            seen_adb_pkg.add(dedup_key)

            android_pid: Optional[int] = None
            cache_hit = False
            if use_cache:
                with ProcessMonitorService._adb_cache_lock:
                    cached = ProcessMonitorService._adb_cache.get(dedup_key)
                    if cached and (now - cached[0]) < ProcessMonitorService._ADB_CACHE_TTL_SEC:
                        android_pid = cached[1]
                        cache_hit = True

            if not cache_hit:
                if emu_dir:
                    inst_state = emulator_driver_manager.is_instance_running(emu_dir, emu_idx)
                    if inst_state is False:
                        with ProcessMonitorService._adb_cache_lock:
                            ProcessMonitorService._adb_cache[dedup_key] = (now, None)
                        continue
                android_pid = AdbHelper.get_package_pid(adb_addr, pkg, emu_dir)
                with ProcessMonitorService._adb_cache_lock:
                    ProcessMonitorService._adb_cache[dedup_key] = (now, android_pid)

            if android_pid is not None:
                results["games"].append({
                    "pid": android_pid,
                    "name": pkg,
                    "display_name": f"{g_name} (模拟器 #{emu_idx})",
                    "memory_mb": 0.0,
                    "uptime_sec": 0,
                    "uptime_str": "ADB",
                    "status": "running",
                    "is_adb": True,
                    "adb_address": adb_addr,
                    "android_package": pkg,
                    "emu_dir": emu_dir,
                    "emulator_index": emu_idx,
                })
                results["summary"]["total_running"] += 1

    @staticmethod
    def kill_process(
        pid: Optional[int] = None,
        process_name: Optional[str] = None,
        adb_address: Optional[str] = None,
        android_package: Optional[str] = None,
        emu_dir: str = "",
    ) -> Dict[str, Any]:
        """强行终止指定宿主机进程或通过 ADB 终止模拟器内应用"""
        try:
            if adb_address and android_package:
                from gab.services.emulator_driver import AdbHelper
                ok = AdbHelper.force_stop_package(adb_address, android_package, emu_dir or "")
                ProcessMonitorService.invalidate_adb_cache(android_package)
                if ok:
                    return {"success": True, "message": f"已通过 ADB 终止模拟器内应用 {android_package} ({adb_address})"}
                return {"success": False, "error": f"通过 ADB 终止 {android_package} 失败，请检查 ADB 连接 ({adb_address})"}
            if pid and pid > 0:
                if psutil is not None:
                    try:
                        p = psutil.Process(pid)
                        p.kill()
                        return {"success": True, "message": f"已终止进程 PID={pid}"}
                    except psutil.NoSuchProcess:
                        return {"success": True, "message": f"进程 PID={pid} 已不存在"}
                else:
                    taskkill_by_pid(pid, tree=False)
                    return {"success": True, "message": f"已终止进程 PID={pid}"}

            if process_name:
                clean_name = os.path.basename(process_name)
                if taskkill_by_image(clean_name):
                    return {"success": True, "message": f"已终止进程 {clean_name}"}
                return {"success": False, "error": f"未能终止进程 {clean_name}（可能已退出或进程名无效）"}

            return {"success": False, "error": "必须提供 pid 或 process_name"}
        except Exception as e:
            return {"success": False, "error": str(e)}

    @staticmethod
    def find_existing_instance_pid(
        exec_path: str,
        exclude_pid: int = 0,
        tool: Optional[Any] = None,
    ) -> Optional[int]:
        """按完整可执行路径（或脚本绝对路径）精确查找活跃实例，排除 GAB 自身并防止通用解释器误认"""
        if not exec_path or psutil is None:
            return None
        target_norm = os.path.normcase(os.path.abspath(exec_path))
        bname = os.path.basename(exec_path).lower()
        is_shell = bname in GENERIC_SHELL_EXES
        is_script = exec_path.lower().endswith((".py", ".bat", ".cmd", ".ahk"))
        curr_gab_pid = os.getpid()

        root_norm = os.path.normcase(os.path.abspath(tool.root_dir)) if (tool and getattr(tool, "root_dir", "")) else ""
        hints = set()
        if tool:
            from gab.adapters.registry import adapter_registry
            adapter = adapter_registry.get_adapter(getattr(tool, "adapter_id", "generic"))
            hints = set(adapter.get_process_hints(tool))

        for p in psutil.process_iter(["pid", "exe", "cmdline"]):
            try:
                pid = int(p.info.get("pid") or 0)
                if pid <= 0 or pid == exclude_pid or pid == curr_gab_pid:
                    continue

                cmdline = [str(arg) for arg in (p.info.get("cmdline") or [])]
                cmdline_str = " ".join(cmdline).lower()

                if is_shell:
                    p_exe = p.info.get("exe") or ""
                    if p_exe and os.path.normcase(os.path.abspath(p_exe)) == target_norm:
                        root_prefix = (root_norm.rstrip("\\/") + os.sep) if root_norm else ""
                        has_root = bool(
                            root_norm
                            and any(
                                os.path.normcase(os.path.abspath(arg)) == root_norm
                                or os.path.normcase(os.path.abspath(arg)).startswith(root_prefix)
                                for arg in cmdline[1:]
                                if arg and not arg.startswith("-")
                            )
                        )
                        if has_root or (hints and any(h in cmdline_str for h in hints)):
                            return pid
                elif not is_script:
                    p_exe = p.info.get("exe") or ""
                    if p_exe and os.path.normcase(os.path.abspath(p_exe)) == target_norm:
                        return pid
                else:
                    proc_cwd = ""
                    for arg in cmdline[1:]:
                        if not arg or arg.startswith("-"):
                            continue
                        clean_arg = arg.strip("\"'")
                        if os.path.isabs(clean_arg):
                            cand_norm = os.path.normcase(os.path.abspath(clean_arg))
                        else:
                            if not proc_cwd:
                                try:
                                    proc_cwd = p.cwd()
                                except Exception:
                                    proc_cwd = tool.root_dir if (tool and getattr(tool, "root_dir", "")) else ""
                            cand_norm = os.path.normcase(os.path.abspath(os.path.join(proc_cwd, clean_arg) if proc_cwd else clean_arg))
                        if cand_norm == target_norm:
                            return pid
            except Exception:
                continue
        return None

    @staticmethod
    def kill_all_game_and_emulator_processes(additional_names: Optional[List[str]] = None) -> Dict[str, Any]:
        """一键清理所有游戏与模拟器进程（包含驱动汇总、用户配置及驱动实时 PID）"""
        to_kill = set(KNOWN_EMULATOR_EXES) | set(KNOWN_GAME_EXES)
        emu_dirs: List[str] = []

        try:
            from gab.core.config import config_manager
            for g in config_manager.config.games:
                for pname in getattr(g, "game_process_names", []) or []:
                    if pname and pname.strip() and pname.strip().lower() not in GENERIC_SHELL_EXES:
                        to_kill.add(pname.strip().lower())
                if getattr(g, "platform", "") == "pc":
                    g_exec = (getattr(g, "game_exec_path", "") or "").strip()
                    if g_exec.lower().endswith(".exe"):
                        to_kill.add(os.path.basename(g_exec).lower())
                elif getattr(g, "emulator_dir", ""):
                    emu_dirs.append(g.emulator_dir)
            for t in config_manager.config.tools:
                if getattr(t, "emulator_dir", ""):
                    emu_dirs.append(t.emulator_dir)
        except Exception:
            pass

        if additional_names:
            for n in additional_names:
                if n and n.strip().lower() not in GENERIC_SHELL_EXES:
                    to_kill.add(n.strip().lower())

        killed = []
        for name in to_kill:
            try:
                if taskkill_by_image(name):
                    killed.append(name)
            except Exception:
                pass

        for pid, desc in emulator_driver_manager.collect_running_emulator_pids(emu_dirs, use_cache=False).items():
            try:
                if taskkill_by_pid(pid, tree=True):
                    killed.append(f"{desc}(PID:{pid})")
            except Exception:
                pass

        ProcessMonitorService.invalidate_adb_cache()
        emulator_driver_manager.invalidate_pid_cache()

        return {
            "success": True,
            "killed_count": len(killed),
            "killed_processes": killed,
            "message": f"已清理 {len(killed)} 个游戏/模拟器进程" if killed else "当前无残留的游戏或模拟器进程"
        }


process_monitor_service = ProcessMonitorService()

