# -*- coding: utf-8 -*-
"""
任务序列集中执行与定时周期调度服务 (Queue Executor & Cron/Interval Scheduler)
支持：
1. 序列化“一条龙”串联执行：严格按预设顺序依次启动各游戏的自动化脚本，完成后等待缓冲时间再自动启动下一个任务
2. 异常联动决策：当序列中某个工具发生卡死或闪退时，根据工具的 Watchdog 策略决定是自动跳过继续下一游戏，还是中止整个队列
3. 定时与周期循环：支持按每日固定时间点（如凌晨 04:30）或固定时间间隔（如每 240 分钟）自动触发序列或单工具任务
"""

import os
import time
import calendar
import ctypes
import threading
import subprocess
from datetime import datetime
from typing import Dict, Any, Optional, List, Callable

from gab.core.models import (
    TaskQueueConfig,
    ScheduleItem,
    OnStuckPolicy,
)
from gab.core.config import config_manager
from gab.core.win_utils import NO_WINDOW_FLAGS, request_graceful_shutdown
from gab.services.runner import runner_service


class QueueSchedulerService:
    """管理任务队列串联执行与后台定时调度器"""

    def __init__(self):
        self._lock = threading.RLock()
        self.active_queue_state: Dict[str, Any] = self._empty_queue_state()
        self.active_schedule_states: Dict[str, Dict[str, Any]] = {}
        self._scheduler_thread: Optional[threading.Thread] = None
        self._scheduler_stop = False
        self.shutdown_pending_until: Optional[float] = None

    @staticmethod
    def _empty_queue_state() -> Dict[str, Any]:
        return {
            "running": False,
            "queue_id": None,
            "queue_name": "",
            "current_step_index": -1,
            "total_steps": 0,
            "current_tool_id": None,
            "current_tool_name": "",
            "wait_remaining_seconds": 0,
            "wait_total_seconds": 0,
            "next_tool_name": "",
            "schedule_id": None,
            "schedule_name": "",
            "dry_run": False,
            "step_results": [],
            "stop_requested": False,
        }

    def get_shutdown_remaining_seconds(self) -> int:
        if not self.shutdown_pending_until:
            return 0
        rem = int(self.shutdown_pending_until - time.time())
        if rem <= 0:
            self.shutdown_pending_until = None
            return 0
        return rem

    def clear_shutdown_pending(self):
        had_pending = bool(self.shutdown_pending_until)
        self.shutdown_pending_until = None
        if had_pending:
            runner_service.broadcast_event("shutdown_countdown", {"remaining_seconds": 0})

    def start_background_scheduler(self):
        """启动后台定时与循环检测守护线程"""
        if self._scheduler_thread and self._scheduler_thread.is_alive():
            return
        self._scheduler_stop = False
        self._scheduler_thread = threading.Thread(target=self._scheduler_loop, daemon=True)
        self._scheduler_thread.start()

    def stop_background_scheduler(self):
        """通知后台定时调度线程退出"""
        self._scheduler_stop = True

    def get_queue_state(self) -> Dict[str, Any]:
        with self._lock:
            state = dict(self.active_queue_state)
            state["step_results"] = [dict(r) for r in self.active_queue_state.get("step_results", [])]
            return state

    def get_schedule_states(self) -> Dict[str, Dict[str, Any]]:
        with self._lock:
            return {sid: dict(st) for sid, st in self.active_schedule_states.items()}

    def _set_schedule_state(self, sched_id: str, state: Dict[str, Any]):
        with self._lock:
            self.active_schedule_states[sched_id] = dict(state)
        runner_service.broadcast_event("schedule_update", self.get_schedule_states())

    def _update_schedule_state(self, sched_id: str, **fields: Any):
        changed = False
        with self._lock:
            if sched_id in self.active_schedule_states:
                self.active_schedule_states[sched_id].update(fields)
                changed = True
        if changed:
            runner_service.broadcast_event("schedule_update", self.get_schedule_states())

    def _clear_schedule_state(self, sched_id: str):
        removed = False
        with self._lock:
            if sched_id in self.active_schedule_states:
                self.active_schedule_states.pop(sched_id, None)
                removed = True
        if removed:
            runner_service.broadcast_event("schedule_update", self.get_schedule_states())

    def start_queue_async(
        self,
        queue_id: str,
        dry_run: bool = False,
        on_complete: Optional[Callable[[bool, bool], None]] = None,
        schedule_id: Optional[str] = None,
        schedule_name: str = "",
    ) -> Dict[str, Any]:
        """异步启动指定的序列化任务队列，原子占位防止连点并发，支持执行完成回调"""
        target_q: Optional[TaskQueueConfig] = None
        for q in config_manager.config.queues:
            if q.id == queue_id:
                target_q = q
                break

        if not target_q:
            return {"success": False, "error": f"未找到任务队列 ID: {queue_id}"}

        enabled_steps = [s for s in target_q.steps if s.enabled]
        if not enabled_steps:
            return {"success": False, "error": "该队列中没有已启用的任务步骤"}

        with self._lock:
            if self.active_queue_state.get("running"):
                return {"success": False, "error": f"当前已有序列正在运行中: {self.active_queue_state['queue_name']}"}
            self.active_queue_state = {
                "running": True,
                "queue_id": target_q.id,
                "queue_name": target_q.name,
                "current_step_index": 0,
                "total_steps": len(enabled_steps),
                "current_tool_id": None,
                "current_tool_name": "",
                "wait_remaining_seconds": 0,
                "wait_total_seconds": 0,
                "next_tool_name": "",
                "schedule_id": schedule_id,
                "schedule_name": schedule_name,
                "dry_run": dry_run,
                "step_results": [
                    {"step_id": s.step_id, "tool_id": s.tool_id, "status": "pending"}
                    for s in enabled_steps
                ],
                "stop_requested": False,
            }

        if (
            getattr(config_manager.config.settings, "auto_clear_logs_on_run", False)
            and not runner_service.active_contexts
        ):
            runner_service.clear_global_logs()

        t = threading.Thread(
            target=self._run_queue_worker,
            args=(target_q, dry_run, on_complete, schedule_id, schedule_name),
            daemon=True,
        )
        t.start()
        return {"success": True, "message": f"已启动任务序列: {target_q.name}"}

    def stop_active_queue(self) -> Dict[str, Any]:
        """中止正在执行的任务序列，并立即强制清理当前运行的子工具及其关联游戏进程"""
        with self._lock:
            if not self.active_queue_state.get("running"):
                return {"success": False, "error": "当前没有正在运行的任务队列"}
            self.active_queue_state["stop_requested"] = True
            self.active_queue_state["wait_remaining_seconds"] = 0
            curr_tid = self.active_queue_state.get("current_tool_id")
            linked_sched_id = self.active_queue_state.get("schedule_id")
            if linked_sched_id and linked_sched_id in self.active_schedule_states:
                self.active_schedule_states[linked_sched_id]["stop_requested"] = True
                self.active_schedule_states[linked_sched_id]["phase_label"] = "正在停止..."

        runner_service.broadcast_event("queue_update", self.get_queue_state())
        if linked_sched_id:
            runner_service.broadcast_event("schedule_update", self.get_schedule_states())

        runner_service.emit_system_log("收到中止任务序列指令，正在强制清理当前步骤与关联游戏进程...")
        if curr_tid:
            runner_service.stop_tool(curr_tid, reason="用户中止任务序列", kill_game=True)
        return {"success": True, "message": "已成功中止队列并清理关联进程"}

    def _run_queue_worker(
        self,
        queue: TaskQueueConfig,
        dry_run: bool = False,
        on_complete: Optional[Callable[[bool, bool], None]] = None,
        schedule_id: Optional[str] = None,
        schedule_name: str = "",
    ):
        enabled_steps = [s for s in queue.steps if s.enabled]
        all_succeeded = False
        was_stopped = False
        try:
            runner_service.broadcast_event("queue_update", self.get_queue_state())
            runner_service.emit_system_log(
                f"========== 开始执行任务序列: 【{queue.name}】 (共 {len(enabled_steps)} 项任务) =========="
            )

            for idx, step in enumerate(enabled_steps):
                if self.active_queue_state.get("stop_requested"):
                    runner_service.emit_system_log(f"序列 【{queue.name}】 已被手动中止。")
                    break

                tool = config_manager.get_tool(step.tool_id)
                if not tool:
                    runner_service.emit_system_log(f"[跳过] 步骤 {idx + 1}: 找不到关联的工具 (ID={step.tool_id})")
                    self._update_step_status(idx, "skipped")
                    continue

                with self._lock:
                    self.active_queue_state["current_step_index"] = idx
                    self.active_queue_state["current_tool_id"] = tool.id
                    self.active_queue_state["current_tool_name"] = tool.name
                    self.active_queue_state["wait_remaining_seconds"] = 0
                    self.active_queue_state["wait_total_seconds"] = 0
                    self.active_queue_state["next_tool_name"] = ""
                    if 0 <= idx < len(self.active_queue_state["step_results"]):
                        self.active_queue_state["step_results"][idx]["status"] = "running"

                if schedule_id:
                    self._update_schedule_state(
                        schedule_id,
                        current_tool_id=tool.id,
                        current_tool_name=tool.name,
                        phase_label=f"序列步骤 {idx + 1}/{len(enabled_steps)}",
                    )

                # 确定该步骤实际生效的启动参数模式 (preset: 跟随脚本库配置; custom: 自定义覆盖)
                param_mode = getattr(step, "param_mode", "preset")
                is_custom_args = (param_mode == "custom")
                effective_args = step.override_args if is_custom_args else ""

                tool_preset_args = ((tool.gui_args or tool.cli_args) if step.use_gui_mode else tool.cli_args) or ""
                if is_custom_args:
                    mode_desc = f"自定义覆盖: {step.override_args or '(空)'}"
                else:
                    mode_desc = f"脚本库预设: {tool_preset_args or '(默认)'}"

                if getattr(tool, "config_override_enabled", False):
                    ov_mode = (getattr(tool, "config_override_mode", "sequence") or "sequence").lower()
                    if ov_mode == "blackbox" and getattr(tool, "blackbox_profile_files", None):
                        mode_desc += " · 卡片黑盒模板"
                    elif getattr(tool, "task_overrides", None):
                        mode_desc += " · 卡片序列预设"

                runner_service.broadcast_event("queue_update", self.get_queue_state())
                runner_service.emit_system_log(
                    f"---> [序列步骤 {idx + 1}/{len(enabled_steps)}] 正在启动: {tool.name} ({tool.game_name}) [{mode_desc}]"
                )

                src_type = "schedule" if schedule_id else "queue"
                src_id = schedule_id or queue.id
                src_label = (
                    f"定时 · {schedule_name} ({idx + 1}/{len(enabled_steps)})"
                    if schedule_id
                    else f"序列 ({idx + 1}/{len(enabled_steps)})"
                )

                record = runner_service.run_tool_sync(
                    tool=tool,
                    override_args=effective_args,
                    use_gui=step.use_gui_mode,
                    dry_run=dry_run,
                    trigger_source=src_type,
                    source_id=src_id,
                    source_label=src_label,
                    force_override_args=is_custom_args,
                )

                self._update_step_status(idx, record.status)
                runner_service.emit_system_log(
                    f"<--- [序列步骤 {idx + 1}/{len(enabled_steps)}] {tool.name} 执行结束，状态: {record.status} (耗时 {record.duration_seconds}s)"
                )

                # 方案 A：若用户在脚本卡片或驾驶舱手动终止当前步骤，则联动中止整个所属序列
                if record.status == "terminated" or self.active_queue_state.get("stop_requested"):
                    with self._lock:
                        self.active_queue_state["stop_requested"] = True
                    runner_service.emit_system_log(
                        f"[序列中止] 步骤 [{tool.name}] 已被手动终止，所属任务序列 【{queue.name}】 同步中止。"
                    )
                    break

                # 检查是否因为异常且策略为 ABORT_QUEUE 而需要中断整个队列
                if record.status in ("stuck", "failed"):
                    if tool.watchdog.on_stuck_policy == OnStuckPolicy.ABORT_QUEUE:
                        runner_service.emit_system_log(
                            f"[序列中止] 因 [{tool.name}] 发生异常且策略设为『中止整个队列』，后续步骤已取消。"
                        )
                        break
                    else:
                        runner_service.emit_system_log(
                            f"[序列容错] [{tool.name}] 发生异常但已按策略处置，将继续执行序列中的下一个游戏脚本。"
                        )

                # 步骤间缓冲等待（向监控驾驶舱推送实时倒计时）
                if idx < len(enabled_steps) - 1 and not self.active_queue_state.get("stop_requested"):
                    wait_sec = max(0, step.wait_after_seconds or 0)
                    if wait_sec > 0:
                        next_step = enabled_steps[idx + 1]
                        next_tool = config_manager.get_tool(next_step.tool_id)
                        next_name = next_tool.name if next_tool else next_step.tool_id
                        runner_service.emit_system_log(f"等待 {wait_sec} 秒后启动下一项任务: {next_name}...")
                        if schedule_id:
                            self._update_schedule_state(
                                schedule_id,
                                current_tool_id=None,
                                current_tool_name="",
                                phase_label=f"步间等待 ({wait_sec}s)",
                            )
                        for rem in range(wait_sec, 0, -1):
                            if self.active_queue_state.get("stop_requested"):
                                break
                            with self._lock:
                                self.active_queue_state["current_tool_id"] = None
                                self.active_queue_state["current_tool_name"] = ""
                                self.active_queue_state["wait_total_seconds"] = wait_sec
                                self.active_queue_state["wait_remaining_seconds"] = rem
                                self.active_queue_state["next_tool_name"] = next_name
                            runner_service.broadcast_event("queue_update", self.get_queue_state())
                            for _ in range(2):
                                if self.active_queue_state.get("stop_requested"):
                                    break
                                time.sleep(0.5)

                        with self._lock:
                            self.active_queue_state["wait_remaining_seconds"] = 0
                            self.active_queue_state["wait_total_seconds"] = 0
                            self.active_queue_state["next_tool_name"] = ""

            was_stopped = bool(self.active_queue_state.get("stop_requested"))
            all_succeeded = (
                not was_stopped
                and all(r.get("status") == "completed" for r in self.active_queue_state.get("step_results", []))
            )

            runner_service.emit_system_log(
                f"========== 任务序列 【{queue.name}】 执行完毕 (综合结果: {'已手动中止' if was_stopped else ('全部成功' if all_succeeded else '部分未完成/异常')}) =========="
            )
        finally:
            was_stopped = bool(self.active_queue_state.get("stop_requested"))
            with self._lock:
                self.active_queue_state["running"] = False
                self.active_queue_state["current_tool_id"] = None
                self.active_queue_state["current_tool_name"] = ""
                self.active_queue_state["wait_remaining_seconds"] = 0
                self.active_queue_state["wait_total_seconds"] = 0
                self.active_queue_state["next_tool_name"] = ""
                self.active_queue_state["schedule_id"] = None
                self.active_queue_state["schedule_name"] = ""
            runner_service.broadcast_event("queue_update", self.get_queue_state())

        if on_complete:
            try:
                on_complete(all_succeeded, was_stopped)
            except Exception as e:
                runner_service.emit_system_log(f"[定时执行后置终止异常] {e}")
        elif not dry_run and not was_stopped:
            q_action = getattr(queue, "post_action", "none") or "none"
            if q_action != "none":
                self.execute_termination_action(
                    action=q_action,
                    condition=getattr(queue, "action_condition", "on_success"),
                    success=all_succeeded,
                    source_label=f"任务序列 【{queue.name}】",
                )

    def _update_step_status(self, idx: int, status: str):
        with self._lock:
            if 0 <= idx < len(self.active_queue_state["step_results"]):
                self.active_queue_state["step_results"][idx]["status"] = status
        runner_service.broadcast_event("queue_update", self.get_queue_state())

    @staticmethod
    def _is_in_time_window(now: datetime, start_hhmm: str, end_hhmm: str) -> bool:
        """判断当前时刻是否落在 [start_hhmm, end_hhmm] 时段内（兼容跨零点时段如 22:00~06:00）"""
        try:
            sh, sm = (start_hhmm or "08:00").split(":", 1)
            eh, em = (end_hhmm or "23:00").split(":", 1)
            cur_min = now.hour * 60 + now.minute
            start_min = int(sh) * 60 + int(sm)
            end_min = int(eh) * 60 + int(em)
        except Exception:
            return True

        if start_min <= end_min:
            return start_min <= cur_min <= end_min
        return cur_min >= start_min or cur_min <= end_min

    @staticmethod
    def _is_hhmm_due_today(now: datetime, time_hhmm: str, last_triggered_date: Optional[str]) -> bool:
        """判断当日固定时间点是否已到且在 5 分钟容错窗内（同日不重复触发）"""
        today_str = now.strftime("%Y-%m-%d")
        if last_triggered_date == today_str:
            return False
        try:
            hh_str, mm_str = (time_hhmm or "04:30").split(":", 1)
            target_dt = now.replace(hour=int(hh_str), minute=int(mm_str), second=0, microsecond=0)
        except Exception:
            return False
        diff = (now - target_dt).total_seconds()
        return 0 <= diff < 300

    @classmethod
    def is_schedule_due(cls, sched: ScheduleItem, now: datetime, now_ts: float) -> bool:
        """判断定时计划在当前时刻是否到达触发条件（含 5 分钟时间窗容错，避免轮询抖动漏跑）"""
        if not sched.enabled:
            return False

        mode = getattr(sched, "schedule_mode", "daily") or "daily"
        weekday = now.weekday()

        if mode == "daily":
            # 兼容旧配置：若 daily 下设置了非全周 weekdays，依然按 weekdays 过滤
            weekdays = sched.weekdays if sched.weekdays is not None else [0, 1, 2, 3, 4, 5, 6]
            if weekday not in weekdays:
                return False
            return cls._is_hhmm_due_today(now, sched.daily_time, sched.last_triggered_date)

        if mode == "weekly":
            weekdays = sched.weekdays or []
            if weekday not in weekdays:
                return False
            return cls._is_hhmm_due_today(now, sched.daily_time, sched.last_triggered_date)

        if mode == "monthly":
            last_dom = calendar.monthrange(now.year, now.month)[1]
            month_days = sched.month_days or []
            matched_day = (now.day in month_days) or (sched.monthly_last_day and now.day == last_dom)
            if not matched_day:
                return False
            return cls._is_hhmm_due_today(now, sched.daily_time, sched.last_triggered_date)

        if mode == "interval":
            if sched.interval_window_enabled:
                if not cls._is_in_time_window(
                    now,
                    sched.interval_window_start,
                    sched.interval_window_end,
                ):
                    return False
            interval_sec = max(1, sched.interval_minutes) * 60
            return (now_ts - sched.last_triggered_ts) >= interval_sec

        if mode == "once":
            once_raw = sched.once_datetime.strip()
            if not once_raw:
                return False
            try:
                target_dt = datetime.strptime(once_raw.replace("T", " "), "%Y-%m-%d %H:%M")
            except Exception:
                return False
            diff = (now - target_dt).total_seconds()
            if not (0 <= diff < 300):
                return False
            # 防止同一次窗口内重复触发
            return (sched.last_triggered_ts or 0.0) < target_dt.timestamp()

        return False

    def _scheduler_loop(self):
        """每 15 秒扫描一次定时与循环计划"""
        while not self._scheduler_stop:
            try:
                now = datetime.now()
                now_ts = time.time()

                due_items: List[ScheduleItem] = []
                with self._lock:
                    schedules = list(config_manager.config.schedules)
                    changed = False
                    for sched in schedules:
                        if sched.enabled and sched.schedule_mode == "interval" and (sched.last_triggered_ts or 0.0) <= 0.0:
                            sched.last_triggered_ts = now_ts
                            changed = True
                            continue
                        if self.is_schedule_due(sched, now, now_ts):
                            due_items.append(sched)
                    if changed:
                        config_manager.save()

                for sched in due_items:
                    runner_service.emit_system_log(f"[定时调度触发] 计划任务『{sched.name}』已到达触发时间！")
                    self.trigger_schedule_now(sched, persist=True, scheduled_run=True)
            except Exception as e:
                print(f"[GAB Scheduler] 调度轮询异常: {e}")

            time.sleep(15.0)

    def execute_termination_action(
        self,
        action: Optional[str],
        condition: Optional[str] = "always",
        success: bool = True,
        source_label: str = "定时任务"
    ) -> Dict[str, Any]:
        """
        在特定条件下执行定时模块预设的终止操作
        actions:
          - none: 保持运行 (无动作)
          - close_games: 自动关闭全部关联游戏与模拟器
          - close_gab_window: 自动关闭 GAB 桌面应用窗口
          - exit_gab: 彻底退出 GAB 全部服务 (前端与后台)
          - system_sleep: 电脑节能休眠
          - system_shutdown: 电脑自动关机
        conditions:
          - always: 不论成功失败均执行
          - on_success: 仅当任务全部成功完成时执行
          - on_failure: 仅当任务发生异常或卡死失败时执行
        """
        action = action or "none"
        condition = condition or "always"

        if action == "none":
            return {"success": True, "action": "none", "executed": False}

        # 校验特定触发条件
        should_execute = False
        if condition == "always":
            should_execute = True
        elif condition == "on_success" and success:
            should_execute = True
        elif condition == "on_failure" and not success:
            should_execute = True

        status_text = "全部成功" if success else "出现异常/未完全成功"
        if not should_execute:
            runner_service.emit_system_log(
                f"[终止预设跳过] {source_label} 运行结束 (状态: {status_text})，不满足触发条件 '{condition}'，终止动作 [{action}] 未执行。"
            )
            return {"success": True, "action": action, "executed": False, "reason": "条件未满足"}

        # 安全守卫：关机/休眠/退出等高危终局动作前，必须检查当前是否仍有其他队列或工具正在运行
        if action in ("system_shutdown", "system_sleep", "exit_gab"):
            with self._lock:
                queue_running = bool(self.active_queue_state.get("running"))
            running_tools_count = runner_service.get_running_tasks_count()
            if queue_running or running_tools_count > 0:
                runner_service.emit_system_log(
                    f"⚠️ [终止预设安全拦截] {source_label} 准备执行终止动作 [{action}]，但检测到当前系统仍有任务在运行中 "
                    f"(队列正在执行={queue_running}, 运行中脚本数={running_tools_count})！为保护自动化任务，已紧急取消该终止行为！"
                )
                return {"success": False, "action": action, "executed": False, "reason": "系统仍有任务在运行中，已紧急拦截"}

        runner_service.emit_system_log(
            f"🎯 [触发终止预设] {source_label} 运行结束 (状态: {status_text})，命中条件 '{condition}'，正在执行终止行为: 【{action}】..."
        )

        if action == "close_games":
            # 自动强杀全部关联游戏与模拟器进程
            from gab.services.process_monitor import process_monitor_service
            res = process_monitor_service.kill_all_game_and_emulator_processes()
            killed_list = res.get("killed_processes", [])
            runner_service.emit_system_log(f"[{source_label} 终止动作] 已查杀关闭全部游戏与模拟器进程: {killed_list}")
            return {"success": True, "action": action, "executed": True, "killed": killed_list}

        elif action == "close_gab_window":
            # 自动关闭 GAB 桌面应用窗口
            runner_service.emit_system_log(f"[{source_label} 终止动作] 正在自动关闭 GAB 桌面应用窗口...")
            from gab.services.window_manager import window_manager
            window_manager.close()
            return {"success": True, "action": action, "executed": True}

        elif action == "exit_gab":
            # 彻底退出 GAB 全部服务 (关闭窗口、移除托盘并优雅终止进程)
            runner_service.emit_system_log(f"[{source_label} 终止动作] GAB 正在自动关闭窗口并退出后台服务进程...")
            from gab.services.tray_service import tray_service
            from gab.services.window_manager import window_manager

            window_manager.close()
            tray_service.stop()
            request_graceful_shutdown(delay_sec=2.0, force_fallback_sec=3.0)
            return {"success": True, "action": action, "executed": True}

        elif action == "system_sleep":
            # 电脑节能休眠
            runner_service.emit_system_log(f"[{source_label} 终止动作] 电脑即将进入节能睡眠休眠状态...")

            def _sleep_delayed():
                time.sleep(3.0)
                if os.name == "nt":
                    try:
                        ctypes.windll.PowrProf.SetSuspendState(0, 1, 0)
                    except Exception:
                        subprocess.run(
                            ["rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0"],
                            shell=False,
                            creationflags=NO_WINDOW_FLAGS,
                        )

            threading.Thread(target=_sleep_delayed, daemon=True).start()
            return {"success": True, "action": action, "executed": True}

        elif action == "system_shutdown":
            # 电脑自动关机 (带 60 秒倒计时防误触)
            if os.name == "nt":
                proc = subprocess.run(
                    [
                        "shutdown",
                        "/s",
                        "/t",
                        "60",
                        "/c",
                        "GAB 定时计划已完成，将在 60 秒后自动关机。运行 shutdown /a 可取消。",
                    ],
                    shell=False,
                    capture_output=True,
                    text=True,
                    errors="replace",
                    creationflags=NO_WINDOW_FLAGS,
                )
                if proc.returncode != 0:
                    err_detail = (proc.stderr or proc.stdout or f"returncode={proc.returncode}").strip()
                    runner_service.emit_system_log(f"[{source_label} 终止动作失败] 自动关机命令执行失败: {err_detail}")
                    return {"success": False, "action": action, "executed": False, "reason": err_detail}
            self.shutdown_pending_until = time.time() + 60.0
            runner_service.broadcast_event(
                "shutdown_countdown",
                {"remaining_seconds": 60, "source_label": source_label},
            )
            runner_service.emit_system_log(
                f"[{source_label} 终止动作] 电脑已触发自动关机！系统将在 60 秒后关机 (若需取消请在 CMD 执行 shutdown /a)..."
            )
            return {"success": True, "action": action, "executed": True}

        return {"success": False, "error": f"未知终止行为: {action}"}

    def trigger_schedule_now(
        self,
        sched: ScheduleItem,
        persist: bool = True,
        scheduled_run: bool = False,
    ) -> Dict[str, Any]:
        """触发指定定时计划（含原子防重入占位、运行态登记、队列/单脚本拉起及后置终止动作）"""
        started_at = datetime.now().strftime("%H:%M:%S")
        with self._lock:
            if sched.id in self.active_schedule_states:
                return {"success": False, "error": f"定时计划【{sched.name}】当前已在运行中"}
            self.active_schedule_states[sched.id] = {
                "schedule_id": sched.id,
                "schedule_name": sched.name,
                "target_type": sched.target_type,
                "target_id": sched.target_id,
                "status": "starting",
                "phase_label": "准备启动中",
                "current_tool_id": None,
                "current_tool_name": "",
                "started_at": started_at,
                "stop_requested": False,
            }

        action_name = sched.post_action or "none"
        cond_name = sched.action_condition or "always"

        def _persist_trigger_mark():
            if not persist:
                return
            should_unregister_win = False
            with self._lock:
                now = datetime.now()
                sched.last_triggered_date = now.strftime("%Y-%m-%d")
                sched.last_triggered_ts = time.time()
                if scheduled_run and sched.schedule_mode == "once":
                    sched.enabled = False
                    should_unregister_win = sched.sync_to_windows
                try:
                    config_manager.save()
                except Exception as e:
                    print(f"[GAB Scheduler] 保存计划触发状态异常: {e}")
            if should_unregister_win:
                try:
                    from gab.services.windows_scheduler import windows_scheduler_service
                    windows_scheduler_service.unregister_schedule(sched.id)
                except Exception as ex:
                    print(f"[GAB Scheduler] 清理单次计划系统任务异常: {ex}")

        def _is_sched_stop_requested() -> bool:
            with self._lock:
                st = self.active_schedule_states.get(sched.id)
                return bool(st and st.get("stop_requested"))

        def _finish_schedule(success: bool, was_stopped: bool):
            try:
                if not was_stopped and not _is_sched_stop_requested():
                    if action_name != "none":
                        self._update_schedule_state(
                            sched.id,
                            status="finishing",
                            phase_label="执行收尾动作",
                            current_tool_id=None,
                            current_tool_name="",
                        )
                    self.execute_termination_action(
                        action=sched.post_action,
                        condition=sched.action_condition,
                        success=success,
                        source_label=f"定时计划 【{sched.name}】",
                    )
            finally:
                self._clear_schedule_state(sched.id)

        if sched.target_type == "queue":
            self._set_schedule_state(sched.id, {
                "schedule_id": sched.id,
                "schedule_name": sched.name,
                "target_type": "queue",
                "target_id": sched.target_id,
                "status": "running",
                "phase_label": "执行序列中",
                "current_tool_id": None,
                "current_tool_name": "",
                "started_at": started_at,
                "stop_requested": False,
            })
            res = self.start_queue_async(
                sched.target_id,
                dry_run=False,
                on_complete=_finish_schedule,
                schedule_id=sched.id,
                schedule_name=sched.name,
            )
            if not res.get("success"):
                self._clear_schedule_state(sched.id)
                runner_service.emit_system_log(
                    f"[定时启动跳过] {res.get('error')}，该计划预设的终止动作 [{action_name}] 已自动取消。"
                )
                return res
            _persist_trigger_mark()
            runner_service.emit_system_log(
                f"⏰ [定时触发] 执行计划 【{sched.name}】 -> 预设终止动作: [{action_name}] (条件: {cond_name})"
            )
            return {"success": True, "message": f"已启动定时计划 【{sched.name}】"}

        if sched.target_type == "tool":
            tool = config_manager.get_tool(sched.target_id)
            if not tool:
                self._clear_schedule_state(sched.id)
                err_msg = f"找不到对应脚本工具: {sched.target_id}"
                runner_service.emit_system_log(f"[定时执行异常] {err_msg}，终止动作已取消。")
                return {"success": False, "error": err_msg}

            max_attempts = runner_service._compute_max_attempts(tool, False)
            reserved = runner_service.try_reserve_tool(
                tool,
                use_gui=False,
                dry_run=False,
                max_attempts=max_attempts,
                trigger_source="schedule",
                source_id=sched.id,
                source_label=f"定时 · {sched.name}",
            )
            if not reserved:
                self._clear_schedule_state(sched.id)
                conflict = runner_service.find_root_conflict(tool)
                err_msg = (
                    f"同目录流程卡 [{conflict['tool_name']}] 正在运行中"
                    if conflict
                    else f"[{tool.name}] 当前已在运行或准备中"
                )
                runner_service.emit_system_log(
                    f"[定时跳过] {err_msg}，跳过本次重复触发，终止动作已取消。", tool.id
                )
                return {"success": False, "error": err_msg}

            _persist_trigger_mark()
            self._set_schedule_state(sched.id, {
                "schedule_id": sched.id,
                "schedule_name": sched.name,
                "target_type": "tool",
                "target_id": tool.id,
                "status": "running",
                "phase_label": "执行脚本中",
                "current_tool_id": tool.id,
                "current_tool_name": tool.name,
                "started_at": started_at,
                "stop_requested": False,
            })
            runner_service.broadcast_event("monitor_tick", runner_service.get_running_tools_summary())
            runner_service.emit_system_log(
                f"⏰ [定时触发] 执行计划 【{sched.name}】 -> 目标脚本 [{tool.name}]，预设终止动作: [{action_name}] (条件: {cond_name})",
                tool.id,
            )

            def _run_single_tool():
                record = None
                try:
                    record = runner_service.run_tool_sync(
                        tool,
                        override_args="",
                        use_gui=False,
                        dry_run=False,
                        reserved_ctx=reserved,
                    )
                finally:
                    was_stopped = (record is None) or (record.status == "terminated") or _is_sched_stop_requested()
                    success = bool(record and record.status == "completed")
                    _finish_schedule(success=success, was_stopped=was_stopped)

            threading.Thread(target=_run_single_tool, daemon=True).start()
            return {"success": True, "message": f"已启动定时计划 【{sched.name}】"}

        self._clear_schedule_state(sched.id)
        return {"success": False, "error": f"不支持的计划目标类型: {sched.target_type}"}

    def stop_schedule(self, schedule_id: str) -> Dict[str, Any]:
        """手动中止正在运行的定时计划及其关联的任务序列或单脚本"""
        with self._lock:
            st = self.active_schedule_states.get(schedule_id)
            if not st:
                return {"success": False, "error": "该定时计划当前未在运行中"}
            st["stop_requested"] = True
            st["phase_label"] = "正在停止..."
            sched_name = st.get("schedule_name") or schedule_id
            target_type = st.get("target_type")
            curr_tid = st.get("current_tool_id")
            linked_queue_active = (
                target_type == "queue"
                and self.active_queue_state.get("running")
                and self.active_queue_state.get("schedule_id") == schedule_id
            )

        runner_service.broadcast_event("schedule_update", self.get_schedule_states())
        runner_service.emit_system_log(f"收到中止定时计划指令: 【{sched_name}】...")

        if linked_queue_active:
            self.stop_active_queue()
        elif target_type == "tool" and curr_tid:
            runner_service.stop_tool(curr_tid, reason=f"用户中止定时计划【{sched_name}】", kill_game=True)

        return {"success": True, "message": f"已发送中止指令: {sched_name}"}


scheduler_service = QueueSchedulerService()

