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
