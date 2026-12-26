# -*- coding: utf-8 -*-
"""
GAB 游戏环境策略、安卓模拟器驱动与 ADB 控制测试
"""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from gab.core.models import (
    GameEntry,
    ProcessControlPolicy,
    ToolConfig,
)
from gab.services.game_env import game_env_manager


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
            policy_custom_config={
                "pre_start_emulator": False,
                "post_on_success": "close_game",
                "pre_wait_sec": 0,
                "post_delay_sec": 0,
            },
        )
        p_custom = game_env_manager.resolve_game_policy(game_custom, tool)
        self.assertFalse(p_custom["pre_start"])
        self.assertEqual(p_custom["post_on_success"], "close_game_only")
        self.assertEqual(p_custom["pre_wait_sec"], 0)
        self.assertEqual(p_custom["post_delay_sec"], 0)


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

    def test_emulator_driver_memu_and_quit_returncode(self):
        from gab.services.emulator_driver import EmulatorDriverManager, LDPlayerDriver, MEmuDriver, MuMu12Driver

        with tempfile.TemporaryDirectory() as tmp1, tempfile.TemporaryDirectory() as tmp2:
            (Path(tmp1) / "MEmuConsole.exe").write_text("", encoding="utf-8")
            mgr = EmulatorDriverManager()
            self.assertIsNone(mgr.get_driver(tmp1))

            (Path(tmp2) / "memuc.exe").write_text("", encoding="utf-8")
            drv = mgr.get_driver(tmp2)
            self.assertIsInstance(drv, MEmuDriver)

        fail_res = type("ProcRes", (), {"returncode": 1, "stdout": b"", "stderr": b"err"})()
        ok_res = type("ProcRes", (), {"returncode": 0, "stdout": b"", "stderr": b""})()
        with patch("gab.services.emulator_driver.subprocess.run", side_effect=[fail_res, ok_res]):
            self.assertFalse(LDPlayerDriver("C:/LDPlayer", "C:/LDPlayer/dnconsole.exe").quit(0))
            self.assertTrue(MuMu12Driver("C:/MuMu", "C:/MuMu/MuMuManager.exe").quit(0))

    def test_adb_address_pair_and_emulator_serial_connect(self):
        from gab.services.adb_helper import AdbHelper

        self.assertEqual(AdbHelper.resolve_address_pair("127.0.0.1:5555"), ("127.0.0.1:5555", "emulator-5554"))
        self.assertEqual(AdbHelper.resolve_address_pair("emulator-5554"), ("127.0.0.1:5555", "emulator-5554"))
        self.assertEqual(AdbHelper.resolve_address_pair("emulator-5556"), ("127.0.0.1:5557", "emulator-5556"))
        self.assertEqual(AdbHelper.resolve_address_pair("127.0.0.1:16384"), ("127.0.0.1:16384", ""))

        calls: list[list[str]] = []
        connected = {"done": False}

        def fake_run_adb(adb_exe: str, args: list[str], timeout: float = 4.0) -> tuple[bool, str]:
            calls.append(args)
            if args == ["connect", "127.0.0.1:5555"]:
                connected["done"] = True
                return True, "connected to 127.0.0.1:5555"
            if args == ["-s", "127.0.0.1:5555", "get-state"] and connected["done"]:
                return True, "device"
            return False, "error: device not found"

        with patch.object(AdbHelper, "resolve_adb_executable", return_value="adb.exe"), \
             patch.object(AdbHelper, "run_adb", side_effect=fake_run_adb):
            ok, resolved, err = AdbHelper.connect_with_diagnostics("emulator-5554")
            self.assertTrue(ok)
            self.assertEqual(resolved, "127.0.0.1:5555")
            self.assertEqual(err, "")
            self.assertIn(["connect", "127.0.0.1:5555"], calls)
            self.assertNotIn(["connect", "emulator-5554"], calls)

        def fake_only_emu_online(adb_exe: str, args: list[str], timeout: float = 4.0) -> tuple[bool, str]:
            if args == ["-s", "emulator-5554", "get-state"]:
                return True, "device"
            return False, "error: device '127.0.0.1:5555' not found"

        with patch.object(AdbHelper, "resolve_adb_executable", return_value="adb.exe"), \
             patch.object(AdbHelper, "run_adb", side_effect=fake_only_emu_online):
            ok2, resolved2, err2 = AdbHelper.connect_with_diagnostics("127.0.0.1:5555")
            self.assertTrue(ok2)
            self.assertEqual(resolved2, "emulator-5554")
            self.assertEqual(err2, "")

    def test_adb_host_zombie_recovery_and_api_error_passthrough(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.services.emulator_driver import AdbHelper, emulator_driver_manager

        calls_recover: list[list[str]] = []
        state_box = {"reset": False}

        def fake_host_then_recover(adb_exe: str, args: list[str], timeout: float = 4.0) -> tuple[bool, str]:
            calls_recover.append(args)
            if args == ["kill-server"]:
                state_box["reset"] = True
                return True, ""
            if args == ["connect", "127.0.0.1:5555"]:
                return True, "connected to 127.0.0.1:5555"
            if args == ["-s", "emulator-5554", "get-state"] and not state_box["reset"]:
                return True, "host"
            if args == ["-s", "127.0.0.1:5555", "get-state"] and state_box["reset"]:
                return True, "device"
            return False, "error: device '127.0.0.1:5555' not found"

        with patch.object(AdbHelper, "resolve_adb_executable", return_value="adb.exe"), \
             patch.object(AdbHelper, "run_adb", side_effect=fake_host_then_recover):
            ok, resolved, err = AdbHelper.connect_with_diagnostics("127.0.0.1:5555")
            self.assertTrue(ok)
            self.assertEqual(resolved, "127.0.0.1:5555")
            self.assertEqual(err, "")
            self.assertIn(["kill-server"], calls_recover)

        def fake_host_then_refused(adb_exe: str, args: list[str], timeout: float = 4.0) -> tuple[bool, str]:
            if args == ["kill-server"]:
                return True, ""
            if args == ["connect", "127.0.0.1:5555"]:
                return True, "cannot connect to 127.0.0.1:5555: 由于目标计算机积极拒绝，无法连接。 (10061)"
            if args == ["-s", "emulator-5554", "get-state"]:
                return True, "host"
            return False, "error: device '127.0.0.1:5555' not found"

        client = TestClient(app)
        with patch.object(emulator_driver_manager, "is_instance_running", return_value=True), \
             patch.object(emulator_driver_manager, "resolve_adb_address", return_value="127.0.0.1:5555"), \
             patch.object(AdbHelper, "resolve_adb_executable", return_value="adb.exe"), \
             patch.object(AdbHelper, "run_adb", side_effect=fake_host_then_refused):
            resp = client.get("/api/emulators/packages", params={"emu_dir": r"C:\LDPlayer", "index": 0})
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertFalse(body["success"])
            self.assertIn("host", body["error"])
            self.assertIn("10061", body["error"])
            self.assertIn("动态端口", body["error"])
