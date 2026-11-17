# -*- coding: utf-8 -*-
"""
任务执行器、实时终端日志流与防卡死/防闪退监控引擎 (Task Runner & Watchdog Service)
核心职责（编排门面）：
1. 占位防重入与命令行/环境变量构造
2. 进程树管理与 WebUI 端口守卫（回收与嗅探）
3. 编排游戏环境准备 (game_env_manager) 与日志/Watchdog 监控 (log_watchdog)
4. 异常报告生成与 WebSocket 事件广播
"""

import os
import re
import time
import socket
import subprocess
import threading
import urllib.request
import urllib.parse
import urllib.error
from datetime import datetime
from typing import Dict, List, Optional, Callable, Any, Tuple
import psutil

from gab.core.models import (
    ToolConfig,
    GameEntry,
    AnomalyReport,
    TaskRunRecord,
    OnStuckPolicy,
    OnRetryGameAction,
)
from gab.core.config import config_manager, LOGS_DIR
from gab.core.win_utils import (
    DETACHED_FLAGS,
    GENERIC_SHELL_EXES,
    NO_WINDOW_FLAGS,
    decode_console_bytes,
    is_user_admin,
    resolve_tool_python,
    resolve_tool_executable_path,
    resolve_ahk_executable,
    resolve_shortcut_target,
)
from gab.services.game_env import game_env_manager
from gab.services.log_watchdog import (
    ActiveProcessContext,
    external_log_tail_loop,
    finish_resident_process,
    monitor_active_context,
    run_post_log_self_check,
    stdout_reader_loop,
)
from gab.services.process_monitor import KNOWN_EMULATOR_EXES, process_monitor_service


class RunnerService:
    """统一管理所有第三方工具的启动、终端流、Web UI 辅助进程与防卡死监控"""

    def __init__(self):
        self.active_contexts: Dict[str, ActiveProcessContext] = {}
        self.global_logs: List[str] = []
        self._listeners: List[Callable[[dict], None]] = []
        self._lock = threading.RLock()

    def add_ws_listener(self, cb: Callable[[dict], None]):
        with self._lock:
            self._listeners.append(cb)

    def remove_ws_listener(self, cb: Callable[[dict], None]):
        with self._lock:
            if cb in self._listeners:
                self._listeners.remove(cb)

    def broadcast_event(self, event_type: str, payload: Any):
        msg = {
            "type": event_type,
            "timestamp": datetime.now().strftime("%H:%M:%S"),
            "data": payload,
        }
        with self._lock:
            if event_type == "log" and isinstance(payload, dict) and "line" in payload:
                self.global_logs.append(payload["line"])
                if len(self.global_logs) > 2000:
                    self.global_logs = self.global_logs[-2000:]
            listeners = list(self._listeners)

        for cb in listeners:
            try:
                cb(msg)
            except Exception:
                pass

    def emit_system_log(self, text: str, tool_id: str = "system"):
        ts_str = datetime.now().strftime("%H:%M:%S")
        line = f"[{ts_str}] [GAB系统] {text}"
        self.broadcast_event("log", {"tool_id": tool_id, "line": line})

        with self._lock:
            if tool_id and tool_id in self.active_contexts:
                target_contexts = [self.active_contexts[tool_id]]
            else:
                target_contexts = list(self.active_contexts.values())

        for ctx in target_contexts:
            if ctx and ctx.run_record and ctx.run_record.log_file:
                ctx.write_raw_log_line(line)

    def is_tool_running(self, tool_id: str) -> bool:
        with self._lock:
            ctx = self.active_contexts.get(tool_id)
            if not ctx or not ctx.is_active or ctx.stop_requested:
                return False
            if ctx.phase == "preparing" or ctx.is_dry_run:
                return True
            if ctx.process and ctx.process.poll() is None:
                return True
            if ctx.adopted_pid and psutil.pid_exists(ctx.adopted_pid):
                return True
            return False

    @staticmethod
    def _compute_max_attempts(tool: ToolConfig, dry_run: bool) -> int:
        wd = tool.watchdog
        if dry_run or not wd.enabled or wd.on_stuck_policy == OnStuckPolicy.IGNORE:
            return 1
        if wd.on_stuck_policy == OnStuckPolicy.RETRY_TASK:
            return 1 + max(1, int(wd.max_retries or 1))
        return 1 + max(0, int(wd.max_retries or 0))

    def try_reserve_tool(
        self,
        tool: ToolConfig,
        use_gui: bool = False,
        dry_run: bool = False,
        max_attempts: int = 1,
        trigger_source: str = "manual",
        source_id: str = "",
        source_label: str = "",
    ) -> Optional[ActiveProcessContext]:
        """原子占用工具执行槽位，防止准备期并发重入，并允许在准备期随时响应终止"""
        with self._lock:
            existing = self.active_contexts.get(tool.id)
            if existing and existing.is_active and not existing.stop_requested:
                return None

            placeholder_rec = TaskRunRecord(
                tool_id=tool.id,
                tool_name=tool.name,
                start_time=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                status="running",
                command_line="",
                log_file="",
            )
            ctx = ActiveProcessContext(
                tool=tool,
                run_record=placeholder_rec,
                process=None,
                use_gui=use_gui,
                is_dry_run=dry_run,
                attempt=1,
                max_attempts=max_attempts,
                trigger_source=trigger_source,
                source_id=source_id,
                source_label=source_label,
                run_kind=("service" if trigger_source == "webui_takeover" else "task"),
            )
            ctx.phase = "preparing"
            ctx.mode_label = (
                "沙盒演练" if dry_run else ("Web 服务托管" if ctx.run_kind == "service" else "准备环境中")
            )
            self.active_contexts[tool.id] = ctx
            return ctx

    def start_tool_async(
        self,
        tool: ToolConfig,
        override_args: str = "",
        use_gui: bool = False,
        dry_run: bool = False,
        trigger_source: str = "manual",
        source_id: str = "",
        source_label: str = "",
    ) -> Dict[str, Any]:
        """原子抢占槽位后异步拉起任务，彻底杜绝连点或定时并发重入"""
        max_attempts = self._compute_max_attempts(tool, dry_run)
        reserved = self.try_reserve_tool(
            tool,
            use_gui=use_gui,
            dry_run=dry_run,
            max_attempts=max_attempts,
            trigger_source=trigger_source,
            source_id=source_id,
            source_label=source_label,
        )
        if not reserved:
            return {"success": False, "error": f"{tool.name} 当前已在运行或准备中"}

        self.broadcast_event("monitor_tick", self.get_running_tools_summary())
        t = threading.Thread(
            target=self.run_tool_sync,
            args=(tool, override_args, use_gui, dry_run, reserved),
            daemon=True,
        )
        t.start()
        return {"success": True, "message": f"已启动 {tool.name}"}

    def get_running_tools_summary(self) -> Dict[str, Any]:
        with self._lock:
            res = {}
            now = time.time()
            for tid, ctx in list(self.active_contexts.items()):
                elapsed = now - ctx.start_ts
                idle_sec = now - ctx.last_output_ts
                wd = ctx.tool.watchdog
                game = config_manager.get_game(ctx.tool.game_id) if ctx.tool.game_id else None
                if game:
                    policy = game_env_manager.resolve_game_policy(game, ctx.tool)
                    if policy.get("platform") == "emulator":
                        target_label = f"{game.name} · 模拟器 #{policy.get('emu_index', 0)}"
                    else:
                        target_label = f"{game.name} · PC"
                else:
                    target_label = ctx.tool.game_name or "未绑定游戏"
                _, web_port = self._extract_host_port(self._normalize_web_url(ctx.tool.web_ui_url))
                res[tid] = {
                    "tool_id": tid,
                    "tool_name": ctx.tool.name,
                    "game_name": game.name if game else ctx.tool.game_name,
                    "target_label": target_label,
                    "run_id": ctx.run_record.run_id,
                    "phase": ctx.phase,
                    "pid": ctx.adopted_pid or (ctx.process.pid if ctx.process else 0),
                    "adopted_pid": ctx.adopted_pid,
                    "elapsed_seconds": round(elapsed, 1),
                    "idle_seconds": round(idle_sec, 1),
                    "max_duration_seconds": (wd.max_duration_minutes * 60) if (ctx.run_kind != "service" and wd.enabled and wd.max_duration_minutes > 0) else 0,
                    "log_idle_limit_seconds": (wd.log_idle_minutes * 60) if (ctx.run_kind != "service" and wd.enabled and wd.log_idle_minutes > 0) else 0,
                    "attempt": ctx.attempt,
                    "max_attempts": ctx.max_attempts,
                    "mode_label": ctx.mode_label,
                    "run_kind": ctx.run_kind,
                    "web_port": web_port,
                    "trigger_source": ctx.trigger_source,
                    "source_id": ctx.source_id,
                    "source_label": ctx.source_label,
                    "log_channel_mode": ctx.log_channel_mode,
                    "game_alive": ctx.game_alive,
                    "game_status_label": ctx.game_status_label,
                    "game_crashed": ctx.game_crashed,
                    "command_line": ctx.run_record.command_line,
                    "use_gui": ctx.use_gui,
                }
            return res

    def send_stdin(self, tool_id: str, text: str) -> Dict[str, Any]:
        """向正在运行的第三方脚本终端发送键盘输入 (如回车确认或菜单序号)"""
        with self._lock:
            ctx = self.active_contexts.get(tool_id)
        if not ctx or not ctx.process or ctx.process.poll() is not None:
            return {"success": False, "error": "该工具当前未在运行状态"}
        try:
            if ctx.process.stdin:
                payload = (text + "\n").encode("utf-8")
                ctx.process.stdin.write(payload)
                ctx.process.stdin.flush()
                line = ctx.append_log(f">>> [终端输入] {text}")
                self.broadcast_event("log", {"tool_id": tool_id, "line": line})
                return {"success": True}
            return {"success": False, "error": "当前进程未开放标准输入流"}
        except Exception as e:
            return {"success": False, "error": str(e)}

    def terminate_process_tree(self, pid: int, also_kill_names: Optional[List[str]] = None):
        """强制递归清理进程树及其派生的所有子进程，以及关联的游戏/模拟器进程"""
        if pid and pid > 0:
            if os.name == "nt":
                try:
                    subprocess.run(f"taskkill /F /T /PID {pid}", shell=True, capture_output=True, creationflags=NO_WINDOW_FLAGS)
                except Exception:
                    pass

            try:
                parent = psutil.Process(pid)
                for child in parent.children(recursive=True):
                    try:
                        child.kill()
                    except Exception:
                        pass
                parent.kill()
            except psutil.NoSuchProcess:
                pass
            except Exception as e:
                self.emit_system_log(f"清理进程树 (PID={pid}) 时遇到异常: {e}")

        if also_kill_names:
            target_clean = [n.strip() for n in also_kill_names if n and n.strip()]
            for name in target_clean:
                if os.name == "nt":
                    try:
                        subprocess.run(f'taskkill /F /IM "{name}"', shell=True, capture_output=True, creationflags=NO_WINDOW_FLAGS)
                    except Exception:
                        pass

            target_lower = {n.lower() for n in target_clean}
            for proc in psutil.process_iter(["pid", "name"]):
                try:
                    pname = (proc.info.get("name") or "").lower()
                    if pname in target_lower:
                        self.emit_system_log(f"已强制终止关联游戏/模拟器进程: {proc.info.get('name')} (PID={proc.info.get('pid')})")
                        proc.kill()
                except Exception:
                    pass

    def _reclaim_tool_web_ports(self, tool: ToolConfig):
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
                                self.emit_system_log(
                                    f"[{tool.name}] 按适配器规则释放被占用的 Web 端口 {port} (PID={pid}, {pname})，杜绝端口漂移...",
                                    tool.id,
                                )
                                self.terminate_process_tree(pid)
                                time.sleep(0.3)
                            except Exception:
                                pass
            except Exception:
                pass

    def _sniff_and_sync_web_port(self, tool: ToolConfig, pid: int):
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

                if active_port and (tool.web_ui_url or (adapter.spec.web_service and adapter.spec.web_service.enabled and adapter.spec.web_service.auto_sync_url)):
                    if tool.web_ui_url:
                        m = re.search(r":(\d+)", tool.web_ui_url)
                        if m:
                            old_port = int(m.group(1))
                            if old_port != active_port:
                                new_url = re.sub(r":\d+", f":{active_port}", tool.web_ui_url)
                                tool.web_ui_url = new_url
                                config_manager.upsert_tool(tool)
                                self.emit_system_log(
                                    f"[{tool.name}] 适配器自愈探测到实际 WebUI 端口为 {active_port} (原 {old_port})，已自动同步更新",
                                    tool.id,
                                )
                                self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "web_ui_url": new_url})
                    else:
                        tmpl = (adapter.spec.web_service.default_web_url_template if adapter.spec.web_service else "") or "http://127.0.0.1:{port}"
                        new_url = tmpl.replace("{port}", str(active_port))
                        tool.web_ui_url = new_url
                        config_manager.upsert_tool(tool)
                        self.emit_system_log(
                            f"[{tool.name}] 探测到实际 WebUI 端口 {active_port}，已自动填充 Web 地址: {new_url}",
                            tool.id,
                        )
                        self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "web_ui_url": new_url})
            except Exception:
                pass

        threading.Thread(target=_worker, daemon=True).start()

    def stop_tool(self, tool_id: str, reason: str = "用户手动终止", kill_game: bool = True) -> Dict[str, Any]:
        """终止指定工具运行（含准备期中断），并按参数决定是否同步查杀其所属游戏/模拟器进程"""
        with self._lock:
            ctx = self.active_contexts.get(tool_id)

        tool = ctx.tool if ctx else config_manager.get_tool(tool_id)
        if not tool:
            return {"success": False, "error": f"未找到工具配置: {tool_id}"}

        from gab.adapters.registry import adapter_registry
        adapter = adapter_registry.get_adapter(tool.adapter_id)
        if not adapter.requires_game_env() or (ctx and ctx.run_kind == "service"):
            kill_game = False

        game = config_manager.get_game(tool.game_id) if tool.game_id else None
        policy = game_env_manager.resolve_game_policy(game, tool)

        kill_names = set()
        if kill_game:
            is_emu_with_dir = (
                game is not None
                and getattr(game, "platform", "") == "emulator"
                and bool(policy.get("emu_dir"))
            )
            for p_name in policy.get("game_procs", []):
                if is_emu_with_dir and p_name.lower() in KNOWN_EMULATOR_EXES:
                    continue
                kill_names.add(p_name)
            for pth in (tool.cli_exec_path, tool.gui_exec_path):
                if pth:
                    bname = os.path.basename(pth)
                    if bname.lower().endswith(".exe") and bname.lower() not in GENERIC_SHELL_EXES:
                        kill_names.add(bname)

        pid = 0
        if ctx:
            was_preparing = ctx.phase == "preparing"
            ctx.stop_requested = True
            ctx.phase = "finishing"
            ctx.mode_label = "正在停止..."
            line = ctx.append_log(
                f"收到终止指令: {reason}，正在{'中止前置准备' if was_preparing else '清理脚本'}{'与关联游戏' if kill_game else ''}进程..."
            )
            self.broadcast_event("log", {"tool_id": tool_id, "line": line})
            self.broadcast_event("monitor_tick", self.get_running_tools_summary())
            if ctx.adopted_pid and psutil.pid_exists(ctx.adopted_pid):
                pid = ctx.adopted_pid
            elif ctx.process and ctx.process.poll() is None:
                pid = ctx.process.pid

        self.terminate_process_tree(pid, also_kill_names=list(kill_names) if kill_names else None)

        if kill_game and game and getattr(game, "platform", "") == "emulator" and policy.get("emu_dir"):
            game_env_manager.close_emulator_dir(policy["emu_dir"], policy.get("emu_index", 0), emit_log=self.emit_system_log)

        self.emit_system_log(f"已终止 [{tool.name}] {'脚本及关联游戏进程' if kill_game else '脚本进程'}", tool_id)
        return {"success": True, "message": f"已终止 {tool.name}"}

    @staticmethod
    def _interruptible_sleep(ctx: Optional[ActiveProcessContext], seconds: float) -> bool:
        """可被 stop_requested 随时打断的休眠；若被终止则返回 False"""
        end_ts = time.time() + max(0.0, float(seconds))
        while time.time() < end_ts:
            if ctx and ctx.stop_requested:
                return False
            time.sleep(min(0.5, max(0.05, end_ts - time.time())))
        return not (ctx and ctx.stop_requested)

    @staticmethod
    def _preflight_check(tool: ToolConfig, exec_path: str, dry_run: bool) -> Optional[str]:
        """启动前体检：严格区分沙盒演练与真实运行，校验路径与管理员权限"""
        if dry_run:
            return None
        if not exec_path:
            return "未配置可执行程序路径，请先绑定脚本路径或点击「模拟演练」"
        if not os.path.exists(exec_path):
            return f"目标可执行程序不存在，已阻止静默假跑: {exec_path}"
        if getattr(tool, "require_admin", False) and not is_user_admin():
            return f"工具 [{tool.name}] 要求以管理员权限运行，当前 GAB 为普通权限，请以管理员身份重启 GAB 后再试"
        return None

    def _build_launch_command(
        self,
        tool: ToolConfig,
        exec_path: str,
        args_str: str,
        default_cwd: str,
    ) -> Tuple[Any, Dict[str, str], str, str]:
        """按脚本类型解析独立环境解释器或宿主，注入无缓冲与适配器环境变量"""
        from gab.adapters.registry import adapter_registry
        adapter = adapter_registry.get_adapter(tool.adapter_id)
        env = adapter.build_runtime_env(tool.root_dir, os.environ.copy())
        env.pop("__PYVENV_LAUNCHER__", None)
        env["PYTHONUNBUFFERED"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"

        target_path = exec_path
        final_args = args_str
        cwd = default_cwd
        ext = os.path.splitext(target_path)[1].lower()
        bname = os.path.basename(target_path).lower()

        if ext == ".lnk":
            sc_target, sc_args, sc_dir = resolve_shortcut_target(target_path)
            if not sc_target or not os.path.exists(sc_target):
                raise FileNotFoundError(f"无法解析快捷方式或目标不存在: {exec_path}")
            target_path = sc_target
            if not final_args and sc_args:
                final_args = sc_args
            if sc_dir and os.path.exists(sc_dir):
                cwd = sc_dir
            ext = os.path.splitext(target_path)[1].lower()

        if ext == ".py":
            py_runner = resolve_tool_python(tool.root_dir, prefer_windowless=False)
            full_cmd = f'"{py_runner}" -u "{target_path}" {final_args}'.strip()
        elif bname in ("python.exe", "pythonw.exe"):
            full_cmd = f'"{target_path}" {final_args}'.strip()
        elif ext in (".bat", ".cmd"):
            inner = f'"{target_path}" {final_args}'.strip()
            full_cmd = f'cmd.exe /d /c "{inner}"'
        elif ext == ".ahk":
            ahk_exe = resolve_ahk_executable()
            if not ahk_exe:
                raise FileNotFoundError("系统未找到 AutoHotkey 解释器 (AutoHotkey.exe / AutoHotkey64.exe)，无法托管 .ahk 脚本")
            full_cmd = f'"{ahk_exe}" "{target_path}" {final_args}'.strip()
        else:
            full_cmd = f'"{target_path}" {final_args}'.strip()

        return full_cmd, env, cwd, full_cmd

    def run_tool_sync(
        self,
        tool: ToolConfig,
        override_args: str = "",
        use_gui: bool = False,
        dry_run: bool = False,
        reserved_ctx: Optional[ActiveProcessContext] = None,
        trigger_source: str = "manual",
        source_id: str = "",
        source_label: str = "",
    ) -> TaskRunRecord:
        """同步阻塞执行单个工具并全程挂载双层监控与自愈重试"""
        max_attempts = self._compute_max_attempts(tool, dry_run)
        ctx = reserved_ctx or self.try_reserve_tool(
            tool,
            use_gui=use_gui,
            dry_run=dry_run,
            max_attempts=max_attempts,
            trigger_source=trigger_source,
            source_id=source_id,
            source_label=source_label,
        )
        if ctx is None:
            rec = TaskRunRecord(
                tool_id=tool.id,
                tool_name=tool.name,
                start_time=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                end_time=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                status="failed",
                command_line="",
                log_file="",
            )
            self.emit_system_log(f"[{tool.name}] 跳过重复启动：该工具当前已在运行或准备中。", tool.id)
            return rec

        raw_exec_path = tool.gui_exec_path if (use_gui and tool.gui_exec_path) else (tool.cli_exec_path or tool.gui_exec_path)
        exec_path = resolve_tool_executable_path(raw_exec_path, tool.root_dir, prefer_windowless=use_gui)
        from gab.adapters.registry import adapter_registry
        requires_game_env = (
            adapter_registry.get_adapter(tool.adapter_id).requires_game_env()
            and ctx.run_kind != "service"
        )
        game = config_manager.get_game(tool.game_id) if (tool.game_id and requires_game_env) else None
        wd = tool.watchdog
        last_record: Optional[TaskRunRecord] = None
        last_meta: Dict[str, Any] = {}

        try:
            preflight_err = self._preflight_check(tool, exec_path, dry_run)
            if preflight_err:
                now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                rec = TaskRunRecord(
                    tool_id=tool.id,
                    tool_name=tool.name,
                    start_time=now_str,
                    end_time=now_str,
                    status="failed",
                    command_line=f'"{exec_path}"'.strip(),
                    log_file="",
                )
                tool.last_run_time = now_str
                tool.last_status = "error"
                config_manager.add_history_record(rec)
                config_manager.upsert_tool(tool)
                self.emit_system_log(f"[启动前体检拦截] {preflight_err}", tool.id)
                self._handle_anomaly(
                    tool=tool,
                    record=rec,
                    anomaly_type="start_failed",
                    summary=preflight_err,
                    runtime_sec=0.0,
                    exit_code=-1,
                    tail_logs=[preflight_err],
                )
                self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": rec.model_dump()})
                return rec

            if not dry_run and requires_game_env:
                self.broadcast_event("monitor_tick", self.get_running_tools_summary())
                ok = game_env_manager.prepare_game_environment(
                    game, tool, force_restart=False, ctx=ctx,
                    emit_log=self.emit_system_log,
                    interruptible_sleep=self._interruptible_sleep,
                    terminate_fn=self.terminate_process_tree,
                )
                if not ok or ctx.stop_requested:
                    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                    rec = TaskRunRecord(
                        tool_id=tool.id,
                        tool_name=tool.name,
                        start_time=now_str,
                        end_time=now_str,
                        status="terminated",
                        command_line=f'"{exec_path}"',
                        log_file="",
                    )
                    tool.last_status = "idle"
                    config_manager.add_history_record(rec)
                    config_manager.upsert_tool(tool)
                    self.emit_system_log(f"[{tool.name}] 在准备环境阶段已手动取消启动。", tool.id)
                    self.broadcast_event("status_change", {"tool_id": tool.id, "status": "idle", "record": rec.model_dump()})
                    return rec

            attempt = 0
            while attempt < max_attempts:
                attempt += 1
                if attempt > 1:
                    if ctx.stop_requested or ctx.run_kind == "service":
                        break
                    ctx.phase = "preparing"
                    ctx.mode_label = f"准备重试 ({attempt - 1}/{max_attempts - 1})"
                    self.broadcast_event("monitor_tick", self.get_running_tools_summary())

                    game_crashed = bool(last_meta.get("game_crashed"))
                    game_alive = game_env_manager.check_game_alive(game, tool) if requires_game_env else None
                    policy = game_env_manager.resolve_game_policy(game, tool)
                    retry_action = wd.on_retry_game_action.value if hasattr(wd.on_retry_game_action, "value") else str(wd.on_retry_game_action)

                    if requires_game_env and (game_crashed or retry_action == OnRetryGameAction.RESTART_GAME.value or (game_alive is False and policy["pre_start"])):
                        self.emit_system_log(
                            f"[{tool.name}] 第 {attempt - 1}/{max_attempts - 1} 次重试：重建游戏环境后重启脚本...",
                            tool.id,
                        )
                        if not game_env_manager.prepare_game_environment(
                            game, tool, force_restart=True, ctx=ctx,
                            emit_log=self.emit_system_log,
                            interruptible_sleep=self._interruptible_sleep,
                            terminate_fn=self.terminate_process_tree,
                        ):
                            break
                    else:
                        self.emit_system_log(
                            f"[{tool.name}] 第 {attempt - 1}/{max_attempts - 1} 次重试：维持游戏运行，3 秒后仅重启脚本...",
                            tool.id,
                        )
                        if not self._interruptible_sleep(ctx, 3.0):
                            break

                last_record, last_meta = self._execute_single_attempt_internal(
                    tool=tool,
                    override_args=override_args,
                    use_gui=use_gui,
                    dry_run=dry_run,
                    attempt=attempt,
                    max_attempts=max_attempts,
                    game=game,
                    ctx=ctx,
                )
                if last_record.status in ("completed", "terminated"):
                    break

            if last_record and not dry_run and game and requires_game_env and last_record.status != "terminated":
                ctx.phase = "finishing"
                ctx.mode_label = "收尾清理中"
                self.broadcast_event("monitor_tick", self.get_running_tools_summary())
                try:
                    game_env_manager.apply_game_post_policy(
                        game, last_record.status, tool=tool,
                        emit_log=self.emit_system_log,
                        terminate_fn=self.terminate_process_tree,
                    )
                except Exception as e:
                    self.emit_system_log(f"执行游戏级进程策略联动提示: {e}", tool.id)

            return last_record or ctx.run_record
        finally:
            ctx.is_active = False
            ctx.close_log_file()
            with self._lock:
                if self.active_contexts.get(tool.id) is ctx:
                    self.active_contexts.pop(tool.id, None)
            self.broadcast_event("monitor_tick", self.get_running_tools_summary())
            self.broadcast_event("process_refresh", {"tool_id": tool.id})

    def _reset_context_for_attempt(
        self,
        ctx: ActiveProcessContext,
        record: TaskRunRecord,
        process: Optional[subprocess.Popen],
        use_gui: bool,
        is_dry_run: bool,
        attempt: int,
        max_attempts: int,
    ):
        """复用外层占位上下文并重置单次尝试的运行态字段"""
        ctx.close_log_file()
        with ctx.lock:
            ctx.run_record = record
            ctx.process = process
            ctx.use_gui = use_gui
            ctx.is_dry_run = is_dry_run
            ctx.attempt = attempt
            ctx.max_attempts = max_attempts
            ctx.start_ts = time.time()
            ctx.last_output_ts = time.time()
            ctx.anomaly_triggered = None
            ctx.is_active = True
            ctx.phase = "running"
            ctx.adopted_pid = None
            ctx.mode_label = (
                "沙盒演练" if is_dry_run else (
                    "Web 服务托管" if ctx.run_kind == "service" else ("GUI模式" if use_gui else "直连")
                )
            )
            ctx.log_channel_mode = "仅控制台"
            ctx.game_ever_alive = False
            ctx.game_alive = None
            ctx.game_status_label = ""
            ctx.game_missing_since = None
            ctx.game_crashed = False
            ctx.log_event = None
            ctx.log_event_reason = ""
            ctx.log_event_ts = 0.0
            ctx.done_detected_ts = None
            ctx.done_detected_reason = ""
            ctx.blocked_candidate_ts = None
            ctx.blocked_candidate_reason = ""
            ctx.matched_blocked_lines = []
            ctx.completed_early_by_watchdog = False

    def _execute_single_attempt_internal(
        self,
        tool: ToolConfig,
        override_args: str,
        use_gui: bool,
        dry_run: bool,
        attempt: int = 1,
        max_attempts: int = 1,
        game: Optional[GameEntry] = None,
        ctx: Optional[ActiveProcessContext] = None,
    ) -> Tuple[TaskRunRecord, Dict[str, Any]]:
        start_dt = datetime.now()
        log_filename = f"{start_dt.strftime('%Y%m%d_%H%M%S')}_{tool.id}.log"

        raw_exec_path = tool.gui_exec_path if (use_gui and tool.gui_exec_path) else (tool.cli_exec_path or tool.gui_exec_path)
        exec_path = resolve_tool_executable_path(raw_exec_path, tool.root_dir, prefer_windowless=use_gui)
        args_str = override_args if override_args != "" else (tool.gui_args if use_gui else tool.cli_args)

        is_simulated = bool(dry_run)
        log_filepath = str(LOGS_DIR / log_filename) if not is_simulated else ""
        cmd_display = f'"{exec_path}" {args_str}'.strip() if not is_simulated else f"[模拟演练模式] {tool.name} {args_str}"

        record = TaskRunRecord(
            tool_id=tool.id,
            tool_name=tool.name,
            start_time=start_dt.strftime("%Y-%m-%d %H:%M:%S"),
            status="running",
            command_line=cmd_display,
            log_file=log_filepath,
        )
        if not is_simulated:
            config_manager.add_history_record(record)

        tool.last_run_time = record.start_time
        tool.last_status = "running"
        config_manager.upsert_tool(tool)
        self.broadcast_event("status_change", {"tool_id": tool.id, "status": "running", "record": record.model_dump()})

        if is_simulated:
            return self._run_simulated_process(tool, record, exec_path, ctx=ctx), {"game_crashed": False}

        if game is None and tool.game_id and (not ctx or ctx.run_kind != "service"):
            game = config_manager.get_game(tool.game_id)

        default_cwd = tool.root_dir if (tool.root_dir and os.path.exists(tool.root_dir)) else os.path.dirname(exec_path)
        try:
            full_cmd, proc_env, cwd, cmd_text = self._build_launch_command(tool, exec_path, args_str, default_cwd)
            pre_existing_pid = process_monitor_service.find_existing_instance_pid(exec_path, tool=tool)
            if pre_existing_pid:
                self.emit_system_log(
                    f"[{tool.name}] 启动前检测到残留同路径运行实例 (PID={pre_existing_pid})，正在强制终止以防多开冲突与端口占用...",
                    tool.id,
                )
                self.terminate_process_tree(pre_existing_pid)
                time.sleep(0.5)

            self._reclaim_tool_web_ports(tool)

            proc = subprocess.Popen(
                full_cmd,
                cwd=cwd,
                env=proc_env,
                shell=False,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                bufsize=0,
                creationflags=(0 if use_gui else NO_WINDOW_FLAGS),
            )

            if tool.web_ui_url:
                self._sniff_and_sync_web_port(tool, proc.pid)
        except Exception as e:
            record.status = "failed"
            record.end_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            tool.last_status = "error"
            config_manager.add_history_record(record)
            config_manager.upsert_tool(tool)
            self._handle_anomaly(
                tool=tool,
                record=record,
                anomaly_type="start_failed",
                summary=f"进程启动失败: {e}",
                runtime_sec=0.0,
                exit_code=-1,
                tail_logs=[f"Command: {cmd_display}", f"Error: {e}"],
            )
            self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": record.model_dump()})
            return record, {"game_crashed": False}

        own_ctx = ctx is None
        if ctx is None:
            ctx = ActiveProcessContext(
                tool=tool,
                run_record=record,
                process=proc,
                use_gui=use_gui,
                is_dry_run=False,
                attempt=attempt,
                max_attempts=max_attempts,
            )
            ctx.phase = "running"
            ctx.mode_label = "GUI模式" if use_gui else "直连"
            with self._lock:
                self.active_contexts[tool.id] = ctx
        else:
            self._reset_context_for_attempt(ctx, record, proc, use_gui, False, attempt, max_attempts)

        attempt_prefix = f" [重试 {attempt - 1}/{max_attempts - 1}]" if attempt > 1 else ""
        init_line = ctx.append_log(f"已启动任务{attempt_prefix} (PID={proc.pid})，命令: {cmd_text}")
        self.broadcast_event("log", {"tool_id": tool.id, "line": init_line})
        self.broadcast_event("process_refresh", {"tool_id": tool.id, "pid": proc.pid})
        self.broadcast_event("monitor_tick", self.get_running_tools_summary())

        stdout_thread = threading.Thread(target=stdout_reader_loop, args=(ctx, self.broadcast_event), daemon=True)
        stdout_thread.start()
        ext_log_thread = threading.Thread(target=external_log_tail_loop, args=(ctx, self.broadcast_event), daemon=True)
        ext_log_thread.start()

        on_tick = lambda: self.broadcast_event("monitor_tick", self.get_running_tools_summary())
        on_finish_resident = lambda c: finish_resident_process(c, self.broadcast_event, self.terminate_process_tree)

        monitor_active_context(
            ctx=ctx,
            is_proc_alive_fn=lambda: proc.poll() is None,
            game=game,
            check_alive_fn=game_env_manager.check_game_alive,
            on_stuck_fn=self._trigger_stuck_handling,
            on_finish_resident_fn=on_finish_resident,
            on_tick_fn=on_tick,
            broadcast_fn=self.broadcast_event,
        )

        stdout_thread.join(timeout=1.0)
        exit_code = proc.poll()
        runtime_sec = round(time.time() - ctx.start_ts, 2)

        wd = tool.watchdog
        if (
            not ctx.stop_requested
            and not ctx.anomaly_triggered
            and not ctx.completed_early_by_watchdog
            and exit_code == 0
            and runtime_sec < max(3, wd.min_runtime_seconds)
        ):
            adopted_pid = process_monitor_service.find_existing_instance_pid(exec_path, exclude_pid=proc.pid, tool=tool)
            if adopted_pid:
                try:
                    existing_proc = psutil.Process(adopted_pid)
                except Exception:
                    existing_proc = None

                if existing_proc and existing_proc.is_running():
                    ctx.adopted_pid = adopted_pid
                    ctx.mode_label = f"单实例接管 (PID={adopted_pid})"
                    adopt_line = ctx.append_log(
                        f"[单实例联动] 检测到同路径活跃主程序 (PID={adopted_pid})，已精确接管持续跟踪..."
                    )
                    self.broadcast_event("log", {"tool_id": tool.id, "line": adopt_line})
                    self.broadcast_event("monitor_tick", self.get_running_tools_summary())

                    monitor_active_context(
                        ctx=ctx,
                        is_proc_alive_fn=lambda: existing_proc.is_running(),
                        game=game,
                        check_alive_fn=game_env_manager.check_game_alive,
                        on_stuck_fn=self._trigger_stuck_handling,
                        on_finish_resident_fn=on_finish_resident,
                        on_tick_fn=on_tick,
                        broadcast_fn=self.broadcast_event,
                    )

                    runtime_sec = round(time.time() - ctx.start_ts, 2)
                    try:
                        rc = existing_proc.wait(timeout=0.2)
                        exit_code = rc if isinstance(rc, int) else 0
                    except Exception:
                        exit_code = 0

        ctx.phase = "finishing"
        ctx.is_active = False
        ext_log_thread.join(timeout=2.0)
        for stream in (proc.stdin, proc.stdout):
            if stream:
                try:
                    stream.close()
                except Exception:
                    pass

        if own_ctx:
            with self._lock:
                if self.active_contexts.get(tool.id) is ctx:
                    self.active_contexts.pop(tool.id, None)

        record.end_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        record.duration_seconds = runtime_sec
        record.exit_code = exit_code

        from gab.adapters.registry import adapter_registry
        contract = adapter_registry.get_adapter(tool.adapter_id).get_log_contract()
        success_codes = set(getattr(wd, "success_exit_codes", None) or [0]) | set(contract.get("success_exit_codes") or [0])

        if ctx.run_kind == "service":
            if ctx.stop_requested:
                record.status = "terminated"
                tool.last_status = "idle"
                end_line = ctx.append_log(f"[Web服务] 服务已停止 (运行时长 {runtime_sec}s)")
                self.broadcast_event("log", {"tool_id": tool.id, "line": end_line})
            elif exit_code is not None and exit_code not in success_codes:
                record.status = "failed"
                tool.last_status = "error"
                err_line = ctx.append_log(f"[Web服务] 服务进程退出 (ExitCode={exit_code}, 运行时长 {runtime_sec}s)")
                self.broadcast_event("log", {"tool_id": tool.id, "line": err_line})
            else:
                record.status = "completed"
                tool.last_status = "idle"
                ok_line = ctx.append_log(f"[Web服务] 服务已正常结束 (ExitCode={exit_code if exit_code is not None else 0}, 运行时长 {runtime_sec}s)")
                self.broadcast_event("log", {"tool_id": tool.id, "line": ok_line})
        elif ctx.stop_requested:
            record.status = "terminated"
            tool.last_status = "idle"
            end_line = ctx.append_log(f"任务已手动停止 (耗时 {runtime_sec}s)")
            self.broadcast_event("log", {"tool_id": tool.id, "line": end_line})
        elif ctx.completed_early_by_watchdog:
            record.status = "completed"
            tool.last_status = "success"
            done_line = ctx.append_log(
                f"任务已确认完成并安全收尾 (原因: {ctx.done_detected_reason or '完成信号'}, 耗时 {runtime_sec}s)"
            )
            self.broadcast_event("log", {"tool_id": tool.id, "line": done_line})
        elif ctx.anomaly_triggered:
            record.status = "stuck"
            record.anomaly_id = ctx.anomaly_triggered.id
            tool.last_status = "stuck"
        else:
            is_bad_exit = (exit_code is not None and exit_code not in success_codes)
            is_flash_crash = (
                wd.enabled
                and wd.min_runtime_seconds > 0
                and runtime_sec < wd.min_runtime_seconds
                and ctx.log_event != "semantic_done"
            )
            if is_bad_exit or is_flash_crash:
                record.status = "failed"
                tool.last_status = "error"
                reason = (
                    f"进程异常退出 (ExitCode={exit_code}, 耗时={runtime_sec}s)"
                    if is_bad_exit
                    else f"进程启动后仅 {runtime_sec}s 即闪退退出 (低于最小正常运行时长 {wd.min_runtime_seconds}s)"
                )
                err_line = ctx.append_log(f"[Watchdog 闪退检测] {reason}")
                self.broadcast_event("log", {"tool_id": tool.id, "line": err_line})
                report = self._handle_anomaly(
                    tool=tool,
                    record=record,
                    anomaly_type="crash_exit",
                    summary=reason,
                    runtime_sec=runtime_sec,
                    exit_code=exit_code,
                    tail_logs=ctx.log_lines[-50:],
                )
                record.anomaly_id = report.id
            else:
                record.status = "completed"
                tool.last_status = "success"
                ok_line = ctx.append_log(
                    f"任务执行顺利完成 (ExitCode={exit_code if exit_code is not None else 0}, 耗时 {runtime_sec}s)"
                )
                self.broadcast_event("log", {"tool_id": tool.id, "line": ok_line})
                run_post_log_self_check(ctx, exit_code, self.broadcast_event)

        if record.log_file:
            ctx.write_raw_log_line("\n" + "=" * 64)
            ctx.write_raw_log_line(
                f"[{datetime.now().strftime('%H:%M:%S')}] 任务结算: 状态={record.status} | 耗时={runtime_sec}s | 退出码={exit_code}"
            )
            ctx.write_raw_log_line("=" * 64)
            ctx.close_log_file()

        config_manager.add_history_record(record)
        will_retry = (not own_ctx) and (attempt < max_attempts) and (record.status not in ("completed", "terminated")) and (not ctx.stop_requested)
        if will_retry:
            tool.last_status = "running"
        config_manager.upsert_tool(tool)
        self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": record.model_dump()})
        if own_ctx:
            self.broadcast_event("process_refresh", {"tool_id": tool.id, "status": tool.last_status})
            self.broadcast_event("monitor_tick", self.get_running_tools_summary())
        return record, {"game_crashed": ctx.game_crashed}

    def _trigger_stuck_handling(self, ctx: ActiveProcessContext, anomaly_type: str, summary: str):
        wd = ctx.tool.watchdog
        runtime_sec = round(time.time() - ctx.start_ts, 2)
        report = self._handle_anomaly(
            tool=ctx.tool,
            record=ctx.run_record,
            anomaly_type=anomaly_type,
            summary=summary,
            runtime_sec=runtime_sec,
            exit_code=None,
            tail_logs=ctx.log_lines[-50:],
        )
        ctx.anomaly_triggered = report

        if wd.on_stuck_policy == OnStuckPolicy.IGNORE:
            ignore_line = ctx.append_log("[Watchdog 处置] 策略为『忽略异常』，已记录报告，保持进程。")
            self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": ignore_line})
            return

        kill_line = ctx.append_log(f"[Watchdog 处置] 正在终止异常脚本进程 ({anomaly_type})...")
        self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": kill_line})
        target_pid = ctx.adopted_pid or (ctx.process.pid if ctx.process else 0)
        self.terminate_process_tree(target_pid, None)

    def _handle_anomaly(
        self,
        tool: ToolConfig,
        record: TaskRunRecord,
        anomaly_type: str,
        summary: str,
        runtime_sec: float,
        exit_code: Optional[int],
        tail_logs: List[str],
    ) -> AnomalyReport:
        report = AnomalyReport(
            timestamp=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            tool_id=tool.id,
            tool_name=tool.name,
            anomaly_type=anomaly_type,
            summary=summary,
            runtime_seconds=runtime_sec,
            exit_code=exit_code,
            policy_taken=tool.watchdog.on_stuck_policy.value,
            tail_logs=tail_logs,
        )
        config_manager.save_anomaly(report)
        self.broadcast_event("anomaly", report.model_dump())
        return report

    def _run_simulated_process(
        self,
        tool: ToolConfig,
        record: TaskRunRecord,
        configured_path: str,
        ctx: Optional[ActiveProcessContext] = None,
    ) -> TaskRunRecord:
        """点击【模拟演练】时提供逼真的任务执行流，方便测试序列调度与实时终端监控"""
        own_ctx = ctx is None
        if ctx is None:
            ctx = ActiveProcessContext(tool=tool, run_record=record, process=None, use_gui=False, is_dry_run=True)
            ctx.phase = "running"
            with self._lock:
                self.active_contexts[tool.id] = ctx
        else:
            self._reset_context_for_attempt(ctx, record, None, False, True, 1, 1)

        steps = [
            f"提示：正在以【GAB 沙盒演练模式】运行 [{tool.name}] (配置路径: {configured_path or '未填写'})...",
            f"正在初始化 {tool.game_name} 自动化环境与配置参数 ({tool.cli_args})...",
            "正在检测模拟器 / 游戏窗口句柄与 ADB / 图像捕获通道...",
            f"正在读取 [{tool.name}] 预设任务序列：第 1 阶段 - 自动登录与每日签到...",
            f"正在执行 [{tool.name}] 核心任务：第 2 阶段 - 自动清理日常体力与关卡周回...",
            f"正在执行 [{tool.name}] 收尾阶段：领取每日任务奖励并安全退出...",
            f"[{tool.name}] 自动化任务序列全部执行完毕！",
        ]

        for msg in steps:
            if ctx.stop_requested:
                break
            line = ctx.append_log(msg)
            self.broadcast_event("log", {"tool_id": tool.id, "line": line})
            self.broadcast_event("monitor_tick", self.get_running_tools_summary())
            if not self._interruptible_sleep(ctx, 1.2):
                break

        ctx.phase = "finishing"
        ctx.is_active = False
        if own_ctx:
            with self._lock:
                if self.active_contexts.get(tool.id) is ctx:
                    self.active_contexts.pop(tool.id, None)

        runtime_sec = round(time.time() - ctx.start_ts, 2)
        record.end_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        record.duration_seconds = runtime_sec
        record.exit_code = 0 if not ctx.stop_requested else -1
        record.status = "completed" if not ctx.stop_requested else "terminated"
        tool.last_status = "idle"

        self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": record.model_dump()})
        if own_ctx:
            self.broadcast_event("process_refresh", {"tool_id": tool.id, "status": tool.last_status})
            self.broadcast_event("monitor_tick", self.get_running_tools_summary())
        return record

    @staticmethod
    def _normalize_web_url(raw_url: str) -> str:
        val = (raw_url or "").strip()
        if not val:
            return ""
        if not re.match(r"^https?://", val, flags=re.IGNORECASE):
            val = f"http://{val}"
        return val

    @staticmethod
    def _extract_host_port(url: str) -> Tuple[str, Optional[int]]:
        if not url:
            return "127.0.0.1", None
        parsed = urllib.parse.urlsplit(url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port
        if port is None:
            port = 443 if parsed.scheme.lower() == "https" else 80
        return host, port

    @staticmethod
    def _find_listening_pid_on_port(port: int) -> Optional[int]:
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
    def _is_tcp_port_open(host: str, port: int, timeout: float = 0.4) -> bool:
        if not port:
            return False
        probe_host = "127.0.0.1" if host in ("", "0.0.0.0", "::") else host
        try:
            with socket.create_connection((probe_host, int(port)), timeout=timeout):
                return True
        except OSError:
            return False

    @classmethod
    def _probe_http_web_endpoint(cls, url: str, port: Optional[int], timeout: float = 1.2) -> Dict[str, Any]:
        host, parsed_port = cls._extract_host_port(url)
        effective_port = port or parsed_port
        reachable = cls._is_tcp_port_open(host, effective_port or 0, timeout=min(0.6, timeout))
        listening_pid = cls._find_listening_pid_on_port(effective_port) if effective_port else None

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
                    xfo = (resp.headers.get("X-Frame-Options") or "").strip().upper()
                    csp = (resp.headers.get("Content-Security-Policy") or "").strip()
                    if xfo in ("DENY", "SAMEORIGIN"):
                        embeddable = False
                        block_reason = f"目标服务响应头 X-Frame-Options={xfo} 禁止 iframe 内嵌"
                    elif csp:
                        m = re.search(r"frame-ancestors\s+([^;]+)", csp, flags=re.IGNORECASE)
                        if m:
                            ancestors = m.group(1).strip().lower()
                            if "'none'" in ancestors or "'self'" in ancestors:
                                embeddable = False
                                block_reason = "目标服务 CSP (frame-ancestors) 禁止跨源 iframe 内嵌"
            except urllib.error.HTTPError as he:
                if int(getattr(he, "code", 500)) < 500:
                    http_responded = True
                xfo = (he.headers.get("X-Frame-Options") or "").strip().upper() if he.headers else ""
                csp = (he.headers.get("Content-Security-Policy") or "").strip() if he.headers else ""
                if xfo in ("DENY", "SAMEORIGIN"):
                    embeddable = False
                    block_reason = f"目标服务响应头 X-Frame-Options={xfo} 禁止 iframe 内嵌"
                elif csp and re.search(r"frame-ancestors\s+[^;]*('none'|'self')", csp, flags=re.IGNORECASE):
                    embeddable = False
                    block_reason = "目标服务 CSP (frame-ancestors) 禁止跨源 iframe 内嵌"
            except Exception:
                pass

        return {
            "ready": bool(http_responded),
            "pid": listening_pid,
            "embeddable": embeddable,
            "block_reason": block_reason,
        }

    def launch_tool_client(self, tool: ToolConfig, background: bool = False) -> Dict[str, Any]:
        """无参拉起第三方工具前端/客户端（供脚本卡片桌面按钮与 GUI 型 Web 服务复用）"""
        from gab.adapters.registry import adapter_registry

        adapter = adapter_registry.get_adapter(tool.adapter_id)
        if adapter.get_web_launch_mode() == "cli" and tool.gui_exec_path:
            raw_gui_path = tool.gui_exec_path
        else:
            raw_gui_path = tool.cli_exec_path or tool.gui_exec_path

        gui_path = resolve_tool_executable_path(raw_gui_path, tool.root_dir, prefer_windowless=False)
        if not gui_path or not os.path.exists(gui_path):
            return {"success": False, "error": f"未找到可执行程序: {raw_gui_path or '未填写'}", "status_code": 400}

        if gui_path.lower().endswith((".exe", ".py")):
            existing_pid = process_monitor_service.find_existing_instance_pid(gui_path, tool=tool)
            if existing_pid:
                return {
                    "success": True,
                    "already_running": True,
                    "pid": existing_pid,
                    "message": f"{tool.name} 客户端已在运行中",
                }

        proc_env = adapter.build_runtime_env(tool.root_dir, os.environ.copy())
        proc_env.pop("__PYVENV_LAUNCHER__", None)
        cwd = tool.root_dir if (tool.root_dir and os.path.exists(tool.root_dir)) else os.path.dirname(gui_path)
        popen_kwargs: Dict[str, Any] = {
            "cwd": cwd,
            "env": proc_env,
            "creationflags": DETACHED_FLAGS,
            "close_fds": True,
        }
        if background and os.name == "nt":
            si = subprocess.STARTUPINFO()
            si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            si.wShowWindow = 7  # SW_SHOWMINNOACTIVE
            popen_kwargs["startupinfo"] = si

        try:
            ext = os.path.splitext(gui_path)[1].lower()
            if ext == ".py":
                py_exe = resolve_tool_python(tool.root_dir, prefer_windowless=True)
                cmd: Any = [py_exe, gui_path]
            elif ext in (".bat", ".cmd"):
                cmd = ["cmd.exe", "/d", "/c", gui_path]
            else:
                cmd = [gui_path]
            proc = subprocess.Popen(cmd, **popen_kwargs)
            mode_text = "后台最小化拉起" if background else "拉起"
            self.emit_system_log(f"已{mode_text} [{tool.name}] 客户端程序 (PID: {proc.pid})", tool.id)
            self.broadcast_event("process_refresh", {"tool_id": tool.id, "pid": proc.pid})
            return {
                "success": True,
                "already_running": False,
                "pid": proc.pid,
                "message": f"已{mode_text} {tool.name} 客户端",
            }
        except Exception as e:
            return {"success": False, "error": f"打开客户端失败: {e}", "status_code": 500}

    def takeover_web_service(self, tool: ToolConfig, auto_start: bool = True) -> Dict[str, Any]:
        """探测、一键拉起并接管脚本卡片配置的本地 Web 服务"""
        from gab.adapters.registry import adapter_registry

        adapter = adapter_registry.get_adapter(tool.adapter_id)
        launch_mode = adapter.get_web_launch_mode()
        url = self._normalize_web_url(tool.web_ui_url)
        if not url:
            resolved_url, _ = adapter.resolve_web_service_endpoint(tool.root_dir)
            if resolved_url:
                url = resolved_url
                tool.web_ui_url = resolved_url
                config_manager.upsert_tool(tool)
                self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "web_ui_url": resolved_url})

        if not url:
            return {"success": False, "error": "该工具未配置 Web 地址或端口，请先在适配器探测或基础属性中设置"}

        host, port = self._extract_host_port(url)
        detect_ports = adapter.get_detect_ports()
        candidate_ports: List[int] = []
        for p in ([port] if port else []) + list(detect_ports):
            if p and p not in candidate_ports:
                candidate_ports.append(p)

        def _check_any_port() -> Tuple[str, Optional[int], Dict[str, Any]]:
            for cand_port in candidate_ports:
                cand_url = re.sub(r":\d+", f":{cand_port}", url, count=1) if re.search(r":\d+", url) else f"{url}:{cand_port}"
                info = self._probe_http_web_endpoint(cand_url, cand_port)
                if info["ready"]:
                    return cand_url, cand_port, info
            return url, port, self._probe_http_web_endpoint(url, port)

        active_url, active_port, probe = _check_any_port()
        if probe["ready"]:
            if active_url != url and adapter.spec.web_service and adapter.spec.web_service.auto_sync_url:
                tool.web_ui_url = active_url
                config_manager.upsert_tool(tool)
                self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "web_ui_url": active_url})
            return {
                "success": True,
                "ready": True,
                "already_running": True,
                "managed_by_gab": self.is_tool_running(tool.id),
                "launch_mode": launch_mode,
                "url": active_url,
                "port": active_port,
                "pid": probe["pid"],
                "embeddable": probe["embeddable"],
                "block_reason": probe["block_reason"],
                "message": f"{tool.name} Web 服务已在线并接管" + (f" (PID={probe['pid']})" if probe["pid"] else ""),
            }

        if not auto_start:
            return {
                "success": True,
                "ready": False,
                "already_running": False,
                "managed_by_gab": self.is_tool_running(tool.id),
                "launch_mode": launch_mode,
                "url": url,
                "port": port,
                "pid": None,
                "embeddable": True,
                "block_reason": "",
                "message": f"{tool.name} Web 服务尚未启动",
            }

        if launch_mode == "cli":
            if not self.is_tool_running(tool.id):
                start_res = self.start_tool_async(
                    tool,
                    use_gui=False,
                    trigger_source="webui_takeover",
                    source_label="WebUI 接管",
                )
                if not start_res.get("success"):
                    return {"success": False, "error": start_res.get("error", "拉起 Web 后端服务失败")}
        else:
            launch_res = self.launch_tool_client(tool, background=True)
            if not launch_res.get("success"):
                return {"success": False, "error": launch_res.get("error", "拉起客户端失败")}

        deadline = time.time() + 8.0
        while time.time() < deadline:
            time.sleep(0.3)
            active_url, active_port, probe = _check_any_port()
            if probe["ready"]:
                if active_url != url and adapter.spec.web_service and adapter.spec.web_service.auto_sync_url:
                    tool.web_ui_url = active_url
                    config_manager.upsert_tool(tool)
                    self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "web_ui_url": active_url})
                return {
                    "success": True,
                    "ready": True,
                    "already_running": False,
                    "managed_by_gab": self.is_tool_running(tool.id),
                    "launch_mode": launch_mode,
                    "url": active_url,
                    "port": active_port,
                    "pid": probe["pid"],
                    "embeddable": probe["embeddable"],
                    "block_reason": probe["block_reason"],
                    "message": f"已拉起并接管 {tool.name} Web 服务" + (f" (PID={probe['pid']})" if probe["pid"] else ""),
                }

        return {
            "success": True,
            "ready": False,
            "already_running": False,
            "managed_by_gab": self.is_tool_running(tool.id),
            "launch_mode": launch_mode,
            "url": url,
            "port": port,
            "pid": None,
            "embeddable": True,
            "block_reason": "",
            "message": f"已触发启动 {tool.name}，服务仍在初始化中，请稍候点击刷新",
        }

    def stop_web_service(self, tool: ToolConfig) -> Dict[str, Any]:
        """停止由 GAB 托管或监听在对应端口上的工具 Web 服务（绝不误杀关联游戏/模拟器）"""
        if self.is_tool_running(tool.id):
            return self.stop_tool(tool.id, reason="用户在 WebUI 面板点击停止服务", kill_game=False)

        url = self._normalize_web_url(tool.web_ui_url)
        _, port = self._extract_host_port(url)
        pid = self._find_listening_pid_on_port(port) if port else None
        if pid:
            self.terminate_process_tree(pid)
            self.emit_system_log(f"已从 WebUI 面板停止 [{tool.name}] 监听端口 {port} 的服务进程 (PID={pid})", tool.id)
            self.broadcast_event("process_refresh", {"tool_id": tool.id})
            return {"success": True, "message": f"已停止 {tool.name} Web 服务 (PID={pid})"}

        return {"success": False, "error": f"{tool.name} 当前未检测到活跃 Web 服务进程"}


runner_service = RunnerService()
