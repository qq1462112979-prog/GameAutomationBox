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


class TestEmulatorDriverAndAdb(unittest.TestCase):
    def test_driver_detection_and_adb_address_resolution(self):
        import tempfile
        from pathlib import Path
        from gab.services.emulator_driver import (
            LDPlayerDriver,
            MuMu12Driver,
            NoxDriver,
            MEmuDriver,
            GenericEmulatorDriver,
            emulator_driver_manager,
        )

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ld_dir = root / "ld"
            ld_dir.mkdir()
            (ld_dir / "ldconsole.exe").write_text("", encoding="utf-8")
            drv_ld = emulator_driver_manager.get_driver(str(ld_dir))
            self.assertIsInstance(drv_ld, LDPlayerDriver)
            self.assertEqual(emulator_driver_manager.resolve_adb_address(str(ld_dir), 2), "127.0.0.1:5559")
            self.assertEqual(emulator_driver_manager.resolve_adb_address(str(ld_dir), 2, "127.0.0.1:9999"), "127.0.0.1:9999")

            mumu_dir = root / "mumu"
            (mumu_dir / "nx_main").mkdir(parents=True)
            (mumu_dir / "nx_main" / "MuMuManager.exe").write_text("", encoding="utf-8")
            drv_mumu = emulator_driver_manager.get_driver(str(mumu_dir))
            self.assertIsInstance(drv_mumu, MuMu12Driver)

            nox_dir = root / "nox"
            nox_dir.mkdir()
            (nox_dir / "NoxConsole.exe").write_text("", encoding="utf-8")
            drv_nox = emulator_driver_manager.get_driver(str(nox_dir))
            self.assertIsInstance(drv_nox, NoxDriver)
            self.assertEqual(drv_nox.get_adb_address(0), "127.0.0.1:62001")

            memu_dir = root / "memu"
            memu_dir.mkdir()
            (memu_dir / "memuc.exe").write_text("", encoding="utf-8")
            drv_memu = emulator_driver_manager.get_driver(str(memu_dir))
            self.assertIsInstance(drv_memu, MEmuDriver)

            bs_dir = root / "bs"
            bs_dir.mkdir()
            (bs_dir / "HD-Player.exe").write_text("", encoding="utf-8")
            drv_bs = emulator_driver_manager.get_driver(str(bs_dir))
            self.assertIsInstance(drv_bs, GenericEmulatorDriver)

    def test_emulator_alive_and_close_game_only_via_adb(self):
        from unittest.mock import patch
        from gab.core.models import GameEntry, ToolConfig, ProcessControlPolicy
        from gab.services.game_env import GameEnvironmentManager
        from gab.services.emulator_driver import AdbHelper, emulator_driver_manager

        mgr = GameEnvironmentManager()
        game = GameEntry(
            id="g_fgo",
            name="FGO",
            platform="emulator",
            emulator_dir=r"C:\LDPlayer",
            emulator_index=1,
            android_package="com.bilibili.fatego",
            adb_address="127.0.0.1:5557",
            process_policy=ProcessControlPolicy.PIPELINE,
        )
        tool = ToolConfig(id="t_fgo", name="FGO脚本", game_id="g_fgo")

        with patch.object(emulator_driver_manager, "is_instance_running", return_value=False):
            self.assertFalse(mgr.check_game_alive(game, tool))

        # 脚本卡片覆盖模拟器实例索引测试
        tool_override = ToolConfig(id="t_fgo_2", name="FGO小号", game_id="g_fgo", emulator_index_override=3)
        pol_override = mgr.resolve_game_policy(game, tool_override)
        self.assertEqual(pol_override["emu_index"], 3)
        pol_default = mgr.resolve_game_policy(game, tool)
        self.assertEqual(pol_default["emu_index"], 1)

        with patch.object(emulator_driver_manager, "is_instance_running", return_value=True), \
             patch.object(AdbHelper, "ensure_connected", return_value=True), \
             patch.object(AdbHelper, "is_package_running", return_value=True):
            self.assertTrue(mgr.check_game_alive(game, tool))

        with patch.object(emulator_driver_manager, "is_instance_running", return_value=True), \
             patch.object(AdbHelper, "ensure_connected", return_value=True), \
             patch.object(AdbHelper, "is_package_running", return_value=False):
            self.assertFalse(mgr.check_game_alive(game, tool))

        logs = []
        with patch.object(AdbHelper, "force_stop_package", return_value=True) as mock_stop:
            mgr.apply_game_post_policy(
                game, "completed", tool,
                emit_log=logs.append,
                terminate_fn=lambda pid, names=None: None,
            )
            mock_stop.assert_called_once_with("127.0.0.1:5557", "com.bilibili.fatego", r"C:\LDPlayer")

    def test_process_monitor_adb_scan_and_kill(self):
        from unittest.mock import patch
        from gab.core.models import GameEntry
        from gab.services.emulator_driver import AdbHelper, emulator_driver_manager
        from gab.services.process_monitor import ProcessMonitorService

        game = GameEntry(
            id="g_emu",
            name="明日方舟",
            platform="emulator",
            emulator_dir=r"C:\LDPlayer",
            emulator_index=0,
            android_package="com.hypergryph.arknights",
            adb_address="127.0.0.1:5555",
        )
        with patch.object(emulator_driver_manager, "is_instance_running", return_value=True), \
             patch.object(AdbHelper, "get_package_pid", return_value=4321):
            data = ProcessMonitorService.scan_active_processes(
                target_names={}, configured_tools=[], configured_games=[game]
            )
            adb_items = [g for g in data["games"] if g.get("is_adb")]
            self.assertEqual(len(adb_items), 1)
            self.assertEqual(adb_items[0]["pid"], 4321)
            self.assertEqual(adb_items[0]["android_package"], "com.hypergryph.arknights")

        with patch.object(AdbHelper, "force_stop_package", return_value=True) as mock_stop:
            res = ProcessMonitorService.kill_process(
                adb_address="127.0.0.1:5555",
                android_package="com.hypergryph.arknights",
                emu_dir=r"C:\LDPlayer",
            )
            self.assertTrue(res["success"])
            mock_stop.assert_called_once_with("127.0.0.1:5555", "com.hypergryph.arknights", r"C:\LDPlayer")

    def test_emulator_packages_scan_api(self):
        from unittest.mock import patch
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.services.emulator_driver import AdbHelper, emulator_driver_manager

        client = TestClient(app)
        with patch.object(emulator_driver_manager, "is_instance_running", return_value=True), \
             patch.object(emulator_driver_manager, "resolve_adb_address", return_value="127.0.0.1:5555"), \
             patch.object(AdbHelper, "ensure_connected", return_value=True), \
             patch.object(AdbHelper, "list_third_party_packages", return_value=["com.a.game", "com.b.game"]), \
             patch.object(AdbHelper, "get_foreground_package", return_value="com.b.game"):
            resp = client.get("/api/emulators/packages", params={"emu_dir": r"C:\LDPlayer", "index": 0})
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertTrue(body["success"])
            self.assertEqual(body["foreground"], "com.b.game")
            self.assertEqual(body["packages"], ["com.b.game", "com.a.game"])

    def test_launch_package_am_start_and_monkey_fallback(self):
        from unittest.mock import patch
        from gab.services.emulator_driver import AdbHelper

        calls = []

        def fake_run_adb(adb_exe, args, timeout=4.0):
            calls.append(args)
            if "resolve-activity" in args:
                return True, "priority=0 preferredOrder=0\ncom.bilibili.fatego/com.bilibili.fatego.MainActivity"
            if "am" in args and "start" in args:
                return True, "Starting: Intent { cmp=com.bilibili.fatego/.MainActivity }"
            return False, ""

        with patch.object(AdbHelper, "resolve_adb_executable", return_value="adb.exe"), \
             patch.object(AdbHelper, "ensure_connected", return_value=True), \
             patch.object(AdbHelper, "run_adb", side_effect=fake_run_adb):
            self.assertTrue(AdbHelper.launch_package("127.0.0.1:5555", "com.bilibili.fatego"))
            self.assertTrue(any("am" in c and "start" in c for c in calls))

        def fake_monkey_aborted(adb_exe, args, timeout=4.0):
            if "resolve-activity" in args:
                return False, ""
            if "monkey" in args:
                return True, "** No activities found to run, monkey aborted."
            return False, ""

        with patch.object(AdbHelper, "resolve_adb_executable", return_value="adb.exe"), \
             patch.object(AdbHelper, "ensure_connected", return_value=True), \
             patch.object(AdbHelper, "run_adb", side_effect=fake_monkey_aborted):
            self.assertFalse(AdbHelper.launch_package("127.0.0.1:5555", "com.missing.pkg"))

    def test_package_icon_pick_and_cache(self):
        import io
        import tempfile
        from unittest.mock import patch
        from PIL import Image
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.services.emulator_driver import AdbHelper
        from gab.services import icon_extractor

        unzip_out = (
            "  1234  2026-01-01 00:00   res/drawable-mdpi-v4/ic_launcher.png\n"
            "  5678  2026-01-01 00:00   res/mipmap-xxxhdpi-v4/ic_launcher.png\n"
            "  9999  2026-01-01 00:00   res/mipmap-xxxhdpi-v4/ic_launcher_background.png\n"
        )
        self.assertEqual(
            AdbHelper._pick_best_apk_icon_entry(unzip_out),
            "res/mipmap-xxxhdpi-v4/ic_launcher.png",
        )

        buf = io.BytesIO()
        Image.new("RGBA", (32, 32), (16, 185, 129, 255)).save(buf, format="PNG")
        png_bytes = buf.getvalue()

        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(icon_extractor, "get_app_base_dir", return_value=tmp):
                saved = icon_extractor.save_package_icon_bytes("com.test.game", png_bytes, size=64)
                self.assertIsNotNone(saved)
                loaded = icon_extractor.load_cached_package_icon("com.test.game", size=48)
                self.assertIsNotNone(loaded)

                client = TestClient(app)
                resp = client.get("/api/games/icon", params={"package": "com.test.game", "size": 48})
                self.assertEqual(resp.status_code, 200)
                self.assertEqual(resp.headers.get("content-type"), "image/png")

    def test_kill_all_games_accepts_empty_and_json_body(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app

        client = TestClient(app)
        with patch(
            "gab.services.process_monitor.process_monitor_service.kill_all_game_and_emulator_processes",
            return_value={"success": True, "killed_count": 0, "killed_processes": [], "message": "未检测到需要清理的游戏或模拟器进程"},
        ) as mock_kill:
            resp_no_body = client.post("/api/system/kill-all-games")
            self.assertEqual(resp_no_body.status_code, 200)
            self.assertTrue(resp_no_body.json()["success"])
            mock_kill.assert_called_with(None)

            resp_empty_json = client.post("/api/system/kill-all-games", json={})
            self.assertEqual(resp_empty_json.status_code, 200)
            self.assertTrue(resp_empty_json.json()["success"])
            mock_kill.assert_called_with(None)

    def test_runner_summary_target_label_and_ws_contract(self):
        from pathlib import Path
        from gab.core.models import GameEntry, ToolConfig, TaskRunRecord
        from gab.core.config import config_manager
        from gab.services.runner import RunnerService
        from gab.services.log_watchdog import ActiveProcessContext

        runner = RunnerService()
        game = GameEntry(
            id="g_ws_test",
            name="测试游戏",
            platform="emulator",
            emulator_index=2,
        )
        tool = ToolConfig(id="t_ws_test", name="测试脚本", game_id="g_ws_test", emulator_index_override=4)
        orig_games = list(config_manager.config.games)
        try:
            config_manager.config.games = [game]
            ctx = ActiveProcessContext(
                tool=tool,
                run_record=TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status="running"),
                process=None,
            )
            runner.active_contexts[tool.id] = ctx
            summary = runner.get_running_tools_summary()
            self.assertIn(tool.id, summary)
            self.assertEqual(summary[tool.id]["target_label"], "测试游戏 · 模拟器 #4")
        finally:
            config_manager.config.games = orig_games

        api_js = Path("gab/web/js/core/api.js").read_text(encoding="utf-8")
        for evt in ("init_logs", "log", "logs_cleared", "monitor_tick", "status_change", "queue_update", "schedule_update", "anomaly", "process_refresh"):
            self.assertIn(f'"{evt}"', api_js)

        ctx_src = ActiveProcessContext(
            tool=tool,
            run_record=TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status="running"),
            process=None,
            trigger_source="schedule",
            source_id="sched_1",
            source_label="定时 · 日常计划",
        )
        runner.active_contexts[tool.id] = ctx_src
        try:
            config_manager.config.games = [game]
            summary2 = runner.get_running_tools_summary()
            self.assertEqual(summary2[tool.id]["trigger_source"], "schedule")
            self.assertEqual(summary2[tool.id]["source_id"], "sched_1")
            self.assertEqual(summary2[tool.id]["source_label"], "定时 · 日常计划")
        finally:
            runner.active_contexts.pop(tool.id, None)
            config_manager.config.games = orig_games

    def test_schedule_runtime_state_and_stop_linkage(self):
        import threading
        import time as _time
        from gab.core.models import SequenceStep, TaskQueueConfig
        from gab.core.config import config_manager
        from gab.services.runner import runner_service

        svc = QueueSchedulerService()
        t1 = ToolConfig(id="t_sched_1", name="脚本1")
        t2 = ToolConfig(id="t_sched_2", name="脚本2")
        q1 = TaskQueueConfig(
            id="q_sched_test",
            name="测试队列",
            steps=[
                SequenceStep(step_id="s1", tool_id=t1.id, enabled=True, wait_after_seconds=0),
                SequenceStep(step_id="s2", tool_id=t2.id, enabled=True, wait_after_seconds=0),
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
        orig_queues = list(config_manager.config.queues)
        orig_scheds = list(config_manager.config.schedules)
        try:
            config_manager.config.tools = [t1, t2]
            config_manager.config.queues = [q1]
            config_manager.config.schedules = [sched_tool, sched_queue]

            # 1) 单脚本定时：触发 -> 占用运行态 -> 拒绝重入 -> 完成清理 & 执行后置动作
            done_evt = threading.Event()

            def fake_run_ok(tool, override_args="", use_gui=False, dry_run=False, reserved_ctx=None, **kwargs):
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

            def fake_run_terminated(tool, override_args="", use_gui=False, dry_run=False, reserved_ctx=None, **kwargs):
                executed_tools.append((tool.id, kwargs.get("trigger_source"), kwargs.get("source_id")))
                return TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status="terminated")

            with patch.object(runner_service, "run_tool_sync", side_effect=fake_run_terminated), \
                 patch.object(svc, "execute_termination_action") as mock_term_abort:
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

            def fake_run_blocking(tool, override_args="", use_gui=False, dry_run=False, reserved_ctx=None, **kwargs):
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
            config_manager.config.queues = orig_queues
            config_manager.config.schedules = orig_scheds
            with runner_service._lock:
                runner_service.active_contexts.pop(t1.id, None)
                runner_service.active_contexts.pop(t2.id, None)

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

    def test_open_external_github_url_validation_and_local_guard(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app

        local_client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        with patch("gab.api.server.webbrowser.open", return_value=True) as mock_open:
            resp_ok = local_client.post(
                "/api/system/open-url",
                json={"url": "https://github.com/xlxyvergil/MaaFgo/releases/tag/v1.0.0"},
            )
            self.assertEqual(resp_ok.status_code, 200)
            self.assertTrue(resp_ok.json()["success"])
            mock_open.assert_called_once_with(
                "https://github.com/xlxyvergil/MaaFgo/releases/tag/v1.0.0",
                new=2,
            )

        for bad_url in (
            "",
            "http://github.com/owner/repo",
            "https://evil.example.com/owner/repo",
            "https://github.com/onlyowner",
            "file:///C:/Windows/System32/calc.exe",
        ):
            resp_bad = local_client.post("/api/system/open-url", json={"url": bad_url})
            self.assertEqual(resp_bad.status_code, 400, f"Expected 400 for {bad_url!r}")

        remote_client = TestClient(app, base_url="http://192.168.1.88", client=("192.168.1.88", 50000))
        resp_remote = remote_client.post(
            "/api/system/open-url",
            json={"url": "https://github.com/xlxyvergil/MaaFgo/releases"},
        )
        self.assertEqual(resp_remote.status_code, 403)


if __name__ == "__main__":
    unittest.main()

