# -*- coding: utf-8 -*-
"""
任务序列集中执行与定时周期调度服务 (Queue Executor & Cron/Interval Scheduler)
支持：
1. 序列化“一条龙”串联执行：严格按预设顺序依次启动各游戏的自动化脚本（如先跑 MaaFgo 日常序列，完成后等待 N 秒再自动启动 ZZZAuto 绝区零一条龙）
2. 异常联动决策：当序列中某个工具发生卡死或闪退时，根据工具的 Watchdog 策略决定是自动跳过继续下一游戏，还是中止整个队列
3. 定时与周期循环：支持按每日固定时间点（如凌晨 04:30）或固定时间间隔（如每 240 分钟）自动触发序列或单工具任务
"""

import time
import threading
from datetime import datetime
from typing import Dict, Any, Optional, List

from gab.core.models import (
    TaskQueueConfig,
    ScheduleItem,
    OnStuckPolicy,
)
from gab.core.config import config_manager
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

    def start_queue_async(self, queue_id: str, dry_run: bool = False) -> Dict[str, Any]:
        """异步启动指定的序列化任务队列"""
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

        t = threading.Thread(target=self._run_queue_worker, args=(target_q, dry_run), daemon=True)
        t.start()
        return {"success": True, "message": f"已启动任务序列: {target_q.name}"}

    def stop_active_queue(self) -> Dict[str, Any]:
        """中止正在执行的任务序列，并停止当前正在运行的子工具"""
        with self._lock:
            if not self.active_queue_state["running"]:
                return {"success": False, "error": "当前没有正在运行的任务队列"}
            self.active_queue_state["stop_requested"] = True
            curr_tid = self.active_queue_state.get("current_tool_id")

        runner_service.emit_system_log("收到中止任务序列指令，正在停止当前步骤并退队...")
        if curr_tid:
            runner_service.stop_tool(curr_tid, reason="用户中止任务序列")
        return {"success": True, "message": "已发送中止队列信号"}

    def _run_queue_worker(self, queue: TaskQueueConfig, dry_run: bool = False):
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

            runner_service.broadcast_event("queue_update", self.get_queue_state())
            runner_service.emit_system_log(f"---> [序列步骤 {idx + 1}/{len(enabled_steps)}] 正在启动: {tool.name} ({tool.game_name})")

            record = runner_service.run_tool_sync(
                tool=tool,
                override_args=step.override_args,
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

        runner_service.emit_system_log(f"========== 任务序列 【{queue.name}】 执行完毕 ==========")
        with self._lock:
            self.active_queue_state["running"] = False
            self.active_queue_state["current_tool_id"] = None
            self.active_queue_state["current_tool_name"] = ""
        runner_service.broadcast_event("queue_update", self.get_queue_state())

    def _update_step_status(self, idx: int, status: str):
        with self._lock:
            if 0 <= idx < len(self.active_queue_state["step_results"]):
                self.active_queue_state["step_results"][idx]["status"] = status
        runner_service.broadcast_event("queue_update", self.get_queue_state())

    def _scheduler_loop(self):
        """每 15 秒扫描一次定时与循环计划"""
        while not self._scheduler_stop:
            try:
                now = datetime.now()
                now_ts = time.time()
                today_str = now.strftime("%Y-%m-%d")
                hhmm_str = now.strftime("%H:%M")
                weekday = now.weekday()

                schedules = list(config_manager.config.schedules)
                changed = False

                for sched in schedules:
                    if not sched.enabled:
                        continue

                    should_trigger = False
                    if sched.schedule_mode == "daily":
                        if weekday in sched.weekdays and sched.daily_time == hhmm_str:
                            if sched.last_triggered_date != today_str:
                                should_trigger = True
                                sched.last_triggered_date = today_str
                                sched.last_triggered_ts = now_ts
                    elif sched.schedule_mode == "interval":
                        interval_sec = max(1, sched.interval_minutes) * 60
                        if now_ts - sched.last_triggered_ts >= interval_sec:
                            should_trigger = True
                            sched.last_triggered_date = today_str
                            sched.last_triggered_ts = now_ts

                    if should_trigger:
                        changed = True
                        runner_service.emit_system_log(f"[定时调度触发] 计划任务『{sched.name}』已到达触发时间！")
                        self._trigger_scheduled_item(sched)

                if changed:
                    config_manager.save()
            except Exception as e:
                print(f"[GAB Scheduler] 调度轮询异常: {e}")

            time.sleep(15.0)

    def _trigger_scheduled_item(self, sched: ScheduleItem):
        if sched.target_type == "queue":
            self.start_queue_async(sched.target_id, dry_run=False)
        elif sched.target_type == "tool":
            tool = config_manager.get_tool(sched.target_id)
            if tool and not runner_service.is_tool_running(tool.id):
                t = threading.Thread(
                    target=runner_service.run_tool_sync,
                    args=(tool, "", False, False),
                    daemon=True
                )
                t.start()


scheduler_service = QueueSchedulerService()

