# -*- coding: utf-8 -*-
"""
任务执行器、实时终端日志流与防卡死/防闪退监控引擎 (Task Runner & Watchdog Service)
核心能力：
1. 启动并托管第三方自动化脚本进程（支持 .exe / .py / .bat / .cmd / .ahk）
2. 双通道日志采集：优先捕获进程标准输出 (stdout/stderr，智能兼容 UTF-8 与 GBK)，并按适配器契约或用户选填追踪外部日志
3. 实时终端交互：支持通过 WebSocket 实时推送终端流，并支持向进程 stdin 发送交互指令
4. 卡死与闪退检测 (Watchdog)：
   - 最大执行时长超时检测 (timeout_stuck)
   - 日志/画面长时间无更新静默卡死检测 (log_idle_stuck)
   - 异常退出码与秒退闪退检测 (crash_exit)
   - 自动生成 Markdown + JSON 异常诊断报告，并按预设策略执行（终止并继续、自动重试、清理残留游戏进程或忽略）
"""

import os
import sys
import time
import shlex
import subprocess
import threading
from datetime import datetime
from pathlib import Path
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
    NO_WINDOW_FLAGS,
    DETACHED_FLAGS,
    is_user_admin,
    resolve_tool_python,
    resolve_tool_executable_path,
    resolve_ahk_executable,
    resolve_shortcut_target,
)
from gab.services.process_monitor import KNOWN_EMULATOR_EXES

GENERIC_SHELL_EXES = {
    "python.exe", "pythonw.exe", "cmd.exe", "powershell.exe", "pwsh.exe",
    "conhost.exe", "autohotkey.exe", "autohotkey64.exe", "autohotkeyu64.exe",
    "autohotkey32.exe", "wscript.exe", "cscript.exe", "explorer.exe",
}


def decode_console_bytes(raw: bytes) -> str:
    """兼容 Windows 中文环境下的 UTF-8 与 GBK/CP936 双编码自适应解码"""
    if not raw:
        return ""
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        try:
            return raw.decode("gbk", errors="replace")
        except Exception:
            return raw.decode("utf-8", errors="replace")


class ActiveProcessContext:
    """单个正在运行的第三方工具进程上下文"""

    def __init__(
        self,
        tool: ToolConfig,
        run_record: TaskRunRecord,
        process: Optional[subprocess.Popen],
        use_gui: bool = False,
        is_dry_run: bool = False,
        attempt: int = 1,
        max_attempts: int = 1,
    ):
        self.tool = tool
        self.run_record = run_record
        self.process = process
        self.use_gui = use_gui
        self.is_dry_run = is_dry_run
        self.attempt = attempt
        self.max_attempts = max_attempts
        self.start_ts = time.time()
        self.last_output_ts = time.time()
        self.log_lines: List[str] = []
        self.stop_requested = False
        self.anomaly_triggered: Optional[AnomalyReport] = None
        self.is_active = True
        self.phase = "preparing"  # preparing | running | finishing
        self.adopted_pid: Optional[int] = None
        self.mode_label = "准备环境中" if not is_dry_run else "沙盒演练"
        self.log_channel_mode = "仅控制台"
        self.game_ever_alive = False
        self.game_alive: Optional[bool] = None
        self.game_status_label: str = ""
        self.game_missing_since: Optional[float] = None
        self.game_crashed = False
        self.log_event: Optional[str] = None
        self.log_event_reason: str = ""
        self.log_event_ts: float = 0.0
        self.done_detected_ts: Optional[float] = None
        self.done_detected_reason: str = ""
        self.blocked_candidate_ts: Optional[float] = None
        self.blocked_candidate_reason: str = ""
        self.matched_blocked_lines: List[str] = []
        self.completed_early_by_watchdog: bool = False
        self.lock = threading.RLock()

    def append_log(self, line: str):
        with self.lock:
            ts_str = datetime.now().strftime("%H:%M:%S")
            formatted = f"[{ts_str}] [{self.tool.name}] {line.rstrip()}"
            self.log_lines.append(formatted)
            if len(self.log_lines) > 1500:
                self.log_lines = self.log_lines[-1500:]
            self.last_output_ts = time.time()
            # 写入本次运行的独立日志文件
            if self.run_record.log_file:
                try:
                    with open(self.run_record.log_file, "a", encoding="utf-8") as f:
                        f.write(formatted + "\n")
                except Exception:
                    pass
            return formatted


class RunnerService:
    """统一管理所有第三方工具的启动、终端流、Web UI 辅助进程与防卡死监控"""

    def __init__(self):
        self.active_contexts: Dict[str, ActiveProcessContext] = {}
        self.web_helper_procs: Dict[str, subprocess.Popen] = {}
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
            "data": payload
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
        # 同步沉淀写入当前正在运行的任务留档日志文件中
        with self._lock:
            target_contexts = []
            if tool_id and tool_id in self.active_contexts:
                target_contexts.append(self.active_contexts[tool_id])
            else:
                target_contexts.extend(self.active_contexts.values())

            for ctx in target_contexts:
                if ctx and ctx.run_record and ctx.run_record.log_file:
                    try:
                        with open(ctx.run_record.log_file, "a", encoding="utf-8") as f:
                            f.write(line + "\n")
                    except Exception:
                        pass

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

    def try_reserve_tool(
        self,
        tool: ToolConfig,
        use_gui: bool = False,
        dry_run: bool = False,
        max_attempts: int = 1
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
                log_file=""
            )
            ctx = ActiveProcessContext(
                tool=tool,
                run_record=placeholder_rec,
                process=None,
                use_gui=use_gui,
                is_dry_run=dry_run,
                attempt=1,
                max_attempts=max_attempts,
            )
            ctx.phase = "preparing"
            ctx.mode_label = "沙盒演练" if dry_run else "准备环境中"
            self.active_contexts[tool.id] = ctx
            return ctx

    def start_tool_async(
        self,
        tool: ToolConfig,
        override_args: str = "",
        use_gui: bool = False,
        dry_run: bool = False
    ) -> Dict[str, Any]:
        """原子抢占槽位后异步拉起任务，彻底杜绝连点或定时并发重入"""
        wd = tool.watchdog
        if dry_run or not wd.enabled or wd.on_stuck_policy == OnStuckPolicy.IGNORE:
            max_attempts = 1
        elif wd.on_stuck_policy == OnStuckPolicy.RETRY_TASK:
            max_attempts = 1 + max(1, int(wd.max_retries or 1))
        else:
            max_attempts = 1 + max(0, int(wd.max_retries or 0))

        reserved = self.try_reserve_tool(tool, use_gui=use_gui, dry_run=dry_run, max_attempts=max_attempts)
        if not reserved:
            return {"success": False, "error": f"{tool.name} 当前已在运行或准备中"}

        self.broadcast_event("monitor_tick", self.get_running_tools_summary())
        t = threading.Thread(
            target=self.run_tool_sync,
            args=(tool, override_args, use_gui, dry_run, reserved),
            daemon=True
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
                res[tid] = {
                    "tool_id": tid,
                    "tool_name": ctx.tool.name,
                    "game_name": ctx.tool.game_name,
                    "run_id": ctx.run_record.run_id,
                    "phase": ctx.phase,
                    "pid": ctx.adopted_pid or (ctx.process.pid if ctx.process else 0),
                    "adopted_pid": ctx.adopted_pid,
                    "elapsed_seconds": round(elapsed, 1),
                    "idle_seconds": round(idle_sec, 1),
                    "max_duration_seconds": (wd.max_duration_minutes * 60) if (wd.enabled and wd.max_duration_minutes > 0) else 0,
                    "log_idle_limit_seconds": (wd.log_idle_minutes * 60) if (wd.enabled and wd.log_idle_minutes > 0) else 0,
                    "attempt": ctx.attempt,
                    "max_attempts": ctx.max_attempts,
                    "mode_label": ctx.mode_label,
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

    def start_tool_web_editor(self, tool: ToolConfig) -> Dict[str, Any]:
        """启动第三方工具配置的独立 Web 服务命令/脚本"""
        if not tool.web_ui_start_cmd or not os.path.exists(tool.web_ui_start_cmd):
            return {"success": False, "error": "未配置或找不到 Web 服务启动脚本"}

        existing = self.web_helper_procs.get(tool.id)
        if existing and existing.poll() is None:
            return {"success": True, "message": "Web 服务已在运行中", "url": tool.web_ui_url}

        try:
            cwd = tool.root_dir or os.path.dirname(tool.web_ui_start_cmd)
            proc = subprocess.Popen(
                tool.web_ui_start_cmd,
                cwd=cwd,
                shell=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                creationflags=NO_WINDOW_FLAGS
            )
            self.web_helper_procs[tool.id] = proc
            self.emit_system_log(f"已启动 [{tool.name}] 独立 Web 服务进程 (PID: {proc.pid})", tool.id)
            return {"success": True, "pid": proc.pid, "url": tool.web_ui_url}
        except Exception as e:
            return {"success": False, "error": str(e)}

    def terminate_process_tree(self, pid: int, also_kill_names: Optional[List[str]] = None):
        """强制递归清理进程树及其派生的所有子进程，以及关联的游戏/模拟器进程"""
        if pid and pid > 0:
            # 1. 在 Windows 上优先使用底层 taskkill /F /T 强杀整棵进程树
            if os.name == "nt":
                try:
                    subprocess.run(f"taskkill /F /T /PID {pid}", shell=True, capture_output=True, creationflags=NO_WINDOW_FLAGS)
                except Exception:
                    pass

            # 2. 使用 psutil 兜底检查并强杀任何存活的子进程与父进程
            try:
                parent = psutil.Process(pid)
                children = parent.children(recursive=True)
                for child in children:
                    try:
                        child.kill()
                    except Exception:
                        pass
                parent.kill()
            except psutil.NoSuchProcess:
                pass
            except Exception as e:
                self.emit_system_log(f"清理进程树 (PID={pid}) 时遇到异常: {e}")

        # 3. 强制查杀关联的游戏与模拟器进程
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

        # 同时兼顾用户在工具卡片手动填写的任何 web_ui_url 端口
        if tool.web_ui_url:
            import re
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
                                proc = psutil.Process(pid)
                                pname = proc.name()
                                self.emit_system_log(
                                    f"[{tool.name}] 按适配器规则释放被占用的 Web 端口 {port} (PID={pid}, {pname})，杜绝端口漂移...",
                                    tool.id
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
                ports_found = []
                for conn in p.net_connections(kind="tcp"):
                    if conn.status == psutil.CONN_LISTEN and conn.laddr:
                        ports_found.append(conn.laddr.port)

                # 如果主进程没有直接拿到，检查其子进程
                if not ports_found:
                    for ch in p.children(recursive=True):
                        try:
                            for conn in ch.net_connections(kind="tcp"):
                                if conn.status == psutil.CONN_LISTEN and conn.laddr:
                                    ports_found.append(conn.laddr.port)
                        except Exception:
                            pass

                # 按适配器声明的候选优先级进行匹配
                active_port = None
                for cand in candidates:
                    if cand in ports_found:
                        active_port = cand
                        break
                if not active_port and ports_found:
                    active_port = ports_found[0]

                if active_port and tool.web_ui_url:
                    import re
                    m = re.search(r":(\d+)", tool.web_ui_url)
                    if m:
                        old_port = int(m.group(1))
                        if old_port != active_port:
                            new_url = re.sub(r":\d+", f":{active_port}", tool.web_ui_url)
                            tool.web_ui_url = new_url
                            config_manager.upsert_tool(tool)
                            self.emit_system_log(
                                f"[{tool.name}] 适配器自愈探测到实际 WebUI 端口为 {active_port} (原 {old_port})，已自动同步更新",
                                tool.id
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

        game = config_manager.get_game(tool.game_id) if tool.game_id else None
        policy = self._resolve_game_policy(game, tool)

        # 仅在 kill_game=True 时按名清理游戏进程，且严格过滤通用解释器/外壳进程避免误杀其他工具
        kill_names = set()
        if kill_game:
            kill_names.update(policy.get("game_procs", []))
            for pth in [tool.cli_exec_path, tool.gui_exec_path]:
                if pth:
                    bname = os.path.basename(pth)
                    if bname.lower().endswith(".exe") and bname.lower() not in GENERIC_SHELL_EXES:
                        kill_names.add(bname)

        pid = 0
        if ctx:
            ctx.stop_requested = True
            line = ctx.append_log(f"收到终止指令: {reason}，正在{'中止前置准备' if ctx.phase == 'preparing' else '清理脚本'}{'与关联游戏' if kill_game else ''}进程...")
            self.broadcast_event("log", {"tool_id": tool_id, "line": line})
            if ctx.adopted_pid and psutil.pid_exists(ctx.adopted_pid):
                pid = ctx.adopted_pid
            elif ctx.process and ctx.process.poll() is None:
                pid = ctx.process.pid

        self.terminate_process_tree(pid, also_kill_names=list(kill_names) if kill_names else None)

        if kill_game and game and getattr(game, "platform", "") == "emulator" and policy.get("emu_dir"):
            self._close_emulator_dir(policy["emu_dir"], policy.get("emu_index", 0))

        self.emit_system_log(f"已终止 [{tool.name}] {'脚本及关联游戏进程' if kill_game else '脚本进程'}", tool_id)
        return {"success": True, "message": f"已终止 {tool.name}"}

    def _resolve_game_policy(self, game: Optional[GameEntry], tool: ToolConfig) -> Dict[str, Any]:
        """解析所属游戏条目生效的进程管控策略（预设与自定义互不污染）"""
        if not game:
            return {
                "platform": "emulator" if tool.emulator_dir else "pc",
                "emu_dir": tool.emulator_dir or "",
                "emu_index": tool.emulator_index or 0,
                "pre_start": bool(tool.auto_start_emulator),
                "pre_kill_stale": False,
                "pre_wait_sec": 8,
                "pre_launch_cmd": "",
                "post_on_success": "close_all" if tool.close_emulator_after else "keep_alive",
                "post_on_failure": "kill_all" if tool.close_emulator_after else "keep_alive",
                "post_delay_sec": 0,
                "game_procs": list(tool.watchdog.game_process_names or []),
            }

        policy_key = getattr(game, "process_policy", "standard")
        policy_key = policy_key.value if hasattr(policy_key, "value") else str(policy_key)
        # 仅当策略为 custom 时才读取 policy_custom_config，防止旧自定义配置污染预设
        custom = (getattr(game, "policy_custom_config", {}) or {}) if policy_key == "custom" else {}

        success_map = {"close_emulator": "close_all", "close_game": "close_game_only"}
        fail_map = {"terminate_all": "kill_all"}

        if policy_key == "pipeline":
            def_pre_start, def_success, def_fail = True, "close_game_only", "kill_all"
        elif policy_key == "keep_alive":
            def_pre_start, def_success, def_fail = False, "keep_alive", "keep_alive"
        else:
            # standard / night_idle / custom 默认模板
            def_pre_start, def_success, def_fail = True, "close_all", "kill_all"

        raw_success = custom.get("post_on_success") or custom.get("post_action_success")
        post_on_success = success_map.get(raw_success, raw_success) or def_success

        raw_fail = custom.get("post_on_failure") or custom.get("post_action_failure")
        post_on_failure = fail_map.get(raw_fail, raw_fail) or def_fail

        emu_dir = (getattr(game, "emulator_dir", "") or "") or (tool.emulator_dir or "")
        emu_index = getattr(game, "emulator_index", 0) if getattr(game, "emulator_dir", "") else (tool.emulator_index or 0)
        game_procs = list(set(
            (getattr(game, "game_process_names", []) or [])
            + (custom.get("extra_kill_processes", []) or [])
        ))

        return {
            "platform": getattr(game, "platform", "emulator") or "emulator",
            "emu_dir": emu_dir,
            "emu_index": int(emu_index or 0),
            "pre_start": bool(custom.get("pre_start_emulator", def_pre_start)),
            "pre_kill_stale": bool(custom.get("pre_kill_stale", False)),
            "pre_wait_sec": int(custom.get("pre_wait_sec", 8) or 8),
            "pre_launch_cmd": (custom.get("pre_launch_cmd") or "").strip(),
            "post_on_success": post_on_success,
            "post_on_failure": post_on_failure,
            "post_delay_sec": int(custom.get("post_delay_sec", 0) or 0),
            "game_procs": game_procs,
        }

    def _check_game_alive(self, game: Optional[GameEntry], tool: ToolConfig) -> Optional[bool]:
        """轻量检测所属游戏或模拟器进程是否存活；若未配置进程名则返回 None"""
        policy = self._resolve_game_policy(game, tool)
        targets = {n.strip().lower() for n in policy.get("game_procs", []) if n and n.strip()}
        if not targets:
            return None
        try:
            for proc in psutil.process_iter(["name"]):
                pname = (proc.info.get("name") or "").lower()
                if pname in targets:
                    return True
            return False
        except Exception:
            return None

    def _interruptible_sleep(self, ctx: Optional[ActiveProcessContext], seconds: float) -> bool:
        """可被 stop_requested 随时打断的休眠；若被终止则返回 False"""
        end_ts = time.time() + max(0.0, float(seconds))
        while time.time() < end_ts:
            if ctx and ctx.stop_requested:
                return False
            time.sleep(min(0.5, max(0.05, end_ts - time.time())))
        return not (ctx and ctx.stop_requested)

    def _preflight_check(self, tool: ToolConfig, exec_path: str, dry_run: bool) -> Optional[str]:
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

    def _find_existing_instance_pid(
        self,
        exec_path: str,
        exclude_pid: int = 0,
        tool: Optional[ToolConfig] = None
    ) -> Optional[int]:
        """按完整可执行路径（或脚本绝对路径）精确查找活跃实例，排除 GAB 自身并防止通用解释器误认"""
        if not exec_path:
            return None
        target_norm = os.path.normcase(os.path.abspath(exec_path))
        bname = os.path.basename(exec_path).lower()
        is_shell = bname in GENERIC_SHELL_EXES
        is_script = exec_path.lower().endswith((".py", ".bat", ".cmd", ".ahk"))
        curr_gab_pid = os.getpid()

        root_norm = os.path.normcase(os.path.abspath(tool.root_dir)) if (tool and tool.root_dir) else ""
        hints = set()
        if tool:
            from gab.adapters.registry import adapter_registry
            adapter = adapter_registry.get_adapter(tool.adapter_id)
            hints = set(adapter.get_process_hints(tool))

        for p in psutil.process_iter(["pid", "exe", "cmdline"]):
            try:
                pid = int(p.info.get("pid") or 0)
                if pid <= 0 or pid == exclude_pid or pid == curr_gab_pid:
                    continue

                cmdline = [str(arg) for arg in (p.info.get("cmdline") or [])]
                cmdline_str = " ".join(cmdline).lower()

                if is_shell:
                    # 通用解释器：必须确认 cmdline 包含 tool.root_dir 或其特有参数，杜绝把 GAB 误认为目标进程
                    p_exe = p.info.get("exe") or ""
                    if p_exe and os.path.normcase(os.path.abspath(p_exe)) == target_norm:
                        if (root_norm and any(root_norm in arg.lower() for arg in cmdline)) or (hints and any(h in cmdline_str for h in hints)):
                            return pid
                elif not is_script:
                    p_exe = p.info.get("exe") or ""
                    if p_exe and os.path.normcase(os.path.abspath(p_exe)) == target_norm:
                        return pid
                else:
                    for arg in cmdline[1:]:
                        if arg and os.path.normcase(os.path.abspath(arg)) == target_norm:
                            return pid
            except Exception:
                continue
        return None

    def _build_launch_command(
        self,
        tool: ToolConfig,
        exec_path: str,
        args_str: str,
        default_cwd: str
    ) -> Tuple[Any, Dict[str, str], str, str]:
        """按脚本类型解析独立环境解释器或宿主，注入无缓冲与适配器环境变量"""
        from gab.adapters.registry import adapter_registry
        adapter = adapter_registry.get_adapter(tool.adapter_id)
        env = adapter.build_runtime_env(tool.root_dir, os.environ.copy())
        # 必须剔除 __PYVENV_LAUNCHER__，杜绝子进程解释器被劫持导致工作目录与 sys.executable 错乱（如 虚拟环境/PyInstaller 封装）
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

    def _launch_pc_game_client(
        self,
        game: GameEntry,
        tool: ToolConfig,
        wait_sec: int,
        ctx: Optional[ActiveProcessContext] = None
    ):
        """PC 桌面客户端自动前置启动并等待主进程出现"""
        if self._check_game_alive(game, tool) is True:
            self.emit_system_log(f"[{game.name}] 检测到 PC 客户端已在运行中。", tool.id)
            return

        exec_path = (getattr(game, "game_exec_path", "") or "").strip()
        if not exec_path or not os.path.exists(exec_path):
            return
        ext = Path(exec_path).suffix.lower()
        if ext in {".ico", ".png", ".jpg", ".jpeg", ".webp", ".bmp"}:
            return

        work_dir = os.path.dirname(exec_path) or None
        try:
            self.emit_system_log(f"[{game.name}] 正在自动启动 PC 游戏客户端: {os.path.basename(exec_path)} ...", tool.id)
            if ext == ".lnk":
                sc_target, sc_args, sc_dir = resolve_shortcut_target(exec_path)
                if sc_target and os.path.exists(sc_target):
                    cmd = f'"{sc_target}" {sc_args}'.strip()
                    subprocess.Popen(cmd, cwd=sc_dir or work_dir, shell=False, creationflags=DETACHED_FLAGS, close_fds=True)
                elif os.name == "nt" and hasattr(os, "startfile"):
                    os.startfile(exec_path)
            else:
                subprocess.Popen([exec_path], cwd=work_dir, creationflags=DETACHED_FLAGS, close_fds=True)

            buf_sec = max(3, min(120, int(wait_sec or 8)))
            deadline = time.time() + max(15, buf_sec)
            while time.time() < deadline:
                if ctx and ctx.stop_requested:
                    return
                if self._check_game_alive(game, tool) is True:
                    self.emit_system_log(f"[{game.name}] 客户端进程已就绪，缓冲等待 {min(buf_sec, 8)} 秒...", tool.id)
                    self._interruptible_sleep(ctx, min(buf_sec, 8))
                    return
                if not self._interruptible_sleep(ctx, 1.5):
                    return
        except Exception as e:
            self.emit_system_log(f"[{game.name}] 自动拉起 PC 游戏客户端失败: {e}", tool.id)

    def _prepare_game_environment(
        self,
        game: Optional[GameEntry],
        tool: ToolConfig,
        force_restart: bool = False,
        ctx: Optional[ActiveProcessContext] = None
    ) -> bool:
        """任务启动前或重启游戏时准备模拟器与客户端环境；若被中途终止返回 False"""
        policy = self._resolve_game_policy(game, tool)
        game_label = game.name if game else tool.name

        if ctx and ctx.stop_requested:
            return False

        if force_restart or policy["pre_kill_stale"]:
            stale_procs = policy.get("game_procs", [])
            if stale_procs:
                self.emit_system_log(f"[{game_label}] 清理残留进程: {', '.join(stale_procs)}", tool.id)
                self.terminate_process_tree(0, stale_procs)
            if policy["platform"] == "emulator" and policy["emu_dir"]:
                self._close_emulator_dir(policy["emu_dir"], policy["emu_index"])
                if not self._interruptible_sleep(ctx, 2.0):
                    return False

        if policy["pre_launch_cmd"] and not force_restart:
            try:
                self.emit_system_log(f"[{game_label}] 执行前置命令: {policy['pre_launch_cmd']}", tool.id)
                pre_proc = subprocess.Popen(policy["pre_launch_cmd"], shell=True, creationflags=NO_WINDOW_FLAGS)
                wait_limit = time.time() + 15.0
                while pre_proc.poll() is None and time.time() < wait_limit:
                    if not self._interruptible_sleep(ctx, 0.5):
                        return False
            except Exception as e:
                self.emit_system_log(f"执行前置命令失败: {e}", tool.id)

        if ctx and ctx.stop_requested:
            return False

        should_start = force_restart or policy["pre_start"]
        if should_start:
            if policy["platform"] == "emulator" and policy["emu_dir"] and os.path.exists(policy["emu_dir"]):
                self._ensure_emulator_ready(tool, wait_sec=policy["pre_wait_sec"], game=game, ctx=ctx)
            elif policy["platform"] == "pc" and game:
                self._launch_pc_game_client(game, tool, wait_sec=policy["pre_wait_sec"], ctx=ctx)

        return not (ctx and ctx.stop_requested)

    def run_tool_sync(
        self,
        tool: ToolConfig,
        override_args: str = "",
        use_gui: bool = False,
        dry_run: bool = False,
        reserved_ctx: Optional[ActiveProcessContext] = None
    ) -> TaskRunRecord:
        """
        同步阻塞执行单个工具并全程挂载双层监控与自愈重试：
        1. 原子占位与启动前体检（路径真实性、管理员权限、防重入）
        2. 首次前置环境准备（支持随时中断）
        3. 脚本执行与重试循环
        4. 全部重试耗尽或完成后，统一执行游戏级后置结算策略
        """
        wd = tool.watchdog
        if dry_run or not wd.enabled or wd.on_stuck_policy == OnStuckPolicy.IGNORE:
            max_attempts = 1
        elif wd.on_stuck_policy == OnStuckPolicy.RETRY_TASK:
            max_attempts = 1 + max(1, int(wd.max_retries or 1))
        else:
            max_attempts = 1 + max(0, int(wd.max_retries or 0))

        ctx = reserved_ctx or self.try_reserve_tool(tool, use_gui=use_gui, dry_run=dry_run, max_attempts=max_attempts)
        if ctx is None:
            rec = TaskRunRecord(
                tool_id=tool.id,
                tool_name=tool.name,
                start_time=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                end_time=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                status="failed",
                command_line="",
                log_file=""
            )
            self.emit_system_log(f"[{tool.name}] 跳过重复启动：该工具当前已在运行或准备中。", tool.id)
            return rec

        raw_exec_path = tool.gui_exec_path if (use_gui and tool.gui_exec_path) else (tool.cli_exec_path or tool.gui_exec_path)
        exec_path = resolve_tool_executable_path(raw_exec_path, tool.root_dir, prefer_windowless=use_gui)
        game = config_manager.get_game(tool.game_id) if tool.game_id else None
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
                    log_file=""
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
                    tail_logs=[preflight_err]
                )
                self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": rec.model_dump()})
                return rec

            # 阶段 1：前置环境准备（含模拟器/PC客户端自动拉起，支持准备期随时中断）
            if not dry_run:
                self.broadcast_event("monitor_tick", self.get_running_tools_summary())
                ok = self._prepare_game_environment(game, tool, force_restart=False, ctx=ctx)
                if not ok or ctx.stop_requested:
                    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
                    rec = TaskRunRecord(
                        tool_id=tool.id,
                        tool_name=tool.name,
                        start_time=now_str,
                        end_time=now_str,
                        status="terminated",
                        command_line=f'"{exec_path}"',
                        log_file=""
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
                    if ctx.stop_requested:
                        break
                    ctx.phase = "preparing"
                    ctx.mode_label = f"准备重试 ({attempt - 1}/{max_attempts - 1})"
                    self.broadcast_event("monitor_tick", self.get_running_tools_summary())

                    game_crashed = bool(last_meta.get("game_crashed"))
                    game_alive = self._check_game_alive(game, tool)
                    policy = self._resolve_game_policy(game, tool)
                    retry_action = wd.on_retry_game_action.value if hasattr(wd.on_retry_game_action, "value") else str(wd.on_retry_game_action)

                    if game_crashed or retry_action == OnRetryGameAction.RESTART_GAME.value or (game_alive is False and policy["pre_start"]):
                        self.emit_system_log(
                            f"[{tool.name}] 第 {attempt - 1}/{max_attempts - 1} 次重试：重建游戏环境后重启脚本...",
                            tool.id
                        )
                        if not self._prepare_game_environment(game, tool, force_restart=True, ctx=ctx):
                            break
                    else:
                        self.emit_system_log(
                            f"[{tool.name}] 第 {attempt - 1}/{max_attempts - 1} 次重试：维持游戏运行，3 秒后仅重启脚本...",
                            tool.id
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
                    ctx=ctx
                )
                if last_record.status in ("completed", "terminated"):
                    break

            # 阶段 4：循环彻底结束时，统一由游戏层执行一次终态后置策略
            if last_record and not dry_run and game and last_record.status != "terminated":
                try:
                    self._apply_game_post_policy(game, last_record.status, tool=tool)
                except Exception as e:
                    self.emit_system_log(f"执行游戏级进程策略联动提示: {e}", tool.id)

            return last_record or ctx.run_record
        finally:
            ctx.is_active = False
            with self._lock:
                if self.active_contexts.get(tool.id) is ctx:
                    self.active_contexts.pop(tool.id, None)
            self.broadcast_event("monitor_tick", self.get_running_tools_summary())

    def _execute_single_attempt(
        self,
        tool: ToolConfig,
        override_args: str,
        use_gui: bool,
        dry_run: bool
    ) -> TaskRunRecord:
        record, _ = self._execute_single_attempt_internal(tool, override_args, use_gui, dry_run)
        return record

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
            ctx.mode_label = "沙盒演练" if is_dry_run else ("GUI模式" if use_gui else "直连")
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
        ctx: Optional[ActiveProcessContext] = None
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
            log_file=log_filepath
        )
        if not is_simulated:
            config_manager.add_history_record(record)

        tool.last_run_time = record.start_time
        tool.last_status = "running"
        config_manager.upsert_tool(tool)
        self.broadcast_event("status_change", {"tool_id": tool.id, "status": "running", "record": record.model_dump()})

        if is_simulated:
            return self._run_simulated_process(tool, record, exec_path, ctx=ctx), {"game_crashed": False}

        if game is None and tool.game_id:
            game = config_manager.get_game(tool.game_id)

        default_cwd = tool.root_dir if (tool.root_dir and os.path.exists(tool.root_dir)) else os.path.dirname(exec_path)
        try:
            full_cmd, proc_env, cwd, cmd_text = self._build_launch_command(tool, exec_path, args_str, default_cwd)
            pre_existing_pid = self._find_existing_instance_pid(exec_path, tool=tool)
            if pre_existing_pid:
                self.emit_system_log(
                    f"[{tool.name}] 启动前检测到残留同路径运行实例 (PID={pre_existing_pid})，正在强制终止以防多开冲突与端口占用...",
                    tool.id
                )
                self.terminate_process_tree(pre_existing_pid)
                time.sleep(0.5)

            # 针对声明 WebUI 守护契约的工具，前置释放被占用的 WebUI 端口以杜绝端口递增漂移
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
                creationflags=(0 if use_gui else NO_WINDOW_FLAGS)
            )

            # 启动后异步探测实际监听的 Web 端口并自动同步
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
                tail_logs=[f"Command: {cmd_display}", f"Error: {e}"]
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
        if pre_existing_pid:
            warn_dup = ctx.append_log(f"[启动前探测] 注意：系统内已存在同路径运行实例 (PID={pre_existing_pid})")
            self.broadcast_event("log", {"tool_id": tool.id, "line": warn_dup})
        self.broadcast_event("process_refresh", {"tool_id": tool.id, "pid": proc.pid})
        self.broadcast_event("monitor_tick", self.get_running_tools_summary())

        stdout_thread = threading.Thread(target=self._stdout_reader_loop, args=(ctx,), daemon=True)
        stdout_thread.start()
        ext_log_thread = threading.Thread(target=self._external_log_tail_loop, args=(ctx,), daemon=True)
        ext_log_thread.start()

        # 统一主监控循环 (直连进程)
        self._monitor_active_context(ctx, lambda: proc.poll() is None, game)

        stdout_thread.join(timeout=1.0)
        exit_code = proc.poll()
        runtime_sec = round(time.time() - ctx.start_ts, 2)

        # 单实例桌面程序 (Single Instance Desktop App) 严格路径接管逻辑
        wd = tool.watchdog
        if (
            not ctx.stop_requested
            and not ctx.anomaly_triggered
            and not ctx.completed_early_by_watchdog
            and exit_code == 0
            and runtime_sec < max(3, wd.min_runtime_seconds)
        ):
            adopted_pid = self._find_existing_instance_pid(exec_path, exclude_pid=proc.pid, tool=tool)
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

                    self._monitor_active_context(ctx, lambda: existing_proc.is_running(), game)

                    runtime_sec = round(time.time() - ctx.start_ts, 2)
                    try:
                        rc = existing_proc.wait(timeout=0.2)
                        exit_code = rc if isinstance(rc, int) else 0
                    except Exception:
                        exit_code = 0

        # 标志单次监控结束，等待外部日志线程安全刷盘退出并释放管道句柄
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

        # 判断脚本终态：手动停止 / 看门狗完成收尾 / 卡死异常 / 闪退或非成功退出码 / 正常完成
        if ctx.stop_requested:
            record.status = "terminated"
            tool.last_status = "idle"
            end_line = ctx.append_log(f"任务已手动停止 (耗时 {runtime_sec}s)")
            self.broadcast_event("log", {"tool_id": tool.id, "line": end_line})
        elif ctx.completed_early_by_watchdog:
            record.status = "completed"
            tool.last_status = "success"
            done_line = ctx.append_log(f"任务已确认完成并安全收尾 (原因: {ctx.done_detected_reason or '完成信号'}, 耗时 {runtime_sec}s)")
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
                    tail_logs=ctx.log_lines[-50:]
                )
                record.anomaly_id = report.id
            else:
                record.status = "completed"
                tool.last_status = "success"
                ok_line = ctx.append_log(f"任务执行顺利完成 (ExitCode={exit_code if exit_code is not None else 0}, 耗时 {runtime_sec}s)")
                self.broadcast_event("log", {"tool_id": tool.id, "line": ok_line})
                self._run_post_log_self_check(ctx, exit_code)

        if record.log_file:
            try:
                with open(record.log_file, "a", encoding="utf-8") as f:
                    f.write("\n" + "=" * 64 + "\n")
                    f.write(f"[{datetime.now().strftime('%H:%M:%S')}] 任务结算: 状态={record.status} | 耗时={runtime_sec}s | 退出码={exit_code}\n")
                    f.write("=" * 64 + "\n")
            except Exception:
                pass

        config_manager.add_history_record(record)
        config_manager.upsert_tool(tool)
        self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": record.model_dump()})
        self.broadcast_event("process_refresh", {"tool_id": tool.id, "status": tool.last_status})
        self.broadcast_event("monitor_tick", self.get_running_tools_summary())
        return record, {"game_crashed": ctx.game_crashed}

    def _run_post_log_self_check(self, ctx: ActiveProcessContext, exit_code: Optional[int]):
        """事后日志软告警：脚本正常结束后若发现阻塞/异常线索仅做提示，不推翻成功状态"""
        wd = ctx.tool.watchdog
        if not wd.enabled or not getattr(wd, "enable_log_events", True):
            return
        if ctx.log_event == "semantic_done" or not ctx.matched_blocked_lines:
            return
        unique_hits = []
        for item in ctx.matched_blocked_lines:
            if item not in unique_hits:
                unique_hits.append(item)
            if len(unique_hits) >= 3:
                break
        hint = " | ".join(unique_hits)
        warn_line = ctx.append_log(
            f"[事后自检提示] 脚本已结束 (ExitCode={exit_code if exit_code is not None else 0})，但运行期间曾记录告警线索: {hint}"
        )
        self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": warn_line})

    def _finish_resident_process(self, ctx: ActiveProcessContext):
        """任务确认完成但脚本进程未自行退出时的体面收尾：解除常驻GUI托管或唤醒/清理CLI"""
        wd = ctx.tool.watchdog
        is_gui_or_adopted = bool(ctx.use_gui or ctx.adopted_pid)

        # 对于自带 stdin 的 CLI 进程，先尝试回车解开 pause / input() 阻塞
        if not is_gui_or_adopted and ctx.process and ctx.process.poll() is None and ctx.process.stdin:
            try:
                ctx.process.stdin.write(b"\n")
                ctx.process.stdin.flush()
                time.sleep(1.5)
            except Exception:
                pass

        if is_gui_or_adopted or getattr(wd, "resident_mode", False):
            if is_gui_or_adopted:
                msg = "[Watchdog 收尾] 已识别任务完成，保留常驻图形界面运行并自动解除本次监控托管。"
                line = ctx.append_log(msg)
                self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": line})
                return

        if ctx.process and ctx.process.poll() is None:
            msg = "[Watchdog 收尾] 脚本已完成任务但未自动退出，正在安全结束后台 CLI 进程..."
            line = ctx.append_log(msg)
            self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": line})
            try:
                ctx.process.terminate()
                ctx.process.wait(timeout=2.5)
            except Exception:
                self.terminate_process_tree(ctx.process.pid, None)

    def _monitor_active_context(
        self,
        ctx: ActiveProcessContext,
        is_proc_alive_fn: Callable[[], bool],
        game: Optional[GameEntry]
    ):
        """
        统一监控循环：
        1. 优先处理完成态收尾豁免（避免做完关游戏后被误判卡死/崩溃）
        2. 游戏存活状态与脚本心跳做“与门联锁”（脚本仍在推进时不抢杀重启中的游戏）
        3. 日志降级为心跳 + 可选停滞后介入，总超时与静默超时兜底
        """
        wd = ctx.tool.watchdog
        tick = 0
        while is_proc_alive_fn() and not ctx.stop_requested:
            tick += 1
            now = time.time()
            elapsed = now - ctx.start_ts
            idle_sec = now - ctx.last_output_ts

            # 0. 周期探查游戏/模拟器进程存活性
            if not ctx.is_dry_run and (tick == 1 or tick % 3 == 0):
                alive = self._check_game_alive(game, ctx.tool)
                ctx.game_alive = alive
                if alive is True:
                    ctx.game_ever_alive = True
                    ctx.game_missing_since = None
                    ctx.game_status_label = "在线"
                elif alive is False:
                    if ctx.game_ever_alive and ctx.game_missing_since is None:
                        ctx.game_missing_since = now
                    ctx.game_status_label = "离线" if ctx.game_ever_alive else "未启动"

            # 1. 完成态收尾观察：一旦命中完成信号，豁免后续崩溃/超时/卡死，等待自退或体面释放
            if ctx.log_event == "semantic_done":
                ctx.game_status_label = "已完成" if ctx.game_alive is False else "收尾中"
                grace = max(3, int(getattr(wd, "done_grace_seconds", 12) or 12))
                since_done = now - (ctx.done_detected_ts or ctx.log_event_ts or now)
                if since_done >= grace and idle_sec >= 3.0:
                    ctx.completed_early_by_watchdog = True
                    self._finish_resident_process(ctx)
                    break
                if tick % 2 == 0:
                    self.broadcast_event("monitor_tick", self.get_running_tools_summary())
                time.sleep(1.0)
                continue

            # 2. 游戏存活联动判定（仅在未触发完成信号时生效）
            if not ctx.is_dry_run and ctx.game_alive is False and ctx.game_ever_alive and ctx.game_missing_since is not None:
                missing_sec = now - ctx.game_missing_since
                crash_confirm = max(5, int(getattr(wd, "game_crash_confirm_seconds", 15) or 15))
                restart_grace = max(crash_confirm, int(getattr(wd, "game_restart_grace_seconds", 90) or 90))

                # 黑盒兜底：用户显式声明“游戏退出且脚本静默即视为完成”
                if wd.enabled and getattr(wd, "treat_game_exit_as_done", False):
                    if missing_sec >= crash_confirm and idle_sec >= 8.0 and elapsed >= max(5, wd.min_runtime_seconds):
                        ctx.log_event = "semantic_done"
                        ctx.done_detected_ts = now
                        ctx.done_detected_reason = "游戏已退出且脚本静默(黑盒完成判定)"
                        ctx.completed_early_by_watchdog = True
                        self._finish_resident_process(ctx)
                        break
                    ctx.game_status_label = "收尾确认中"
                elif wd.enabled and getattr(wd, "monitor_game_process", True):
                    # 与门联锁：若脚本仍在频繁输出日志，则视为脚本正在自行重拉/切换游戏，给予长宽限
                    if idle_sec < crash_confirm and missing_sec < restart_grace:
                        ctx.game_status_label = "重启/重连中"
                    elif (idle_sec >= crash_confirm and missing_sec >= crash_confirm) or missing_sec >= restart_grace:
                        ctx.game_crashed = True
                        ctx.game_status_label = "已崩溃"
                        warn_line = ctx.append_log(
                            f"[Watchdog 告警] 游戏进程消失 {int(missing_sec)}s 且{'超出重启宽限' if missing_sec >= restart_grace else '脚本同步停滞'}，判定为游戏崩溃！"
                        )
                        self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": warn_line})
                        self._trigger_stuck_handling(
                            ctx,
                            anomaly_type="game_crashed",
                            summary="任务运行中途目标游戏/模拟器进程消失且未能自愈恢复"
                        )
                        break

            # 3. 阻塞关键词加速介入（仅 idle_confirm 模式生效，且一旦后续出现正常日志会自动撤销）
            if (
                wd.enabled
                and getattr(wd, "enable_log_events", True)
                and getattr(wd, "block_action_mode", "soft_alert") == "idle_confirm"
                and ctx.blocked_candidate_ts is not None
                and (now - ctx.blocked_candidate_ts >= 12.0)
            ):
                warn_line = ctx.append_log(
                    f"[Watchdog 告警] 日志命中阻塞条件 ({ctx.blocked_candidate_reason}) 且已持续停滞 12 秒，提前结束当前等待！"
                )
                self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": warn_line})
                self._trigger_stuck_handling(
                    ctx,
                    anomaly_type="semantic_blocked",
                    summary=f"日志命中阻塞条件并停滞: {ctx.blocked_candidate_reason}"
                )
                break

            # 4. 硬性安全网：最大总时长 & 无日志心跳静默超时
            if wd.enabled:
                if wd.max_duration_minutes > 0 and elapsed > wd.max_duration_minutes * 60:
                    warn_line = ctx.append_log(
                        f"[Watchdog 告警] 任务运行已达 {elapsed/60:.1f} 分钟，超过最大限制 ({wd.max_duration_minutes} 分钟)，判定为超时卡死！"
                    )
                    self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": warn_line})
                    self._trigger_stuck_handling(
                        ctx,
                        anomaly_type="timeout_stuck",
                        summary=f"执行时间超过设定上限 ({wd.max_duration_minutes} 分钟)"
                    )
                    break

                if wd.log_idle_minutes > 0 and idle_sec > wd.log_idle_minutes * 60:
                    warn_line = ctx.append_log(
                        f"[Watchdog 告警] 终端与日志文件已连续 {idle_sec/60:.1f} 分钟无任何更新，判定为界面/逻辑卡死！"
                    )
                    self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": warn_line})
                    self._trigger_stuck_handling(
                        ctx,
                        anomaly_type="log_idle_stuck",
                        summary=f"连续 {wd.log_idle_minutes} 分钟无日志与状态输出，疑似画面卡死或连接断开"
                    )
                    break

            # 5. 每 2 秒向前端推送一次实时监控心跳
            if tick % 2 == 0:
                self.broadcast_event("monitor_tick", self.get_running_tools_summary())

            time.sleep(1.0)

    def _ensure_emulator_ready(
        self,
        tool: ToolConfig,
        wait_sec: int = 8,
        game: Optional[GameEntry] = None,
        ctx: Optional[ActiveProcessContext] = None
    ):
        """检测并拉起关联模拟器（优先雷电 ldconsole，兼容 MuMu/夜神/BlueStacks 主程序）"""
        emu_dir = (game.emulator_dir if game and game.emulator_dir else "") or tool.emulator_dir
        emu_idx = game.emulator_index if (game and game.emulator_dir) else tool.emulator_index
        if not emu_dir or not os.path.exists(emu_dir):
            return

        buf_sec = max(3, min(180, int(wait_sec or 8)))
        ldconsole = os.path.join(emu_dir, "ldconsole.exe")
        if os.path.exists(ldconsole):
            idx = str(emu_idx)
            try:
                out = subprocess.check_output([ldconsole, "isrunning", "--index", idx], timeout=5, creationflags=NO_WINDOW_FLAGS)
                state_str = decode_console_bytes(out).strip().lower()
                if state_str == "running":
                    self.emit_system_log(f"检测到模拟器 (Index={idx}) 已在运行中。", tool.id)
                    return

                self.emit_system_log(f"正在自动启动关联模拟器: {ldconsole} launch --index {idx} ...", tool.id)
                subprocess.Popen([ldconsole, "launch", "--index", idx], cwd=emu_dir, creationflags=NO_WINDOW_FLAGS)

                for _ in range(22):
                    if not self._interruptible_sleep(ctx, 2.0):
                        return
                    out_chk = subprocess.check_output([ldconsole, "isrunning", "--index", idx], timeout=5, creationflags=NO_WINDOW_FLAGS)
                    if decode_console_bytes(out_chk).strip().lower() == "running":
                        self.emit_system_log(f"模拟器已启动，等待系统引导与 ADB 端口就绪 ({buf_sec}秒)...", tool.id)
                        self._interruptible_sleep(ctx, float(buf_sec))
                        return
                return
            except Exception as e:
                self.emit_system_log(f"自动启动模拟器检测异常: {e}", tool.id)
                return

        # 通用模拟器主程序兼容兜底 (MuMu / 夜神 / BlueStacks / 逍遥)
        for cand in ("MuMuPlayer.exe", "MuMuNxDevice.exe", "NemuPlayer.exe", "dnplayer.exe", "HD-Player.exe", "Nox.exe", "MEmu.exe"):
            cand_path = os.path.join(emu_dir, cand)
            if not os.path.isfile(cand_path):
                continue
            try:
                if self._find_existing_instance_pid(cand_path):
                    self.emit_system_log(f"检测到模拟器 {cand} 已在运行中。", tool.id)
                    return
                self.emit_system_log(f"正在自动启动关联模拟器: {cand} ...", tool.id)
                subprocess.Popen([cand_path], cwd=emu_dir, creationflags=DETACHED_FLAGS, close_fds=True)
                self._interruptible_sleep(ctx, float(buf_sec))
                return
            except Exception as e:
                self.emit_system_log(f"自动启动模拟器 ({cand}) 失败: {e}", tool.id)
                return

    def _close_emulator(self, tool: ToolConfig):
        """任务完成后通过 ldconsole.exe 自动关闭关联模拟器，释放内存与显存"""
        self._close_emulator_dir(tool.emulator_dir, tool.emulator_index)

    def _close_emulator_dir(self, emulator_dir: str, index: int = 0):
        """通过 ldconsole.exe 自动退出指定索引的雷电模拟器"""
        if not emulator_dir or not os.path.exists(emulator_dir):
            return
        ldconsole = os.path.join(emulator_dir, "ldconsole.exe")
        if not os.path.exists(ldconsole):
            return
        idx = str(index)
        try:
            self.emit_system_log(f"正在关闭模拟器 (Index={idx}) 以释放内存与显存资源...")
            subprocess.run([ldconsole, "quit", "--index", idx], cwd=emulator_dir, timeout=8, creationflags=NO_WINDOW_FLAGS)
        except Exception as e:
            self.emit_system_log(f"关闭模拟器异常: {e}")

    def _apply_game_post_policy(self, game: Any, final_status: str, tool: Optional[ToolConfig] = None):
        """
        根据脚本最终终态 (completed / failed / stuck)，
        由游戏层统一执行进程管控策略（仅管游戏与模拟器；系统休眠/关机由队列与定时计划统一调度）。
        """
        dummy_tool = tool or ToolConfig(name=game.name)
        policy = self._resolve_game_policy(game, dummy_tool)
        game_procs = policy["game_procs"]
        delay_sec = policy["post_delay_sec"]
        emu_dir = policy["emu_dir"]
        emu_idx = policy["emu_index"]
        is_emu = policy["platform"] == "emulator"

        # 1. 脚本正常完成时 (On Final Success)
        if final_status == "completed":
            action = policy["post_on_success"]
            if action in ["close_all", "close_game_only"] and delay_sec > 0:
                self.emit_system_log(f"[{game.name}] 将在 {delay_sec} 秒后执行后置策略...")
                time.sleep(float(min(60, delay_sec)))

            if action == "close_all":
                self.emit_system_log(f"[{game.name}] 任务完成，执行闭环策略: 关闭客户端与模拟器")
                if game_procs:
                    self.terminate_process_tree(0, game_procs)
                if is_emu and emu_dir:
                    self._close_emulator_dir(emu_dir, emu_idx)
            elif action == "close_game_only":
                self.emit_system_log(f"[{game.name}] 任务完成，执行流水线策略: 仅关闭游戏客户端，保持模拟器待命")
                if is_emu:
                    # 仅清理非模拟器内核的进程
                    non_emu_procs = [p for p in game_procs if p.lower() not in KNOWN_EMULATOR_EXES]
                    if non_emu_procs:
                        self.terminate_process_tree(0, non_emu_procs)
                elif game_procs:
                    self.terminate_process_tree(0, game_procs)
            else:
                self.emit_system_log(f"[{game.name}] 任务完成，按策略保持游戏现场运行")

        # 2. 脚本最终异常退出/卡死时 (On Final Failure / Stuck)
        elif final_status in ["failed", "stuck"]:
            action = policy["post_on_failure"]
            if action == "kill_all":
                if delay_sec > 0:
                    time.sleep(float(min(60, delay_sec)))
                self.emit_system_log(f"[{game.name}] 脚本最终异常/卡死，执行策略: 强杀关联游戏与模拟器进程")
                if game_procs:
                    self.terminate_process_tree(0, game_procs)
                if is_emu and emu_dir:
                    self._close_emulator_dir(emu_dir, emu_idx)
            else:
                self.emit_system_log(f"[{game.name}] 脚本最终异常/卡死，执行策略: 保持现场供人工排查")

    def _inspect_log_event(self, ctx: ActiveProcessContext, text: str):
        """结合适配器契约识别完成信号与异常线索：正常推进日志会自动撤销挂起的阻塞候选"""
        wd = ctx.tool.watchdog
        if not wd.enabled or not getattr(wd, "enable_log_events", True) or not text:
            return

        from gab.adapters.registry import adapter_registry
        contract = adapter_registry.get_adapter(ctx.tool.adapter_id).get_log_contract()

        done_kws = list(getattr(wd, "log_complete_keywords", []) or []) + contract.get("complete_keywords", [])
        blocked_kws = list(getattr(wd, "log_blocked_keywords", []) or []) + contract.get("blocked_keywords", [])

        if any(k and k in text for k in done_kws):
            now = time.time()
            ctx.log_event = "semantic_done"
            ctx.log_event_reason = text[:80]
            ctx.log_event_ts = now
            ctx.done_detected_ts = ctx.done_detected_ts or now
            ctx.done_detected_reason = text[:80]
            ctx.blocked_candidate_ts = None
            ctx.blocked_candidate_reason = ""
            return

        for k in blocked_kws:
            if k and k in text:
                if len(ctx.matched_blocked_lines) < 20:
                    ctx.matched_blocked_lines.append(text[:80])
                if getattr(wd, "block_action_mode", "soft_alert") == "idle_confirm":
                    ctx.blocked_candidate_ts = time.time()
                    ctx.blocked_candidate_reason = k
                return

        # 只要紧接着输出了正常推进日志，立刻撤销此前的阻塞候选标记，绝不误杀自愈脚本
        if ctx.blocked_candidate_ts is not None:
            ctx.blocked_candidate_ts = None
            ctx.blocked_candidate_reason = ""

    def _stdout_reader_loop(self, ctx: ActiveProcessContext):
        proc = ctx.process
        if not proc or not proc.stdout:
            return
        try:
            for raw_line in iter(proc.stdout.readline, b""):
                if not raw_line:
                    break
                decoded = decode_console_bytes(raw_line).strip()
                if decoded:
                    self._inspect_log_event(ctx, decoded)
                    line = ctx.append_log(decoded)
                    self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": line})
        except Exception:
            pass

    def _resolve_external_log_targets(self, tool: ToolConfig) -> List[str]:
        """委托统一适配器框架定位选填的外部日志文件（留空则返回空列表，100% 走标准控制台管道）"""
        from gab.adapters.registry import adapter_registry
        adapter = adapter_registry.get_adapter(tool.adapter_id)
        return adapter.resolve_log_targets(tool)

    def _format_and_filter_external_log(self, raw_line: str, noise_keywords: Optional[List[str]] = None) -> Optional[str]:
        """按适配器契约过滤噪声并规范化外部日志输出"""
        line = raw_line.strip()
        if not line:
            return None
        if noise_keywords and any(k and k in line for k in noise_keywords):
            return None
        if len(line) > 400:
            line = line[:397] + "..."
        return line

    def _external_log_tail_loop(self, ctx: ActiveProcessContext):
        """增量追踪第三方工具选填的外部日志文件（若未配置外部日志，则本循环安静等待且绝不报错）"""
        import re
        from gab.adapters.registry import adapter_registry

        file_positions: Dict[str, int] = {}
        last_target_scan_ts = 0.0
        noise_keywords = adapter_registry.get_adapter(ctx.tool.adapter_id).get_log_contract().get("noise_keywords", [])

        while ctx.is_active and not ctx.stop_requested:
            try:
                now = time.time()
                if now - last_target_scan_ts > (2.0 if now - ctx.start_ts < 20.0 else 10.0):
                    targets = self._resolve_external_log_targets(ctx.tool)
                    for t in targets:
                        if t not in file_positions and os.path.exists(t):
                            f_size = os.path.getsize(t)
                            is_new_session_log = bool(re.search(r'\d{4}-\d{2}-\d{2}-\d+\.log$', t))
                            file_positions[t] = 0 if (is_new_session_log and f_size < 100 * 1024) else f_size
                    if file_positions:
                        ctx.log_channel_mode = "双通道"
                    last_target_scan_ts = now

                for fpath in list(file_positions.keys()):
                    if not os.path.exists(fpath):
                        continue
                    curr_size = os.path.getsize(fpath)
                    last_pos = file_positions.get(fpath, 0)
                    if curr_size < last_pos:
                        last_pos = 0
                    if curr_size > last_pos:
                        with open(fpath, "rb") as f:
                            f.seek(last_pos)
                            new_bytes = f.read(curr_size - last_pos)
                        file_positions[fpath] = curr_size
                        text = decode_console_bytes(new_bytes)
                        for raw_ln in text.splitlines():
                            fmt = self._format_and_filter_external_log(raw_ln, noise_keywords)
                            if fmt:
                                self._inspect_log_event(ctx, fmt)
                                formatted = ctx.append_log(fmt)
                                self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": formatted})
            except Exception:
                pass
            time.sleep(1.0)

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
            tail_logs=ctx.log_lines[-50:]
        )
        ctx.anomaly_triggered = report

        if wd.on_stuck_policy == OnStuckPolicy.IGNORE:
            ignore_line = ctx.append_log("[Watchdog 处置] 策略为『忽略异常』，已记录报告，保持进程。")
            self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": ignore_line})
            return

        # 精确终止卡死脚本进程树（含单实例接管 PID），绝不越权强杀游戏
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
        tail_logs: List[str]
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
            tail_logs=tail_logs
        )
        config_manager.save_anomaly(report)
        self.broadcast_event("anomaly", report.model_dump())
        return report

    def _run_simulated_process(
        self,
        tool: ToolConfig,
        record: TaskRunRecord,
        configured_path: str,
        ctx: Optional[ActiveProcessContext] = None
    ) -> TaskRunRecord:
        """
        点击【模拟演练】时提供逼真的任务执行流，方便测试序列调度与实时终端监控
        """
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
            f"[{tool.name}] 自动化任务序列全部执行完毕！"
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

        # 沙盒演练模式：仅屏幕实时终端打印，不污染历史记录与磁盘物理日志
        self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": record.model_dump()})
        self.broadcast_event("process_refresh", {"tool_id": tool.id, "status": tool.last_status})
        self.broadcast_event("monitor_tick", self.get_running_tools_summary())
        return record


runner_service = RunnerService()

