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
        self.active_queue_state: Dict[str, Any] = {
            "running": False,
            "queue_id": None,
            "queue_name": "",
            "current_step_index": -1,
            "total_steps": 0,
            "current_tool_id": None,
            "current_tool_name": "",
            "step_results": [],
            "stop_requested": False
        }
        self._scheduler_thread: Optional[threading.Thread] = None
        self._scheduler_stop = False
        self.shutdown_pending_until: Optional[float] = None

    def get_shutdown_remaining_seconds(self) -> int:
        if not self.shutdown_pending_until:
            return 0
        rem = int(self.shutdown_pending_until - time.time())
        if rem <= 0:
            self.shutdown_pending_until = None
            return 0
        return rem

    def clear_shutdown_pending(self):
        self.shutdown_pending_until = None

    def start_background_scheduler(self):
        """启动后台定时与循环检测守护线程"""
        if self._scheduler_thread and self._scheduler_thread.is_alive():
            return
        self._scheduler_stop = False
        self._scheduler_thread = threading.Thread(target=self._scheduler_loop, daemon=True)
        self._scheduler_thread.start()

    def get_queue_state(self) -> Dict[str, Any]:
        with self._lock:
            return dict(self.active_queue_state)

    def start_queue_async(
        self,
        queue_id: str,
        dry_run: bool = False,
        on_complete: Optional[Callable[[bool], None]] = None
    ) -> Dict[str, Any]:
        """异步启动指定的序列化任务队列，支持执行完成回调 (用于执行定时终止预设)"""
        with self._lock:
            if self.active_queue_state["running"]:
                return {"success": False, "error": f"当前已有序列正在运行中: {self.active_queue_state['queue_name']}"}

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

        t = threading.Thread(target=self._run_queue_worker, args=(target_q, dry_run, on_complete), daemon=True)
        t.start()
        return {"success": True, "message": f"已启动任务序列: {target_q.name}"}

    def stop_active_queue(self) -> Dict[str, Any]:
        """中止正在执行的任务序列，并立即强制清理当前运行的子工具及其关联游戏进程"""
        with self._lock:
            if not self.active_queue_state["running"]:
                return {"success": False, "error": "当前没有正在运行的任务队列"}
            self.active_queue_state["stop_requested"] = True
            curr_tid = self.active_queue_state.get("current_tool_id")

        runner_service.emit_system_log("收到中止任务序列指令，正在强制清理当前步骤与关联游戏进程...")
        if curr_tid:
            runner_service.stop_tool(curr_tid, reason="用户中止任务序列", kill_game=True)
        return {"success": True, "message": "已成功中止队列并清理关联进程"}

    def _run_queue_worker(
        self,
        queue: TaskQueueConfig,
        dry_run: bool = False,
        on_complete: Optional[Callable[[bool], None]] = None
    ):
        enabled_steps = [s for s in queue.steps if s.enabled]
        with self._lock:
            self.active_queue_state = {
                "running": True,
                "queue_id": queue.id,
                "queue_name": queue.name,
                "current_step_index": 0,
                "total_steps": len(enabled_steps),
                "current_tool_id": None,
                "current_tool_name": "",
                "step_results": [
                    {"step_id": s.step_id, "tool_id": s.tool_id, "status": "pending"}
                    for s in enabled_steps
                ],
                "stop_requested": False
            }
        runner_service.broadcast_event("queue_update", self.get_queue_state())
        runner_service.emit_system_log(f"========== 开始执行任务序列: 【{queue.name}】 (共 {len(enabled_steps)} 项任务) ==========")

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
                self.active_queue_state["step_results"][idx]["status"] = "running"

            # 确定该步骤实际生效的启动参数模式 (preset: 跟随脚本库配置; custom: 自定义覆盖)
            param_mode = getattr(step, "param_mode", "preset")
            effective_args = step.override_args if param_mode == "custom" else ""
            
            tool_preset_args = (tool.gui_args if step.use_gui_mode else tool.cli_args) or ""
            if param_mode == "custom":
                mode_desc = f"自定义覆盖: {step.override_args or '(空)'}"
            else:
                mode_desc = f"脚本库预设: {tool_preset_args or '(默认)'}"

            runner_service.broadcast_event("queue_update", self.get_queue_state())
            runner_service.emit_system_log(
                f"---> [序列步骤 {idx + 1}/{len(enabled_steps)}] 正在启动: {tool.name} ({tool.game_name}) [{mode_desc}]"
            )

            record = runner_service.run_tool_sync(
                tool=tool,
                override_args=effective_args,
                use_gui=step.use_gui_mode,
                dry_run=dry_run
            )

            self._update_step_status(idx, record.status)
            runner_service.emit_system_log(
                f"<--- [序列步骤 {idx + 1}/{len(enabled_steps)}] {tool.name} 执行结束，状态: {record.status} (耗时 {record.duration_seconds}s)"
            )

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

            # 步骤间缓冲等待
            if idx < len(enabled_steps) - 1 and not self.active_queue_state.get("stop_requested"):
                wait_sec = max(0, step.wait_after_seconds)
                if wait_sec > 0:
                    runner_service.emit_system_log(f"等待 {wait_sec} 秒后启动下一项任务...")
                    for _ in range(wait_sec):
                        if self.active_queue_state.get("stop_requested"):
                            break
                        time.sleep(1.0)

        # 判定整个队列是否全部步骤成功完成
        all_succeeded = (
            not self.active_queue_state.get("stop_requested")
            and all(r.get("status") == "completed" for r in self.active_queue_state.get("step_results", []))
        )

        runner_service.emit_system_log(
            f"========== 任务序列 【{queue.name}】 执行完毕 (综合结果: {'全部成功' if all_succeeded else '部分未完成/异常'}) =========="
        )

        with self._lock:
            self.active_queue_state["running"] = False
            self.active_queue_state["current_tool_id"] = None
            self.active_queue_state["current_tool_name"] = ""
        runner_service.broadcast_event("queue_update", self.get_queue_state())

        if on_complete:
            try:
                on_complete(all_succeeded)
            except Exception as e:
                runner_service.emit_system_log(f"[定时执行后置终止异常] {e}")
        elif not dry_run and not self.active_queue_state.get("stop_requested"):
            q_action = getattr(queue, "post_action", "none") or "none"
            legacy_map = {"close_tools": "close_games", "sleep_pc": "system_sleep"}
            q_action = legacy_map.get(q_action, q_action)
            if q_action != "none":
                self.execute_termination_action(
                    action=q_action,
                    condition=getattr(queue, "action_condition", "on_success"),
                    success=all_succeeded,
                    source_label=f"任务序列 【{queue.name}】"
                )

    def _update_step_status(self, idx: int, status: str):
        with self._lock:
            if 0 <= idx < len(self.active_queue_state["step_results"]):
                self.active_queue_state["step_results"][idx]["status"] = status
        runner_service.broadcast_event("queue_update", self.get_queue_state())

    @staticmethod
    def is_schedule_due(sched: ScheduleItem, now: datetime, now_ts: float) -> bool:
        """判断定时计划在当前时刻是否到达触发条件（含 5 分钟时间窗容错，避免轮询抖动漏跑）"""
        if not sched.enabled:
            return False
        today_str = now.strftime("%Y-%m-%d")
        weekday = now.weekday()

        if sched.schedule_mode == "daily":
            if weekday not in sched.weekdays or sched.last_triggered_date == today_str:
                return False
            try:
                hh_str, mm_str = (sched.daily_time or "04:30").split(":", 1)
                target_dt = now.replace(hour=int(hh_str), minute=int(mm_str), second=0, microsecond=0)
            except Exception:
                return False
            diff = (now - target_dt).total_seconds()
            return 0 <= diff < 300

        if sched.schedule_mode == "interval":
            interval_sec = max(1, sched.interval_minutes) * 60
            return (now_ts - sched.last_triggered_ts) >= interval_sec

        return False

    def _scheduler_loop(self):
        """每 15 秒扫描一次定时与循环计划"""
        while not self._scheduler_stop:
            try:
                now = datetime.now()
                now_ts = time.time()
                today_str = now.strftime("%Y-%m-%d")

                due_items: List[ScheduleItem] = []
                with self._lock:
                    schedules = list(config_manager.config.schedules)
                    changed = False
                    for sched in schedules:
                        if self.is_schedule_due(sched, now, now_ts):
                            sched.last_triggered_date = today_str
                            sched.last_triggered_ts = now_ts
                            changed = True
                            due_items.append(sched)
                    if changed:
                        config_manager.save()

                for sched in due_items:
                    runner_service.emit_system_log(f"[定时调度触发] 计划任务『{sched.name}』已到达触发时间！")
                    self._trigger_scheduled_item(sched, persist=False)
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
            running_tools_count = len(runner_service.get_running_tools_summary())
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
            # 彻底退出 GAB 全部服务 (关闭窗口并优雅终止进程)
            runner_service.emit_system_log(f"[{source_label} 终止动作] GAB 正在自动关闭窗口并退出后台服务进程...")
            from gab.services.window_manager import window_manager
            window_manager.close()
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
                        subprocess.run("rundll32.exe powrprof.dll,SetSuspendState 0,1,0", shell=True, creationflags=NO_WINDOW_FLAGS)

            threading.Thread(target=_sleep_delayed, daemon=True).start()
            return {"success": True, "action": action, "executed": True}

        elif action == "system_shutdown":
            # 电脑自动关机 (带 60 秒倒计时防误触)
            self.shutdown_pending_until = time.time() + 60.0
            runner_service.emit_system_log(
                f"[{source_label} 终止动作] 电脑已触发自动关机！系统将在 60 秒后关机 (若需取消请在 CMD 执行 shutdown /a)..."
            )
            if os.name == "nt":
                subprocess.run(
                    'shutdown /s /t 60 /c "GAB 定时计划已完成，将在 60 秒后自动关机。运行 shutdown /a 可取消。"',
                    shell=True,
                    creationflags=NO_WINDOW_FLAGS
                )
            return {"success": True, "action": action, "executed": True}

        return {"success": False, "error": f"未知终止行为: {action}"}

    def _trigger_scheduled_item(self, sched: ScheduleItem, persist: bool = True):
        # 1. 立即更新触发标记并按需落盘，防止后台轮询或并发探针二次重复触发
        if persist:
            with self._lock:
                now = datetime.now()
                sched.last_triggered_date = now.strftime("%Y-%m-%d")
                sched.last_triggered_ts = time.time()
                try:
                    config_manager.save()
                except Exception as e:
                    print(f"[GAB Scheduler] 保存计划触发状态异常: {e}")

        action_name = sched.post_action or "none"
        cond_name = sched.action_condition or "always"
        runner_service.emit_system_log(
            f"⏰ [定时触发] 执行计划 【{sched.name}】 -> 预设终止动作: [{action_name}] (条件: {cond_name})"
        )

        def _on_schedule_done(success: bool):
            self.execute_termination_action(
                action=sched.post_action,
                condition=sched.action_condition,
                success=success,
                source_label=f"定时计划 【{sched.name}】"
            )

        if sched.target_type == "queue":
            res = self.start_queue_async(sched.target_id, dry_run=False, on_complete=_on_schedule_done)
            if not res.get("success"):
                runner_service.emit_system_log(
                    f"[定时启动跳过] {res.get('error')}，该计划预设的终止动作 [{action_name}] 已自动取消。"
                )
                # 关键修复：未成功启动队列绝不能调用 _on_schedule_done，防止误关机
                return
        elif sched.target_type == "tool":
            tool = config_manager.get_tool(sched.target_id)
            if not tool:
                runner_service.emit_system_log(f"[定时执行异常] 找不到对应脚本工具: {sched.target_id}，终止动作已取消。")
                return
            if runner_service.is_tool_running(tool.id):
                runner_service.emit_system_log(
                    f"[定时跳过] [{tool.name}] 当前已在运行中，跳过本次重复触发，终止动作已取消。", tool.id
                )
                return

            def _run_single_tool():
                record = runner_service.run_tool_sync(tool, override_args="", use_gui=False, dry_run=False)
                success = (record.status == "completed")
                _on_schedule_done(success=success)

            threading.Thread(target=_run_single_tool, daemon=True).start()


scheduler_service = QueueSchedulerService()

