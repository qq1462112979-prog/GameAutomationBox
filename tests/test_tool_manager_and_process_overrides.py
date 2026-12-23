# -*- coding: utf-8 -*-
"""
Issue #46 轻量工具中间管理层 (ToolManager) 与流程卡级进程/窗口覆盖测试
"""

import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from gab.core.config import ConfigManager, config_manager
from gab.core.models import (
    GameEntry,
    ProcessControlPolicy,
    ToolConfig,
    UpdateConfig,
    UpdateMethod,
    WindowControlConfig,
)
from gab.services.game_env import (
    game_env_manager,
    resolve_effective_window_control,
)
from gab.services.tool_manager import (
    SHARED_TOOL_FIELDS,
    get_tool_group_key,
    normalize_tool_root,
    tool_manager,
)
from gab.services.updater import UpdaterService


class ToolManagerTestBase(unittest.TestCase):
    def setUp(self):
        self._orig_games = [g.model_copy(deep=True) for g in config_manager.config.games]
        self._orig_tools = [t.model_copy(deep=True) for t in config_manager.config.tools]
        self._orig_queues = list(config_manager.config.queues)
        self._orig_schedules = list(config_manager.config.schedules)
        config_manager.config.games = []
        config_manager.config.tools = []
        self._save_patcher = patch.object(config_manager, "save", return_value=None)
        self.mock_save = self._save_patcher.start()

    def tearDown(self):
        self._save_patcher.stop()
        config_manager.config.games = self._orig_games
        config_manager.config.tools = self._orig_tools
        config_manager.config.queues = self._orig_queues
        config_manager.config.schedules = self._orig_schedules


class TestToolManagerGroupingAndSync(ToolManagerTestBase):
    def test_grouping_case_insensitive_and_standalone_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "ToolA"
            root.mkdir()
            root_str = str(root)
            alt = root_str.upper() if os.name == "nt" else root_str

            t1 = ToolConfig(id="t1", name="P1", root_dir=root_str)
            t2 = ToolConfig(id="t2", name="P2", root_dir=alt)
            t3 = ToolConfig(id="t3", name="P3", root_dir="")
            t4 = ToolConfig(id="t4", name="P4", root_dir="   ")
            config_manager.config.tools = [t1, t2, t3, t4]

            self.assertEqual(normalize_tool_root(root_str), normalize_tool_root(alt))
            self.assertEqual(get_tool_group_key(t1), get_tool_group_key(t2))
            self.assertEqual(get_tool_group_key(t3), "standalone:t3")
            self.assertEqual(get_tool_group_key(t4), "standalone:t4")

            units = tool_manager.list_managed_tools()
            self.assertEqual(len(units), 3)
            root_unit = next(u for u in units if u["process_count"] == 2)
            self.assertEqual(set(root_unit["process_ids"]), {"t1", "t2"})
            self.assertEqual(root_unit["representative_tool_id"], "t1")
            self.assertIn("has_policy_override", root_unit["processes"][0])
            self.assertIn("has_window_override", root_unit["processes"][0])
            self.assertEqual(root_unit["group_key"], normalize_tool_root(root_str))

    def test_update_check_and_execute_sync_across_siblings(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = str(Path(tmp) / "SharedTool")
            Path(root).mkdir()
            sibling_update = UpdateConfig(
                method=UpdateMethod.GITHUB_RELEASE,
                github_repo="owner/repo",
                current_version="v1.0.0",
                latest_version="未知",
            )
            t1 = ToolConfig(id="t1", name="P1", root_dir=root, update=sibling_update.model_copy(deep=True))
            t2 = ToolConfig(id="t2", name="P2", root_dir=root.upper() if os.name == "nt" else root, update=sibling_update.model_copy(deep=True))
            config_manager.config.tools = [t1, t2]

            fake_release = {
                "found": True,
                "tag_name": "v2.0.0",
                "release_url": "https://example.com/releases/v2.0.0",
                "release_notes": "",
                "assets": [],
            }
            svc = UpdaterService()
            with (
                patch("gab.services.updater.fetch_latest_github_release", return_value=fake_release),
                patch("gab.services.updater.fetch_latest_github_commit"),
            ):
                res = svc.check_tool_update(t1)

            self.assertTrue(res["success"])
            self.assertEqual(t1.update.latest_version, "v2.0.0")
            self.assertEqual(t2.update.latest_version, "v2.0.0")
            self.assertEqual(t1.update.last_check_time, t2.update.last_check_time)
            self.assertIsNotNone(t2.update.last_check_time)
            self.assertIn("t1", res["synced_tool_ids"])
            self.assertIn("t2", res["synced_tool_ids"])

            # execute/update 释放版完成后同样同步至全部同目录兄弟卡
            t1.update.current_version = "v1.0.0"
            t2.update.current_version = "v1.0.0"
            release_asset = {
                "found": True,
                "tag_name": "v3.0.0",
                "assets": [
                    {
                        "name": "P1-win-x64.zip",
                        "browser_download_url": "https://example.com/p1.zip",
                        "size": 4,
                    }
                ],
            }

            def fake_download(**kwargs):
                return {"downloaded_bytes": 4, "total_bytes": 4, "source_mode": "direct"}

            with (
                patch.object(svc, "release_dir_occupations"),
                patch("gab.services.updater.fetch_latest_github_release", return_value=release_asset),
                patch("gab.services.updater.download_github_release_asset", side_effect=fake_download),
                patch("gab.services.updater.safe_extract_zip"),
                patch.object(UpdaterService, "safe_extract_and_merge"),
                patch("gab.services.updater.runner_service.emit_system_log"),
            ):
                svc._run_github_release_update(t1)

            self.assertEqual(t1.update.current_version, "v3.0.0")
            self.assertEqual(t2.update.current_version, "v3.0.0")
            self.assertEqual(t1.update.latest_version, "v3.0.0")
            self.assertEqual(t2.update.latest_version, "v3.0.0")
            self.assertEqual(t1.update.last_check_time, t2.update.last_check_time)

    def test_silent_check_deduplicates_by_root_dir_and_progress_shares(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = str(Path(tmp) / "DedupTool")
            Path(root).mkdir()
            shared_update = UpdateConfig(
                method=UpdateMethod.GITHUB_RELEASE,
                github_repo="owner/repo",
                current_version="v1.0.0",
            )
            t1 = ToolConfig(id="t1", name="P1", root_dir=root, update=shared_update.model_copy(deep=True))
            t2 = ToolConfig(id="t2", name="P2", root_dir=root, update=shared_update.model_copy(deep=True))
            config_manager.config.tools = [t1, t2]

            svc = UpdaterService()
            with patch.object(svc, "check_tool_update", return_value={"success": True, "has_update": False}) as mock_check:
                res = svc.check_all_tools_updates_silent()
            self.assertEqual(mock_check.call_count, 1)
            self.assertEqual(res["checked_count"], 1)

            svc._tasks["t1"] = {
                "status": "downloading",
                "percent": 55,
                "message": "下载中",
                "error": None,
            }
            progress = svc.get_tool_update_progress("t2")
            self.assertEqual(progress["status"], "downloading")
            self.assertEqual(progress["percent"], 55)

    def test_save_managed_tool_updates_shared_fields_without_touching_process_private_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            old_root = str(Path(tmp) / "OldTool")
            new_root = str(Path(tmp) / "NewTool")
            Path(old_root).mkdir()
            Path(new_root).mkdir()

            t1 = ToolConfig(
                id="t1",
                name="P1",
                root_dir=old_root,
                adapter_id="generic",
                cli_args="--one",
                gui_args="--gui-one",
                task_overrides=[{"id": "task_a", "enabled": True}],
            )
            t1.watchdog.max_duration_minutes = 11
            t2 = ToolConfig(
                id="t2",
                name="P2",
                root_dir=old_root,
                adapter_id="generic",
                cli_args="--two",
                gui_args="--gui-two",
                task_overrides=[{"id": "task_b", "enabled": False}],
            )
            t2.watchdog.max_duration_minutes = 22
            config_manager.config.tools = [t1, t2]

            self.mock_save.reset_mock()
            new_update = UpdateConfig(
                method=UpdateMethod.GITHUB_RELEASE,
                github_repo="owner/newrepo",
                current_version="v9.0.0",
            )
            result = tool_manager.save_managed_tool(
                representative_tool_id="t1",
                adapter_id="maafgo",
                root_dir=new_root,
                cli_exec_path="run.py",
                gui_exec_path="gui.py",
                web_ui_url="http://127.0.0.1:9000",
                require_admin=True,
                update=new_update,
            )

            self.mock_save.assert_called_once()
            self.assertEqual(set(result["synced_tool_ids"]), {"t1", "t2"})
            self.assertEqual(result["root_dir"], new_root)
            self.assertIsNotNone(result["tool_unit"])
            self.assertEqual(result["tool_unit"]["process_count"], 2)

            for tool in (t1, t2):
                for field in SHARED_TOOL_FIELDS:
                    self.assertEqual(getattr(tool, field), getattr(t1, field))
                self.assertEqual(tool.adapter_id, "maafgo")
                self.assertEqual(tool.root_dir, new_root)
                self.assertEqual(tool.cli_exec_path, "run.py")
                self.assertEqual(tool.gui_exec_path, "gui.py")
                self.assertEqual(tool.web_ui_url, "http://127.0.0.1:9000")
                self.assertTrue(tool.require_admin)
                self.assertEqual(tool.update.github_repo, "owner/newrepo")

            self.assertEqual(t1.cli_args, "--one")
            self.assertEqual(t2.cli_args, "--two")
            self.assertEqual(t1.gui_args, "--gui-one")
            self.assertEqual(t2.gui_args, "--gui-two")
            self.assertEqual(t1.watchdog.max_duration_minutes, 11)
            self.assertEqual(t2.watchdog.max_duration_minutes, 22)
            self.assertEqual(t1.task_overrides, [{"id": "task_a", "enabled": True}])
            self.assertEqual(t2.task_overrides, [{"id": "task_b", "enabled": False}])


class TestProcessAndWindowOverrides(ToolManagerTestBase):
    def test_resolve_policy_and_window_control_prefer_overrides_with_fallback(self):
        game = GameEntry(
            id="g1",
            name="G1",
            platform="emulator",
            emulator_dir=r"C:\LD",
            emulator_index=1,
            process_policy=ProcessControlPolicy.PIPELINE,
            policy_custom_config={"post_on_success": "keep_alive"},
            window_control=WindowControlConfig(window_mode="windowed", target_width=1024, target_height=768),
        )
        base_tool = ToolConfig(id="t_base", name="Base", game_id="g1")

        default_policy = game_env_manager.resolve_game_policy(game, base_tool)
        self.assertEqual(default_policy["post_on_success"], "close_game_only")
        self.assertTrue(default_policy["pre_start"])
        self.assertIs(resolve_effective_window_control(game, None), game.window_control)
        self.assertIs(resolve_effective_window_control(game, base_tool), game.window_control)

        win_override = WindowControlConfig(
            window_mode="borderless",
            target_width=1280,
            target_height=720,
            win32_enforce=True,
        )
        tool_keep = ToolConfig(
            id="t_keep",
            name="Keep",
            game_id="g1",
            process_policy_override=ProcessControlPolicy.KEEP_ALIVE,
            window_control_override=win_override,
        )
        keep_policy = game_env_manager.resolve_game_policy(game, tool_keep)
        self.assertFalse(keep_policy["pre_start"])
        self.assertEqual(keep_policy["post_on_success"], "keep_alive")
        self.assertEqual(keep_policy["post_on_failure"], "keep_alive")
        self.assertIs(resolve_effective_window_control(game, tool_keep), win_override)

        tool_custom = ToolConfig(
            id="t_custom",
            name="Custom",
            game_id="g1",
            process_policy_override=ProcessControlPolicy.CUSTOM,
            policy_custom_config_override={
                "pre_start_emulator": False,
                "post_on_success": "close_game_only",
            },
        )
        custom_policy = game_env_manager.resolve_game_policy(game, tool_custom)
        self.assertFalse(custom_policy["pre_start"])
        self.assertEqual(custom_policy["post_on_success"], "close_game_only")

        # custom 覆盖细节留空时回退到游戏级自定义配置
        tool_custom_empty = ToolConfig(
            id="t_custom_empty",
            name="CustomEmpty",
            game_id="g1",
            process_policy_override=ProcessControlPolicy.CUSTOM,
            policy_custom_config_override={},
        )
        fallback_custom = game_env_manager.resolve_game_policy(game, tool_custom_empty)
        self.assertEqual(fallback_custom["post_on_success"], "keep_alive")

    def test_policy_override_validator_and_prepare_passes_effective_window_control(self):
        self.assertIsNone(ToolConfig(name="blank", process_policy_override="   ").process_policy_override)
        self.assertIsNone(ToolConfig(name="bad", process_policy_override="unknown").process_policy_override)
        parsed = ToolConfig(name="ok", process_policy_override="pipeline")
        self.assertEqual(parsed.process_policy_override, ProcessControlPolicy.PIPELINE)

        game = GameEntry(
            id="g_pc",
            name="PCGame",
            platform="pc",
            process_policy=ProcessControlPolicy.STANDARD,
            window_control=WindowControlConfig(window_mode="windowed", target_width=800, target_height=600),
        )
        override_win = WindowControlConfig(window_mode="borderless", target_width=1920, target_height=1080)
        tool = ToolConfig(
            id="t_pc",
            name="PCTool",
            game_id="g_pc",
            window_control_override=override_win,
        )
        ctx = SimpleNamespace(stop_requested=False)
        with patch.object(game_env_manager, "launch_pc_game_client") as mock_launch:
            ok = game_env_manager.prepare_game_environment(
                game,
                tool,
                force_restart=False,
                ctx=ctx,
                emit_log=lambda *_: None,
                interruptible_sleep=lambda *_: True,
                terminate_fn=lambda *_: None,
            )
        self.assertTrue(ok)
        mock_launch.assert_called_once()
        self.assertIs(mock_launch.call_args.kwargs.get("window_control"), override_win)

    def test_scrub_legacy_tool_fields_preserves_new_override_fields(self):
        tool = ToolConfig(
            id="t_override",
            name="OverrideTool",
            process_policy_override="pipeline",
            policy_custom_config_override={"post_on_success": "close_all"},
            window_control_override=WindowControlConfig(window_mode="borderless", target_width=1280),
        )
        changed = ConfigManager._scrub_legacy_tool_fields(tool)
        self.assertFalse(changed)
        self.assertEqual(tool.process_policy_override, ProcessControlPolicy.PIPELINE)
        self.assertEqual(tool.policy_custom_config_override, {"post_on_success": "close_all"})
        self.assertIsNotNone(tool.window_control_override)
        assert tool.window_control_override is not None
        self.assertEqual(tool.window_control_override.window_mode, "borderless")


class TestManagedToolsApiRoutes(ToolManagerTestBase):
    def test_managed_list_save_and_check_routes(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.services.updater import updater_service

        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        with tempfile.TemporaryDirectory() as tmp:
            root = str(Path(tmp) / "ApiTool")
            Path(root).mkdir()
            shared_update = UpdateConfig(
                method=UpdateMethod.GITHUB_RELEASE,
                github_repo="owner/repo",
                current_version="v1.0.0",
            )
            t1 = ToolConfig(id="t_api_1", name="ApiP1", root_dir=root, update=shared_update.model_copy(deep=True))
            t2 = ToolConfig(id="t_api_2", name="ApiP2", root_dir=root, update=shared_update.model_copy(deep=True))
            config_manager.config.tools = [t1, t2]

            r_list = client.get("/api/tools/managed")
            self.assertEqual(r_list.status_code, 200)
            body_list = r_list.json()
            self.assertTrue(body_list["success"])
            self.assertEqual(len(body_list["tools"]), 1)
            self.assertEqual(body_list["tools"][0]["process_count"], 2)

            r_save = client.post(
                "/api/tools/managed/save",
                json={
                    "representative_tool_id": "t_api_1",
                    "adapter_id": "maafgo",
                    "cli_exec_path": "run.py",
                    "web_ui_url": "http://127.0.0.1:8123",
                    "require_admin": True,
                    "update": {
                        "method": "github_release",
                        "github_repo": "owner/newrepo",
                        "current_version": "v5.0.0",
                    },
                },
            )
            self.assertEqual(r_save.status_code, 200)
            body_save = r_save.json()
            self.assertTrue(body_save["success"])
            self.assertEqual(set(body_save["synced_tool_ids"]), {"t_api_1", "t_api_2"})
            self.assertEqual(t1.adapter_id, "maafgo")
            self.assertEqual(t2.adapter_id, "maafgo")
            self.assertEqual(t2.update.github_repo, "owner/newrepo")

            with patch.object(
                updater_service,
                "check_tool_update",
                return_value={"success": True, "has_update": False, "tool_id": "t_api_1", "tool_name": "ApiP1"},
            ):
                r_check = client.post(
                    "/api/tools/managed/check-update",
                    json={"representative_tool_id": "t_api_1"},
                )
            self.assertEqual(r_check.status_code, 200)
            body_check = r_check.json()
            self.assertTrue(body_check["success"])
            self.assertEqual(set(body_check["synced_tool_ids"]), {"t_api_1", "t_api_2"})


if __name__ == "__main__":
    unittest.main()
