# -*- coding: utf-8 -*-
"""
系统托盘状态保持、静默动作绑定与相关系统 API 单元测试
"""

import unittest
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from gab.api.server import app
from gab.core.config import config_manager
from gab.core.models import (
    GlobalPresetSettings,
    ScheduleItem,
    SequenceStep,
    TaskQueueConfig,
    ToolConfig,
)
from gab.services.runner import runner_service
from gab.services.scheduler import scheduler_service
from gab.services.tray_service import SystemTrayService
from gab.services.windows_scheduler import windows_scheduler_service


class TestTrayAndSilentBackend(unittest.TestCase):
    def setUp(self):
        self._orig_settings = config_manager.config.settings.model_copy(deep=True)
        self._orig_tools = list(config_manager.config.tools)
        self._orig_queues = list(config_manager.config.queues)
        self._orig_schedules = list(config_manager.config.schedules)
        self._orig_remote = config_manager.config.remote.model_copy(deep=True)

    def tearDown(self):
        config_manager.config.settings = self._orig_settings
        config_manager.config.tools = self._orig_tools
        config_manager.config.queues = self._orig_queues
        config_manager.config.schedules = self._orig_schedules
        config_manager.config.remote = self._orig_remote
        scheduler_service.shutdown_pending_until = None

    def test_settings_defaults_and_validator(self):
        s = GlobalPresetSettings()
        self.assertEqual(s.close_to_tray_behavior, "minimize_to_tray")
        self.assertFalse(s.start_minimized_to_tray)
        self.assertTrue(s.silent_schedule_wakeup)
        self.assertTrue(s.tray_notifications_enabled)
        self.assertFalse(s.auto_start_on_boot)

        s_bad = GlobalPresetSettings(close_to_tray_behavior="invalid_mode")
        self.assertEqual(s_bad.close_to_tray_behavior, "minimize_to_tray")

        s_ask = GlobalPresetSettings(close_to_tray_behavior="ASK")
        self.assertEqual(s_ask.close_to_tray_behavior, "ask")

    def test_windows_scheduler_silent_schedule_and_autostart_commands(self):
        config_manager.config.settings = GlobalPresetSettings(silent_schedule_wakeup=True)
        _, args_silent = windows_scheduler_service._build_trigger_action("sched_01")
        self.assertIn("--trigger-schedule", args_silent)
        self.assertIn("sched_01", args_silent)
        self.assertIn("--no-browser", args_silent)
        self.assertIn("--silent", args_silent)

        config_manager.config.settings = GlobalPresetSettings(silent_schedule_wakeup=False)
        _, args_visible = windows_scheduler_service._build_trigger_action("sched_01")
        self.assertNotIn("--no-browser", args_visible)

        _, boot_args = windows_scheduler_service._build_boot_autostart_action()
        self.assertIn("--tray", boot_args)
        self.assertIn("--silent", boot_args)

    def test_tray_snapshot_and_dynamic_menu_spec(self):
        tray = SystemTrayService()
        tool = ToolConfig(id="t1", name="绝区零日常", game_name="绝区零", enabled=True)
        queue = TaskQueueConfig(
            id="queue_daily_main",
            name="主序列",
            steps=[SequenceStep(step_id="s1", tool_id="t1", enabled=True)],
        )
        sched = ScheduleItem(id="sc1", name="凌晨四点半", enabled=True, target_type="queue", target_id="queue_daily_main")
        config_manager.config.tools = [tool]
        config_manager.config.queues = [queue]
        config_manager.config.schedules = [sched]
        config_manager.config.remote.enabled = True

        # 1. 空闲态
        with (
            patch.object(runner_service, "get_running_tools_summary", return_value={}),
            patch.object(scheduler_service, "get_queue_state", return_value={"running": False}),
            patch.object(scheduler_service, "get_schedule_states", return_value={}),
            patch.object(scheduler_service, "get_shutdown_remaining_seconds", return_value=0),
        ):
            snap = tray.compute_tray_snapshot()
            self.assertEqual(snap["state"], "idle")
            menu = tray.build_menu_spec()
            top_actions = [m.get("action") for m in menu if m.get("kind") == "item"]
            more_menu = next(m for m in menu if m.get("kind") == "submenu" and m.get("label") == "更多维护")
            more_actions = [c.get("action") for c in more_menu["children"] if c.get("kind") == "item"]
            self.assertIn("open_console", top_actions)
            self.assertIn("start_main_queue", top_actions)
            self.assertNotIn("stop_all_tasks", top_actions)
            self.assertNotIn("cancel_shutdown", top_actions)
            self.assertIn("copy_mobile_url", more_actions)
            self.assertIn("restart_backend", more_actions)

        # 2. 队列运行态 + 关机倒计时告警态
        with (
            patch.object(runner_service, "get_running_tools_summary", return_value={"t1": {"tool_name": "绝区零日常", "run_kind": "task"}}),
            patch.object(
                scheduler_service,
                "get_queue_state",
                return_value={"running": True, "queue_name": "主序列", "current_step_index": 0, "total_steps": 1, "current_tool_name": "绝区零日常"},
            ),
            patch.object(scheduler_service, "get_schedule_states", return_value={}),
            patch.object(scheduler_service, "get_shutdown_remaining_seconds", return_value=45),
        ):
            snap = tray.compute_tray_snapshot()
            self.assertEqual(snap["state"], "alert")
            self.assertIn("45s", snap["tooltip"])
            menu = tray.build_menu_spec()
            top_actions = [m.get("action") for m in menu if m.get("kind") == "item"]
            self.assertIn("cancel_shutdown", top_actions)
            self.assertIn("stop_active_queue", top_actions)
            self.assertIn("stop_all_tasks", top_actions)

    def test_tray_silent_actions_dispatch(self):
        tray = SystemTrayService()
        with patch("gab.services.window_manager.window_manager.open_or_focus_desktop_window", return_value={"success": True, "action": "focused"}) as mock_open:
            res = tray.execute_action("open_console")
            self.assertTrue(res["success"])
            mock_open.assert_called_once()

        with (
            patch.object(scheduler_service, "clear_shutdown_pending") as mock_clear,
            patch("gab.services.tray_service.subprocess.run") as mock_sub,
        ):
            res = tray.execute_action("cancel_shutdown")
            self.assertTrue(res["success"])
            mock_clear.assert_called_once()
            mock_sub.assert_called_once()

        with patch("gab.services.updater.updater_service.check_all_tools_updates_silent", return_value={"success": True, "checked_count": 2, "updated_tools": []}) as mock_upd:
            res = tray.execute_action("check_updates")
            self.assertTrue(res["success"])
            mock_upd.assert_called_once()

    def test_backend_auto_clear_logs_on_run_only_for_standalone(self):
        config_manager.config.settings = GlobalPresetSettings(auto_clear_logs_on_run=True)
        tool = ToolConfig(id="t_clear_test", name="测试清理日志", enabled=True)
        orig_contexts = dict(runner_service.active_contexts)
        try:
            runner_service.active_contexts.clear()
            runner_service.global_logs = ["old line 1", "old line 2"]

            ctx = runner_service.try_reserve_tool(tool, dry_run=True, trigger_source="tray")
            self.assertIsNotNone(ctx)
            self.assertEqual(runner_service.global_logs, [])

            # 当已有任务运行中时，启动第二个任务不应误清空正在运行的日志
            runner_service.global_logs = ["running line"]
            tool2 = ToolConfig(id="t_clear_test_2", name="测试2", enabled=True)
            ctx2 = runner_service.try_reserve_tool(tool2, dry_run=True, trigger_source="manual")
            self.assertIsNotNone(ctx2)
            self.assertEqual(runner_service.global_logs, ["running line"])

            # 队列内单步不应触发清空（由 start_queue_async 在队列入口统一清空一次）
            runner_service.active_contexts.clear()
            runner_service.global_logs = ["queue header"]
            ctx3 = runner_service.try_reserve_tool(tool, dry_run=True, trigger_source="queue")
            self.assertIsNotNone(ctx3)
            self.assertEqual(runner_service.global_logs, ["queue header"])
        finally:
            runner_service.active_contexts.clear()
            runner_service.active_contexts.update(orig_contexts)

    def test_system_tray_and_settings_api_endpoints(self):
        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))

        with patch.object(
            windows_scheduler_service,
            "get_boot_autostart_status",
            return_value={"registered": False, "available": True, "state_label": "未注册"},
        ):
            r = client.get("/api/system/tray-status")
            self.assertEqual(r.status_code, 200)
            body = r.json()
            self.assertTrue(body["success"])
            self.assertIn("tray", body)
            self.assertIn("autostart", body)

        # 修改 silent_schedule_wakeup 与 auto_start_on_boot（模拟 autostart 失败自动回滚）
        config_manager.config.settings = GlobalPresetSettings(
            silent_schedule_wakeup=True,
            auto_start_on_boot=False,
        )
        new_payload = config_manager.config.settings.model_dump()
        new_payload["silent_schedule_wakeup"] = False
        new_payload["auto_start_on_boot"] = True

        with (
            patch.object(config_manager, "save"),
            patch.object(windows_scheduler_service, "sync_all_configured_schedules") as mock_resync,
            patch.object(
                windows_scheduler_service,
                "sync_boot_autostart",
                return_value={"success": False, "error": "用户取消 UAC"},
            ) as mock_boot,
        ):
            r_save = client.post("/api/settings", json=new_payload)
            self.assertEqual(r_save.status_code, 200)
            data = r_save.json()
            mock_resync.assert_called_once()
            mock_boot.assert_called_once_with(True)
            self.assertTrue(data["schedules_resynced"])
            self.assertFalse(data["settings"]["auto_start_on_boot"])  # 失败应自动回滚

    def test_window_lookup_ignores_unrelated_title_and_cold_launches(self):
        from gab.services.window_manager import WindowManager

        wm = WindowManager()
        # 1. 无 GAB 前端进程时（即使桌面有 IDE / 资源管理器标题含"二游自动化日常"），绝不误命中，必须走冷拉起
        fake_ide_proc = MagicMock()
        fake_ide_proc.info = {"pid": 9999, "name": "Antigravity.exe", "exe": r"C:\Apps\Antigravity.exe"}
        with (
            patch("psutil.process_iter", return_value=[fake_ide_proc]),
            patch.object(wm, "open_gab_desktop_window", return_value=True) as mock_open,
        ):
            self.assertIsNone(wm.find_gab_window_hwnd())
            res = wm.open_or_focus_desktop_window(url="http://127.0.0.1:8765", wait_ready=False)
            self.assertEqual(res["action"], "opened")
            mock_open.assert_called_once()

        # 2. 存在本进程拉起的前端句柄时，精准前置该进程窗口而不重复冷拉起
        fake_proc = MagicMock()
        fake_proc.poll.return_value = None
        fake_proc.pid = 43210
        wm._frontend_proc = fake_proc
        with (
            patch("psutil.process_iter", return_value=[]),
            patch.object(wm, "find_windows_for_pids", return_value=[{"hwnd": 12345, "pid": 43210}]) as mock_find,
            patch.object(wm, "_bring_hwnd_to_front") as mock_front,
            patch.object(wm, "open_gab_desktop_window") as mock_open,
        ):
            res = wm.open_or_focus_desktop_window(url="http://127.0.0.1:8765", wait_ready=False)
            self.assertEqual(res["action"], "focused")
            mock_find.assert_called_once_with([43210], title_hints=["GameAutomationBox"])
            mock_front.assert_called_once_with(12345)
            mock_open.assert_not_called()

    def test_backend_auto_minimize_on_run_and_window_idempotency(self):
        import os
        from gab.core.models import TaskRunRecord
        from gab.services.window_manager import WindowManager, HAS_WIN32, window_manager

        tool = ToolConfig(id="t_min_1", name="TestMinTool", cli_exec_path="cmd.exe", enabled=True)
        config_manager.config.tools = [tool]
        fake_rec = TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status="completed")

        with (
            patch("gab.services.runner.preflight_check", return_value=None),
            patch("gab.services.runner.execute_single_attempt", return_value=(fake_rec, {})),
            patch.object(config_manager, "add_history_record"),
            patch.object(config_manager, "patch_tool_fields"),
            patch.object(runner_service, "broadcast_event"),
            patch.object(window_manager, "minimize", return_value={"success": True, "already_minimized": True}) as mock_min,
        ):
            # 1. 真实执行（manual / schedule / queue）且开关开启 -> 触发后端自动最小化
            config_manager.config.settings = GlobalPresetSettings(auto_minimize_on_run=True)
            runner_service.run_tool_sync(tool, dry_run=False, trigger_source="schedule")
            runner_service.run_tool_sync(tool, dry_run=False, trigger_source="queue")
            self.assertEqual(mock_min.call_count, 2)

            # 2. 演练模式、WebUI 托管服务、或关闭开关 -> 不应触发最小化
            runner_service.run_tool_sync(tool, dry_run=True, trigger_source="manual")
            runner_service.run_tool_sync(tool, dry_run=False, trigger_source="webui_takeover")
            config_manager.config.settings = GlobalPresetSettings(auto_minimize_on_run=False)
            runner_service.run_tool_sync(tool, dry_run=False, trigger_source="manual")
            self.assertEqual(mock_min.call_count, 2)

        # 3. WindowManager.minimize() 幂等保护：已处于最小化时直接返回 already_minimized=True 且不重复调用 ShowWindow
        if os.name == "nt" and HAS_WIN32:
            wm = WindowManager()
            with (
                patch.object(wm, "find_gab_window_hwnd", return_value=54321),
                patch("gab.services.window_manager.ctypes.windll.user32.IsIconic", return_value=1),
                patch("gab.services.window_manager.win32gui.ShowWindow") as mock_show,
            ):
                res = wm.minimize()
                self.assertTrue(res["success"])
                self.assertTrue(res["already_minimized"])
                mock_show.assert_not_called()

    def test_restart_backend_waits_for_parent_pid_before_mutex(self):
        import os
        import subprocess
        import sys
        import time
        import run_gab

        svc = SystemTrayService()
        with (
            patch("gab.services.tray_service.subprocess.Popen") as mock_popen,
            patch("gab.services.tray_service.request_graceful_shutdown") as mock_shutdown,
            patch.object(svc, "stop"),
        ):
            res = svc.restart_backend_silent(source_label="单测")
            self.assertTrue(res["success"])
            mock_popen.assert_called_once()
            cmd_list = mock_popen.call_args[0][0]
            self.assertIn("--wait-pid", cmd_list)
            self.assertEqual(cmd_list[cmd_list.index("--wait-pid") + 1], str(os.getpid()))
            self.assertIn("--tray", cmd_list)
            mock_shutdown.assert_called_once()

        # 实测 _wait_for_restarting_parent 会真正等待目标子进程退出后再返回
        short_child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(0.25)"])
        t0 = time.monotonic()
        run_gab._wait_for_restarting_parent(short_child.pid, 0.0)
        elapsed = time.monotonic() - t0
        short_child.wait(timeout=2)
        self.assertGreaterEqual(elapsed, 0.15)

    def test_tray_restart_error_preserves_tray_and_refresh_trailing(self):
        import time

        svc = SystemTrayService()
        with (
            patch("gab.services.tray_service.subprocess.Popen", side_effect=OSError("spawn failed")),
            patch.object(svc, "stop") as mock_stop,
        ):
            res = svc.restart_backend_silent(source_label="单测")
            self.assertFalse(res["success"])
            mock_stop.assert_not_called()

        svc._active = True
        svc._hwnd = 12345
        svc._last_refresh_ts = time.time()
        with patch("gab.services.tray_service.win32gui") as mock_w32:
            if mock_w32 is not None:
                svc.request_refresh(immediate=False)
                self.assertIsNotNone(svc._refresh_timer)
                time.sleep(0.55)
                self.assertTrue(mock_w32.PostMessage.called)
        if svc._refresh_timer is not None:
            svc._refresh_timer.cancel()


if __name__ == "__main__":
    unittest.main()

