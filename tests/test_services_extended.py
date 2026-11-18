# -*- coding: utf-8 -*-
"""
GAB 扩展后端单元测试：
覆盖配置字段级并发更新、安全子进程构造、ADB 缓存、更新器保护合并与适配器规格校验
"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from gab.adapters.registry import adapter_registry
from gab.core.config import ConfigManager
from gab.core.models import GABSystemConfig, GameEntry, ToolConfig
from gab.core.win_utils import split_safe_command, taskkill_by_image, taskkill_by_pid
from gab.services.process_monitor import ProcessMonitorService
from gab.services.updater import UpdaterService


class TestConfigAndWinUtilsSecurity(unittest.TestCase):
    def test_patch_tool_fields_preserves_concurrent_user_edits(self):
        mgr = ConfigManager.__new__(ConfigManager)
        import threading

        mgr._lock = threading.RLock()
        mgr.config = GABSystemConfig(
            tools=[ToolConfig(id="t1", name="ToolA", cli_args="--old", web_ui_url="")]
        )

        with patch.object(ConfigManager, "save", return_value=None):
            # 模拟后台线程持有旧快照，但用户先修改了 cli_args
            user_updated = mgr.get_tool("t1").model_copy(update={"cli_args": "--new-user-arg"})
            mgr.upsert_tool(user_updated)

            # 后台线程仅局部更新 web_ui_url，绝不应覆盖用户新保存的 cli_args
            patched = mgr.patch_tool_fields("t1", web_ui_url="http://127.0.0.1:12701", last_status="running")
            self.assertIsNotNone(patched)
            self.assertEqual(patched.cli_args, "--new-user-arg")
            self.assertEqual(patched.web_ui_url, "http://127.0.0.1:12701")
            self.assertEqual(patched.last_status, "running")

    def test_ensure_games_migration_binds_tools_to_games(self):
        mgr = ConfigManager.__new__(ConfigManager)
        cfg = GABSystemConfig(
            games=[],
            tools=[ToolConfig(id="t1", name="MaaFgo", game_name="FGO", emulator_dir=r"C:\LD")],
        )
        dirty = mgr._ensure_games_migration(cfg)
        self.assertTrue(dirty)
        self.assertEqual(len(cfg.games), 1)
        self.assertEqual(cfg.games[0].platform, "emulator")
        self.assertEqual(cfg.tools[0].game_id, cfg.games[0].id)

    def test_split_safe_command_and_taskkill_validation(self):
        self.assertEqual(split_safe_command(""), [])
        self.assertEqual(
            split_safe_command('"C:\\Program Files\\Tool\\app.exe" --flag "val 1"'),
            ["C:\\Program Files\\Tool\\app.exe", "--flag", "val 1"],
        )
        bat_cmd = split_safe_command('"C:\\tools\\run.bat" --arg')
        self.assertEqual(bat_cmd[:3], ["cmd.exe", "/d", "/c"])

        # 非法进程名（命令注入字符）必须被 taskkill_by_image 直接拒绝
        with patch("gab.core.win_utils.subprocess.run") as mock_run:
            self.assertFalse(taskkill_by_image("game.exe & calc.exe"))
            self.assertFalse(taskkill_by_pid(-1))
            mock_run.assert_not_called()

            taskkill_by_image("game.exe")
            mock_run.assert_called_once()
            args, kwargs = mock_run.call_args
            self.assertEqual(args[0], ["taskkill", "/F", "/IM", "game.exe"])
            self.assertFalse(kwargs.get("shell"))


class TestProcessMonitorAdbCache(unittest.TestCase):
    def setUp(self):
        ProcessMonitorService.invalidate_adb_cache()

    def tearDown(self):
        ProcessMonitorService.invalidate_adb_cache()

    def test_adb_probe_uses_ttl_cache_and_invalidates_on_kill(self):
        game = GameEntry(
            id="g_fgo",
            name="FGO",
            platform="emulator",
            emulator_dir=r"C:\LDPlayer",
            emulator_index=0,
            android_package="com.bilibili.fatego",
            adb_address="127.0.0.1:5555",
        )
        results_1 = {"summary": {"total_running": 0, "total_memory_mb": 0.0}, "emulators": [{"name": "dnplayer.exe"}], "games": []}
        results_2 = {"summary": {"total_running": 0, "total_memory_mb": 0.0}, "emulators": [{"name": "dnplayer.exe"}], "games": []}
        results_3 = {"summary": {"total_running": 0, "total_memory_mb": 0.0}, "emulators": [{"name": "dnplayer.exe"}], "games": []}

        with (
            patch("gab.services.emulator_driver.emulator_driver_manager.is_instance_running", return_value=True),
            patch("gab.services.emulator_driver.AdbHelper.get_package_pid", return_value=4321) as mock_pid,
            patch("gab.services.emulator_driver.AdbHelper.force_stop_package", return_value=True),
        ):
            ProcessMonitorService._append_adb_game_processes(results_1, [game])
            ProcessMonitorService._append_adb_game_processes(results_2, [game])
            # 第二次轮询应命中 TTL 缓存，不会重复拉起 adb
            self.assertEqual(mock_pid.call_count, 1)
            self.assertEqual(len(results_2["games"]), 1)
            self.assertEqual(results_2["games"][0]["pid"], 4321)

            # kill_process 后应主动清理缓存，下一次轮询重新探测
            res = ProcessMonitorService.kill_process(
                adb_address="127.0.0.1:5555",
                android_package="com.bilibili.fatego",
                emu_dir=r"C:\LDPlayer",
            )
            self.assertTrue(res["success"])
            ProcessMonitorService._append_adb_game_processes(results_3, [game])
            self.assertEqual(mock_pid.call_count, 2)


class TestUpdaterAndAdapterSpecs(unittest.TestCase):
    def test_version_comparison_and_windows_asset_scoring(self):
        self.assertTrue(UpdaterService._is_newer_version("v1.0.0", "v1.0.1"))
        self.assertTrue(UpdaterService._is_newer_version("1.2.0-beta.1", "1.2.0"))
        self.assertFalse(UpdaterService._is_newer_version("1.2.0", "1.2.0-beta.1"))
        self.assertFalse(UpdaterService._is_newer_version("未知", "1.0.0"))

        assets = [
            {"name": "MaaFgo-linux-x64.tar.gz"},
            {"name": "MaaFgo-win-x64-debug.zip"},
            {"name": "MaaFgo-win-x64.zip"},
        ]
        picked = UpdaterService.select_best_windows_asset(assets, "MaaFgo")
        self.assertIsNotNone(picked)
        self.assertEqual(picked["name"], "MaaFgo-win-x64.zip")

    def test_safe_extract_and_merge_preserves_protected_user_configs(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src"
            dst = Path(tmp) / "dst"
            (src / "config").mkdir(parents=True)
            (dst / "config").mkdir(parents=True)

            (src / "app.exe").write_text("new_binary", encoding="utf-8")
            (dst / "app.exe").write_text("old_binary", encoding="utf-8")
            (src / "config" / "user.json").write_text('{"new": true}', encoding="utf-8")
            (dst / "config" / "user.json").write_text('{"keep": true}', encoding="utf-8")
            (src / "config" / "new_default.json").write_text('{"added": true}', encoding="utf-8")

            UpdaterService.safe_extract_and_merge(str(src), str(dst), "TestTool")

            self.assertEqual((dst / "app.exe").read_text(encoding="utf-8"), "new_binary")
            self.assertEqual((dst / "config" / "user.json").read_text(encoding="utf-8"), '{"keep": true}')
            self.assertEqual((dst / "config" / "new_default.json").read_text(encoding="utf-8"), '{"added": true}')

    def test_all_builtin_yaml_adapters_load_and_validate(self):
        adapter_registry.reload()
        adapters = adapter_registry.list_adapters()
        ids = {item["adapter_id"] for item in adapters}
        self.assertIn("generic", ids)
        self.assertIn("maafgo", ids)
        self.assertIn("maafgo_battle_editor", ids)
        self.assertIn("zzzauto", ids)

        summary_map = {item["adapter_id"]: item for item in adapters}
        self.assertEqual(summary_map["maafgo"]["takeover_mode"], "webui")
        self.assertEqual(summary_map["maafgo_battle_editor"]["takeover_mode"], "webui")
        self.assertEqual(summary_map["zzzauto"]["takeover_mode"], "native_window")
        self.assertEqual(summary_map["generic"]["takeover_mode"], "auto")


class TestTakeoverContractAndWindowControl(unittest.TestCase):
    def test_adapter_takeover_mode_and_multi_instance_signature(self):
        from gab.adapters.base import AdapterSpec, YamlDeclarativeAdapter

        spec_none = AdapterSpec(
            adapter_id="headless_test",
            name="Headless",
            runtime={"takeover_mode": "none"},
        )
        ad_none = YamlDeclarativeAdapter(spec=spec_none, raw_yaml="", file_path="")
        self.assertEqual(ad_none.get_takeover_mode(), "none")

        spec_multi = AdapterSpec(
            adapter_id="multi_web_test",
            name="MultiWeb",
            runtime={"takeover_mode": "webui", "process_hints": ["my_server.py"]},
            web_service={
                "enabled": True,
                "default_port": 18000,
                "launch_mode": "cli",
                "single_instance": False,
                "detect_ports": [18000, 18001],
            },
        )
        ad_multi = YamlDeclarativeAdapter(spec=spec_multi, raw_yaml="", file_path="")
        self.assertFalse(ad_multi.is_web_single_instance())
        tool_a = ToolConfig(
            id="tool_a",
            name="ServerA",
            adapter_id="multi_web_test",
            root_dir=r"C:\Tools\Demo",
            cli_exec_path="my_server.py",
            cli_args="--port 18001",
            web_ui_url="http://127.0.0.1:18001",
        )
        tool_b = ToolConfig(
            id="tool_b",
            name="ServerB",
            adapter_id="multi_web_test",
            root_dir=r"C:\Tools\Demo",
            cli_exec_path="my_server.py",
            cli_args="--port 18002",
            web_ui_url="http://127.0.0.1:18002",
        )
        sig_a = ad_multi.extract_process_signature(tool_a)
        sig_b = ad_multi.extract_process_signature(tool_b)
        self.assertEqual(sig_a["configured_web_port"], 18001)
        self.assertEqual(sig_b["configured_web_port"], 18002)

        # 同目录同适配器多开时，按监听端口精确区分归属 tool_b 的 PID
        sc_a, _, _ = ProcessMonitorService._score_signature_for_process(
            sig_a,
            "python.exe",
            "c:/python/python.exe",
            "c:/python/python.exe c:/tools/demo/my_server.py --port 18002",
            ["python.exe", "c:/tools/demo/my_server.py", "--port", "18002"],
            [18002],
        )
        sc_b, _, _ = ProcessMonitorService._score_signature_for_process(
            sig_b,
            "python.exe",
            "c:/python/python.exe",
            "c:/python/python.exe c:/tools/demo/my_server.py --port 18002",
            ["python.exe", "c:/tools/demo/my_server.py", "--port", "18002"],
            [18002],
        )
        self.assertGreater(sc_b, sc_a)

    def test_web_takeover_skips_reclaim_on_multi_instance_and_binds_dynamic_pid_port(self):
        from gab.adapters.base import AdapterSpec, YamlDeclarativeAdapter
        from gab.services.web_takeover import WebTakeoverService

        spec_multi = AdapterSpec(
            adapter_id="multi_dyn_web",
            name="MultiDynWeb",
            runtime={"takeover_mode": "webui"},
            web_service={
                "enabled": True,
                "default_port": 18000,
                "launch_mode": "cli",
                "single_instance": False,
                "reclaim_ports": [18000],
                "detect_ports": [18000],
                "auto_sync_url": True,
                "default_web_url_template": "http://127.0.0.1:{port}",
            },
        )
        ad_multi = YamlDeclarativeAdapter(spec=spec_multi, raw_yaml="", file_path="")
        tool = ToolConfig(
            id="t_dyn",
            name="DynWeb",
            adapter_id="multi_dyn_web",
            web_ui_url="http://127.0.0.1:18000",
        )

        class _DummyRunner:
            def __init__(self):
                self.logs = []
                self.events = []
                self.killed_pids = []
                self.active_contexts = {}

            def emit_system_log(self, msg, tool_id=""):
                self.logs.append((tool_id, msg))

            def broadcast_event(self, ev, data):
                self.events.append((ev, data))

            def terminate_process_tree(self, pid):
                self.killed_pids.append(pid)

            def is_tool_running(self, tool_id):
                return False

            def get_running_tools_summary(self):
                return {}

        svc = WebTakeoverService()
        runner = _DummyRunner()

        with (
            patch("gab.adapters.registry.adapter_registry.get_adapter", return_value=ad_multi),
            patch("gab.services.web_takeover.psutil.net_connections") as mock_conns,
        ):
            svc.reclaim_tool_web_ports(tool, runner)
            mock_conns.assert_not_called()
            self.assertEqual(runner.killed_pids, [])

        # 工具实际监听在 detect_ports 之外的浮动端口 19432，优先通过 PID 反查并同步 URL
        def _fake_probe(url, port, timeout=1.2):
            if port == 19432:
                return {"ready": True, "pid": 8899, "embeddable": True, "block_reason": ""}
            return {"ready": False, "pid": None, "embeddable": True, "block_reason": ""}

        with (
            patch("gab.adapters.registry.adapter_registry.get_adapter", return_value=ad_multi),
            patch.object(svc, "_resolve_active_tool_endpoint", return_value=(8899, [19432])),
            patch.object(svc, "probe_http_web_endpoint", side_effect=_fake_probe),
            patch("gab.services.web_takeover.config_manager.patch_tool_fields") as mock_patch,
        ):
            res = svc.takeover_web_service(tool, runner, auto_start=False)
            self.assertTrue(res["success"])
            self.assertTrue(res["ready"])
            self.assertEqual(res["port"], 19432)
            self.assertEqual(res["pid"], 8899)
            self.assertEqual(res["url"], "http://127.0.0.1:19432")
            mock_patch.assert_called_once_with("t_dyn", web_ui_url="http://127.0.0.1:19432")

            stop_res = svc.stop_web_service(tool, runner)
            self.assertTrue(stop_res["success"])
            self.assertEqual(runner.killed_pids, [8899])

    def test_window_manager_process_takeover_and_api_endpoint(self):
        from fastapi.testclient import TestClient
        import gab.api.server as server_mod
        from gab.services.window_manager import WindowManager

        wm = WindowManager()
        fake_windows = [
            {
                "hwnd": 100200,
                "pid": 4567,
                "title": "OneDragon Launcher",
                "is_minimized": True,
                "is_maximized": False,
                "is_foreground": False,
                "score": 180,
            }
        ]

        with (
            patch("gab.services.window_manager.HAS_WIN32", True),
            patch("gab.services.window_manager.os.name", "nt"),
            patch.object(wm, "find_windows_for_pids", return_value=fake_windows),
            patch.object(wm, "_bring_hwnd_to_front") as mock_front,
            patch("gab.services.window_manager.win32gui") as mock_win32,
            patch("gab.services.window_manager.ctypes.windll.user32") as mock_user32,
        ):
            mock_user32.IsIconic.return_value = 0
            mock_user32.IsZoomed.return_value = 0
            mock_win32.GetForegroundWindow.return_value = 100200

            focus_res = wm.takeover_process_window([4567], action="focus", title_hints=["OneDragon"])
            self.assertTrue(focus_res["success"])
            self.assertTrue(focus_res["found"])
            self.assertEqual(focus_res["hwnd"], 100200)
            mock_front.assert_called_once_with(100200)

            min_res = wm.takeover_process_window([4567], action="minimize")
            self.assertTrue(min_res["success"])
            mock_win32.ShowWindow.assert_called_once()

        sample_tool = ToolConfig(id="t_win", name="ZZZAuto", adapter_id="zzzauto")
        with (
            patch("gab.api.routers.tools.config_manager.get_tool", return_value=sample_tool),
            patch(
                "gab.api.routers.tools.runner_service.takeover_tool_window",
                return_value={"success": True, "ready": True, "found": True, "hwnd": 100200, "pid": 4567, "message": "ok"},
            ) as mock_takeover,
        ):
            client = TestClient(server_mod.app)
            resp = client.post("/api/tools/t_win/window-takeover?action=focus&auto_start=false")
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertTrue(body["success"])
            self.assertEqual(body["hwnd"], 100200)
            mock_takeover.assert_called_once_with(sample_tool, action="focus", auto_start=False)
