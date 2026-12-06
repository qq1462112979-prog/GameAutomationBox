# -*- coding: utf-8 -*-
"""
本地 tools/ 目录扫描、便携相对路径解析与批量确认导入单元测试
所有文件系统与配置变更均在临时目录和隔离配置中执行，不污染工作区 data/ 或真实 tools/ 目录。
"""

import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from gab.adapters.config_io import resolve_safe_tool_path
from gab.adapters.registry import adapter_registry
from gab.api.server import app
from gab.core.config import config_manager
from gab.core.models import GameEntry, ToolConfig
from gab.core.win_utils import (
    normalize_tool_portable_paths,
    resolve_tool_executable_path,
    resolve_tool_root_dir,
    to_portable_tool_root_dir,
    to_portable_tool_subpath,
)
from gab.services.runner import RunnerService
from gab.services.tool_discovery import (
    get_local_tools_discovery_summary,
    import_local_tools,
    inspect_local_tool_candidate,
    scan_local_tools_directory,
)


class TestPortableToolPathsAndRelocation(unittest.TestCase):
    def test_portable_normalization_and_cross_directory_relocation(self):
        with tempfile.TemporaryDirectory() as tmp_parent:
            base_a = Path(tmp_parent) / "gab_drive_a"
            base_b = Path(tmp_parent) / "gab_drive_b"
            ext_dir = Path(tmp_parent) / "external_bot"

            tool_a = base_a / "tools" / "demo_bot"
            (tool_a / "logs").mkdir(parents=True)
            (tool_a / "run.py").write_text("print('ok')\n", encoding="utf-8")
            (tool_a / "config.json").write_text('{"k": 1}', encoding="utf-8")
            (tool_a / "logs" / "app.log").write_text("ready\n", encoding="utf-8")

            ext_dir.mkdir(parents=True)
            (ext_dir / "main.py").write_text("print('ext')\n", encoding="utf-8")

            with patch("gab.core.win_utils.get_app_base_dir", return_value=base_a):
                self.assertEqual(to_portable_tool_root_dir(str(tool_a)), "tools/demo_bot")
                self.assertEqual(to_portable_tool_subpath(str(tool_a / "run.py"), str(tool_a)), "run.py")
                self.assertEqual(to_portable_tool_root_dir(str(ext_dir)), os.path.normpath(str(ext_dir)))

                portable_tool = ToolConfig(
                    id="tool_demo_bot",
                    name="DemoBot",
                    root_dir=str(tool_a),
                    cli_exec_path=str(tool_a / "run.py"),
                    gui_exec_path=str(tool_a / "run.py"),
                    external_log_path=str(tool_a / "logs" / "app.log"),
                )
                self.assertTrue(normalize_tool_portable_paths(portable_tool))
                self.assertEqual(portable_tool.root_dir, "tools/demo_bot")
                self.assertEqual(portable_tool.cli_exec_path, "run.py")
                self.assertEqual(portable_tool.gui_exec_path, "run.py")
                self.assertEqual(portable_tool.external_log_path, "logs/app.log")

                external_tool = ToolConfig(
                    id="tool_ext",
                    name="ExtBot",
                    root_dir=str(ext_dir),
                    cli_exec_path=str(ext_dir / "main.py"),
                )
                self.assertFalse(normalize_tool_portable_paths(external_tool))
                self.assertEqual(external_tool.root_dir, str(ext_dir))

            # 模拟整包迁移到新盘符/新目录，验证便携相对路径在任意 CWD 下全链路无损解析
            shutil.copytree(base_a, base_b)
            shutil.rmtree(base_a)
            expected_tool_b = base_b / "tools" / "demo_bot"

            with patch("gab.core.win_utils.get_app_base_dir", return_value=base_b):
                self.assertEqual(
                    os.path.normcase(resolve_tool_root_dir(portable_tool.root_dir)),
                    os.path.normcase(str(expected_tool_b)),
                )
                self.assertEqual(
                    os.path.normcase(resolve_tool_executable_path(portable_tool.cli_exec_path, portable_tool.root_dir)),
                    os.path.normcase(str(expected_tool_b / "run.py")),
                )
                self.assertEqual(
                    os.path.normcase(resolve_safe_tool_path(portable_tool.root_dir, "config.json")),
                    os.path.normcase(os.path.realpath(str(expected_tool_b / "config.json"))),
                )
                # 相对路径与绝对路径在同目录并发互斥锁中必须归一到同一键
                self.assertEqual(
                    RunnerService._normalize_root_dir("tools/demo_bot"),
                    RunnerService._normalize_root_dir(str(expected_tool_b)),
                )
                generic = adapter_registry.get_adapter("generic")
                log_targets = generic.resolve_log_targets(portable_tool)
                self.assertEqual(len(log_targets), 1)
                self.assertEqual(
                    os.path.normcase(os.path.normpath(log_targets[0])),
                    os.path.normcase(os.path.normpath(str(expected_tool_b / "logs" / "app.log"))),
                )


class TestLocalToolsDiscoveryServiceAndApi(unittest.TestCase):
    def setUp(self):
        self._orig_games = [g.model_copy(deep=True) for g in config_manager.config.games]
        self._orig_tools = [t.model_copy(deep=True) for t in config_manager.config.tools]
        self._save_patch = patch.object(config_manager, "save", return_value=None)
        self._save_patch.start()
        config_manager.config.games = [GameEntry(id="game_alpha", name="AlphaGame")]
        config_manager.config.tools = []

    def tearDown(self):
        config_manager.config.games = self._orig_games
        config_manager.config.tools = self._orig_tools
        self._save_patch.stop()

    def test_summary_scan_import_and_traversal_guard(self):
        with tempfile.TemporaryDirectory() as tmp_base:
            base = Path(tmp_base)
            tools_dir = base / "tools"
            bot_a = tools_dir / "AlphaHelper"
            bot_b = tools_dir / "BetaBot"
            hidden_dir = tools_dir / ".hidden_cache"
            pycache_dir = tools_dir / "__pycache__"
            for d in (bot_a, bot_b, hidden_dir, pycache_dir):
                d.mkdir(parents=True)
            (tools_dir / "README.txt").write_text("docs", encoding="utf-8")
            (tools_dir / "loose_script.py").write_text("print(1)", encoding="utf-8")
            (bot_a / "main.py").write_text("print('alpha')", encoding="utf-8")
            (bot_b / "run.bat").write_text("@echo off\necho beta\n", encoding="utf-8")

            with patch("gab.core.win_utils.get_app_base_dir", return_value=base):
                summary = get_local_tools_discovery_summary()
                self.assertTrue(summary["success"])
                self.assertEqual(summary["total_count"], 2)
                self.assertEqual(summary["unmanaged_count"], 2)
                self.assertEqual(summary["unmanaged_folders"], ["AlphaHelper", "BetaBot"])

                scan = scan_local_tools_directory()
                self.assertEqual(scan["total_count"], 2)
                items_by_name = {item["folder_name"]: item for item in scan["items"]}
                self.assertEqual(items_by_name["AlphaHelper"]["portable_root_dir"], "tools/AlphaHelper")
                self.assertEqual(items_by_name["AlphaHelper"]["cli_exec_path"], "main.py")
                self.assertEqual(items_by_name["BetaBot"]["cli_exec_path"], "run.bat")

                # 单项适配器复检
                cand = inspect_local_tool_candidate("AlphaHelper", adapter_id="generic")
                self.assertTrue(cand["success"])
                self.assertEqual(cand["item"]["adapter_id"], "generic")

                # 目录穿越必须被阻断
                with self.assertRaises(ValueError):
                    inspect_local_tool_candidate("../outside")
                with self.assertRaises(ValueError):
                    inspect_local_tool_candidate(".hidden_cache")

                # 批量导入（含非法项混合测试，非法项报错不影响合法项落盘）
                res = import_local_tools([
                    {"folder_name": "../escape", "name": "Bad"},
                    {"folder_name": "AlphaHelper", "name": "阿尔法助手", "game_id": "game_alpha", "adapter_id": "generic"},
                ])
                self.assertEqual(res["imported_count"], 1)
                self.assertEqual(len(res["errors"]), 1)
                imported_tool = res["imported"][0]
                self.assertEqual(imported_tool["root_dir"], "tools/AlphaHelper")
                self.assertEqual(imported_tool["cli_exec_path"], "main.py")
                self.assertEqual(imported_tool["game_id"], "game_alpha")
                self.assertEqual(res["summary"]["managed_count"], 1)
                self.assertEqual(res["summary"]["unmanaged_count"], 1)
                self.assertEqual(res["summary"]["unmanaged_folders"], ["BetaBot"])

                # 同目录二次派生导入生成唯一 ID
                res_second = import_local_tools([
                    {"folder_name": "AlphaHelper", "name": "阿尔法助手-备用", "game_id": "game_alpha", "adapter_id": "generic"},
                ])
                self.assertEqual(res_second["imported_count"], 1)
                self.assertNotEqual(res_second["imported"][0]["id"], imported_tool["id"])

    def test_discovery_api_endpoints_and_save_tool_auto_portable(self):
        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 51000))
        with tempfile.TemporaryDirectory() as tmp_base:
            base = Path(tmp_base)
            bot_dir = base / "tools" / "MyBot"
            bot_dir.mkdir(parents=True)
            (bot_dir / "bot.py").write_text("print('hi')\n", encoding="utf-8")

            with patch("gab.core.win_utils.get_app_base_dir", return_value=base):
                r_sum = client.get("/api/tools/local-discovery/summary")
                self.assertEqual(r_sum.status_code, 200)
                self.assertEqual(r_sum.json()["unmanaged_count"], 1)

                r_scan = client.get("/api/tools/local-discovery/scan")
                self.assertEqual(r_scan.status_code, 200)
                self.assertEqual(len(r_scan.json()["items"]), 1)

                r_bad = client.post("/api/tools/local-discovery/inspect-candidate", json={"folder_name": ".."})
                self.assertEqual(r_bad.status_code, 400)

                # 通过常规 POST /api/tools 提交 tools/ 下绝对路径时也应自动规范化为便携相对路径
                r_save = client.post(
                    "/api/tools",
                    json={
                        "id": "tool_manual_local",
                        "game_id": "game_alpha",
                        "name": "手动本地脚本",
                        "adapter_id": "generic",
                        "root_dir": str(bot_dir),
                        "cli_exec_path": str(bot_dir / "bot.py"),
                    },
                )
                self.assertEqual(r_save.status_code, 200)
                saved = r_save.json()["tool"]
                self.assertEqual(saved["root_dir"], "tools/MyBot")
                self.assertEqual(saved["cli_exec_path"], "bot.py")

                # 已纳管后摘要立即归零
                r_sum_after = client.get("/api/tools/local-discovery/summary")
                self.assertEqual(r_sum_after.status_code, 200)
                self.assertEqual(r_sum_after.json()["unmanaged_count"], 0)
                self.assertEqual(r_sum_after.json()["managed_count"], 1)


if __name__ == "__main__":
    unittest.main()
