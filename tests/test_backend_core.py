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

    def test_window_manager_annotations(self):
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

    def test_manual_trigger_and_schedule_edit_do_not_suppress_next_run(self):
        import threading
        import time as _time
        from gab.core.config import ConfigManager, config_manager
        from gab.core.models import GABSystemConfig, SequenceStep, TaskQueueConfig
        from gab.services.runner import runner_service

        svc = QueueSchedulerService()
        t1 = ToolConfig(id="t_sched_manual", name="手动不污染定时")
        q1 = TaskQueueConfig(
            id="q_sched_manual",
            name="测试队列",
            steps=[SequenceStep(step_id="s1", tool_id=t1.id, enabled=True, wait_after_seconds=0)],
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
        orig_queues = list(config_manager.config.queues)
        orig_scheds = list(config_manager.config.schedules)
        try:
            config_manager.config.tools = [t1]
            config_manager.config.queues = [q1]
            config_manager.config.schedules = [sched]

            with (
                patch.object(config_manager, "save"),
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

        resp_mon = client.get("/api/window/monitors")
        self.assertEqual(resp_mon.status_code, 200)
        self.assertTrue(resp_mon.json()["success"])


class TestEmulatorDriverAndAdb(unittest.TestCase):
    def test_driver_detection_and_adb_address_resolution(self):
        import tempfile
        from pathlib import Path
        from gab.services.emulator_driver import (
            BlueStacksDriver,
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
            self.assertIsInstance(drv_bs, BlueStacksDriver)

            gen_dir = root / "gen"
            gen_dir.mkdir()
            (gen_dir / "MuMuPlayer.exe").write_text("", encoding="utf-8")
            drv_gen = emulator_driver_manager.get_driver(str(gen_dir))
            self.assertIsInstance(drv_gen, GenericEmulatorDriver)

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

    def test_package_icon_local_cache(self):
        import io
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from PIL import Image
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.services import icon_extractor

        buf = io.BytesIO()
        Image.new("RGBA", (32, 32), (16, 185, 129, 255)).save(buf, format="PNG")
        png_bytes = buf.getvalue()

        with tempfile.TemporaryDirectory() as tmp:
            with patch.object(icon_extractor, "get_app_base_dir", return_value=tmp):
                cache_path = Path(icon_extractor.get_package_icon_cache_path("com.test.game"))
                cache_path.parent.mkdir(parents=True, exist_ok=True)
                cache_path.write_bytes(png_bytes)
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


class TestBattleEditorAdapterAndCleanup(unittest.TestCase):
    def test_legacy_web_ui_start_cmd_ignored_and_removed(self):
        legacy = ToolConfig(name="LegacyTool", web_ui_start_cmd="old.cmd")
        self.assertFalse(hasattr(legacy, "web_ui_start_cmd"))

        from gab.adapters.registry import adapter_registry
        adapter_registry.reload()
        maafgo = adapter_registry.get_adapter_exact("maafgo")
        self.assertIsNotNone(maafgo)
        self.assertNotIn(18765, maafgo.get_detect_ports())
        self.assertNotIn("BattleEditor", maafgo.get_process_hints())
        self.assertNotIn("dnplayer.exe", maafgo.get_associated_processes())
        self.assertFalse(hasattr(maafgo.spec.web_service, "default_start_cmd"))
        self.assertEqual(maafgo.get_web_launch_mode(), "gui")
        self.assertTrue(maafgo.requires_game_env())

    def test_maafgo_config_port_resolution_and_battle_editor_contract(self):
        from gab.adapters.registry import adapter_registry

        adapter_registry.reload()
        maafgo = adapter_registry.get_adapter_exact("maafgo")
        editor = adapter_registry.get_adapter_exact("maafgo_battle_editor")
        self.assertIsNotNone(maafgo)
        self.assertIsNotNone(editor)
        self.assertEqual(editor.spec.web_service.default_port, 18765)
        self.assertEqual(editor.get_reclaim_ports(), [18765])
        self.assertEqual(editor.get_web_launch_mode(), "cli")
        self.assertFalse(editor.requires_game_env())

        with tempfile.TemporaryDirectory() as tmpdir:
            for rel in (
                "MaaFgo.exe",
                "config/maa_option.json",
                "agent/battle_editor/main.py",
                "agent/battle_editor/server.py",
                "打开编队编辑器.cmd",
            ):
                p = os.path.join(tmpdir, rel)
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with open(p, "w", encoding="utf-8") as f:
                    f.write("")

            mxu_cfg = os.path.join(tmpdir, "config", "mxu-MaaFgo.json")
            with open(mxu_cfg, "w", encoding="utf-8") as f:
                f.write('{"settings": {"webServerEnabled": true, "webServerPort": 12709}}')

            best = adapter_registry.match_best_adapter(tmpdir)
            self.assertEqual(best.adapter_id, "maafgo")

            inspected_maafgo = maafgo.inspect_directory(tmpdir)
            self.assertEqual(inspected_maafgo["web_ui_url"], "http://127.0.0.1:12709")

            with open(mxu_cfg, "w", encoding="utf-8") as f:
                f.write('{"settings": {"webServerEnabled": false, "webServerPort": 12709}}')
            inspected_disabled = maafgo.inspect_directory(tmpdir)
            self.assertEqual(inspected_disabled["web_ui_url"], "")

            inspected_editor = editor.inspect_directory(tmpdir)
            self.assertTrue(inspected_editor["valid"])
            self.assertEqual(inspected_editor["adapter_id"], "maafgo_battle_editor")
            self.assertEqual(inspected_editor["cli_args"], "--project-root . --port 18765")
            self.assertEqual(inspected_editor["web_ui_url"], "http://127.0.0.1:18765")
            self.assertNotIn("web_ui_start_cmd", inspected_editor)

    def test_web_takeover_probe_and_csp_detection(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.core.config import config_manager
        from gab.services.runner import runner_service

        class _CspHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

            def log_message(self, format, *args):
                pass

        srv = ThreadingHTTPServer(("127.0.0.1", 0), _CspHandler)
        port = srv.server_address[1]
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()

        orig_tools = list(config_manager.config.tools)
        tool = ToolConfig(
            id="tool_test_web_takeover",
            name="TestEditor",
            adapter_id="maafgo_battle_editor",
            web_ui_url=f"http://127.0.0.1:{port}",
        )
        config_manager.config.tools.append(tool)
        try:
            res = runner_service.takeover_web_service(tool, auto_start=False)
            self.assertTrue(res["success"])
            self.assertTrue(res["ready"])
            self.assertFalse(res["embeddable"])
            self.assertIn("frame-ancestors", res["block_reason"])

            client = TestClient(app)
            api_resp = client.post(f"/api/tools/{tool.id}/web-takeover?auto_start=false")
            self.assertEqual(api_resp.status_code, 200)
            body = api_resp.json()
            self.assertTrue(body["ready"])
            self.assertFalse(body["embeddable"])
        finally:
            config_manager.config.tools = orig_tools
            srv.shutdown()
            srv.server_close()

    def test_probe_http_requires_http_response_not_tcp_only(self):
        import socket
        from gab.services.web_takeover import web_takeover_service

        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.bind(("127.0.0.1", 0))
        sock.listen(1)
        port = sock.getsockname()[1]
        try:
            # 仅完成 TCP listen 但未返回合法 HTTP 响应时，不应误判为 Web 服务已就绪
            probe = web_takeover_service.probe_http_web_endpoint(f"http://127.0.0.1:{port}", port, timeout=0.3)
            self.assertFalse(probe["ready"])
        finally:
            sock.close()

    def test_same_root_dir_scoring_distinguishes_battle_editor_from_maafgo(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        import psutil
        from gab.services.process_monitor import ProcessMonitorService

        maafgo_tool = ToolConfig(
            id="tool_maafgo_test",
            name="MaaFgo",
            adapter_id="maafgo",
            root_dir=r"J:\leidian\MaaFgo",
            cli_exec_path="MaaFgo.exe",
            gui_exec_path="MaaFgo.exe",
            web_ui_url="http://127.0.0.1:12701",
        )
        editor_tool = ToolConfig(
            id="tool_editor_test",
            name="MaaFgo 战斗编辑器",
            adapter_id="maafgo_battle_editor",
            root_dir=r"J:\leidian\MaaFgo",
            cli_exec_path="agent/battle_editor/main.py",
            gui_exec_path="打开编队编辑器.cmd",
            web_ui_url="http://127.0.0.1:18765",
        )

        fake_procs = [
            SimpleNamespace(info={
                "pid": 31884,
                "name": "python.exe",
                "exe": r"J:\python\python.exe",
                "cmdline": ["python.exe", r"J:\leidian\MaaFgo\agent\battle_editor\main.py", "--project-root", ".", "--port", "18765"],
                "memory_info": SimpleNamespace(rss=26 * 1024 * 1024),
                "create_time": 1000.0,
            }),
            SimpleNamespace(info={
                "pid": 33208,
                "name": "MaaFgo.exe",
                "exe": r"J:\leidian\MaaFgo\MaaFgo.exe",
                "cmdline": [r"J:\leidian\MaaFgo\MaaFgo.exe"],
                "memory_info": SimpleNamespace(rss=120 * 1024 * 1024),
                "create_time": 900.0,
            }),
            SimpleNamespace(info={
                "pid": 44556,
                "name": "BBchannel.exe",
                "exe": r"J:\bbc\BBchannel.exe",
                "cmdline": [r"J:\bbc\BBchannel.exe"],
                "memory_info": SimpleNamespace(rss=40 * 1024 * 1024),
                "create_time": 950.0,
            }),
        ]
        fake_conns = [
            SimpleNamespace(status=psutil.CONN_LISTEN, pid=31884, laddr=SimpleNamespace(port=18765)),
            SimpleNamespace(status=psutil.CONN_LISTEN, pid=33208, laddr=SimpleNamespace(port=12701)),
        ]

        tools = [maafgo_tool, editor_tool]
        targets = ProcessMonitorService.get_target_process_names(configured_tools=tools)
        self.assertNotIn("maafgo.exe", targets)
        self.assertIn("bbchannel.exe", targets)

        with patch("psutil.process_iter", return_value=fake_procs), \
             patch("psutil.net_connections", return_value=fake_conns), \
             patch("time.time", return_value=1100.0):
            res = ProcessMonitorService.scan_active_processes(
                target_names=targets,
                configured_tools=tools,
                configured_games=[],
                running_tools_summary={},
            )

        tool_items = {it["pid"]: it for it in res["tools"]}
        self.assertIn(31884, tool_items)
        self.assertIn(33208, tool_items)
        self.assertEqual(tool_items[31884]["tool_id"], "tool_editor_test")
        self.assertEqual(tool_items[31884]["role"], "web_service")
        self.assertEqual(tool_items[31884]["entry_label"], "main.py")
        self.assertEqual(tool_items[31884]["ports"], [18765])
        self.assertIn("Web 服务后端", tool_items[31884]["display_name"])

        self.assertEqual(tool_items[33208]["tool_id"], "tool_maafgo_test")
        self.assertEqual(tool_items[33208]["role"], "gui")
        self.assertEqual(tool_items[33208]["ports"], [12701])
        self.assertIn("客户端 (GUI)", tool_items[33208]["display_name"])

        other_pids = [it["pid"] for it in res["others"]]
        self.assertEqual(other_pids, [44556])

        presence = res["tool_presence"]
        self.assertTrue(presence["tool_editor_test"]["web_running"])
        self.assertFalse(presence["tool_editor_test"]["task_running"])
        self.assertFalse(presence["tool_editor_test"]["gui_running"])
        self.assertEqual(presence["tool_editor_test"]["web_ports"], [18765])

        self.assertTrue(presence["tool_maafgo_test"]["gui_running"])
        self.assertTrue(presence["tool_maafgo_test"]["web_running"])
        self.assertFalse(presence["tool_maafgo_test"]["task_running"])
        self.assertEqual(presence["tool_maafgo_test"]["web_ports"], [12701])

    def test_runner_run_kind_separates_service_from_task(self):
        from gab.services.runner import runner_service

        svc_tool = ToolConfig(
            id="tool_test_svc_kind",
            name="ServiceOnly",
            adapter_id="maafgo_battle_editor",
            web_ui_url="http://127.0.0.1:18765",
        )
        task_tool = ToolConfig(
            id="tool_test_task_kind",
            name="TaskRun",
            adapter_id="generic",
        )
        try:
            ctx_svc = runner_service.try_reserve_tool(svc_tool, trigger_source="webui_takeover", source_label="WebUI 接管")
            ctx_task = runner_service.try_reserve_tool(task_tool, trigger_source="manual")
            self.assertIsNotNone(ctx_svc)
            self.assertIsNotNone(ctx_task)
            self.assertEqual(ctx_svc.run_kind, "service")
            self.assertEqual(ctx_task.run_kind, "task")
            summary = runner_service.get_running_tools_summary()
            self.assertEqual(summary[svc_tool.id]["run_kind"], "service")
            self.assertEqual(summary[svc_tool.id]["web_port"], 18765)
            self.assertEqual(summary[task_tool.id]["run_kind"], "task")
        finally:
            runner_service.active_contexts.pop(svc_tool.id, None)
            runner_service.active_contexts.pop(task_tool.id, None)

    def test_clear_global_logs_and_retry_gap_reservation(self):
        from unittest.mock import patch
        import tempfile
        from gab.services.runner import runner_service
        from gab.core.models import TaskRunRecord, WatchdogConfig

        events = []
        listener = lambda ev: events.append(ev)
        runner_service.add_ws_listener(listener)
        try:
            runner_service.emit_system_log("hello")
            self.assertGreater(len(runner_service.global_logs), 0)
            runner_service.clear_global_logs()
            self.assertEqual(runner_service.global_logs, [])
            self.assertTrue(any(e.get("type") == "logs_cleared" for e in events))
        finally:
            runner_service.remove_ws_listener(listener)

        with tempfile.TemporaryDirectory() as tmpdir:
            fake_exe = os.path.join(tmpdir, "dummy.bat")
            with open(fake_exe, "w", encoding="utf-8") as f:
                f.write("@echo off\n")

            tool = ToolConfig(
                id="tool_retry_gap_test",
                name="RetryGapTool",
                adapter_id="generic",
                root_dir=tmpdir,
                cli_exec_path=fake_exe,
                watchdog=WatchdogConfig(enabled=True, max_retries=1),
            )
            observed_running_during_retry = []

            def fake_execute(**kwargs):
                attempt = kwargs["attempt"]
                status = "failed" if attempt == 1 else "completed"
                return TaskRunRecord(
                    tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status=status
                ), {"game_crashed": False}

            def fake_sleep(ctx, sec):
                observed_running_during_retry.append(runner_service.is_tool_running(tool.id))
                observed_running_during_retry.append(runner_service.try_reserve_tool(tool) is None)
                return True

            with patch("gab.services.runner.execute_single_attempt", side_effect=fake_execute), \
                 patch.object(runner_service, "_interruptible_sleep", side_effect=fake_sleep):
                rec = runner_service.run_tool_sync(tool)

            self.assertEqual(rec.status, "completed")
            self.assertEqual(observed_running_during_retry, [True, True])
            self.assertFalse(runner_service.is_tool_running(tool.id))


class TestRemoteSecurityBoundaries(unittest.TestCase):
    def test_pin_ratelimit_ignores_spoofed_xff_and_bounds_cache(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.core.config import config_manager
        from gab.services.remote_access import remote_auth_manager

        orig_remote = config_manager.config.remote.model_copy(deep=True)
        orig_attempts = dict(remote_auth_manager._failed_attempts)
        try:
            config_manager.config.remote.enabled = True
            config_manager.config.remote.require_pin = True
            config_manager.config.remote.pin_code = "654321"
            config_manager.config.remote.auth_secret = ""
            remote_auth_manager._failed_attempts.clear()

            with patch.object(config_manager, "save"):
                key1 = remote_auth_manager._signing_key()
                self.assertEqual(len(key1), 32)
                self.assertTrue(bool(config_manager.config.remote.auth_secret))

            remote_client = TestClient(app, base_url="http://192.168.1.88", client=("192.168.1.88", 50000))
            for idx in range(8):
                r = remote_client.post(
                    "/api/remote/auth",
                    json={"pin": "000000"},
                    headers={"X-Forwarded-For": f"10.0.0.{idx + 1}"},
                )
                self.assertEqual(r.status_code, 401)

            r_locked = remote_client.post(
                "/api/remote/auth",
                json={"pin": "654321"},
                headers={"X-Forwarded-For": "10.0.0.99"},
            )
            self.assertEqual(r_locked.status_code, 429)

            remote_auth_manager._failed_attempts["stale_ip"] = [1.0]
            ok, _ = remote_auth_manager.verify_pin_with_ratelimit("000000", "203.0.113.5")
            self.assertFalse(ok)
            self.assertNotIn("stale_ip", remote_auth_manager._failed_attempts)
        finally:
            config_manager.config.remote = orig_remote
            remote_auth_manager._failed_attempts = orig_attempts

    def test_local_only_endpoints_reject_remote_and_ws_blocks_cswsh(self):
        from fastapi.testclient import TestClient
        from starlette.websockets import WebSocketDisconnect
        from gab.api.server import app
        from gab.core.config import config_manager

        orig_remote = config_manager.config.remote.model_copy(deep=True)
        try:
            config_manager.config.remote.enabled = True
            config_manager.config.remote.require_pin = False

            remote_client = TestClient(app, base_url="http://192.168.1.88", client=("192.168.1.88", 50000))
            guarded_calls = [
                ("POST", "/api/remote/config", {"enabled": False}),
                ("POST", "/api/remote/generate-pin", None),
                ("POST", "/api/remote/firewall-allow", None),
                ("POST", "/api/remote/restart-server", None),
                ("POST", "/api/settings", {}),
                ("POST", "/api/dialog/pick", {"mode": "folder"}),
                ("POST", "/api/system/exit", None),
                ("POST", "/api/system/tray-notify", {"message": "hi"}),
                ("POST", "/api/history/nonexistent/open-file", None),
                ("POST", "/api/adapters/draft", {"adapter_id": "x", "name": "x"}),
            ]
            for method, path, payload in guarded_calls:
                resp = remote_client.request(method, path, json=payload) if payload is not None else remote_client.request(method, path)
                self.assertEqual(resp.status_code, 403, f"{method} {path} should return 403 for remote client")

            local_client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
            with self.assertRaises(WebSocketDisconnect) as ctx:
                with local_client.websocket_connect("/ws", headers={"Origin": "https://evil.example.com"}):
                    pass
            self.assertEqual(ctx.exception.code, 4403)
        finally:
            config_manager.config.remote = orig_remote


class TestSecurityAndDataIntegrityPhase0(unittest.TestCase):
    def test_adapter_traversal_and_create_injection_blocked(self):
        import tempfile
        from pathlib import Path
        from gab.adapters.registry import AdapterRegistry
        from gab.adapters.schema import AdapterSpec

        with self.assertRaises(Exception):
            AdapterSpec(adapter_id="../../evil", name="Evil")

        with tempfile.TemporaryDirectory() as tmp:
            reg = AdapterRegistry(specs_dir=Path(tmp))
            bad = reg.save_adapter_yaml("../../evil", "adapter_id: ../../evil\nname: Evil\n")
            self.assertFalse(bad["success"])

            saved = reg.save_adapter_yaml(
                "my_custom_tool",
                'adapter_id: my_custom_tool\nname: \'Quote"Tool\'\ndescription: "desc: with \'quotes\'"\n',
            )
            self.assertTrue(saved["success"])
            detail = reg.get_adapter_detail("my_custom_tool")
            self.assertIsNotNone(detail)
            assert detail is not None
            self.assertEqual(detail["name"], 'Quote"Tool')

    def test_adapter_draft_builder_prefills_from_local_dir_without_saving(self):
        import tempfile
        from pathlib import Path
        import yaml
        from gab.adapters.registry import AdapterRegistry

        with tempfile.TemporaryDirectory() as tmp:
            specs_dir = Path(tmp) / "specs"
            tool_dir = Path(tmp) / "demo_cli_tool"
            (tool_dir / "config").mkdir(parents=True)
            (tool_dir / "logs").mkdir(parents=True)
            (tool_dir / "version.txt").write_text("1.2.3\n", encoding="utf-8")
            (tool_dir / "config" / "app.json").write_text("{}", encoding="utf-8")
            (tool_dir / "logs" / "run.log").write_text("ok\n", encoding="utf-8")
            (tool_dir / "run.py").write_text(
                "import sys\n"
                "if '--help' in sys.argv:\n"
                "    print('Options:\\n  -o, --auto    Auto run\\n  --port PORT  Listen port')\n",
                encoding="utf-8",
            )

            reg = AdapterRegistry(specs_dir=specs_dir)
            draft = reg.build_adapter_draft(
                adapter_id="demo_cli_tool",
                name="Demo CLI Tool",
                root_dir=str(tool_dir),
            )
            self.assertTrue(draft["success"])
            self.assertTrue(draft["is_draft"])
            # 草稿阶段严禁写入正式适配器列表或磁盘
            self.assertIsNone(reg.get_adapter_exact("demo_cli_tool"))
            self.assertFalse((specs_dir / "demo_cli_tool.yml").exists())

            parsed = yaml.safe_load(draft["raw_yaml"])
            self.assertEqual(parsed["adapter_id"], "demo_cli_tool")
            self.assertIn("run.py", parsed["detection"]["cli_candidates"])
            self.assertIn("run.py", parsed["detection"]["signature_files"])
            self.assertEqual(parsed["runtime"]["execution_mode"], "cli")
            flag_tokens = [f["flag"] for f in parsed["cli_parameters"]["flags"]]
            self.assertIn("--auto", flag_tokens)
            self.assertIn("--port", flag_tokens)
            self.assertEqual(draft["probe_summary"]["current_version"], "1.2.3")


    def test_snapshot_restore_rejects_cross_tool_idor(self):
        import tempfile
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.core.config import config_manager
        from gab.services.config_snapshot import config_snapshot_service

        orig_tools = list(config_manager.config.tools)
        with tempfile.TemporaryDirectory() as tmp:
            cfg_file = os.path.join(tmp, "cfg.json")
            with open(cfg_file, "w", encoding="utf-8") as f:
                f.write('{"a": 1}')

            t_a = ToolConfig(id="tool_snap_a", name="A", root_dir=tmp)
            t_b = ToolConfig(id="tool_snap_b", name="B", root_dir=tmp)
            config_manager.config.tools = [t_a, t_b]
            try:
                snap = config_snapshot_service.create_snapshot(
                    tool_id="tool_snap_a",
                    root_dir=tmp,
                    rel_paths=["cfg.json"],
                    kind="manual_backup",
                )
                self.assertTrue(snap["success"])
                snap_id = snap["snapshot_id"]

                client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
                resp = client.post(f"/api/tools/tool_snap_b/config-snapshots/{snap_id}/restore")
                self.assertEqual(resp.status_code, 400)
            finally:
                config_manager.config.tools = orig_tools

    def test_corrupt_config_creates_backup_and_schedule_id_validated(self):
        import tempfile
        from pathlib import Path
        from gab.core import config as cfg_mod
        from gab.core.models import ScheduleItem

        with self.assertRaises(Exception):
            ScheduleItem(id='bad" /rl HIGHEST', name="Inject")
        with self.assertRaises(Exception):
            ScheduleItem(id="ok_id", name="BadTime", daily_time="99:99")

        with tempfile.TemporaryDirectory() as tmp:
            tmp_cfg = Path(tmp) / "gab_config.json"
            tmp_cfg.write_text("{corrupt json", encoding="utf-8")
            with patch.object(cfg_mod, "CONFIG_FILE", tmp_cfg):
                mgr = object.__new__(cfg_mod.ConfigManager)
                mgr._lock = __import__("threading").RLock()
                mgr.config = mgr._load_or_create_default()
                backups = list(Path(tmp).glob("gab_config.corrupt.*.json"))
                self.assertEqual(len(backups), 1)
                self.assertEqual(backups[0].read_text(encoding="utf-8"), "{corrupt json")

    def test_icon_endpoint_rejects_unconfigured_host_paths(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app

        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        r1 = client.get("/api/games/icon", params={"path": r"C:\Windows\System32\notepad.exe"})
        self.assertEqual(r1.status_code, 403)
        r2 = client.get("/api/games/icon", params={"package": "com.foo.bar", "emu_dir": r"C:\Windows"})
        self.assertEqual(r2.status_code, 403)


class TestLegacyContractGovernance(unittest.TestCase):
    def test_single_entry_model_migrations_and_config_scrubbing(self):
        from gab.core.config import ConfigManager
        from gab.core.models import (
            GABSystemConfig,
            GameEntry,
            OnStuckPolicy,
            ProcessControlPolicy,
            ScheduleItem,
            TaskQueueConfig,
            WatchdogConfig,
        )

        # 1. 模型入口单次迁移旧值
        wd = WatchdogConfig.model_validate({"on_stuck_policy": "retry_task", "max_retries": 0})
        self.assertEqual(wd.on_stuck_policy, OnStuckPolicy.TERMINATE_AND_NEXT)
        self.assertEqual(wd.max_retries, 1)

        q = TaskQueueConfig.model_validate({"post_action": "close_tools"})
        self.assertEqual(q.post_action, "close_games")
        sc = ScheduleItem.model_validate({"post_action": "sleep_pc"})
        self.assertEqual(sc.post_action, "system_sleep")

        g = GameEntry.model_validate({
            "name": "G",
            "process_policy": "night_idle",
            "policy_custom_config": {"post_action_success": "close_emulator", "post_action_failure": "terminate_all"},
        })
        self.assertEqual(g.process_policy, ProcessControlPolicy.STANDARD)
        self.assertEqual(g.policy_custom_config["post_on_success"], "close_all")
        self.assertEqual(g.policy_custom_config["post_on_failure"], "kill_all")

        # 2. ConfigManager 加载迁移后自动清洗 ToolConfig 遗留字段，且业务层不再被遗留字段覆盖
        mgr = ConfigManager.__new__(ConfigManager)
        cfg = GABSystemConfig(
            games=[GameEntry(id="g1", name="Game1", platform="emulator", emulator_dir="", process_policy=ProcessControlPolicy.KEEP_ALIVE)],
            tools=[
                ToolConfig(
                    id="t1",
                    game_id="g1",
                    name="T1",
                    emulator_dir=r"D:\LegacyLD",
                    emulator_index=2,
                    auto_start_emulator=True,
                    close_emulator_after=True,
                    process_policy="standard",
                    watchdog=WatchdogConfig(kill_game_on_stuck=True, game_process_names=["LegacyGame.exe"]),
                )
            ],
        )
        dirty = mgr._ensure_games_migration(cfg)
        self.assertTrue(dirty)
        self.assertEqual(cfg.games[0].emulator_dir, r"D:\LegacyLD")
        self.assertEqual(cfg.games[0].emulator_index, 2)
        self.assertEqual(cfg.games[0].game_process_names, ["LegacyGame.exe"])
        self.assertEqual(cfg.tools[0].emulator_dir, "")
        self.assertEqual(cfg.tools[0].emulator_index, 0)
        self.assertFalse(cfg.tools[0].auto_start_emulator)
        self.assertFalse(cfg.tools[0].close_emulator_after)
        self.assertFalse(cfg.tools[0].watchdog.kill_game_on_stuck)
        self.assertEqual(cfg.tools[0].watchdog.game_process_names, [])

        # 3. 已绑定 GameEntry 时，resolve_game_policy 完全忽略工具级脏遗留字段
        dirty_tool = ToolConfig(
            id="t2",
            game_id="g1",
            name="T2",
            emulator_dir=r"D:\ShouldBeIgnored",
            emulator_index=9,
            auto_start_emulator=True,
            close_emulator_after=True,
        )
        bound_game = GameEntry(
            id="g2",
            name="Game2",
            platform="pc",
            emulator_dir="",
            process_policy=ProcessControlPolicy.KEEP_ALIVE,
        )
        policy = game_env_manager.resolve_game_policy(bound_game, dirty_tool)
        self.assertEqual(policy["emu_dir"], "")
        self.assertEqual(policy["emu_index"], 0)
        self.assertFalse(policy["pre_start"])
        self.assertEqual(policy["post_on_success"], "keep_alive")

        # 4. 未绑定 GameEntry 时同样不得回退读取已废弃的 ToolConfig 旧字段
        orphan_policy = game_env_manager.resolve_game_policy(None, dirty_tool)
        self.assertEqual(orphan_policy["platform"], "pc")
        self.assertEqual(orphan_policy["emu_dir"], "")
        self.assertEqual(orphan_policy["emu_index"], 0)
        self.assertFalse(orphan_policy["pre_start"])
        self.assertEqual(orphan_policy["post_on_success"], "keep_alive")
        self.assertEqual(orphan_policy["game_procs"], [])

    def test_p3_shared_io_cli_probe_and_adapter_ssot(self):
        import subprocess
        import zipfile
        from pathlib import Path
        from gab.core.io_utils import read_app_package_version, safe_extract_zip, write_text_atomic
        from gab.core.win_utils import run_safe_cli_probe
        from gab.adapters.registry import adapter_registry
        from gab.adapters.schema import is_valid_adapter_id

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pkg = root / "package.json"
            write_text_atomic(pkg, '{"version": "9.8.7"}')
            self.assertEqual(read_app_package_version(root), "9.8.7")
            self.assertEqual(read_app_package_version(root / "missing", fallback="1.2.3"), "1.2.3")

            # safe_extract_zip normal + traversal defense
            good_zip = root / "good.zip"
            with zipfile.ZipFile(good_zip, "w") as zf:
                zf.writestr("sub/hello.txt", "world")
            out_dir = root / "out"
            safe_extract_zip(good_zip, out_dir, verify_crc=True)
            self.assertEqual((out_dir / "sub" / "hello.txt").read_text(encoding="utf-8"), "world")

            bad_zip = root / "bad.zip"
            with zipfile.ZipFile(bad_zip, "w") as zf:
                zf.writestr("../escape.txt", "oops")
            with self.assertRaises(RuntimeError):
                safe_extract_zip(bad_zip, root / "out_bad")

            # run_safe_cli_probe blocks GUI executable and decodes CUI output
            fake_exe = root / "cli.exe"
            fake_exe.write_bytes(b"MZ")
            called = []

            def _fake_run(cmd, **kwargs):
                called.append(cmd)
                return subprocess.CompletedProcess(cmd, 0, stdout=b"ok-stdout", stderr=b"err-stderr")

            rc_gui, txt_gui = run_safe_cli_probe(
                [str(fake_exe), "--help"],
                is_gui_fn=lambda _: True,
                run_fn=_fake_run,
            )
            self.assertIsNone(rc_gui)
            self.assertEqual(txt_gui, "")
            self.assertEqual(called, [])

            rc_cui, txt_cui = run_safe_cli_probe(
                [str(fake_exe), "--help"],
                combine_stderr=True,
                is_gui_fn=lambda _: False,
                run_fn=_fake_run,
            )
            self.assertEqual(rc_cui, 0)
            self.assertEqual(txt_cui, "ok-stdouterr-stderr")

        self.assertTrue(is_valid_adapter_id("zzz_auto-1"))
        self.assertFalse(is_valid_adapter_id("../bad"))
        zzz = adapter_registry.get_adapter("zzzauto")
        self.assertIsNotNone(zzz)
        seqs = {s.key: s.label_map for s in zzz.spec.config_schema.task_sequences}
        self.assertIn("one_dragon_group", seqs)
        self.assertIn("one_dragon_app_legacy", seqs)
        self.assertEqual(seqs["one_dragon_group"], seqs["one_dragon_app_legacy"])
        self.assertGreaterEqual(len(seqs["one_dragon_group"]), 20)


if __name__ == "__main__":
    unittest.main()

