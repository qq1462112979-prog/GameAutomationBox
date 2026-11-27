# -*- coding: utf-8 -*-
"""
任务执行器、实时终端日志流与防卡死/防闪退监控编排门面 (Task Runner & Watchdog Service)
核心职责：
1. 占位防重入与同目录兄弟流程卡并发冲突拦截
2. 编排运行前非破坏性配置快照、游戏环境准备与多轮重试状态机
3. 衔接进程启动/单轮执行 (process_launcher) 与 Web/窗口接管
4. 异常报告生成与 WebSocket 事件广播
"""

import os
import time
import subprocess
import threading
from datetime import datetime
from typing import Dict, List, Optional, Callable, Any, Tuple
import psutil

from gab.core.models import (
    ToolConfig,
    AnomalyReport,
    TaskRunRecord,
    OnStuckPolicy,
    OnRetryGameAction,
)
from gab.core.config import config_manager
from gab.core.win_utils import GENERIC_SHELL_EXES
from gab.services.game_env import game_env_manager
from gab.services.log_watchdog import ActiveProcessContext
from gab.services.process_launcher import (
    execute_single_attempt,
    format_mode_label,
    launch_tool_client as launcher_launch_tool_client,
    preflight_check,
    resolve_execution_target,
    terminate_process_tree as launcher_terminate_process_tree,
)
from gab.services.process_monitor import KNOWN_EMULATOR_EXES
from gab.services.web_takeover import web_takeover_service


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

    def make_tool_logger(self, tool_id: str) -> Callable[[str], None]:
        """构造绑定指定 tool_id 的系统日志回调，避免单参钩子误写至全量并发任务"""
        return lambda text: self.emit_system_log(text, tool_id=tool_id)

    def clear_global_logs(self):
        with self._lock:
            self.global_logs.clear()
        self.broadcast_event("logs_cleared", {})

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

    @staticmethod
    def _normalize_root_dir(root_dir: str) -> str:
        raw = (root_dir or "").strip()
        if not raw:
            return ""
        try:
            return os.path.normcase(os.path.normpath(os.path.abspath(raw)))
        except Exception:
            return os.path.normcase(raw)

    @staticmethod
    def resolve_effective_config_override(
        tool: ToolConfig,
        config_override: Optional[Dict[str, Any]] = None,
    ) -> Optional[Dict[str, Any]]:
        """解析实际生效的运行前临时配置覆写：显式入参 > 卡片级预设 (结构化序列/黑盒模板) > 无覆写"""
        if config_override is not None:
            return config_override if config_override.get("enabled") else None
        if getattr(tool, "config_override_enabled", False):
            mode = (getattr(tool, "config_override_mode", "sequence") or "sequence").strip().lower()
            if mode == "blackbox" and getattr(tool, "blackbox_profile_files", None):
                return {
                    "enabled": True,
                    "mode": "blackbox",
                    "blackbox_profile_files": list(getattr(tool, "blackbox_profile_files", None) or []),
                }
            if getattr(tool, "task_overrides", None):
                inst_id = getattr(tool, "config_instance_id", "") or ""
                return {
                    "enabled": True,
                    "mode": "sequence",
                    "sequence_key": getattr(tool, "config_sequence_key", "") or "",
                    "instance_id": inst_id,
                    "tasks": list(getattr(tool, "task_overrides", None) or []),
                    "set_active": bool(inst_id),
                }
        return None

    def _find_root_conflict_locked(self, tool: ToolConfig) -> Optional[ActiveProcessContext]:
        target_root = self._normalize_root_dir(getattr(tool, "root_dir", ""))
        if not target_root:
            return None
        for tid, ctx in self.active_contexts.items():
            if tid == tool.id or not ctx or not ctx.is_active or ctx.stop_requested:
                continue
            if ctx.is_dry_run:
                continue
            if (
                ctx.phase not in ("preparing", "retrying")
                and ctx.process
                and ctx.process.poll() is not None
                and not (ctx.adopted_pid and psutil.pid_exists(ctx.adopted_pid))
            ):
                continue
            if self._normalize_root_dir(getattr(ctx.tool, "root_dir", "")) == target_root:
                return ctx
        return None

    def find_root_conflict(self, tool: ToolConfig) -> Optional[Dict[str, str]]:
        """检查同工具根目录是否有其他兄弟流程卡正在执行真实任务"""
        with self._lock:
            ctx = self._find_root_conflict_locked(tool)
            if not ctx:
                return None
            return {"tool_id": ctx.tool.id, "tool_name": ctx.tool.name}

    def is_tool_running(self, tool_id: str) -> bool:
        with self._lock:
            ctx = self.active_contexts.get(tool_id)
            if not ctx or not ctx.is_active or ctx.stop_requested:
                return False
            if ctx.phase in ("preparing", "retrying") or ctx.is_dry_run:
                return True
            if ctx.process and ctx.process.poll() is None:
                return True
            if ctx.adopted_pid and psutil.pid_exists(ctx.adopted_pid):
                return True
            return False

    def get_running_tasks_count(self) -> int:
        """统计正在运行中的真实任务卡片数（排除 run_kind == 'service' 的常驻服务）"""
        with self._lock:
            return sum(
                1
                for ctx in self.active_contexts.values()
                if ctx.is_active and ctx.run_kind != "service"
            )

    @staticmethod
    def _auto_minimize_on_run_if_needed(dry_run: bool, ctx: ActiveProcessContext) -> None:
        """真实任务进入启动阶段前，按全局设置自动最小化可见 GAB 窗口以让出前台焦点锁"""
        if dry_run or ctx.run_kind == "service":
            return
        if not getattr(config_manager.config.settings, "auto_minimize_on_run", True):
            return
        try:
            from gab.services.window_manager import window_manager

            res = window_manager.minimize()
            if res.get("success") and not res.get("already_minimized"):
                time.sleep(0.05)
        except Exception:
            pass

    @staticmethod
    def _compute_max_attempts(tool: ToolConfig, dry_run: bool) -> int:
        wd = tool.watchdog
        if dry_run or not wd.enabled or wd.on_stuck_policy == OnStuckPolicy.IGNORE:
            return 1
        if wd.on_stuck_policy == OnStuckPolicy.RETRY_TASK:
            return 1 + max(1, wd.max_retries or 1)
        return 1 + max(0, wd.max_retries or 0)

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
        """原子占用工具执行槽位，防止准备期并发重入及同目录兄弟流程卡并发冲突"""
        should_clear_logs = False
        with self._lock:
            existing = self.active_contexts.get(tool.id)
            if existing and existing.is_active and not existing.stop_requested:
                return None
            if not dry_run and self._find_root_conflict_locked(tool):
                return None

            # 统一在后端执行“启动新任务前自动清空旧日志”：仅对非队列子步骤且当前无其他任务在跑时生效
            if (
                trigger_source not in ("queue", "webui_takeover")
                and not self.active_contexts
                and getattr(config_manager.config.settings, "auto_clear_logs_on_run", False)
            ):
                should_clear_logs = True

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

        if should_clear_logs:
            self.clear_global_logs()
        return ctx

    @staticmethod
    def _format_root_conflict_error(conflict: Dict[str, str]) -> str:
        return (
            f"同工具目录的流程卡 [{conflict['tool_name']}] 正在运行中，"
            "为防止共享配置快照与进程冲突，请等待其结束后再启动"
        )

    def start_tool_async(
        self,
        tool: ToolConfig,
        override_args: str = "",
        use_gui: bool = False,
        dry_run: bool = False,
        trigger_source: str = "manual",
        source_id: str = "",
        source_label: str = "",
        config_override: Optional[Dict[str, Any]] = None,
        force_override_args: bool = False,
    ) -> Dict[str, Any]:
        """原子抢占槽位后异步拉起任务，彻底杜绝连点或定时并发重入"""
        max_attempts = self._compute_max_attempts(tool, dry_run)
        check_root = not dry_run
        if check_root:
            conflict = self.find_root_conflict(tool)
            if conflict:
                return {"success": False, "error": self._format_root_conflict_error(conflict)}
        reserved = self.try_reserve_tool(
            tool, use_gui=use_gui, dry_run=dry_run, max_attempts=max_attempts,
            trigger_source=trigger_source, source_id=source_id, source_label=source_label,
        )
        if not reserved:
            if check_root:
                conflict = self.find_root_conflict(tool)
                if conflict:
                    return {"success": False, "error": self._format_root_conflict_error(conflict)}
            return {"success": False, "error": f"{tool.name} 当前已在运行或准备中"}

        self.broadcast_event("monitor_tick", self.get_running_tools_summary())
        t = threading.Thread(
            target=self.run_tool_sync,
            args=(tool, override_args, use_gui, dry_run, reserved),
            kwargs={"config_override": config_override, "force_override_args": force_override_args},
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
                _, web_port = web_takeover_service.extract_host_port(
                    web_takeover_service.normalize_web_url(ctx.tool.web_ui_url)
                )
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

    def terminate_process_tree(self, pid: int, also_kill_names: Optional[List[str]] = None, tool_id: str = "system"):
        launcher_terminate_process_tree(pid, also_kill_names=also_kill_names, emit_log=self.make_tool_logger(tool_id))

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

        self.terminate_process_tree(pid, also_kill_names=list(kill_names) if kill_names else None, tool_id=tool_id)

        if kill_game and game and getattr(game, "platform", "") == "emulator" and policy.get("emu_dir"):
            game_env_manager.close_emulator_dir(
                policy["emu_dir"], policy.get("emu_index", 0), emit_log=self.make_tool_logger(tool_id)
            )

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

    def _record_start_failure(
        self,
        tool: ToolConfig,
        summary: str,
        cmd_display: str = "",
        record: Optional[TaskRunRecord] = None,
        log_prefix: str = "",
        tail_logs: Optional[List[str]] = None,
    ) -> TaskRunRecord:
        """统一结算启动失败（体检拦截、快照拦截、Popen 异常）的历史记录、异常报告与事件推送"""
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        if record is None:
            record = TaskRunRecord(
                tool_id=tool.id,
                tool_name=tool.name,
                start_time=now_str,
                end_time=now_str,
                status="failed",
                command_line=cmd_display,
                log_file="",
            )
        else:
            record.status = "failed"
            record.end_time = now_str

        tool.last_run_time = record.start_time
        tool.last_status = "error"
        config_manager.add_history_record(record)
        config_manager.patch_tool_fields(tool.id, last_run_time=record.start_time, last_status="error")
        if log_prefix:
            self.emit_system_log(f"{log_prefix} {summary}", tool.id)
        self._handle_anomaly(
            tool=tool,
            record=record,
            anomaly_type="start_failed",
            summary=summary,
            runtime_sec=0.0,
            exit_code=-1,
            tail_logs=tail_logs or [summary],
        )
        self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": record.model_dump()})
        return record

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
        config_override: Optional[Dict[str, Any]] = None,
        force_override_args: bool = False,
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
            conflict = None if dry_run else self.find_root_conflict(tool)
            err_detail = (
                f"同工具目录的流程卡 [{conflict['tool_name']}] 正在运行中，为防止配置快照与进程冲突已跳过本次启动。"
                if conflict
                else f"[{tool.name}] 跳过重复启动：该工具当前已在运行或准备中。"
            )
            now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            self.emit_system_log(err_detail, tool.id)
            return TaskRunRecord(
                tool_id=tool.id,
                tool_name=tool.name,
                start_time=now_str,
                end_time=now_str,
                status="failed",
                command_line="",
                log_file="",
            )

        from gab.adapters.registry import adapter_registry

        adapter = adapter_registry.get_adapter(tool.adapter_id)
        exec_path, _, _, _ = resolve_execution_target(tool, override_args="", use_gui=use_gui)
        requires_game_env = adapter.requires_game_env() and ctx.run_kind != "service"
        game = config_manager.get_game(tool.game_id) if (tool.game_id and requires_game_env) else None
        wd = tool.watchdog
        last_record: Optional[TaskRunRecord] = None
        last_meta: Dict[str, Any] = {}
        active_snapshot_id: Optional[str] = None

        try:
            preflight_err = preflight_check(tool, exec_path, dry_run)
            if preflight_err:
                return self._record_start_failure(
                    tool,
                    summary=preflight_err,
                    cmd_display=f'"{exec_path}"'.strip(),
                    log_prefix="[启动前体检拦截]",
                )

            effective_override = self.resolve_effective_config_override(tool, config_override)
            if effective_override and effective_override.get("enabled"):
                ov_mode = str(effective_override.get("mode") or "sequence").strip().lower()
                ov_tasks = list(effective_override.get("tasks") or [])
                ov_inst = str(effective_override.get("instance_id") or "")
                ov_bb_files = list(effective_override.get("blackbox_profile_files") or [])
                enabled_cnt = sum(1 for t in ov_tasks if isinstance(t, dict) and t.get("enabled"))
                ov_desc = (
                    f"黑盒配置模板 ({len(ov_bb_files)} 个文件)"
                    if ov_mode == "blackbox"
                    else f"任务序列 (实例: {ov_inst or '默认'}, 启用 {enabled_cnt}/{len(ov_tasks)} 项)"
                )
                if dry_run:
                    self.emit_system_log(f"[{tool.name}] [模拟演练] 将临时快照并覆写{ov_desc}，结束后自动还原。", tool.id)
                else:
                    from gab.services.config_snapshot import config_snapshot_service

                    snap_res = config_snapshot_service.apply_temporary_override(adapter.spec, tool, effective_override)
                    if not snap_res.get("success"):
                        return self._record_start_failure(
                            tool,
                            summary=f"临时配置覆写失败: {snap_res.get('error', '未知错误')}",
                            cmd_display=f'"{exec_path}"'.strip(),
                            log_prefix="[配置快照拦截]",
                        )
                    active_snapshot_id = snap_res["snapshot_id"]
                    touched_txt = ", ".join(snap_res.get("touched_files", []))
                    self.emit_system_log(
                        f"[{tool.name}] 已创建运行前快照 ({active_snapshot_id}) 并覆写{ov_desc}: {touched_txt}",
                        tool.id,
                    )

            self._auto_minimize_on_run_if_needed(dry_run, ctx)

            if not dry_run and requires_game_env:
                tool_term = lambda pid, also=None: self.terminate_process_tree(pid, also_kill_names=also, tool_id=tool.id)
                self.broadcast_event("monitor_tick", self.get_running_tools_summary())
                ok = game_env_manager.prepare_game_environment(
                    game,
                    tool,
                    force_restart=False,
                    ctx=ctx,
                    emit_log=self.emit_system_log,
                    interruptible_sleep=self._interruptible_sleep,
                    terminate_fn=tool_term,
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
                    config_manager.patch_tool_fields(tool.id, last_status="idle")
                    self.emit_system_log(f"[{tool.name}] 在准备环境阶段已手动取消启动。", tool.id)
                    self.broadcast_event("status_change", {"tool_id": tool.id, "status": "idle", "record": rec.model_dump()})
                    return rec

            attempt = 0
            while attempt < max_attempts:
                attempt += 1
                if attempt > 1:
                    if ctx.stop_requested or ctx.run_kind == "service":
                        break
                    ctx.phase = "retrying"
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
                            game,
                            tool,
                            force_restart=True,
                            ctx=ctx,
                            emit_log=self.emit_system_log,
                            interruptible_sleep=self._interruptible_sleep,
                            terminate_fn=lambda pid, also=None: self.terminate_process_tree(pid, also_kill_names=also, tool_id=tool.id),
                        ):
                            break
                    else:
                        self.emit_system_log(
                            f"[{tool.name}] 第 {attempt - 1}/{max_attempts - 1} 次重试：维持游戏运行，3 秒后仅重启脚本...",
                            tool.id,
                        )
                        if not self._interruptible_sleep(ctx, 3.0):
                            break

                last_record, last_meta = execute_single_attempt(
                    runner=self,
                    tool=tool,
                    override_args=override_args,
                    use_gui=use_gui,
                    dry_run=dry_run,
                    attempt=attempt,
                    max_attempts=max_attempts,
                    game=game,
                    ctx=ctx,
                    force_override_args=force_override_args,
                )
                if last_record.status in ("completed", "terminated"):
                    break

            if last_record and not dry_run and game and requires_game_env and last_record.status != "terminated":
                ctx.phase = "finishing"
                ctx.mode_label = "收尾清理中"
                self.broadcast_event("monitor_tick", self.get_running_tools_summary())
                try:
                    game_env_manager.apply_game_post_policy(
                        game,
                        last_record.status,
                        tool=tool,
                        emit_log=self.make_tool_logger(tool.id),
                        terminate_fn=lambda pid, also=None: self.terminate_process_tree(pid, also_kill_names=also, tool_id=tool.id),
                    )
                except Exception as e:
                    self.emit_system_log(f"执行游戏级进程策略联动提示: {e}", tool.id)

            return last_record or ctx.run_record
        finally:
            if active_snapshot_id:
                try:
                    from gab.services.config_snapshot import config_snapshot_service

                    rest_res = config_snapshot_service.restore_snapshot(active_snapshot_id, delete_after=True)
                    if rest_res.get("success"):
                        files_txt = ", ".join(rest_res.get("restored_files", []))
                        self.emit_system_log(
                            f"[{tool.name}] 已从快照 ({active_snapshot_id}) 无损还原本地默认配置: {files_txt}",
                            tool.id,
                        )
                    else:
                        self.emit_system_log(
                            f"[{tool.name}] 警告：还原配置快照 ({active_snapshot_id}) 失败: {rest_res.get('error')}",
                            tool.id,
                        )
                except Exception as exc:
                    self.emit_system_log(f"[{tool.name}] 还原配置快照异常: {exc}", tool.id)
            ctx.is_active = False
            ctx.close_log_file()
            with self._lock:
                if self.active_contexts.get(tool.id) is ctx:
                    self.active_contexts.pop(tool.id, None)
            self.broadcast_event("monitor_tick", self.get_running_tools_summary())
            self.broadcast_event("process_refresh", {"tool_id": tool.id})

    _format_mode_label = staticmethod(format_mode_label)

    @staticmethod
    def _resolve_execution_target(
        tool: ToolConfig,
        override_args: str = "",
        use_gui: bool = False,
        force_override_args: bool = False,
    ) -> Tuple[str, str, str, bool]:
        return resolve_execution_target(tool, override_args=override_args, use_gui=use_gui, force_override_args=force_override_args)

    def _reset_context_for_attempt(
        self,
        ctx: ActiveProcessContext,
        record: TaskRunRecord,
        process: Optional[subprocess.Popen],
        use_gui: bool,
        is_dry_run: bool,
        attempt: int,
        max_attempts: int,
        exec_mode: str = "cli",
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
            ctx.mode_label = format_mode_label(exec_mode, use_gui, is_dry_run, ctx.run_kind)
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
            ctx.ignore_anomaly_notified = False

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
            ctx.ignore_anomaly_notified = True
            ignore_line = ctx.append_log("[Watchdog 处置] 策略为『忽略异常』，已记录报告，保持进程继续运行。")
            self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": ignore_line})
            return

        kill_line = ctx.append_log(f"[Watchdog 处置] 正在终止异常脚本进程 ({anomaly_type})...")
        self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": kill_line})
        target_pid = ctx.adopted_pid or (ctx.process.pid if ctx.process else 0)
        self.terminate_process_tree(target_pid, None, tool_id=ctx.tool.id)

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

    @classmethod
    def _probe_http_web_endpoint(cls, url: str, port: Optional[int], timeout: float = 1.2) -> Dict[str, Any]:
        return web_takeover_service.probe_http_web_endpoint(url, port, timeout=timeout)

    def launch_tool_client(self, tool: ToolConfig, background: bool = False) -> Dict[str, Any]:
        return launcher_launch_tool_client(tool, self, background=background)

    def takeover_web_service(self, tool: ToolConfig, auto_start: bool = True) -> Dict[str, Any]:
        return web_takeover_service.takeover_web_service(tool, self, auto_start=auto_start)

    def stop_web_service(self, tool: ToolConfig) -> Dict[str, Any]:
        return web_takeover_service.stop_web_service(tool, self)

    def takeover_tool_window(self, tool: ToolConfig, action: str = "focus", auto_start: bool = True) -> Dict[str, Any]:
        from gab.services.window_manager import window_manager

        return window_manager.takeover_tool_window(tool, self, action=action, auto_start=auto_start)


runner_service = RunnerService()
