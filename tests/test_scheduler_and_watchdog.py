# -*- coding: utf-8 -*-
"""
GAB 队列调度、Windows 系统计划任务与双通道 Watchdog 日志监控测试
"""

import os
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from gab.core.models import (
    GameEntry,
    ScheduleItem,
    TaskRunRecord,
    ToolConfig,
    WatchdogConfig,
)
from gab.services.log_watchdog import ActiveProcessContext, inspect_log_event
from gab.services.scheduler import QueueSchedulerService


class TestScheduler(unittest.TestCase):
    def test_is_schedule_due_daily_window(self):
        sched = ScheduleItem(
            enabled=True,
            schedule_mode="daily",
            daily_time="04:30",
            weekdays=[0, 1, 2, 3, 4, 5, 6],
        )
        # 刚好到点
        now_exact = datetime(2026, 11, 15, 4, 30, 12)
        self.assertTrue(QueueSchedulerService.is_schedule_due(sched, now_exact, now_exact.timestamp()))
        # 2 分钟容错窗口内仍可触发
        now_late = datetime(2026, 11, 15, 4, 32, 0)
        self.assertTrue(QueueSchedulerService.is_schedule_due(sched, now_late, now_late.timestamp()))
        # 超过 5 分钟窗口不补跑
        now_too_late = datetime(2026, 11, 15, 4, 36, 0)
        self.assertFalse(QueueSchedulerService.is_schedule_due(sched, now_too_late, now_too_late.timestamp()))
        # 仅有旧日期字段且无时间戳时，当天不重复触发
        sched.last_triggered_date = "2026-11-15"
        self.assertFalse(QueueSchedulerService.is_schedule_due(sched, now_exact, now_exact.timestamp()))
        # 有精确时间戳时：同一时间槽内不重入，但同日修改至未来新时间点仍应触发
        sched.last_triggered_ts = now_exact.timestamp()
        self.assertFalse(QueueSchedulerService.is_schedule_due(sched, now_late, now_late.timestamp()))
        sched.daily_time = "20:00"
        now_evening = datetime(2026, 11, 15, 20, 1, 0)
        self.assertTrue(QueueSchedulerService.is_schedule_due(sched, now_evening, now_evening.timestamp()))

    def test_is_schedule_due_weekly_monthly_interval_once(self):
        # 1. weekly: 2026-11-16 是周一 (weekday=0)
        wk = ScheduleItem(enabled=True, schedule_mode="weekly", daily_time="09:00", weekdays=[0, 4])
        self.assertTrue(QueueSchedulerService.is_schedule_due(wk, datetime(2026, 11, 16, 9, 1, 0), 0.0))
        self.assertFalse(QueueSchedulerService.is_schedule_due(wk, datetime(2026, 11, 17, 9, 1, 0), 0.0))

        # 2. monthly: 指定日期 + 月末最后一天
        mo = ScheduleItem(enabled=True, schedule_mode="monthly", daily_time="04:30", month_days=[1, 16], monthly_last_day=True)
        self.assertTrue(QueueSchedulerService.is_schedule_due(mo, datetime(2026, 11, 1, 4, 30, 5), 0.0))
        self.assertTrue(QueueSchedulerService.is_schedule_due(mo, datetime(2026, 11, 30, 4, 31, 0), 0.0))
        self.assertTrue(QueueSchedulerService.is_schedule_due(mo, datetime(2024, 2, 29, 4, 30, 0), 0.0))
        self.assertFalse(QueueSchedulerService.is_schedule_due(mo, datetime(2026, 11, 29, 4, 30, 0), 0.0))

        # 3. interval + 生效时段（含常规日间 & 跨零点）
        iv_day = ScheduleItem(
            enabled=True,
            schedule_mode="interval",
            interval_minutes=120,
            interval_window_enabled=True,
            interval_window_start="08:00",
            interval_window_end="22:00",
            last_triggered_ts=datetime(2026, 11, 16, 6, 0, 0).timestamp(),
        )
        t_in = datetime(2026, 11, 16, 10, 0, 0)
        t_out = datetime(2026, 11, 16, 23, 30, 0)
        self.assertTrue(QueueSchedulerService.is_schedule_due(iv_day, t_in, t_in.timestamp()))
        self.assertFalse(QueueSchedulerService.is_schedule_due(iv_day, t_out, t_out.timestamp()))

        iv_night = ScheduleItem(
            enabled=True,
            schedule_mode="interval",
            interval_minutes=60,
            interval_window_enabled=True,
            interval_window_start="22:00",
            interval_window_end="06:00",
            last_triggered_ts=datetime(2026, 11, 16, 20, 0, 0).timestamp(),
        )
        t_late = datetime(2026, 11, 17, 1, 30, 0)
        t_noon = datetime(2026, 11, 17, 12, 0, 0)
        self.assertTrue(QueueSchedulerService.is_schedule_due(iv_night, t_late, t_late.timestamp()))
        self.assertFalse(QueueSchedulerService.is_schedule_due(iv_night, t_noon, t_noon.timestamp()))

        # 4. once: 仅目标窗口内触发一次
        once = ScheduleItem(enabled=True, schedule_mode="once", once_datetime="2026-11-29T07:30")
        self.assertEqual(once.once_datetime, "2026-11-29 07:30")
        t_once_ok = datetime(2026, 11, 29, 7, 32, 0)
        self.assertTrue(QueueSchedulerService.is_schedule_due(once, t_once_ok, t_once_ok.timestamp()))
        once.last_triggered_ts = t_once_ok.timestamp()
        self.assertFalse(QueueSchedulerService.is_schedule_due(once, t_once_ok, t_once_ok.timestamp()))

    def test_sequence_step_ignores_legacy_toggle_and_override_keys(self):
        from gab.core.models import SequenceStep

        legacy = {
            "tool_id": "t_legacy",
            "enabled": False,
            "param_mode": "custom",
            "override_args": "--foo",
            "use_gui_mode": True,
            "wait_after_seconds": 5,
        }
        step = SequenceStep.model_validate(legacy)
        self.assertEqual(step.tool_id, "t_legacy")
        self.assertEqual(step.wait_after_seconds, 5)
        dumped = step.model_dump()
        for legacy_key in ("enabled", "param_mode", "override_args", "use_gui_mode"):
            self.assertNotIn(legacy_key, dumped)
        self.assertEqual(SequenceStep(tool_id="t_default").wait_after_seconds, 0)

    def test_manual_trigger_and_schedule_edit_do_not_suppress_next_run(self):
        import threading
        import time as _time
        from gab.core.config import ConfigManager, config_manager
        from gab.core.models import GABSystemConfig, ProcessConfig, SequenceStep, TaskQueueConfig, ToolEntry
        from gab.services.runner import runner_service

        svc = QueueSchedulerService()
        tool_1 = ToolEntry(id="tool_sched_manual", name="工具1")
        t1 = ProcessConfig(id="t_sched_manual", tool_id=tool_1.id, name="手动不污染定时")
        q1 = TaskQueueConfig(
            id="q_sched_manual",
            name="测试队列",
            steps=[SequenceStep(step_id="s1", tool_id=t1.id, wait_after_seconds=0)],
        )
        sched = ScheduleItem(
            id="sched_manual_test",
            name="日常队列计划",
            enabled=True,
            target_type="queue",
            target_id=q1.id,
            schedule_mode="daily",
            daily_time="20:00",
        )

        orig_tools = list(config_manager.config.tools)
        orig_processes = list(config_manager.config.processes)
        orig_queues = list(config_manager.config.queues)
        orig_scheds = list(config_manager.config.schedules)
        try:
            config_manager.config.tools = [tool_1]
            config_manager.config.processes = [t1]
            config_manager.config.queues = [q1]
            config_manager.config.schedules = [sched]

            with (
                patch.object(config_manager, "save"),
                patch("gab.services.scheduler.remote_inbox_service.append_event"),
                patch.object(
                    runner_service,
                    "run_tool_sync",
                    return_value=TaskRunRecord(tool_id=t1.id, tool_name=t1.name, start_time="2026-12-03 10:00:00", status="completed"),
                ),
            ):
                # 1) 手动立即执行（scheduled_run=False）不应写入定时去重标注
                res_manual = svc.trigger_schedule_now(sched, persist=True, scheduled_run=False)
                self.assertTrue(res_manual["success"])
                for _ in range(40):
                    if not svc.get_queue_state().get("running") and not svc.get_schedule_states():
                        break
                    _time.sleep(0.05)
                self.assertIsNone(sched.last_triggered_date)
                self.assertEqual(sched.last_triggered_ts, 0.0)

                # 2) 真正由定时调度触发（scheduled_run=True）才记录水位
                res_auto = svc.trigger_schedule_now(sched, persist=True, scheduled_run=True)
                self.assertTrue(res_auto["success"])
                for _ in range(40):
                    if not svc.get_queue_state().get("running") and not svc.get_schedule_states():
                        break
                    _time.sleep(0.05)
                self.assertIsNotNone(sched.last_triggered_date)
                self.assertGreater(sched.last_triggered_ts, 0.0)

            # 3) upsert_schedule：仅改名称保留水位；修改触发时间则清理旧水位
            mgr = ConfigManager.__new__(ConfigManager)
            mgr._lock = threading.RLock()
            mgr.config = GABSystemConfig(
                schedules=[
                    ScheduleItem(
                        id="s_edit",
                        name="旧名",
                        enabled=True,
                        daily_time="04:30",
                        last_triggered_date="2026-12-03",
                        last_triggered_ts=123456.0,
                    )
                ]
            )
            with patch.object(ConfigManager, "save", return_value=None):
                kept = mgr.upsert_schedule(
                    ScheduleItem(id="s_edit", name="新名", enabled=True, daily_time="04:30")
                )
                self.assertEqual(kept.last_triggered_date, "2026-12-03")
                self.assertEqual(kept.last_triggered_ts, 123456.0)

                reset = mgr.upsert_schedule(
                    ScheduleItem(
                        id="s_edit",
                        name="新名",
                        enabled=True,
                        daily_time="21:00",
                        last_triggered_date="2026-12-03",
                        last_triggered_ts=123456.0,
                    )
                )
                self.assertIsNone(reset.last_triggered_date)
                self.assertEqual(reset.last_triggered_ts, 0.0)
        finally:
            config_manager.config.tools = orig_tools
            config_manager.config.processes = orig_processes
            config_manager.config.queues = orig_queues
            config_manager.config.schedules = orig_scheds

    def test_close_games_reads_killed_processes(self):
        svc = QueueSchedulerService()
        with patch(
            "gab.services.process_monitor.process_monitor_service.kill_all_game_and_emulator_processes",
            return_value={"success": True, "killed_count": 1, "killed_processes": ["dnplayer.exe"]},
        ):
            res = svc.execute_termination_action("close_games", condition="always", success=True)
            self.assertTrue(res["executed"])
            self.assertEqual(res["killed"], ["dnplayer.exe"])


class TestLogWatchdog(unittest.TestCase):
    def test_buffered_log_and_watchdog_events(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            log_path = os.path.join(tmpdir, "run.log")
            tool = ToolConfig(
                name="ScriptA",
                watchdog=WatchdogConfig(
                    enabled=True,
                    block_action_mode="idle_confirm",
                    log_complete_keywords=["ALL_DONE"],
                    log_blocked_keywords=["NEED_LOGIN"],
                ),
            )
            rec = TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-11-15 10:00:00", log_file=log_path)
            ctx = ActiveProcessContext(tool=tool, run_record=rec, process=None)

            inspect_log_event(ctx, "NEED_LOGIN please")
            self.assertIsNotNone(ctx.blocked_candidate_ts)

            # 正常推进日志应撤销阻塞候选
            inspect_log_event(ctx, "running stage 2...")
            self.assertIsNone(ctx.blocked_candidate_ts)

            inspect_log_event(ctx, "ALL_DONE")
            self.assertEqual(ctx.log_event, "semantic_done")

            line = ctx.append_log("hello log")
            self.assertIn("hello log", line)
            ctx.close_log_file()

            with open(log_path, "r", encoding="utf-8") as f:
                content = f.read()
            self.assertIn("hello log", content)


class TestSchedulerRuntimeAndWindowsTasks(unittest.TestCase):
    def test_schedule_runtime_state_and_stop_linkage(self):
        import threading
        import time as _time
        from gab.core.models import ProcessConfig, SequenceStep, TaskQueueConfig, ToolEntry
        from gab.core.config import config_manager
        from gab.services.runner import runner_service

        svc = QueueSchedulerService()
        tool_1 = ToolEntry(id="tool_sched_1", name="工具1")
        tool_2 = ToolEntry(id="tool_sched_2", name="工具2")
        t1 = ProcessConfig(id="t_sched_1", tool_id=tool_1.id, name="脚本1")
        t2 = ProcessConfig(id="t_sched_2", tool_id=tool_2.id, name="脚本2")
        q1 = TaskQueueConfig(
            id="q_sched_test",
            name="测试队列",
            steps=[
                SequenceStep(step_id="s1", tool_id=t1.id, wait_after_seconds=0),
                SequenceStep(step_id="s2", tool_id=t2.id, wait_after_seconds=0),
            ],
        )
        sched_tool = ScheduleItem(
            id="sched_tool_1",
            name="单脚本计划",
            enabled=True,
            target_type="tool",
            target_id=t1.id,
            post_action="close_games",
            action_condition="always",
        )
        sched_queue = ScheduleItem(
            id="sched_queue_1",
            name="队列计划",
            enabled=True,
            target_type="queue",
            target_id=q1.id,
            post_action="close_games",
            action_condition="always",
        )

        orig_tools = list(config_manager.config.tools)
        orig_processes = list(config_manager.config.processes)
        orig_queues = list(config_manager.config.queues)
        orig_scheds = list(config_manager.config.schedules)
        try:
            config_manager.config.tools = [tool_1, tool_2]
            config_manager.config.processes = [t1, t2]
            config_manager.config.queues = [q1]
            config_manager.config.schedules = [sched_tool, sched_queue]

            # 1) 单脚本定时：触发 -> 占用运行态 -> 拒绝重入 -> 完成清理 & 执行后置动作
            done_evt = threading.Event()

            def fake_run_ok(tool, override_args="", use_gui=False, reserved_ctx=None, **kwargs):
                if reserved_ctx:
                    reserved_ctx.is_active = False
                    with runner_service._lock:
                        runner_service.active_contexts.pop(tool.id, None)
                return TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status="completed")

            with patch.object(runner_service, "run_tool_sync", side_effect=fake_run_ok), \
                 patch.object(svc, "execute_termination_action", side_effect=lambda **kw: done_evt.set() or {"executed": True}) as mock_term:
                res = svc.trigger_schedule_now(sched_tool, persist=False)
                self.assertTrue(res["success"])
                self.assertTrue(done_evt.wait(timeout=3.0))
                _time.sleep(0.05)
                self.assertEqual(svc.get_schedule_states(), {})
                mock_term.assert_called_once()

            # 2) 队列计划中某步骤被手动终止 (terminated)：应联动中止整个队列且不触发后置动作 (方案 A)
            executed_tools = []

            def fake_run_terminated(tool, override_args="", use_gui=False, reserved_ctx=None, **kwargs):
                executed_tools.append((tool.id, kwargs.get("trigger_source"), kwargs.get("source_id")))
                return TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status="terminated")

            with patch.object(runner_service, "run_tool_sync", side_effect=fake_run_terminated), \
                 patch.object(svc, "execute_termination_action") as mock_term_abort, \
                 patch("gab.services.scheduler.remote_inbox_service.append_event"):
                res_q = svc.trigger_schedule_now(sched_queue, persist=False)
                self.assertTrue(res_q["success"])
                for _ in range(40):
                    if not svc.get_queue_state().get("running") and not svc.get_schedule_states():
                        break
                    _time.sleep(0.05)
                self.assertEqual(len(executed_tools), 1)
                self.assertEqual(executed_tools[0], (t1.id, "schedule", sched_queue.id))
                self.assertFalse(svc.get_queue_state().get("running"))
                self.assertEqual(svc.get_schedule_states(), {})
                mock_term_abort.assert_not_called()

            # 3) stop_schedule 手动中止运行中的单脚本计划
            started_evt = threading.Event()
            release_evt = threading.Event()

            def fake_run_blocking(tool, override_args="", use_gui=False, reserved_ctx=None, **kwargs):
                started_evt.set()
                release_evt.wait(timeout=3.0)
                if reserved_ctx:
                    reserved_ctx.is_active = False
                    with runner_service._lock:
                        runner_service.active_contexts.pop(tool.id, None)
                return TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status="terminated")

            with patch.object(runner_service, "run_tool_sync", side_effect=fake_run_blocking), \
                 patch.object(runner_service, "stop_tool", side_effect=lambda *a, **kw: release_evt.set() or {"success": True}) as mock_stop, \
                 patch.object(svc, "execute_termination_action") as mock_term_stop:
                res2 = svc.trigger_schedule_now(sched_tool, persist=False)
                self.assertTrue(res2["success"])
                self.assertTrue(started_evt.wait(timeout=2.0))
                self.assertIn(sched_tool.id, svc.get_schedule_states())
                dup_res = svc.trigger_schedule_now(sched_tool, persist=False)
                self.assertFalse(dup_res["success"])
                stop_res = svc.stop_schedule(sched_tool.id)
                self.assertTrue(stop_res["success"])
                for _ in range(40):
                    if not svc.get_schedule_states():
                        break
                    _time.sleep(0.05)
                mock_stop.assert_called_once()
                mock_term_stop.assert_not_called()
                self.assertEqual(svc.get_schedule_states(), {})
        finally:
            config_manager.config.tools = orig_tools
            config_manager.config.processes = orig_processes
            config_manager.config.queues = orig_queues
            config_manager.config.schedules = orig_scheds
            with runner_service._lock:
                runner_service.active_contexts.pop(t1.id, None)
                runner_service.active_contexts.pop(t2.id, None)

    def test_schedule_stop_race_preserves_flag_and_stops_tool(self):
        from gab.core.config import config_manager
        from gab.core.models import ProcessConfig, ToolEntry
        from gab.services.runner import runner_service

        svc = QueueSchedulerService()
        tool_entry = ToolEntry(id="tool_sched_race", name="工具1")
        t1 = ProcessConfig(id="t_sched_race_1", tool_id=tool_entry.id, name="脚本1")
        sched = ScheduleItem(
            id="sched_race_1",
            name="竞态计划",
            enabled=True,
            target_type="tool",
            target_id=t1.id,
            post_action="shutdown",
            action_condition="always",
        )
        orig_tools = list(config_manager.config.tools)
        orig_processes = list(config_manager.config.processes)
        orig_scheds = list(config_manager.config.schedules)
        captured = {}
        try:
            config_manager.config.tools = [tool_entry]
            config_manager.config.processes = [t1]
            config_manager.config.schedules = [sched]

            def fake_start(tool, **kwargs):
                captured["on_complete"] = kwargs.get("on_complete")
                # 模拟预约成功到 on_reserved 之间的窗口期内用户点击停止
                with svc._lock:
                    svc.active_schedule_states[sched.id]["stop_requested"] = True
                on_reserved = kwargs.get("on_reserved")
                if on_reserved:
                    on_reserved()
                return {"success": True}

            with (
                patch.object(runner_service, "start_tool_async", side_effect=fake_start),
                patch.object(runner_service, "stop_tool", return_value={"success": True}) as mock_stop,
                patch.object(runner_service, "emit_system_log"),
                patch.object(svc, "execute_termination_action") as mock_term,
                patch("gab.services.scheduler.remote_inbox_service.append_event"),
            ):
                res = svc.trigger_schedule_now(sched, persist=False)
                self.assertTrue(res["success"])
                mock_stop.assert_called_once()
                self.assertEqual(mock_stop.call_args[0][0], t1.id)
                state = svc.get_schedule_states().get(sched.id)
                self.assertIsNotNone(state)
                assert state is not None
                self.assertTrue(state["stop_requested"])
                self.assertEqual(state["current_tool_id"], t1.id)
                on_complete = captured.get("on_complete")
                self.assertIsNotNone(on_complete)
                assert on_complete is not None
                on_complete(
                    TaskRunRecord(
                        tool_id=t1.id,
                        tool_name=t1.name,
                        start_time="2026-01-01 00:00:00",
                        status="completed",
                    )
                )
                mock_term.assert_not_called()
                self.assertEqual(svc.get_schedule_states(), {})
        finally:
            config_manager.config.tools = orig_tools
            config_manager.config.processes = orig_processes
            config_manager.config.schedules = orig_scheds
            with svc._lock:
                svc.active_schedule_states.pop(sched.id, None)

    def test_api_state_poll_and_schedule_stop_endpoints(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app

        client = TestClient(app)
        st_resp = client.get("/api/state")
        self.assertEqual(st_resp.status_code, 200)
        self.assertIn("schedule_states", st_resp.json())

        poll_resp = client.get("/api/events/poll")
        self.assertEqual(poll_resp.status_code, 200)
        self.assertIn("schedule_states", poll_resp.json())

        stop_resp = client.post("/api/schedules/non_existent_id/stop")
        self.assertEqual(stop_resp.status_code, 200)
        self.assertFalse(stop_resp.json()["success"])

    def test_scheduler_service_exclusion_and_weekdays_schtasks(self):
        from gab.core.models import ScheduleItem, TaskRunRecord
        from gab.services.log_watchdog import ActiveProcessContext
        from gab.services.runner import runner_service
        from gab.services.scheduler import QueueSchedulerService
        from gab.services.windows_scheduler import WindowsSchedulerService

        svc = QueueSchedulerService()
        tool_svc = ToolConfig(id="t_webui", name="WebUIService")
        ctx_svc = ActiveProcessContext(
            tool_svc,
            TaskRunRecord(tool_id="t_webui", tool_name="WebUIService", start_time="2026-01-01 00:00:00"),
            process=None,
            run_kind="service",
        )
        runner_service.active_contexts["t_webui"] = ctx_svc
        try:
            self.assertEqual(runner_service.get_running_tasks_count(), 0)
            with patch("gab.services.scheduler.os.name", "posix"):
                res = svc.execute_termination_action("system_shutdown", condition="always", success=True)
                self.assertTrue(res["executed"])
        finally:
            runner_service.active_contexts.pop("t_webui", None)

        sched = ScheduleItem(
            id="s_wk",
            name="Weekly",
            schedule_mode="daily",
            daily_time="05:15",
            weekdays=[0, 2, 4],
            target_type="queue",
            target_id="q1",
        )
        with patch("gab.services.windows_scheduler.subprocess.run") as mock_run:
            mock_run.return_value = type("ProcRes", (), {"returncode": 0, "stdout": "", "stderr": ""})()
            win_svc = WindowsSchedulerService()
            res = win_svc._register_via_schtasks("GAB_Test", sched, "C:\\GAB.exe", "--run")
            self.assertTrue(res["success"])
            self.assertEqual(res["task_name"], "\\GAB\\GAB_Test")
            cmd_used = mock_run.call_args[0][0]
            self.assertIn("\\GAB\\GAB_Test", cmd_used)
            self.assertIn("WEEKLY", cmd_used)
            self.assertIn("MON,WED,FRI", cmd_used)

            sched_month = ScheduleItem(
                id="s_mo",
                name="Monthly",
                schedule_mode="monthly",
                daily_time="04:30",
                month_days=[1, 16],
                target_type="queue",
                target_id="q1",
            )
            res_mo = win_svc._register_via_schtasks("GAB_Mo", sched_month, "C:\\GAB.exe", "--run")
            self.assertTrue(res_mo["success"])
            cmd_mo = mock_run.call_args[0][0]
            self.assertIn("MONTHLY", cmd_mo)
            self.assertIn("1,16", cmd_mo)

            sched_once = ScheduleItem(
                id="s_once",
                name="Once",
                schedule_mode="once",
                once_datetime="2026-12-01 07:15",
                target_type="queue",
                target_id="q1",
            )
            res_once = win_svc._register_via_schtasks("GAB_Once", sched_once, "C:\\GAB.exe", "--run")
            self.assertTrue(res_once["success"])
            cmd_once = mock_run.call_args[0][0]
            self.assertIn("ONCE", cmd_once)
            self.assertIn("2026/12/01", cmd_once)

            sched_long_iv = ScheduleItem(
                id="s_iv",
                name="TwoDays",
                schedule_mode="interval",
                interval_minutes=2880,
                target_type="queue",
                target_id="q1",
            )
            res_iv = win_svc._register_via_schtasks("GAB_Iv", sched_long_iv, "C:\\GAB.exe", "--run")
            self.assertTrue(res_iv["success"])
            cmd_iv = mock_run.call_args[0][0]
            self.assertIn("DAILY", cmd_iv)
            self.assertIn("2", cmd_iv)

    def test_windows_scheduler_gab_folder_and_legacy_cleanup(self):
        from unittest.mock import MagicMock
        from gab.core.models import ScheduleItem
        from gab.services.windows_scheduler import WindowsSchedulerService

        win_svc = WindowsSchedulerService()
        self.assertEqual(win_svc._full_task_path("GAB_Schedule_s1"), "\\GAB\\GAB_Schedule_s1")
        self.assertEqual(win_svc._full_task_path("\\GAB\\GAB_Schedule_s1"), "\\GAB\\GAB_Schedule_s1")
        self.assertEqual(win_svc._split_task_path("\\GAB_Schedule_s1"), ("\\", "GAB_Schedule_s1"))

        root_folder = MagicMock()
        gab_folder = MagicMock()
        created_folders = {}

        def _get_folder(path):
            if path == "\\":
                return root_folder
            if path in created_folders:
                return created_folders[path]
            raise RuntimeError("missing folder")

        def _create_folder(name):
            created_folders[f"\\{name}"] = gab_folder
            return gab_folder

        root_folder.CreateFolder.side_effect = _create_folder
        root_folder.GetTask.return_value = MagicMock()

        ts = MagicMock()
        ts.GetFolder.side_effect = _get_folder
        ts.NewTask.return_value = MagicMock()
        gab_folder.RegisterTaskDefinition.return_value = MagicMock(NextRunTime="2026-12-04 04:30:00")

        sched = ScheduleItem(id="s1", name="Daily", target_type="queue", target_id="q1")
        fake_win32 = MagicMock()
        fake_win32.Dispatch.return_value = ts

        with patch("gab.services.windows_scheduler.os.name", "nt"), \
             patch("gab.services.windows_scheduler.HAS_WIN32COM", True), \
             patch("gab.services.windows_scheduler.win32com.client", fake_win32, create=True), \
             patch("gab.services.windows_scheduler._ensure_com_initialized"), \
             patch("gab.services.windows_scheduler.is_user_admin", return_value=True), \
             patch.object(win_svc, "_build_trigger_action", return_value=("C:\\GAB\\GameAutomationBox.exe", "--trigger-schedule s1")), \
             patch.object(win_svc, "_build_boot_autostart_action", return_value=("C:\\GAB\\GameAutomationBox.exe", "--tray --silent")):
            res = win_svc.register_schedule(sched)
            self.assertTrue(res["success"])
            self.assertEqual(res["task_name"], "\\GAB\\GAB_Schedule_s1")
            root_folder.CreateFolder.assert_called_once_with("GAB")
            self.assertEqual(gab_folder.RegisterTaskDefinition.call_args[0][0], "GAB_Schedule_s1")
            root_folder.DeleteTask.assert_called_once_with("GAB_Schedule_s1", 0)

            boot_res = win_svc.register_boot_autostart()
            self.assertTrue(boot_res["success"])
            self.assertEqual(boot_res["task_name"], "\\GAB\\GAB_AutoStart_OnLogon")
            self.assertEqual(gab_folder.RegisterTaskDefinition.call_args[0][0], "GAB_AutoStart_OnLogon")
            root_folder.DeleteTask.assert_any_call("GAB_AutoStart_OnLogon", 0)

            del_res = win_svc.unregister_schedule("s1")
            self.assertTrue(del_res["success"])
            gab_folder.DeleteTask.assert_called_with("GAB_Schedule_s1", 0)

    def test_log_watchdog_split_utf8_and_resident_mode(self):
        import threading
        import time
        from unittest.mock import MagicMock
        from gab.core.models import TaskRunRecord, WatchdogConfig
        from gab.services.log_watchdog import (
            ActiveProcessContext,
            external_log_tail_loop,
            finish_resident_process,
        )

        with tempfile.TemporaryDirectory() as tmp:
            ext_log = Path(tmp) / "2026-11-27-01.log"
            ext_log.write_bytes(b"")

            tool = ToolConfig(
                id="t_wd",
                name="WatchTool",
                root_dir=tmp,
                adapter_id="generic",
                external_log_path=str(ext_log),
                watchdog=WatchdogConfig(enabled=True, resident_mode=True),
            )
            ctx = ActiveProcessContext(
                tool,
                TaskRunRecord(tool_id="t_wd", tool_name="WatchTool", start_time="2026-11-27 00:00:00"),
                process=None,
            )

            seen_lines = []
            stop_ev = threading.Event()
            t = threading.Thread(
                target=external_log_tail_loop,
                args=(ctx, lambda ev, data: seen_lines.append(data["line"]) if ev == "log" else None, stop_ev),
                daemon=True,
            )
            t.start()
            try:
                time.sleep(0.15)
                payload = "中文测试成功\n".encode("utf-8")
                with open(ext_log, "ab") as f:
                    f.write(payload[:4])
                time.sleep(1.1)
                with open(ext_log, "ab") as f:
                    f.write(payload[4:])
                deadline = time.time() + 3.0
                while time.time() < deadline and not seen_lines:
                    time.sleep(0.1)
            finally:
                stop_ev.set()
                t.join(timeout=2.0)

            self.assertTrue(any("中文测试成功" in ln for ln in seen_lines), f"unexpected lines: {seen_lines}")
            self.assertFalse(any("\ufffd" in ln for ln in seen_lines))

            terminate_mock = MagicMock()
            finish_resident_process(ctx, lambda *_args, **_kwargs: None, terminate_mock)
            terminate_mock.assert_not_called()

    def test_stdout_reader_no_deadlock_when_grandchild_holds_pipe(self):
        """孙进程继承 stdout 写端时，置位 stop_event 后读取线程与 proc.stdout.close() 必须及时退出不死锁"""
        import subprocess
        import sys
        import threading
        import time
        import psutil
        from gab.services.log_watchdog import ActiveProcessContext, stdout_reader_loop

        child_code = "import time; time.sleep(30)"
        parent_code = (
            "import subprocess, sys; "
            f"c = subprocess.Popen([sys.executable, '-c', {child_code!r}]); "
            "print('CHILD_PID=' + str(c.pid), flush=True)"
        )
        proc = subprocess.Popen(
            [sys.executable, "-c", parent_code],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            bufsize=0,
        )
        child_pid = None
        tool = ToolConfig(id="t_pipe_guard", name="PipeGuard")
        ctx = ActiveProcessContext(
            tool,
            TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-12-29 15:00:00"),
            process=proc,
        )
        stop_ev = threading.Event()
        seen: list[str] = []

        def _on_evt(ev: str, data: dict):
            if ev == "log":
                seen.append(str(data.get("line", "")))

        reader = threading.Thread(target=stdout_reader_loop, args=(ctx, _on_evt, stop_ev), daemon=True)
        reader.start()
        try:
            proc.wait(timeout=5.0)
            deadline = time.time() + 2.0
            while time.time() < deadline and not any("CHILD_PID=" in ln for ln in seen):
                time.sleep(0.05)
            for ln in seen:
                if "CHILD_PID=" in ln:
                    child_pid = int(ln.split("CHILD_PID=", 1)[1].strip())
                    break
            self.assertIsNotNone(child_pid, f"未捕获孙进程 PID，日志: {seen}")

            stop_ev.set()
            reader.join(timeout=1.5)
            self.assertFalse(reader.is_alive(), "置位 stop_event 后 stdout 读取线程仍卡死")

            close_done = threading.Event()

            def _close_streams():
                if proc.stdin:
                    proc.stdin.close()
                if proc.stdout:
                    proc.stdout.close()
                close_done.set()

            closer = threading.Thread(target=_close_streams, daemon=True)
            closer.start()
            closer.join(timeout=1.5)
            self.assertTrue(close_done.is_set(), "孙进程仍持有写端时 proc.stdout.close() 发生死锁")
        finally:
            stop_ev.set()
            if child_pid:
                try:
                    psutil.Process(child_pid).kill()
                except Exception:
                    pass
            try:
                proc.kill()
                proc.wait(timeout=2.0)
            except Exception:
                pass

    def test_finish_resident_process_cleans_descendants_when_root_exits_fast(self):
        """Watchdog 收尾时即使根进程 terminate() 立即退出，也必须清理已快照的派生子进程"""
        import subprocess
        import sys
        import time
        import psutil
        from gab.services.log_watchdog import ActiveProcessContext, finish_resident_process

        child_code = "import time; time.sleep(30)"
        parent_code = (
            "import subprocess, sys, time; "
            f"c = subprocess.Popen([sys.executable, '-c', {child_code!r}]); "
            "print('DESC_PID=' + str(c.pid), flush=True); "
            "time.sleep(30)"
        )
        proc = subprocess.Popen(
            [sys.executable, "-c", parent_code],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            bufsize=0,
        )
        desc_pid = None
        try:
            raw_line = proc.stdout.readline() if proc.stdout else b""
            decoded = raw_line.decode("utf-8", errors="replace").strip()
            self.assertIn("DESC_PID=", decoded)
            desc_pid = int(decoded.split("DESC_PID=", 1)[1].strip())
            self.assertTrue(psutil.pid_exists(desc_pid))

            tool = ToolConfig(
                id="t_desc_clean",
                name="DescClean",
                watchdog=WatchdogConfig(enabled=True, resident_mode=False),
            )
            ctx = ActiveProcessContext(
                tool,
                TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-12-29 15:00:00"),
                process=proc,
                use_gui=False,
            )
            finish_resident_process(ctx, lambda *_a, **_kw: None, lambda *_a, **_kw: None)

            deadline = time.time() + 3.0
            while time.time() < deadline and psutil.pid_exists(desc_pid):
                time.sleep(0.05)
            self.assertFalse(psutil.pid_exists(desc_pid), "根进程退出后派生子进程未被清理，沦为孤儿进程")
        finally:
            if desc_pid:
                try:
                    psutil.Process(desc_pid).kill()
                except Exception:
                    pass
            try:
                proc.kill()
                proc.wait(timeout=2.0)
            except Exception:
                pass
            for s in (proc.stdin, proc.stdout):
                if s:
                    try:
                        s.close()
                    except Exception:
                        pass

    def test_taskkill_uses_timeout_and_handles_timeout_expired(self):
        """taskkill_by_pid / taskkill_by_image 必须设置超时并在超时时安全返回 False"""
        import os
        import subprocess
        from gab.core.win_process import taskkill_by_image, taskkill_by_pid

        if os.name != "nt":
            self.skipTest("仅在 Windows 平台校验 taskkill 超时保护")

        with patch(
            "gab.core.win_process.subprocess.run",
            side_effect=subprocess.TimeoutExpired(cmd=["taskkill"], timeout=8.0),
        ) as mock_run:
            self.assertFalse(taskkill_by_pid(12345, tree=True))
            self.assertFalse(taskkill_by_image("demo.exe"))
            self.assertEqual(mock_run.call_count, 2)
            for call in mock_run.call_args_list:
                self.assertIn("timeout", call.kwargs)
                self.assertGreater(call.kwargs["timeout"], 0)
