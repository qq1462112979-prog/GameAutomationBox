# -*- coding: utf-8 -*-
"""
游戏与自动化进程监控服务 (Game & Automation Process Monitor)
跨进程探测：模拟器 (雷电/MuMu/夜神等)、游戏客户端 (ZenlessZoneZero, FGO等)、自动化辅助工具
提供进程状态查询、内存与运行时长统计，以及安全与强制终止功能
"""

import copy
import os
import time
import threading
from typing import List, Dict, Any, Optional, Tuple

import psutil

from gab.core.win_utils import (
    GENERIC_SHELL_EXES,
    resolve_tool_root_dir,
    taskkill_by_image,
    taskkill_by_pid,
)
from gab.services.emulator_driver import emulator_driver_manager
from gab.services.process_anchors import (
    GENERIC_INTERPRETER_EXES,
    extract_game_and_emu_anchors,
    is_ignored_helper_exe,
)
from gab.services.process_matcher import (
    classify_host_process,
    collect_active_pid_buckets,
    collect_listening_ports_by_pid,
    extract_script_signatures as _extract_script_signatures_impl,
    match_best_signature as _match_best_signature_impl,
    score_signature_for_process as _score_signature_for_process_impl,
)

# 由模拟器驱动单一事实源聚合，确保启停控制与进程监控永不脱节
KNOWN_EMULATOR_EXES: Dict[str, str] = emulator_driver_manager.get_known_emulator_exes()


class ProcessMonitorService:
    """监控当前系统中与二游及自动化相关的进程"""

    _ADB_CACHE_TTL_SEC = 8.0
    _ADB_INFLIGHT_WAIT_SEC = 15.0
    _adb_cache_lock = threading.Lock()
    # key: (adb_addr, pkg) -> (timestamp, pid_or_none)
    _adb_cache: Dict[Tuple[str, str], Tuple[float, Optional[int]]] = {}
    _adb_inflight: Dict[Tuple[str, str], threading.Event] = {}

    _SNAPSHOT_DEFAULT_MAX_AGE_SEC = 2.5
    _snapshot_lock = threading.Lock()
    _snapshot_data: Optional[Dict[str, Any]] = None
    _snapshot_ts: float = 0.0
    _snapshot_updated_at: float = 0.0
    _snapshot_refreshing: bool = False
    _snapshot_pending_refresh: bool = False
    _snapshot_pending_force_adb: bool = False
    _snapshot_idle_event = threading.Event()
    _snapshot_idle_event.set()

    @staticmethod
    def _empty_snapshot() -> Dict[str, Any]:
        return {
            "summary": {"total_running": 0, "total_memory_mb": 0.0},
            "emulators": [],
            "games": [],
            "tools": [],
            "others": [],
            "tool_presence": {},
        }

    @classmethod
    def invalidate_snapshot_cache(cls) -> None:
        """标记进程快照缓存过期，下一次查询将在后台触发刷新"""
        with cls._snapshot_lock:
            cls._snapshot_ts = 0.0
            if cls._snapshot_refreshing:
                cls._snapshot_pending_refresh = True

    @classmethod
    def reset_snapshot_cache(cls) -> None:
        """重置进程快照缓存（主要用于测试隔离）"""
        with cls._snapshot_lock:
            cls._snapshot_data = None
            cls._snapshot_ts = 0.0
            cls._snapshot_updated_at = 0.0
            cls._snapshot_pending_refresh = False
            cls._snapshot_pending_force_adb = False

    @classmethod
    def wait_for_refresh(cls, timeout: float = 5.0) -> bool:
        """等待当前后台快照刷新完成（供测试与诊断调用）"""
        return cls._snapshot_idle_event.wait(timeout=timeout)

    @classmethod
    def _background_refresh_worker(
        cls,
        target_names: Optional[Dict[str, str]],
        configured_tools: Optional[list],
        configured_games: Optional[list],
        running_tools_summary: Optional[Dict[str, Any]],
        force_adb: bool,
    ) -> None:
        cur_force_adb = force_adb
        try:
            while True:
                if cur_force_adb:
                    cls.invalidate_adb_cache()
                try:
                    fresh = cls.scan_active_processes(
                        target_names=target_names,
                        configured_tools=configured_tools,
                        configured_games=configured_games,
                        running_tools_summary=running_tools_summary,
                    )
                except Exception:
                    fresh = None

                with cls._snapshot_lock:
                    if fresh is not None:
                        cls._snapshot_data = fresh
                        cls._snapshot_ts = time.monotonic()
                        cls._snapshot_updated_at = time.time()
                    if cls._snapshot_pending_refresh:
                        cls._snapshot_pending_refresh = False
                        cur_force_adb = cls._snapshot_pending_force_adb
                        cls._snapshot_pending_force_adb = False
                        continue
                    cls._snapshot_refreshing = False
                    cls._snapshot_idle_event.set()
                    break
        finally:
            with cls._snapshot_lock:
                if cls._snapshot_refreshing:
                    cls._snapshot_refreshing = False
                    cls._snapshot_pending_refresh = False
                    cls._snapshot_pending_force_adb = False
                    cls._snapshot_idle_event.set()

    @classmethod
    def get_cached_snapshot_with_meta(
        cls,
        target_names: Optional[Dict[str, str]] = None,
        configured_tools: Optional[list] = None,
        configured_games: Optional[list] = None,
        running_tools_summary: Optional[Dict[str, Any]] = None,
        max_age_sec: float = _SNAPSHOT_DEFAULT_MAX_AGE_SEC,
        force_refresh: bool = False,
    ) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        """
        非阻塞获取最新缓存的进程扫描快照及缓存元数据。
        当缓存过期、冷启动或 force_refresh=True 时，最多拉起一个后台单飞刷新线程，
        绝不阻塞 HTTP 请求或堆积并发扫描。
        """
        now_mono = time.monotonic()
        with cls._snapshot_lock:
            has_snapshot = cls._snapshot_data is not None
            age = (now_mono - cls._snapshot_ts) if has_snapshot else float("inf")
            is_stale = (not has_snapshot) or force_refresh or (age >= max(0.0, max_age_sec))
            should_spawn = is_stale and not cls._snapshot_refreshing
            if should_spawn:
                cls._snapshot_refreshing = True
                cls._snapshot_idle_event.clear()
            elif force_refresh and cls._snapshot_refreshing:
                cls._snapshot_pending_refresh = True
                cls._snapshot_pending_force_adb = True

            snapshot_copy = (
                copy.deepcopy(cls._snapshot_data)
                if cls._snapshot_data is not None
                else cls._empty_snapshot()
            )
            meta: Dict[str, Any] = {
                "cached": has_snapshot,
                "stale": is_stale,
                "refreshing": cls._snapshot_refreshing,
                "updated_at": cls._snapshot_updated_at,
            }

        if should_spawn:
            t_names = dict(target_names) if target_names is not None else None
            c_tools = list(configured_tools) if configured_tools is not None else None
            c_games = list(configured_games) if configured_games is not None else None
            r_summary = dict(running_tools_summary) if running_tools_summary is not None else None
            worker = threading.Thread(
                target=cls._background_refresh_worker,
                args=(t_names, c_tools, c_games, r_summary, force_refresh),
                daemon=True,
                name="GAB-ProcessMonitorRefresh",
            )
            worker.start()

        return snapshot_copy, meta

    @classmethod
    def get_cached_snapshot(
        cls,
        target_names: Optional[Dict[str, str]] = None,
        configured_tools: Optional[list] = None,
        configured_games: Optional[list] = None,
        running_tools_summary: Optional[Dict[str, Any]] = None,
        max_age_sec: float = _SNAPSHOT_DEFAULT_MAX_AGE_SEC,
        force_refresh: bool = False,
    ) -> Dict[str, Any]:
        """非阻塞获取最新进程快照字典（单飞后台刷新）"""
        snapshot, _meta = cls.get_cached_snapshot_with_meta(
            target_names=target_names,
            configured_tools=configured_tools,
            configured_games=configured_games,
            running_tools_summary=running_tools_summary,
            max_age_sec=max_age_sec,
            force_refresh=force_refresh,
        )
        return snapshot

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
        return _extract_script_signatures_impl(configured_tools=configured_tools)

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
        targets = dict(KNOWN_EMULATOR_EXES)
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
                t_name = _get(t, "tool_name", "") or _get(t, "name", "脚本")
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
        return collect_listening_ports_by_pid(psutil)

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
        return _score_signature_for_process_impl(
            sig, pname, exe_posix, cmdline_posix, cmdline_list, listening_ports
        )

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
        return _match_best_signature_impl(
            script_signatures, pname, exe_posix, cmdline_posix, cmdline_raw, listening_ports
        )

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

        if not configured_tools:
            return ordered

        owner_tool_id = ""
        try:
            from gab.core.config import config_manager
            target_proc = config_manager.get_process(target_tool_id)
            if target_proc is not None:
                owner_tool_id = target_proc.tool_id
        except Exception:
            owner_tool_id = ""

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
                    if best_sig and best_score > 0:
                        sig_tool_id = str(best_sig.get("tool_id") or "")
                        if sig_tool_id == target_tool_id or (
                            bool(owner_tool_id) and sig_tool_id == owner_tool_id
                        ):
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
        if category == "tool" or is_script_tool or "脚本" in matched_desc:
            results["tools"].append(item)
        elif category == "emulator" or pname in KNOWN_EMULATOR_EXES:
            results["emulators"].append(item)
        elif category == "game" or "游戏客户端" in matched_desc:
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

        active_pid_map, tool_presence = collect_active_pid_buckets(running_tools_summary)

        results = {
            "summary": {"total_running": 0, "total_memory_mb": 0.0},
            "emulators": [],
            "games": [],
            "tools": [],
            "others": [],
            "tool_presence": tool_presence,
        }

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
                    matched_desc, matched_category, is_script_tool, matched_tool_meta = classify_host_process(
                        pid=pid,
                        pname=pname,
                        exe_posix=exe_posix,
                        cmdline_posix=cmdline_posix,
                        cmdline_raw=cmdline_raw,
                        listening_ports=ports_by_pid.get(pid, []),
                        active_pid_map=active_pid_map,
                        sig_by_tool_id=sig_by_tool_id,
                        script_signatures=script_signatures,
                        primary_exe_set=primary_exe_set,
                        tool_presence=tool_presence,
                        driver_emu_pids=driver_emu_pids,
                        known_emulator_exes=KNOWN_EMULATOR_EXES,
                        anchors=anchors,
                        target_lower_keys=target_lower_keys,
                    )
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
            leader_event: Optional[threading.Event] = None

            if use_cache:
                while True:
                    check_now = time.monotonic()
                    wait_event: Optional[threading.Event] = None
                    with ProcessMonitorService._adb_cache_lock:
                        cached = ProcessMonitorService._adb_cache.get(dedup_key)
                        if cached and (check_now - cached[0]) < ProcessMonitorService._ADB_CACHE_TTL_SEC:
                            android_pid = cached[1]
                            cache_hit = True
                            break
                        existing_ev = ProcessMonitorService._adb_inflight.get(dedup_key)
                        if existing_ev is not None:
                            wait_event = existing_ev
                        else:
                            leader_event = threading.Event()
                            ProcessMonitorService._adb_inflight[dedup_key] = leader_event
                            break
                    if wait_event is not None:
                        signaled = wait_event.wait(timeout=ProcessMonitorService._ADB_INFLIGHT_WAIT_SEC)
                        if not signaled:
                            with ProcessMonitorService._adb_cache_lock:
                                cached_after = ProcessMonitorService._adb_cache.get(dedup_key)
                                if cached_after:
                                    android_pid = cached_after[1]
                                    cache_hit = True
                            break

            if not cache_hit:
                try:
                    skip_probe = False
                    if emu_dir:
                        inst_state = emulator_driver_manager.is_instance_running(emu_dir, emu_idx)
                        if inst_state is False:
                            with ProcessMonitorService._adb_cache_lock:
                                ProcessMonitorService._adb_cache[dedup_key] = (time.monotonic(), None)
                            skip_probe = True
                    if not skip_probe:
                        android_pid = AdbHelper.get_package_pid(adb_addr, pkg, emu_dir)
                        with ProcessMonitorService._adb_cache_lock:
                            ProcessMonitorService._adb_cache[dedup_key] = (time.monotonic(), android_pid)
                finally:
                    if leader_event is not None:
                        with ProcessMonitorService._adb_cache_lock:
                            if ProcessMonitorService._adb_inflight.get(dedup_key) is leader_event:
                                ProcessMonitorService._adb_inflight.pop(dedup_key, None)
                        leader_event.set()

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
                ProcessMonitorService.invalidate_snapshot_cache()
                if ok:
                    return {"success": True, "message": f"已通过 ADB 终止模拟器内应用 {android_package} ({adb_address})"}
                return {"success": False, "error": f"通过 ADB 终止 {android_package} 失败，请检查 ADB 连接 ({adb_address})"}
            if pid and pid > 0:
                try:
                    p = psutil.Process(pid)
                    children = p.children(recursive=True)
                    for child in children:
                        try:
                            child.kill()
                        except Exception:
                            pass
                    p.kill()
                    taskkill_by_pid(pid, tree=True)
                    ProcessMonitorService.invalidate_snapshot_cache()
                    return {"success": True, "message": f"已终止进程树 PID={pid}"}
                except psutil.NoSuchProcess:
                    ProcessMonitorService.invalidate_snapshot_cache()
                    return {"success": True, "message": f"进程 PID={pid} 已不存在"}

            if process_name:
                clean_name = os.path.basename(process_name)
                if taskkill_by_image(clean_name):
                    ProcessMonitorService.invalidate_snapshot_cache()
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
        if not exec_path:
            return None
        target_norm = os.path.normcase(os.path.abspath(exec_path))
        bname = os.path.basename(exec_path).lower()
        is_shell = bname in GENERIC_SHELL_EXES
        is_script = exec_path.lower().endswith((".py", ".bat", ".cmd", ".ahk"))
        curr_gab_pid = os.getpid()

        resolved_tool_root = resolve_tool_root_dir(tool.root_dir) if (tool and getattr(tool, "root_dir", "")) else ""
        root_norm = os.path.normcase(os.path.abspath(resolved_tool_root)) if resolved_tool_root else ""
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
                                    proc_cwd = resolved_tool_root
                            cand_norm = os.path.normcase(os.path.abspath(os.path.join(proc_cwd, clean_arg) if proc_cwd else clean_arg))
                        if cand_norm == target_norm:
                            return pid
            except Exception:
                continue
        return None

    @staticmethod
    def kill_all_game_and_emulator_processes(additional_names: Optional[List[str]] = None) -> Dict[str, Any]:
        """一键清理所有游戏与模拟器进程（包含驱动汇总、用户配置及驱动实时 PID）"""
        to_kill = set(KNOWN_EMULATOR_EXES)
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
        ProcessMonitorService.invalidate_snapshot_cache()
        emulator_driver_manager.invalidate_pid_cache()

        return {
            "success": True,
            "killed_count": len(killed),
            "killed_processes": killed,
            "message": f"已清理 {len(killed)} 个游戏/模拟器进程" if killed else "当前无残留的游戏或模拟器进程"
        }


process_monitor_service = ProcessMonitorService()

