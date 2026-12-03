# -*- coding: utf-8 -*-
"""
GAB 扩展后端单元测试：
覆盖配置字段级并发更新、安全子进程构造、ADB 缓存、更新器保护合并与适配器规格校验
"""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from gab.adapters.registry import adapter_registry
from gab.core.config import ConfigManager
from gab.core.models import GABSystemConfig, GameEntry, ToolConfig, UpdateConfig, UpdateMethod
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
            orig_tool = mgr.get_tool("t1")
            assert orig_tool is not None
            user_updated = orig_tool.model_copy(update={"cli_args": "--new-user-arg"})
            mgr.upsert_tool(user_updated)

            # 后台线程仅局部更新 web_ui_url，绝不应覆盖用户新保存的 cli_args
            patched = mgr.patch_tool_fields("t1", web_ui_url="http://127.0.0.1:12701", last_status="running")
            self.assertIsNotNone(patched)
            assert patched is not None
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
        from gab.services.github_release_client import is_newer_version, select_best_windows_asset

        self.assertTrue(is_newer_version("v1.0.0", "v1.0.1"))
        self.assertTrue(is_newer_version("1.2.0-beta.1", "1.2.0"))
        self.assertFalse(is_newer_version("1.2.0", "1.2.0-beta.1"))
        self.assertFalse(is_newer_version("未知", "1.0.0"))
        # 本地处于某 Tag 之后（git describe）与同版 Release 对比应判定无需更新，更高 Release 才更新
        self.assertFalse(is_newer_version("v2.6.1-9-gc2e3865b", "v2.6.1"))
        self.assertTrue(is_newer_version("v2.6.1-9-gc2e3865b", "v2.6.2"))
        # 本地仅有无 Tag 的 git@<sha> 时，面对正式 Release 应判定需要更新；同 SHA 不同截断长度不误报
        self.assertTrue(is_newer_version("git@c2e3865b", "v2.6.1"))
        self.assertFalse(is_newer_version("git@c2e3865b", "git@c2e3865"))
        self.assertTrue(is_newer_version("git@c2e3865b", "git@deadbee"))

        assets = [
            {"name": "MaaFgo-linux-x64.tar.gz"},
            {"name": "MaaFgo-win-x64-debug.zip"},
            {"name": "MaaFgo-win-x64.zip"},
        ]
        picked = select_best_windows_asset(assets, "MaaFgo")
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

    def test_probe_version_prefers_git_tag_and_parses_toml_py_files(self):
        import subprocess
        from gab.adapters.base import AdapterSpec, YamlDeclarativeAdapter

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "pyproject.toml").write_text('[project]\nname = "demo"\nversion = "2.0.0"\n', encoding="utf-8")
            (root / "ver.py").write_text('# -*- coding: utf-8 -*-\n__version__ = "v1.4.2"\n', encoding="utf-8")

            ad_toml = YamlDeclarativeAdapter(
                spec=AdapterSpec(
                    adapter_id="test_toml",
                    name="TestToml",
                    versioning={"version_files": ["pyproject.toml"], "version_field": "version"},
                ),
                raw_yaml="",
                file_path="",
            )
            self.assertEqual(ad_toml.probe_version(root_dir=str(root)), "2.0.0")

            ad_py = YamlDeclarativeAdapter(
                spec=AdapterSpec(
                    adapter_id="test_py",
                    name="TestPy",
                    versioning={"version_files": ["ver.py"], "version_field": "version"},
                ),
                raw_yaml="",
                file_path="",
            )
            self.assertEqual(ad_py.probe_version(root_dir=str(root)), "v1.4.2")

            # 初始化 Git 仓库并打 Tag，应优先识别 Git Tag（含领先提交 describe）而非 git@<sha> 或 pyproject 静态字段
            env_git = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"}
            subprocess.run(["git", "init"], cwd=tmp, check=True, capture_output=True)
            subprocess.run(["git", "add", "."], cwd=tmp, check=True, capture_output=True)
            subprocess.run(["git", "commit", "-m", "init"], cwd=tmp, env=env_git, check=True, capture_output=True)
            subprocess.run(["git", "tag", "v2.6.1"], cwd=tmp, check=True, capture_output=True)
            (root / "a.txt").write_text("1", encoding="utf-8")
            subprocess.run(["git", "add", "a.txt"], cwd=tmp, check=True, capture_output=True)
            subprocess.run(["git", "commit", "-m", "next"], cwd=tmp, env=env_git, check=True, capture_output=True)

            probed = ad_toml.probe_version(root_dir=str(root))
            self.assertTrue(probed.startswith("v2.6.1-1-g"), f"unexpected probed version: {probed}")

    def test_check_tool_update_prefers_release_and_handles_stale_release(self):
        svc = UpdaterService()
        tool_git_only = ToolConfig(
            id="t_git",
            name="ZZZAuto",
            adapter_id="generic",
            update=UpdateConfig(
                method=UpdateMethod.GITHUB_RELEASE,
                github_repo="OneDragon-Anything/ZenlessZoneZero-OneDragon",
                current_version="git@c2e3865b",
            ),
        )
        fake_release = {
            "found": True,
            "no_releases": False,
            "source": "web",
            "tag_name": "v2.6.1",
            "release_url": "https://github.com/OneDragon-Anything/ZenlessZoneZero-OneDragon/releases/tag/v2.6.1",
            "release_notes": "",
            "published_at": "",
            "assets": [{"name": "ZZZ-win-x64.zip", "browser_download_url": "https://example.com/zzz.zip", "size": 1024}],
            "error": "",
        }
        with (
            patch("gab.services.updater.config_manager.patch_tool_fields"),
            patch("gab.services.updater.fetch_latest_github_release", return_value=fake_release) as mock_rel,
            patch("gab.services.updater.fetch_latest_github_commit") as mock_cm,
        ):
            res = svc.check_tool_update(tool_git_only)
            mock_rel.assert_called_once()
            mock_cm.assert_not_called()
            self.assertTrue(res["has_update"])
            self.assertEqual(res["latest_version"], "v2.6.1")
            self.assertEqual(res["recommended_asset"]["name"], "ZZZ-win-x64.zip")

        # 本地为 v2.6.1-9-gc2e3865b，Release 为 v2.6.1 且未严重滞后 -> 以 Release 为准，无需更新
        tool_tagged = ToolConfig(
            id="t_tag",
            name="ZZZAuto",
            adapter_id="generic",
            update=UpdateConfig(
                method=UpdateMethod.GITHUB_RELEASE,
                github_repo="OneDragon-Anything/ZenlessZoneZero-OneDragon",
                current_version="v2.6.1-9-gc2e3865b",
            ),
        )
        with (
            patch("gab.services.updater.config_manager.patch_tool_fields"),
            patch("gab.services.updater.fetch_latest_github_release", return_value=fake_release),
            patch("gab.services.updater.fetch_release_staleness", return_value={"commits_since": 9, "age_days": 5.0}),
            patch("gab.services.updater.fetch_latest_github_commit") as mock_cm2,
        ):
            res2 = svc.check_tool_update(tool_tagged)
            mock_cm2.assert_not_called()
            self.assertFalse(res2["has_update"])
            self.assertEqual(res2["latest_version"], "v2.6.1")

        # Release 滞后 >=20 commit 且 >=14 天，且远端 Commit 不同于本地 -> 提示 Commit 更新
        with (
            patch("gab.services.updater.config_manager.patch_tool_fields"),
            patch("gab.services.updater.fetch_latest_github_release", return_value=fake_release),
            patch("gab.services.updater.fetch_release_staleness", return_value={"commits_since": 25, "age_days": 20.0}),
            patch("gab.services.updater.fetch_latest_github_commit", return_value={"found": True, "sha": "abcdef1", "message": "new", "error": ""}),
        ):
            res3 = svc.check_tool_update(tool_tagged)
            self.assertTrue(res3["has_update"])
            self.assertTrue(res3["latest_version"].startswith("git@abcdef1"))

        # 若滞后但远端 Commit 与本地相同 -> 无需更新
        with (
            patch("gab.services.updater.config_manager.patch_tool_fields"),
            patch("gab.services.updater.fetch_latest_github_release", return_value=fake_release),
            patch("gab.services.updater.fetch_release_staleness", return_value={"commits_since": 25, "age_days": 20.0}),
            patch("gab.services.updater.fetch_latest_github_commit", return_value={"found": True, "sha": "c2e3865", "message": "same", "error": ""}),
        ):
            res4 = svc.check_tool_update(tool_tagged)
            self.assertFalse(res4["has_update"])
            self.assertEqual(res4["latest_version"], "v2.6.1")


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

        # 单实例启用端口回收时，只强杀归属于本工具的 PID，绝不误杀同端口无关进程
        spec_single = AdapterSpec(
            adapter_id="single_reclaim_ad",
            name="SingleReclaim",
            web_service={"enabled": True, "single_instance": True, "reclaim_ports": [19432]},
        )
        ad_single = YamlDeclarativeAdapter(spec=spec_single, raw_yaml="", file_path="")
        tool_reclaim = ToolConfig(
            id="t_single",
            name="SingleTool",
            adapter_id="single_reclaim_ad",
            root_dir=r"C:\Tools\SingleTool",
            cli_exec_path="worker.exe",
        )
        from types import SimpleNamespace
        fake_conns = [
            SimpleNamespace(laddr=SimpleNamespace(port=19432), status="LISTEN", pid=9001),
            SimpleNamespace(laddr=SimpleNamespace(port=19432), status="LISTEN", pid=9002),
        ]

        class _FakeProc:
            def __init__(self, pid: int, name: str, exe: str, cwd: str, cmdline: list[str]):
                self.pid = pid
                self._name = name
                self._exe = exe
                self._cwd = cwd
                self._cmdline = cmdline

            def name(self):
                return self._name

            def exe(self):
                return self._exe

            def cwd(self):
                return self._cwd

            def cmdline(self):
                return self._cmdline

            def children(self, recursive=False):
                return []

            def parent(self):
                return None

        fake_procs = {
            9001: _FakeProc(9001, "nginx.exe", r"C:\Apps\nginx\nginx.exe", r"C:\Apps\nginx", ["nginx.exe"]),
            9002: _FakeProc(9002, "python.exe", r"C:\Python312\python.exe", r"C:\Tools\SingleTool", ["python.exe", "-m", "web"]),
        }
        runner_reclaim = _DummyRunner()
        with (
            patch("gab.adapters.registry.adapter_registry.get_adapter", return_value=ad_single),
            patch("gab.services.web_takeover.psutil.net_connections", return_value=fake_conns),
            patch("gab.services.web_takeover.psutil.CONN_LISTEN", "LISTEN"),
            patch("gab.services.web_takeover.psutil.Process", side_effect=lambda pid: fake_procs[pid]),
            patch.object(svc, "_collect_tool_owned_pids", return_value=set()),
            patch("gab.services.web_takeover.time.sleep"),
        ):
            svc.reclaim_tool_web_ports(tool_reclaim, runner_reclaim)
        self.assertEqual(runner_reclaim.killed_pids, [9002])
        self.assertTrue(any("已跳过强杀以防误伤" in msg for _, msg in runner_reclaim.logs))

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


class TestExecutionModeAndCliHelpParsing(unittest.TestCase):
    def test_parse_cli_help_text_formats_and_subcommands(self):
        from gab.adapters.base import parse_cli_help_text

        argparse_help = (
            "\x1b[1musage:\x1b[0m tool.py [-h] [--autostart] {run,init,status} ...\n\n"
            "positional arguments:\n"
            "  {run,init,status}     sub-command help\n"
            "    run                 Run daily automation tasks\n"
            "    init                Initialize workspace config\n\n"
            "options:\n"
            "  -h, --help            show this help message and exit\n"
            "  --autostart  Start automatically without prompt\n"
            "  -i INSTANCE, --instance INSTANCE\n"
            "                        Target instance name\n"
            "  --mode {auto,manual}  Select running mode\n"
            "  --port=PORT           HTTP listening port\n"
        )
        parsed = parse_cli_help_text(argparse_help)
        by_flag = {(item["kind"], item["flag"]): item for item in parsed}

        self.assertIn(("subcommand", "run"), by_flag)
        self.assertEqual(by_flag[("subcommand", "run")]["desc"], "Run daily automation tasks")
        self.assertIn(("subcommand", "init"), by_flag)
        self.assertIn(("subcommand", "status"), by_flag)  # 未展开的枚举项兜底保留

        self.assertIn(("option", "--autostart"), by_flag)
        self.assertFalse(by_flag[("option", "--autostart")]["takes_value"])
        self.assertEqual(by_flag[("option", "--autostart")]["desc"], "Start automatically without prompt")

        self.assertIn(("option", "-i"), by_flag)
        self.assertEqual(by_flag[("option", "-i")]["long"], "--instance")
        self.assertTrue(by_flag[("option", "-i")]["takes_value"])
        self.assertEqual(by_flag[("option", "-i")]["value_hint"], "INSTANCE")
        self.assertEqual(by_flag[("option", "-i")]["desc"], "Target instance name")

        self.assertIn(("option", "--mode"), by_flag)
        self.assertEqual(by_flag[("option", "--mode")]["value_hint"], "{auto,manual}")
        self.assertIn(("option", "--port"), by_flag)
        self.assertEqual(by_flag[("option", "--port")]["value_hint"], "PORT")

        typer_help = (
            "╭─ Options ────────────────────────────────────────────────────────╮\n"
            "│ --port    -p      INTEGER  Port to bind  [default: 8000]         │\n"
            "│ --debug / --no-debug       Toggle debug mode                     │\n"
            "╰──────────────────────────────────────────────────────────────────╯\n"
            "╭─ Commands ───────────────────────────────────────────────────────╮\n"
            "│ serve             Start local web dashboard                      │\n"
            "╰──────────────────────────────────────────────────────────────────╯\n"
        )
        typer_parsed = parse_cli_help_text(typer_help)
        typer_map = {(item["kind"], item["flag"]): item for item in typer_parsed}
        self.assertIn(("option", "-p"), typer_map)
        self.assertEqual(typer_map[("option", "-p")]["long"], "--port")
        self.assertEqual(typer_map[("option", "-p")]["value_hint"], "INTEGER")
        self.assertIn(("option", "--debug"), typer_map)
        self.assertIn(("subcommand", "serve"), typer_map)

        cobra_go_help = (
            "Usage:\n"
            "  mytool [command]\n\n"
            "Available Commands:\n"
            "  completion  Generate the autocompletion script\n"
            "  sync        Synchronize remote config\n\n"
            "Flags:\n"
            "  -c, --config string   config file (default is $HOME/.mytool.yaml)\n"
            "  -port int             listen port\n"
            "  -v, --verbose         verbose output\n"
        )
        cg_parsed = parse_cli_help_text(cobra_go_help)
        cg_map = {(item["kind"], item["flag"]): item for item in cg_parsed}
        self.assertIn(("subcommand", "completion"), cg_map)
        self.assertIn(("subcommand", "sync"), cg_map)
        self.assertIn(("option", "-c"), cg_map)
        self.assertEqual(cg_map[("option", "-c")]["long"], "--config")
        self.assertEqual(cg_map[("option", "-c")]["value_hint"], "string")
        self.assertIn(("option", "-port"), cg_map)
        self.assertEqual(cg_map[("option", "-port")]["value_hint"], "int")
        self.assertIn(("option", "-v"), cg_map)

    def test_execution_mode_resolution_and_gui_pe_probe_guard(self):
        from gab.services.process_launcher import resolve_execution_target
        from gab.adapters.base import AdapterSpec, GenericScriptAdapter, YamlDeclarativeAdapter

        with tempfile.TemporaryDirectory() as tmp:
            gui_exe = Path(tmp) / "PureGuiApp.exe"
            gui_exe.write_bytes(b"MZ" + b"\x00" * 64)

            spec_gui = AdapterSpec(
                adapter_id="gui_tool",
                name="GuiTool",
                detection={"signature_files": ["PureGuiApp.exe"], "gui_candidates": ["PureGuiApp.exe"]},
                runtime={"execution_mode": "gui_observe", "takeover_mode": "native_window"},
            )
            ad_gui = YamlDeclarativeAdapter(spec=spec_gui, raw_yaml="", file_path="")

            inspected = ad_gui.inspect_directory(tmp)
            self.assertTrue(inspected["valid"])
            self.assertEqual(inspected["execution_mode"], "gui_observe")
            self.assertEqual(inspected["cli_exec_path"], "")
            self.assertEqual(os.path.normpath(inspected["gui_exec_path"]), os.path.normpath(str(gui_exe)))
            self.assertEqual(inspected["cli_probe_status"], "skipped_gui_mode")

            # generic 适配器 (execution_mode: auto) 遇到 PE GUI 程序时，安全拦截 --help 探测并推导为 gui_observe
            generic_ad = GenericScriptAdapter()
            with (
                patch("gab.adapters.base.is_gui_executable", return_value=True),
                patch("gab.adapters.base.subprocess.run") as mock_sub_run,
            ):
                cli_res = generic_ad.inspect_cli_options(exec_path=str(gui_exe), root_dir=tmp, run_probe=True)
                mock_sub_run.assert_not_called()
                self.assertEqual(cli_res["probe_status"], "skipped_gui_binary")
                self.assertEqual(cli_res["execution_mode"], "gui_observe")

    def test_runner_resolves_execution_mode_targets(self):
        from gab.adapters.base import AdapterSpec, YamlDeclarativeAdapter
        from gab.services.runner import RunnerService

        spec_gui = AdapterSpec(
            adapter_id="gui_only_ad",
            name="GuiOnly",
            runtime={"execution_mode": "gui_observe"},
        )
        ad_gui = YamlDeclarativeAdapter(spec=spec_gui, raw_yaml="", file_path="")
        tool_gui = ToolConfig(
            id="t_gui",
            name="GuiTool",
            adapter_id="gui_only_ad",
            root_dir=r"C:\Tools\Gui",
            cli_exec_path="",
            gui_exec_path="GuiClient.exe",
            gui_args="--minimized",
        )

        spec_cfg = AdapterSpec(
            adapter_id="cfg_driven_ad",
            name="CfgDriven",
            runtime={"execution_mode": "config_driven"},
        )
        ad_cfg = YamlDeclarativeAdapter(spec=spec_cfg, raw_yaml="", file_path="")
        tool_cfg = ToolConfig(
            id="t_cfg",
            name="CfgTool",
            adapter_id="cfg_driven_ad",
            root_dir=r"C:\Tools\Cfg",
            cli_exec_path="worker.exe",
            cli_args="",
        )

        from gab.services.process_launcher import format_mode_label, resolve_execution_target

        with patch("gab.adapters.registry.adapter_registry.get_adapter", return_value=ad_gui):
            ep, args, mode, eff_gui = resolve_execution_target(tool_gui, override_args="", use_gui=False)
            self.assertEqual(mode, "gui_observe")
            self.assertTrue(eff_gui)
            self.assertTrue(ep.endswith("GuiClient.exe"))
            self.assertEqual(args, "--minimized")
            self.assertEqual(format_mode_label(mode, eff_gui, "task"), "GUI 观测")

        with patch("gab.adapters.registry.adapter_registry.get_adapter", return_value=ad_cfg):
            ep, args, mode, eff_gui = resolve_execution_target(tool_cfg, override_args="", use_gui=False)
            self.assertEqual(mode, "config_driven")
            self.assertFalse(eff_gui)
            self.assertTrue(ep.endswith("worker.exe"))
            self.assertEqual(args, "")
            self.assertEqual(format_mode_label(mode, eff_gui, "task"), "配置驱动")

    def test_execution_mode_override_and_api_state_effective_mode(self):
        import tempfile
        from pathlib import Path
        from gab.services.process_launcher import resolve_execution_target
        from gab.adapters.base import AdapterSpec, GenericScriptAdapter, YamlDeclarativeAdapter
        from gab.adapters.registry import adapter_registry
        from gab.api.routers.system import _sanitized_config_dump
        from gab.core.config import config_manager
        from gab.services.runner import RunnerService

        spec_hybrid = AdapterSpec(
            adapter_id="hybrid_cli_gui",
            name="HybridCliGui",
            cli_parameters={"default_args": "--autostart", "supports_help_probe": False},
            runtime={"execution_mode": "cli"},
        )
        ad_hybrid = YamlDeclarativeAdapter(spec=spec_hybrid, raw_yaml="", file_path="")

        tool_overridden = ToolConfig(
            id="t_ov",
            name="HybridTool",
            adapter_id="hybrid_cli_gui",
            execution_mode_override="GUI_OBSERVE",
            root_dir=r"C:\Tools\Hybrid",
            cli_exec_path="Hybrid.exe",
            cli_args="--autostart",
            gui_exec_path="Hybrid.exe",
            gui_args="--minimized",
        )
        self.assertEqual(tool_overridden.execution_mode_override, "gui_observe")
        self.assertEqual(ad_hybrid.get_execution_mode(tool_overridden), "gui_observe")

        # 无效值自动清洗为空，回退到适配器默认
        tool_invalid = ToolConfig(id="t_bad", name="Bad", adapter_id="hybrid_cli_gui", execution_mode_override="invalid_mode")
        self.assertEqual(tool_invalid.execution_mode_override, "")
        self.assertEqual(ad_hybrid.get_execution_mode(tool_invalid), "cli")

        # 覆盖为 gui_observe 后，RunnerService 与 allows_help_probe 同步走 GUI 观测逻辑
        allowed, status, _ = ad_hybrid.allows_help_probe(exec_path="", root_dir="", tool=tool_overridden)
        self.assertFalse(allowed)
        self.assertEqual(status, "disabled_by_adapter")

        spec_cli_prob = AdapterSpec(
            adapter_id="cli_probable",
            name="CliProbable",
            cli_parameters={"supports_help_probe": True},
            runtime={"execution_mode": "cli"},
        )
        ad_cli_prob = YamlDeclarativeAdapter(spec=spec_cli_prob, raw_yaml="", file_path="")
        allowed_ov, status_ov, _ = ad_cli_prob.allows_help_probe(exec_path="", root_dir="", tool=tool_overridden)
        self.assertFalse(allowed_ov)
        self.assertEqual(status_ov, "skipped_gui_mode")

        with patch("gab.adapters.registry.adapter_registry.get_adapter", return_value=ad_hybrid):
            ep, args, mode, eff_gui = resolve_execution_target(tool_overridden, override_args="", use_gui=False)
            self.assertEqual(mode, "gui_observe")
            self.assertTrue(eff_gui)
            self.assertEqual(args, "--minimized")
            self.assertTrue(ep.endswith("Hybrid.exe"))

        # /api/state 下发的工具配置直接附带后端单一事实源 effective_execution_mode（含 generic+PE GUI 判定）
        with tempfile.TemporaryDirectory() as tmp:
            gui_exe = Path(tmp) / "PureGuiAuto.exe"
            gui_exe.write_bytes(b"MZ" + b"\x00" * 64)
            t_generic_gui = ToolConfig(
                id="t_gen_gui",
                name="GenericGui",
                adapter_id="generic",
                root_dir=tmp,
                cli_exec_path=str(gui_exe),
                cli_args="",
            )
            orig_tools = list(config_manager.config.tools)
            try:
                config_manager.config.tools = [t_generic_gui, tool_overridden]
                with (
                    patch("gab.adapters.base.is_gui_executable", return_value=True),
                    patch.object(adapter_registry, "get_adapter", side_effect=lambda aid: ad_hybrid if aid == "hybrid_cli_gui" else GenericScriptAdapter()),
                ):
                    dumped = _sanitized_config_dump()
                    tools_dump = dumped["tools"]
                    self.assertEqual(tools_dump[0]["effective_execution_mode"], "gui_observe")
                    self.assertEqual(tools_dump[1]["effective_execution_mode"], "gui_observe")
            finally:
                config_manager.config.tools = orig_tools


class TestProcessMonitorClassification(unittest.TestCase):
    def test_emulator_and_game_names_not_overwritten_by_tool_or_adapter(self):
        from gab.core.models import WatchdogConfig
        from gab.services import process_monitor as pm_mod
        from gab.services.process_monitor import KNOWN_EMULATOR_EXES

        self.assertFalse(hasattr(pm_mod, "KNOWN_GAME_EXES"))
        self.assertIn("ld9boxheadless.exe", KNOWN_EMULATOR_EXES)
        self.assertIn("ld9boxsvc.exe", KNOWN_EMULATOR_EXES)
        self.assertIn("mumunxdevice.exe", KNOWN_EMULATOR_EXES)
        self.assertIn("memu.exe", KNOWN_EMULATOR_EXES)

        games = [
            GameEntry(
                id="game_fgo",
                name="FGO",
                platform="emulator",
                game_process_names=["dnplayer.exe", "Ld9BoxHeadless.exe", "CustomClient.exe"],
            ),
            GameEntry(
                id="game_zzz",
                name="绝区零",
                platform="pc",
                game_process_names=["ZenlessZoneZero.exe"],
            ),
        ]
        tools = [
            ToolConfig(
                id="t_maafgo",
                game_id="game_fgo",
                name="MaaFgo",
                adapter_id="maafgo",
                cli_exec_path=r"C:\Tools\MaaFgo\MaaFgo.exe",
                watchdog=WatchdogConfig(game_process_names=["Ld9BoxHeadless.exe", "dnplayer.exe", "LegacyOnly.exe"]),
            ),
            ToolConfig(
                id="t_zzz",
                game_id="game_zzz",
                name="ZZZAuto",
                adapter_id="zzzauto",
                cli_exec_path=r"C:\Tools\ZZZ\OneDragon-Launcher.exe",
            ),
            ToolConfig(
                id="t_orphan",
                game_id="",
                game_name="旧游戏",
                name="OrphanTool",
                adapter_id="generic",
                watchdog=WatchdogConfig(game_process_names=["OrphanGame.exe", "dnplayer.exe"]),
            ),
        ]

        targets = ProcessMonitorService.get_target_process_names(configured_tools=tools, configured_games=games)
        self.assertEqual(targets["ld9boxheadless.exe"], KNOWN_EMULATOR_EXES["ld9boxheadless.exe"])
        self.assertEqual(targets["dnplayer.exe"], KNOWN_EMULATOR_EXES["dnplayer.exe"])
        self.assertEqual(targets["zenlesszonezero.exe"], "绝区零 游戏客户端")
        self.assertEqual(targets["customclient.exe"], "FGO 游戏客户端")
        self.assertNotIn("starrail.exe", targets)
        # 已绑定 GameEntry 的工具，其废弃 watchdog.game_process_names 不应再污染目标表
        self.assertNotIn("legacyonly.exe", targets)
        # 未绑定 GameEntry 的孤立工具仍保留向下兼容，且归类为游戏客户端而不覆盖已知模拟器
        self.assertEqual(targets["orphangame.exe"], "旧游戏 游戏客户端")
        self.assertEqual(targets["bbchannel.exe"], "MaaFgo 关联进程")

    def test_record_process_item_routes_ld9box_and_custom_games_correctly(self):
        results = {
            "summary": {"total_running": 0, "total_memory_mb": 0.0},
            "emulators": [],
            "games": [],
            "tools": [],
            "others": [],
        }
        ProcessMonitorService._record_process_item(
            results, {"pid": 1, "name": "Ld9BoxHeadless.exe"}, "ld9boxheadless.exe", "雷电模拟器 (虚拟内核)", 512.0
        )
        ProcessMonitorService._record_process_item(
            results, {"pid": 2, "name": "CustomClient.exe"}, "customclient.exe", "终末地 游戏客户端", 1024.0
        )
        ProcessMonitorService._record_process_item(
            results, {"pid": 3, "name": "Helper.exe"}, "helper.exe", "MaaFgo 关联进程", 32.0
        )

        self.assertEqual([x["name"] for x in results["emulators"]], ["Ld9BoxHeadless.exe"])
        self.assertEqual([x["name"] for x in results["games"]], ["CustomClient.exe"])
        self.assertEqual([x["name"] for x in results["others"]], ["Helper.exe"])


class TestIssue27ServiceFixes(unittest.TestCase):
    def test_updater_asset_zip_only_sibling_dir_and_rollback(self):
        from gab.services.github_release_client import select_best_windows_asset

        assets = [
            {"name": "MaaFgo-win-x64.exe"},
            {"name": "MaaFgo-win-x64.7z"},
            {"name": "MaaFgo-win-x64.zip"},
        ]
        picked = select_best_windows_asset(assets, "MaaFgo")
        self.assertIsNotNone(picked)
        assert picked is not None
        self.assertEqual(picked["name"], "MaaFgo-win-x64.zip")

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "MaaFgo"
            sibling = Path(tmp) / "MaaFgoBackup"
            root.mkdir()
            sibling.mkdir()
            sibling_exe = sibling / "worker.exe"
            sibling_exe.write_text("x", encoding="utf-8")

            from unittest.mock import MagicMock

            mock_proc = MagicMock()
            mock_proc.info = {"pid": 12345, "name": "worker.exe", "exe": str(sibling_exe)}
            with patch("gab.services.updater.psutil.process_iter", return_value=[mock_proc]):
                UpdaterService.release_dir_occupations(str(root), "MaaFgo")
                mock_proc.terminate.assert_not_called()

            src = Path(tmp) / "src"
            src.mkdir()
            (src / "app.exe").write_text("new_v2", encoding="utf-8")
            (root / "app.exe").write_text("old_v1", encoding="utf-8")
            with patch("gab.services.updater.shutil.copy2", side_effect=OSError("locked")):
                with self.assertRaises(RuntimeError):
                    UpdaterService.safe_extract_and_merge(str(src), str(root), "MaaFgo")
            self.assertEqual((root / "app.exe").read_text(encoding="utf-8"), "old_v1")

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
