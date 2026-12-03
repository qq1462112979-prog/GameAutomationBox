# -*- coding: utf-8 -*-
"""
第三方脚本 WebUI 服务接管与端口守护 (WebUI Service Takeover)
负责：
1. Web 服务 URL 规范化、宿主端口解析与 TCP/HTTP/CSP 可内嵌性探测
2. 启动前排他性端口回收（防止端口漂移）与启动后异步嗅探同步
3. 一键接管/拉起与停止外部工具 Web 服务
"""

from __future__ import annotations

import os
import re
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Set, Tuple

import psutil

from gab.core.config import config_manager
from gab.core.models import ToolConfig
from gab.core.win_utils import GENERIC_INTERPRETER_EXES, GENERIC_SHELL_EXES


class WebTakeoverService:
    """统一管理外部工具本地 WebUI 服务的端口守卫、探测与接管"""

    @staticmethod
    def normalize_web_url(raw_url: str) -> str:
        val = (raw_url or "").strip()
        if not val:
            return ""
        if not re.match(r"^https?://", val, flags=re.IGNORECASE):
            val = f"http://{val}"
        return val

    @staticmethod
    def extract_host_port(url: str) -> Tuple[str, Optional[int]]:
        if not url:
            return "127.0.0.1", None
        parsed = urllib.parse.urlsplit(url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port
        if port is None:
            port = 443 if parsed.scheme.lower() == "https" else 80
        return host, port

    @staticmethod
    def find_listening_pid_on_port(port: int) -> Optional[int]:
        if not port:
            return None
        curr_pid = os.getpid()
        try:
            for conn in psutil.net_connections(kind="tcp"):
                if conn.laddr and conn.laddr.port == port and conn.status == psutil.CONN_LISTEN:
                    if conn.pid and conn.pid != curr_pid:
                        return conn.pid
        except Exception:
            pass
        return None

    @staticmethod
    def is_tcp_port_open(host: str, port: int, timeout: float = 0.4) -> bool:
        if not port:
            return False
        probe_host = "127.0.0.1" if host in ("", "0.0.0.0", "::") else host
        try:
            with socket.create_connection((probe_host, port), timeout=timeout):
                return True
        except OSError:
            return False

    @staticmethod
    def _inspect_embed_headers(headers: Any) -> Tuple[bool, str]:
        if not headers:
            return True, ""
        xfo = (headers.get("X-Frame-Options") or "").strip().upper()
        csp = (headers.get("Content-Security-Policy") or "").strip()
        if xfo in ("DENY", "SAMEORIGIN"):
            return False, f"目标服务响应头 X-Frame-Options={xfo} 禁止 iframe 内嵌"
        if csp:
            m = re.search(r"frame-ancestors\s+([^;]+)", csp, flags=re.IGNORECASE)
            if m:
                ancestors = m.group(1).strip().lower()
                if "'none'" in ancestors or "'self'" in ancestors:
                    return False, "目标服务 CSP (frame-ancestors) 禁止跨源 iframe 内嵌"
        return True, ""

    @classmethod
    def probe_http_web_endpoint(cls, url: str, port: Optional[int], timeout: float = 1.2) -> Dict[str, Any]:
        host, parsed_port = cls.extract_host_port(url)
        effective_port = port or parsed_port
        reachable = cls.is_tcp_port_open(host, effective_port or 0, timeout=min(0.6, timeout))
        listening_pid = cls.find_listening_pid_on_port(effective_port) if effective_port else None

        embeddable = True
        block_reason = ""
        http_responded = False
        if reachable and url:
            try:
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                req = urllib.request.Request(url, method="GET", headers={"User-Agent": "GAB-WebProbe/1.0"})
                with opener.open(req, timeout=timeout) as resp:
                    if int(getattr(resp, "status", 200)) < 500:
                        http_responded = True
                    embeddable, block_reason = cls._inspect_embed_headers(resp.headers)
            except urllib.error.HTTPError as he:
                if getattr(he, "code", 500) < 500:
                    http_responded = True
                embeddable, block_reason = cls._inspect_embed_headers(he.headers)
            except Exception:
                pass

        return {
            "ready": http_responded,
            "pid": listening_pid,
            "embeddable": embeddable,
            "block_reason": block_reason,
        }

    @staticmethod
    def collect_process_tree_listening_ports(pid: int) -> List[int]:
        """采集指定 PID 及其递归子进程当前处于 LISTEN 状态的本地 TCP 端口"""
        if not pid or pid <= 0:
            return []
        ports_found: List[int] = []
        seen = set()

        def _collect_from_proc(proc_obj: Any) -> None:
            try:
                for conn in proc_obj.net_connections(kind="tcp"):
                    if conn.status == psutil.CONN_LISTEN and conn.laddr:
                        p_num = int(conn.laddr.port)
                        if p_num > 0 and p_num not in seen:
                            seen.add(p_num)
                            ports_found.append(p_num)
            except Exception:
                pass

        try:
            root_proc = psutil.Process(pid)
            _collect_from_proc(root_proc)
            for child in root_proc.children(recursive=True):
                _collect_from_proc(child)
        except Exception:
            pass
        return ports_found

    def _resolve_active_tool_endpoint(self, tool: ToolConfig, runner: Any) -> Tuple[Optional[int], List[int]]:
        """优先从 GAB 运行上下文或进程指纹命中的该工具进程树反查 PID 与实际监听端口"""
        from gab.services.process_monitor import process_monitor_service

        candidate_pids: List[int] = []
        seen_pids = set()

        def _add_pid(raw_pid: Any) -> None:
            try:
                p_val = int(raw_pid)
            except (TypeError, ValueError):
                return
            if p_val > 0 and p_val not in seen_pids:
                seen_pids.add(p_val)
                candidate_pids.append(p_val)

        ctx = getattr(runner, "active_contexts", {}).get(tool.id) if runner else None
        if ctx:
            proc_obj = getattr(ctx, "process", None)
            if proc_obj and proc_obj.poll() is None:
                _add_pid(proc_obj.pid)
            elif getattr(ctx, "adopted_pid", None):
                _add_pid(ctx.adopted_pid)

        try:
            running_summary = runner.get_running_tools_summary() if runner and hasattr(runner, "get_running_tools_summary") else {}
            matched_pids = process_monitor_service.find_tool_process_pids(
                configured_tools=config_manager.config.tools,
                target_tool_id=tool.id,
                running_tools_summary=running_summary,
            )
            for mp in matched_pids:
                _add_pid(mp)
        except Exception:
            pass

        if not candidate_pids:
            return None, []

        all_ports: List[int] = []
        seen_ports = set()
        primary_pid: Optional[int] = candidate_pids[0]
        for pid in candidate_pids:
            ports = self.collect_process_tree_listening_ports(pid)
            if ports and primary_pid == candidate_pids[0] and not all_ports:
                primary_pid = pid
            for pt in ports:
                if pt not in seen_ports:
                    seen_ports.add(pt)
                    all_ports.append(pt)
        return primary_pid, all_ports

    @staticmethod
    def _collect_tool_owned_pids(tool: ToolConfig, runner: Any) -> Set[int]:
        """收集已明确归属于目标工具的运行上下文及签名匹配 PID（含直系子进程）"""
        from gab.services.process_monitor import process_monitor_service

        seed_pids: Set[int] = set()
        ctx = getattr(runner, "active_contexts", {}).get(tool.id) if runner else None
        if ctx:
            proc_obj = getattr(ctx, "process", None)
            if proc_obj and proc_obj.poll() is None and getattr(proc_obj, "pid", None):
                seed_pids.add(int(proc_obj.pid))
            if getattr(ctx, "adopted_pid", None):
                seed_pids.add(int(ctx.adopted_pid))

        try:
            running_summary = (
                runner.get_running_tools_summary()
                if runner and hasattr(runner, "get_running_tools_summary")
                else {}
            )
            matched = process_monitor_service.find_tool_process_pids(
                configured_tools=config_manager.config.tools,
                target_tool_id=tool.id,
                running_tools_summary=running_summary,
            )
            for mp in matched:
                if mp > 0:
                    seed_pids.add(mp)
        except Exception:
            pass

        owned = set(seed_pids)
        for spid in list(seed_pids):
            try:
                for child in psutil.Process(spid).children(recursive=True):
                    if child.pid > 0:
                        owned.add(child.pid)
            except Exception:
                pass
        return owned

    @staticmethod
    def _is_pid_owned_by_tool(
        pid: int,
        tool: ToolConfig,
        adapter: Any,
        owned_pids: Set[int],
    ) -> Tuple[bool, str]:
        """核验监听端口的 PID 是否确属目标工具，防止端口回收误杀无关本地服务"""
        generic_exes = set(GENERIC_INTERPRETER_EXES) | set(GENERIC_SHELL_EXES)

        def _norm_posix(raw_path: str) -> str:
            if not raw_path:
                return ""
            return os.path.normcase(os.path.abspath(raw_path)).replace("\\", "/").rstrip("/")

        try:
            proc = psutil.Process(pid)
            pname = proc.name()
        except psutil.NoSuchProcess:
            return False, ""
        except psutil.AccessDenied:
            return False, "<AccessDenied>"
        except Exception:
            return False, ""

        if pid in owned_pids:
            return True, pname

        root_dirs: List[str] = []
        entry_exes: Set[str] = set()
        if getattr(tool, "root_dir", ""):
            root_dirs.append(_norm_posix(tool.root_dir))
        for raw_ep in (getattr(tool, "cli_exec_path", ""), getattr(tool, "gui_exec_path", "")):
            ep = (raw_ep or "").strip()
            if not ep:
                continue
            ep_base = os.path.basename(ep).lower()
            if ep_base in generic_exes:
                continue
            if os.path.isabs(ep) or os.sep in ep or "/" in ep:
                ep_norm = _norm_posix(ep)
                entry_exes.add(ep_norm)
                parent_dir = ep_norm.rsplit("/", 1)[0] if "/" in ep_norm else ""
                if parent_dir and parent_dir not in root_dirs:
                    root_dirs.append(parent_dir)

        root_prefixes = [d + "/" for d in root_dirs if d]

        adapter_exes: Set[str] = set()
        if adapter is not None:
            try:
                sig = adapter.extract_process_signature(tool)
                for exe_name in sig.get("primary_exe_names") or []:
                    low = str(exe_name).strip().lower()
                    if low and low not in generic_exes:
                        adapter_exes.add(low)
                for hint in sig.get("hints") or []:
                    low = str(hint).strip().lower()
                    if low.endswith(".exe") and low not in generic_exes:
                        adapter_exes.add(low)
            except Exception:
                pass
            try:
                for ap in adapter.get_associated_processes() or []:
                    low = str(ap).strip().lower()
                    if low and low not in generic_exes:
                        adapter_exes.add(low)
            except Exception:
                pass

        def _matches_proc(candidate: Any) -> bool:
            if candidate is None:
                return False
            try:
                if int(candidate.pid) in owned_pids:
                    return True
            except Exception:
                pass
            try:
                exe = candidate.exe()
                if exe:
                    exe_norm = _norm_posix(exe)
                    if exe_norm in entry_exes:
                        return True
                    if any(exe_norm == d or exe_norm.startswith(p) for d, p in zip(root_dirs, root_prefixes)):
                        return True
                    if os.path.basename(exe_norm).lower() in adapter_exes:
                        return True
            except Exception:
                pass
            try:
                cwd = candidate.cwd()
                if cwd:
                    cwd_norm = _norm_posix(cwd)
                    if any(cwd_norm == d or cwd_norm.startswith(p) for d, p in zip(root_dirs, root_prefixes)):
                        return True
            except Exception:
                pass
            try:
                cmdline = candidate.cmdline() or []
                for arg in cmdline:
                    arg_norm = str(arg).strip("\"'").replace("\\", "/").lower()
                    if any(arg_norm == d or arg_norm.startswith(p) or p in arg_norm for d, p in zip(root_dirs, root_prefixes)):
                        return True
            except Exception:
                pass
            return False

        if _matches_proc(proc):
            return True, pname
        try:
            parent = proc.parent()
            if parent and parent.pid != os.getpid() and _matches_proc(parent):
                return True, pname
        except Exception:
            pass

        return False, pname

    def reclaim_tool_web_ports(self, tool: ToolConfig, runner: Any) -> None:
        """若目标工具绑定的适配器启用单实例防冲突，在启动前排他性回收归属该工具的占用端口；多开模式直接放行"""
        from gab.adapters.registry import adapter_registry

        adapter = adapter_registry.get_adapter(tool.adapter_id)
        if not adapter.is_web_single_instance():
            runner.emit_system_log(
                f"[{tool.name}] 适配器允许同工具多开 (single_instance=false)，跳过启动前端口回收",
                tool.id,
            )
            return

        target_ports = set(adapter.get_reclaim_ports())

        if tool.web_ui_url:
            m = re.search(r":(\d+)", tool.web_ui_url)
            if m:
                try:
                    target_ports.add(int(m.group(1)))
                except ValueError:
                    pass

        if not target_ports:
            return

        owned_pids = self._collect_tool_owned_pids(tool, runner)
        curr_pid = os.getpid()
        for port in target_ports:
            try:
                for conn in psutil.net_connections(kind="tcp"):
                    if conn.laddr and conn.laddr.port == port and conn.status == psutil.CONN_LISTEN:
                        pid = conn.pid
                        if pid and pid != curr_pid:
                            try:
                                is_owner, pname = self._is_pid_owned_by_tool(pid, tool, adapter, owned_pids)
                                if not is_owner:
                                    runner.emit_system_log(
                                        f"[{tool.name}] 端口 {port} 被非本工具进程占用 (PID={pid}, {pname or '未知'})，已跳过强杀以防误伤",
                                        tool.id,
                                    )
                                    continue
                                runner.emit_system_log(
                                    f"[{tool.name}] 按适配器规则释放被占用的 Web 端口 {port} (PID={pid}, {pname})，杜绝端口漂移...",
                                    tool.id,
                                )
                                runner.terminate_process_tree(pid)
                                time.sleep(0.3)
                            except Exception:
                                pass
            except Exception:
                pass

    def sniff_and_sync_web_port(self, tool: ToolConfig, pid: int, runner: Any) -> None:
        """在工具启动后异步探测其实际监听的 Web 端口，按适配器规则自动自愈同步"""
        from gab.adapters.registry import adapter_registry

        adapter = adapter_registry.get_adapter(tool.adapter_id)
        candidates = adapter.get_detect_ports()
        ws_spec = adapter.spec.web_service
        if not candidates and not tool.web_ui_url and not (ws_spec and ws_spec.enabled):
            return

        def _worker():
            time.sleep(2.5)
            try:
                ports_found = self.collect_process_tree_listening_ports(pid)

                active_port = next((cand for cand in candidates if cand in ports_found), None)
                if not active_port and ports_found:
                    active_port = ports_found[0]

                if active_port and (tool.web_ui_url or (ws_spec and ws_spec.enabled and ws_spec.auto_sync_url)):
                    if tool.web_ui_url:
                        m = re.search(r":(\d+)", tool.web_ui_url)
                        if m:
                            old_port = int(m.group(1))
                            if old_port != active_port:
                                new_url = re.sub(r":\d+", f":{active_port}", tool.web_ui_url)
                                tool.web_ui_url = new_url
                                config_manager.patch_tool_fields(tool.id, web_ui_url=new_url)
                                runner.emit_system_log(
                                    f"[{tool.name}] 适配器自愈探测到实际 WebUI 端口为 {active_port} (原 {old_port})，已自动同步更新",
                                    tool.id,
                                )
                                runner.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "web_ui_url": new_url})
                    else:
                        tmpl = (ws_spec.default_web_url_template if ws_spec else "") or "http://127.0.0.1:{port}"
                        new_url = tmpl.replace("{port}", str(active_port))
                        tool.web_ui_url = new_url
                        config_manager.patch_tool_fields(tool.id, web_ui_url=new_url)
                        runner.emit_system_log(
                            f"[{tool.name}] 探测到实际 WebUI 端口 {active_port}，已自动填充 Web 地址: {new_url}",
                            tool.id,
                        )
                        runner.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "web_ui_url": new_url})
            except Exception:
                pass

        threading.Thread(target=_worker, daemon=True).start()

    @staticmethod
    def _build_url_with_port(base_url: str, port: int, template: str = "") -> str:
        if base_url:
            if re.search(r":\d+", base_url):
                return re.sub(r":\d+", f":{port}", base_url, count=1)
            return f"{base_url}:{port}"
        tmpl = template or "http://127.0.0.1:{port}"
        return tmpl.replace("{port}", str(port))

    def takeover_web_service(self, tool: ToolConfig, runner: Any, auto_start: bool = True) -> Dict[str, Any]:
        """探测、一键拉起并接管脚本卡片配置的本地 Web 服务（优先基于运行中进程 PID 反查实际端口）"""
        from gab.adapters.registry import adapter_registry

        adapter = adapter_registry.get_adapter(tool.adapter_id)
        launch_mode = adapter.get_web_launch_mode()
        ws_spec = adapter.spec.web_service
        url_template = (ws_spec.default_web_url_template if ws_spec else "") or "http://127.0.0.1:{port}"

        url = self.normalize_web_url(tool.web_ui_url)
        if not url:
            resolved_url, _ = adapter.resolve_web_service_endpoint(tool.root_dir)
            if resolved_url:
                url = resolved_url
                tool.web_ui_url = resolved_url
                config_manager.patch_tool_fields(tool.id, web_ui_url=resolved_url)
                runner.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "web_ui_url": resolved_url})

        _, configured_port = self.extract_host_port(url) if url else ("127.0.0.1", None)
        detect_ports = adapter.get_detect_ports()
        static_ports: List[int] = []
        for p in ([configured_port] if configured_port else []) + list(detect_ports):
            if p and p not in static_ports:
                static_ports.append(p)

        def _check_any_port(hint_pid: Optional[int] = None) -> Tuple[str, Optional[int], Dict[str, Any]]:
            active_pid, pid_ports = self._resolve_active_tool_endpoint(tool, runner)
            if not active_pid and hint_pid:
                pid_ports = self.collect_process_tree_listening_ports(hint_pid)
                if pid_ports:
                    active_pid = hint_pid

            ordered_ports: List[int] = []
            # 1. 优先探测归属于目标 tool_id 进程树的实际监听端口（精确支持多开与动态端口浮动）
            for p in pid_ports:
                if p in static_ports and p not in ordered_ports:
                    ordered_ports.append(p)
            for p in pid_ports:
                if p not in ordered_ports:
                    ordered_ports.append(p)
            # 2. 若进程树未命中（例如外部独立拉起但特征未完全匹配），回退静态候选端口
            for p in static_ports:
                if p not in ordered_ports:
                    ordered_ports.append(p)

            for cand_port in ordered_ports:
                cand_url = self._build_url_with_port(url, cand_port, url_template)
                info = self.probe_http_web_endpoint(cand_url, cand_port)
                if info["ready"]:
                    if not info.get("pid") and active_pid:
                        info["pid"] = active_pid
                    return cand_url, cand_port, info

            fallback_port = ordered_ports[0] if ordered_ports else configured_port
            fallback_url = self._build_url_with_port(url, fallback_port, url_template) if fallback_port else url
            return fallback_url, fallback_port, self.probe_http_web_endpoint(fallback_url, fallback_port)

        if not url and not (ws_spec and ws_spec.enabled):
            return {"success": False, "error": "该工具未配置 Web 地址或端口，请先在适配器探测或基础属性中设置"}

        def _build_ready_payload(active_url: str, active_port: Optional[int], probe: Dict[str, Any], already_running: bool) -> Dict[str, Any]:
            should_sync = bool(active_url) and active_url != url and (not url or (ws_spec and ws_spec.auto_sync_url))
            if should_sync:
                tool.web_ui_url = active_url
                config_manager.patch_tool_fields(tool.id, web_ui_url=active_url)
                runner.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "web_ui_url": active_url})
            prefix = f"{tool.name} Web 服务已在线并接管" if already_running else f"已拉起并接管 {tool.name} Web 服务"
            return {
                "success": True,
                "ready": True,
                "already_running": already_running,
                "managed_by_gab": runner.is_tool_running(tool.id),
                "launch_mode": launch_mode,
                "url": active_url,
                "port": active_port,
                "pid": probe["pid"],
                "embeddable": probe["embeddable"],
                "block_reason": probe["block_reason"],
                "message": prefix + (f" (PID={probe['pid']})" if probe["pid"] else ""),
            }

        active_url, active_port, probe = _check_any_port()
        if probe["ready"]:
            return _build_ready_payload(active_url, active_port, probe, already_running=True)

        if not auto_start:
            return {
                "success": True,
                "ready": False,
                "already_running": False,
                "managed_by_gab": runner.is_tool_running(tool.id),
                "launch_mode": launch_mode,
                "url": url,
                "port": configured_port,
                "pid": None,
                "embeddable": True,
                "block_reason": "",
                "message": f"{tool.name} Web 服务尚未启动",
            }

        launched_pid: Optional[int] = None
        if launch_mode == "cli":
            if not runner.is_tool_running(tool.id):
                start_res = runner.start_tool_async(
                    tool,
                    use_gui=False,
                    trigger_source="webui_takeover",
                    source_label="WebUI 接管",
                )
                if not start_res.get("success"):
                    return {"success": False, "error": start_res.get("error", "拉起 Web 后端服务失败")}
                launched_pid = start_res.get("pid")
        else:
            launch_res = runner.launch_tool_client(tool, background=True)
            if not launch_res.get("success"):
                return {"success": False, "error": launch_res.get("error", "拉起客户端失败")}
            launched_pid = launch_res.get("pid")

        deadline = time.time() + 8.0
        while time.time() < deadline:
            time.sleep(0.3)
            active_url, active_port, probe = _check_any_port(hint_pid=launched_pid)
            if probe["ready"]:
                return _build_ready_payload(active_url, active_port, probe, already_running=False)

        return {
            "success": True,
            "ready": False,
            "already_running": False,
            "managed_by_gab": runner.is_tool_running(tool.id),
            "launch_mode": launch_mode,
            "url": url,
            "port": configured_port,
            "pid": launched_pid,
            "embeddable": True,
            "block_reason": "",
            "message": f"已触发启动 {tool.name}，服务仍在初始化中，请稍候点击刷新",
        }

    def stop_web_service(self, tool: ToolConfig, runner: Any) -> Dict[str, Any]:
        """停止由 GAB 托管或归属该工具进程树的 Web 服务（绝不误杀同适配器其他多开实例或游戏）"""
        if runner.is_tool_running(tool.id):
            return runner.stop_tool(tool.id, reason="用户在 WebUI 面板点击停止服务", kill_game=False)

        active_pid, pid_ports = self._resolve_active_tool_endpoint(tool, runner)
        if active_pid and pid_ports:
            runner.terminate_process_tree(active_pid)
            port_text = ",".join(str(p) for p in pid_ports)
            runner.emit_system_log(f"已从 WebUI 面板停止 [{tool.name}] 进程树服务 (PID={active_pid}, 端口={port_text})", tool.id)
            runner.broadcast_event("process_refresh", {"tool_id": tool.id})
            return {"success": True, "message": f"已停止 {tool.name} Web 服务 (PID={active_pid})"}

        url = self.normalize_web_url(tool.web_ui_url)
        _, port = self.extract_host_port(url)
        pid = self.find_listening_pid_on_port(port) if port else None
        if pid:
            runner.terminate_process_tree(pid)
            runner.emit_system_log(f"已从 WebUI 面板停止 [{tool.name}] 监听端口 {port} 的服务进程 (PID={pid})", tool.id)
            runner.broadcast_event("process_refresh", {"tool_id": tool.id})
            return {"success": True, "message": f"已停止 {tool.name} Web 服务 (PID={pid})"}

        return {"success": False, "error": f"{tool.name} 当前未检测到活跃 Web 服务进程"}


web_takeover_service = WebTakeoverService()
