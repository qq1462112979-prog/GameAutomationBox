# -*- coding: utf-8 -*-
"""
游戏与脚本进程签名匹配器 (Process Signature & Host Snapshot Matcher)
负责从适配器单一事实源提取工具特征签名、采集监听端口与评分匹配，消除深层嵌套逻辑。
"""

import os
import re
from typing import Any, Dict, List, Optional, Tuple

from gab.services.process_anchors import (
    GENERIC_INTERPRETER_EXES,
    match_game_or_emu_by_path,
)


def ensure_presence_bucket(presence: Dict[str, Dict[str, Any]], tool_id: str) -> Dict[str, Any]:
    return presence.setdefault(
        tool_id,
        {
            "pids": [],
            "gui_running": False,
            "web_running": False,
            "task_running": False,
            "web_ports": [],
        },
    )


def extract_script_signatures(configured_tools: Optional[list] = None) -> List[Dict[str, Any]]:
    """100% 委托适配器单一事实源提取面向解释器/脚本进程的高精度特征签名"""
    signatures: List[Dict[str, Any]] = []
    if not configured_tools:
        return signatures

    from gab.adapters.registry import adapter_registry

    for t in configured_tools:
        aid = (
            getattr(t, "adapter_id", "generic")
            if hasattr(t, "adapter_id")
            else (t.get("adapter_id", "generic") if isinstance(t, dict) else "generic")
        )
        adapter = adapter_registry.get_adapter(aid)
        sig = adapter.extract_process_signature(t)
        if sig.get("root_norm") or sig.get("hints"):
            signatures.append(sig)
    return signatures


def collect_listening_ports_by_pid(psutil_mod: Any) -> Dict[int, List[int]]:
    """采集宿主机当前处于 LISTEN 状态的本地端口 -> PID 映射"""
    ports_by_pid: Dict[int, List[int]] = {}
    if psutil_mod is None:
        return ports_by_pid
    try:
        for conn in psutil_mod.net_connections(kind="inet"):
            if getattr(conn, "status", "") != psutil_mod.CONN_LISTEN or not conn.laddr:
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


def score_signature_for_process(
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
            if (root_matched or "/" in rel) and any(a == rel or a.endswith("/" + rel) for a in args_posix):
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
                if arg.lower().endswith((".py", ".js", ".mjs", ".bat", ".cmd")):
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
                return 0, "", []
        if configured_port and configured_port in listening_ports:
            score += 100
        elif matched_ports:
            score += 50
        return score, entry_label, matched_ports

    return 0, "", []


def match_best_signature(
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
        sc, ent, mports = score_signature_for_process(
            sig, pname, exe_posix, cmdline_posix, cmdline_raw, listening_ports
        )
        if sc > best_score:
            best_score = sc
            best_sig = sig
            best_entry = ent
            best_ports = mports
    return best_score, best_sig, best_entry, best_ports


def collect_active_pid_buckets(
    running_tools_summary: Optional[Dict[str, Any]],
) -> Tuple[Dict[int, Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """根据当前托管中工具摘要初始化 PID 反查映射与 tool_presence 聚合桶"""
    active_pid_map: Dict[int, Dict[str, Any]] = {}
    tool_presence: Dict[str, Dict[str, Any]] = {}
    for tid, info in (running_tools_summary or {}).items():
        if not tid:
            continue
        bucket = ensure_presence_bucket(tool_presence, tid)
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
    return active_pid_map, tool_presence


def classify_host_process(
    pid: int,
    pname: str,
    exe_posix: str,
    cmdline_posix: str,
    cmdline_raw: List[str],
    listening_ports: List[int],
    active_pid_map: Dict[int, Dict[str, Any]],
    sig_by_tool_id: Dict[str, Dict[str, Any]],
    script_signatures: List[Dict[str, Any]],
    primary_exe_set: set[str],
    tool_presence: Dict[str, Dict[str, Any]],
    driver_emu_pids: Dict[int, str],
    known_emulator_exes: Dict[str, str],
    known_game_exes: Dict[str, str],
    anchors: Dict[str, Any],
    target_lower_keys: Dict[str, Tuple[str, str]],
) -> Tuple[Optional[str], Optional[str], bool, Dict[str, Any]]:
    """对单个宿主机进程进行扁平化多信号分类，返回 (desc, category, is_script_tool, tool_meta)"""
    if pid in active_pid_map:
        act = active_pid_map[pid]
        tid = act.get("tool_id", "")
        tname = act.get("tool_name") or "脚本"
        sig = sig_by_tool_id.get(tid, {})
        sig_web_ports = sig.get("web_ports") or []
        matched_ports = [p for p in listening_ports if p in sig_web_ports]
        if not matched_ports and act.get("web_port"):
            matched_ports = [int(act["web_port"])]

        role = "web_service" if act.get("run_kind") == "service" else "task"
        desc = f"{tname} · Web 服务后端" if role == "web_service" else f"{tname} · 任务执行中"
        entry_label = ""
        if pname in GENERIC_INTERPRETER_EXES:
            _, entry_label, _ = score_signature_for_process(
                sig, pname, exe_posix, cmdline_posix, cmdline_raw, listening_ports
            )
        return desc, "tool", True, {
            "tool_id": tid,
            "role": role,
            "entry_label": entry_label,
            "ports": matched_ports,
        }

    if (pname in GENERIC_INTERPRETER_EXES or pname in primary_exe_set) and script_signatures:
        best_score, best_sig, best_entry, best_ports = match_best_signature(
            script_signatures, pname, exe_posix, cmdline_posix, cmdline_raw, listening_ports
        )
        if best_sig and best_score > 0:
            tid = best_sig.get("tool_id", "")
            tname = best_sig.get("tool_name") or "脚本"
            if pname in primary_exe_set and pname not in GENERIC_INTERPRETER_EXES:
                role = "gui"
                desc = f"{tname} · 客户端 (GUI)"
            elif best_ports or (best_sig.get("web_enabled") and best_sig.get("web_launch_mode") == "cli"):
                role = "web_service"
                desc = f"{tname} · Web 服务后端"
            else:
                role = "script"
                desc = f"{tname} · 脚本进程"

            tool_meta = {
                "tool_id": tid,
                "role": role,
                "entry_label": best_entry,
                "ports": best_ports or (best_sig.get("web_ports")[:1] if role == "web_service" and best_sig.get("web_ports") else []),
            }
            if tid:
                bucket = ensure_presence_bucket(tool_presence, tid)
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
            return desc, "tool", True, tool_meta

    if pid in driver_emu_pids:
        return driver_emu_pids[pid], "emulator", False, {}
    if pname in known_emulator_exes:
        return known_emulator_exes[pname], "emulator", False, {}
    if pname in known_game_exes:
        return known_game_exes[pname], "game", False, {}

    path_match = match_game_or_emu_by_path(exe_posix, pname, anchors)
    if path_match:
        return path_match[1], path_match[0], False, {}
    if pname in target_lower_keys:
        return target_lower_keys[pname][1], None, False, {}

    return None, None, False, {}

