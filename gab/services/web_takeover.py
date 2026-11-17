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
from typing import Any, Dict, List, Optional, Tuple

import psutil

from gab.core.config import config_manager
from gab.core.models import ToolConfig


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
                        return int(conn.pid)
        except Exception:
            pass
        return None

    @staticmethod
    def is_tcp_port_open(host: str, port: int, timeout: float = 0.4) -> bool:
        if not port:
            return False
        probe_host = "127.0.0.1" if host in ("", "0.0.0.0", "::") else host
        try:
            with socket.create_connection((probe_host, int(port)), timeout=timeout):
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
                if int(getattr(he, "code", 500)) < 500:
                    http_responded = True
                embeddable, block_reason = cls._inspect_embed_headers(he.headers)
            except Exception:
                pass

        return {
            "ready": bool(http_responded),
            "pid": listening_pid,
            "embeddable": embeddable,
            "block_reason": block_reason,
        }

    def reclaim_tool_web_ports(self, tool: ToolConfig, runner: Any) -> None:
        """若目标工具绑定的适配器声明了 Web 服务，在启动前排他性回收其端口，防止端口漂移"""
        from gab.adapters.registry import adapter_registry

        adapter = adapter_registry.get_adapter(tool.adapter_id)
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

        curr_pid = os.getpid()
        for port in target_ports:
            try:
                for conn in psutil.net_connections(kind="tcp"):
                    if conn.laddr and conn.laddr.port == port and conn.status == psutil.CONN_LISTEN:
                        pid = conn.pid
                        if pid and pid != curr_pid:
                            try:
                                pname = psutil.Process(pid).name()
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
        if not candidates and not tool.web_ui_url:
            return

        def _worker():
            time.sleep(2.5)
            try:
                p = psutil.Process(pid)
                ports_found = [
                    conn.laddr.port
                    for conn in p.net_connections(kind="tcp")
                    if conn.status == psutil.CONN_LISTEN and conn.laddr
                ]
                if not ports_found:
                    for ch in p.children(recursive=True):
                        try:
                            for conn in ch.net_connections(kind="tcp"):
                                if conn.status == psutil.CONN_LISTEN and conn.laddr:
                                    ports_found.append(conn.laddr.port)
                        except Exception:
                            pass

                active_port = next((cand for cand in candidates if cand in ports_found), None)
                if not active_port and ports_found:
                    active_port = ports_found[0]

                ws_spec = adapter.spec.web_service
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

    def takeover_web_service(self, tool: ToolConfig, runner: Any, auto_start: bool = True) -> Dict[str, Any]:
        """探测、一键拉起并接管脚本卡片配置的本地 Web 服务"""
        from gab.adapters.registry import adapter_registry

        adapter = adapter_registry.get_adapter(tool.adapter_id)
        launch_mode = adapter.get_web_launch_mode()
        url = self.normalize_web_url(tool.web_ui_url)
        if not url:
            resolved_url, _ = adapter.resolve_web_service_endpoint(tool.root_dir)
            if resolved_url:
                url = resolved_url
                tool.web_ui_url = resolved_url
                config_manager.patch_tool_fields(tool.id, web_ui_url=resolved_url)
                runner.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "web_ui_url": resolved_url})

        if not url:
            return {"success": False, "error": "该工具未配置 Web 地址或端口，请先在适配器探测或基础属性中设置"}

        _host, port = self.extract_host_port(url)
        detect_ports = adapter.get_detect_ports()
        candidate_ports: List[int] = []
        for p in ([port] if port else []) + list(detect_ports):
            if p and p not in candidate_ports:
                candidate_ports.append(p)

        def _check_any_port() -> Tuple[str, Optional[int], Dict[str, Any]]:
            for cand_port in candidate_ports:
                cand_url = re.sub(r":\d+", f":{cand_port}", url, count=1) if re.search(r":\d+", url) else f"{url}:{cand_port}"
                info = self.probe_http_web_endpoint(cand_url, cand_port)
                if info["ready"]:
                    return cand_url, cand_port, info
            return url, port, self.probe_http_web_endpoint(url, port)

        def _build_ready_payload(active_url: str, active_port: Optional[int], probe: Dict[str, Any], already_running: bool) -> Dict[str, Any]:
            if active_url != url and adapter.spec.web_service and adapter.spec.web_service.auto_sync_url:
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
                "port": port,
                "pid": None,
                "embeddable": True,
                "block_reason": "",
                "message": f"{tool.name} Web 服务尚未启动",
            }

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
        else:
            launch_res = runner.launch_tool_client(tool, background=True)
            if not launch_res.get("success"):
                return {"success": False, "error": launch_res.get("error", "拉起客户端失败")}

        deadline = time.time() + 8.0
        while time.time() < deadline:
            time.sleep(0.3)
            active_url, active_port, probe = _check_any_port()
            if probe["ready"]:
                return _build_ready_payload(active_url, active_port, probe, already_running=False)

        return {
            "success": True,
            "ready": False,
            "already_running": False,
            "managed_by_gab": runner.is_tool_running(tool.id),
            "launch_mode": launch_mode,
            "url": url,
            "port": port,
            "pid": None,
            "embeddable": True,
            "block_reason": "",
            "message": f"已触发启动 {tool.name}，服务仍在初始化中，请稍候点击刷新",
        }

    def stop_web_service(self, tool: ToolConfig, runner: Any) -> Dict[str, Any]:
        """停止由 GAB 托管或监听在对应端口上的工具 Web 服务（绝不误杀关联游戏/模拟器）"""
        if runner.is_tool_running(tool.id):
            return runner.stop_tool(tool.id, reason="用户在 WebUI 面板点击停止服务", kill_game=False)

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
