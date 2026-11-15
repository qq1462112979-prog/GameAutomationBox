# -*- coding: utf-8 -*-
"""
GAB 后端核心服务单元测试与接口冒烟测试
"""

import os
import tempfile
import unittest
from datetime import datetime
from unittest.mock import patch

from gab.core.models import (
    GameEntry,
    ProcessControlPolicy,
    ScheduleItem,
    TaskRunRecord,
    ToolConfig,
    WatchdogConfig,
)
from gab.core.win_utils import decode_console_bytes
from gab.services.game_env import game_env_manager
from gab.services.log_watchdog import ActiveProcessContext, inspect_log_event
from gab.services.remote_access import RemoteAuthManager, is_local_request
from gab.services.scheduler import QueueSchedulerService
from gab.services.window_manager import window_manager


class TestWinUtilsAndWindowManager(unittest.TestCase):
    def test_decode_console_bytes_utf8_and_gbk(self):
        self.assertEqual(decode_console_bytes("测试输出".encode("utf-8")), "测试输出")
        self.assertEqual(decode_console_bytes("中文GBK输出".encode("gbk")), "中文GBK输出")
        self.assertEqual(decode_console_bytes(b""), "")

    def test_window_manager_metrics_and_annotations(self):
        metrics = window_manager.get_display_metrics()
        self.assertIn("screen_w", metrics)
        self.assertIn("logical_work_w", metrics)
        self.assertGreater(metrics["dpi"], 0)
        self.assertGreater(metrics["scale"], 0)
        # 确保注解可正常求值且不抛 NameError
        _ = window_manager.find_gab_window_hwnd.__annotations__


class TestGameEnvPolicy(unittest.TestCase):
    def test_resolve_game_policy_presets_and_custom(self):
        tool = ToolConfig(name="TestTool")
        game_std = GameEntry(
            name="G1",
            platform="emulator",
            emulator_dir=r"C:\LD",
            emulator_index=1,
            game_process_names=["dnplayer.exe"],
            process_policy=ProcessControlPolicy.STANDARD,
            policy_custom_config={"pre_start_emulator": False},
        )
        p_std = game_env_manager.resolve_game_policy(game_std, tool)
        # 非 custom 模式不应被遗留 policy_custom_config 污染
        self.assertTrue(p_std["pre_start"])
        self.assertEqual(p_std["post_on_success"], "close_all")

        game_pipe = GameEntry(name="G2", process_policy=ProcessControlPolicy.PIPELINE)
        p_pipe = game_env_manager.resolve_game_policy(game_pipe, tool)
        self.assertEqual(p_pipe["post_on_success"], "close_game_only")

        game_keep = GameEntry(name="G3", process_policy=ProcessControlPolicy.KEEP_ALIVE)
        p_keep = game_env_manager.resolve_game_policy(game_keep, tool)
        self.assertFalse(p_keep["pre_start"])
        self.assertEqual(p_keep["post_on_success"], "keep_alive")

        game_custom = GameEntry(
            name="G4",
            process_policy=ProcessControlPolicy.CUSTOM,
            policy_custom_config={"pre_start_emulator": False, "post_on_success": "close_game"},
        )
        p_custom = game_env_manager.resolve_game_policy(game_custom, tool)
        self.assertFalse(p_custom["pre_start"])
        self.assertEqual(p_custom["post_on_success"], "close_game_only")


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
        # 当天已触发不再触发
        sched.last_triggered_date = "2026-11-15"
        self.assertFalse(QueueSchedulerService.is_schedule_due(sched, now_exact, now_exact.timestamp()))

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


class TestRemoteAuthAndApi(unittest.TestCase):
    def test_token_and_pairing_code(self):
        mgr = RemoteAuthManager()
        tok = mgr.issue_token()
        self.assertTrue(mgr.verify_token(tok))
        self.assertFalse(mgr.verify_token(tok + "tamper"))

        pair = mgr.create_pairing_code(ttl_sec=60)
        self.assertTrue(mgr.consume_pairing_code(pair["code"]))
        # 一次性消费后应立即失效
        self.assertFalse(mgr.consume_pairing_code(pair["code"]))

    def test_is_local_request(self):
        self.assertTrue(is_local_request({"host": "127.0.0.1:8765"}, "127.0.0.1"))
        self.assertFalse(is_local_request({"host": "192.168.1.10:8765"}, "192.168.1.10"))
        self.assertFalse(is_local_request({"host": "127.0.0.1:8765", "x-forwarded-for": "8.8.8.8"}, "127.0.0.1"))

    def test_fastapi_smoke(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app

        client = TestClient(app)
        resp_state = client.get("/api/state")
        self.assertEqual(resp_state.status_code, 200)
        data = resp_state.json()
        self.assertIn("config", data)
        self.assertIn("adapters", data)

        resp_metrics = client.get("/api/window/metrics")
        self.assertEqual(resp_metrics.status_code, 200)
        self.assertIn("dpi", resp_metrics.json())


if __name__ == "__main__":
    unittest.main()

