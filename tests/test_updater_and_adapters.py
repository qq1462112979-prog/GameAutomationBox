# -*- coding: utf-8 -*-
"""
GAB 工具更新器、压缩包安全合并与内置 YAML 适配器规格校验测试
"""

import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from gab.adapters.registry import adapter_registry
from gab.core.models import ToolConfig, UpdateConfig, UpdateMethod
from gab.services.updater import UpdaterService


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
        from tests.adapter_fixtures import use_sample_adapters_in_registry

        adapter_registry.reload()
        builtin_ids = {item["adapter_id"] for item in adapter_registry.list_adapters() if item.get("is_builtin")}
        self.assertEqual(builtin_ids, {"generic"})

        with use_sample_adapters_in_registry():
            adapters = adapter_registry.list_adapters()
            ids = {item["adapter_id"] for item in adapters}
            self.assertIn("generic", ids)
            self.assertIn("maafgo", ids)
            self.assertIn("maafgo_battle_editor", ids)
            self.assertIn("maagf2", ids)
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
            patch("gab.services.updater.config_manager.save_tool"),
            patch("gab.services.updater.config_manager.save"),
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
            patch("gab.services.updater.config_manager.save_tool"),
            patch("gab.services.updater.config_manager.save"),
            patch("gab.services.updater.fetch_latest_github_release", return_value=fake_release),
            patch("gab.services.updater.fetch_latest_github_commit") as mock_cm2,
        ):
            res2 = svc.check_tool_update(tool_tagged)
            mock_cm2.assert_not_called()
            self.assertFalse(res2["has_update"])
            self.assertEqual(res2["latest_version"], "v2.6.1")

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

    def test_safe_extract_and_merge_restores_when_overwrite_copy_fails(self):
        import shutil as real_shutil

        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src"
            dst = Path(tmp) / "dst"
            src.mkdir()
            dst.mkdir()
            (src / "app.exe").write_text("new_v2", encoding="utf-8")
            (dst / "app.exe").write_text("old_v1", encoding="utf-8")

            real_copy2 = real_shutil.copy2
            calls = {"n": 0}

            def flaky_copy2(a, b, *args, **kwargs):
                calls["n"] += 1
                if calls["n"] == 2:
                    raise OSError("disk full")
                return real_copy2(a, b, *args, **kwargs)

            with patch("gab.services.updater.shutil.copy2", side_effect=flaky_copy2):
                with self.assertRaises(RuntimeError):
                    UpdaterService.safe_extract_and_merge(str(src), str(dst), "MaaFgo")
            self.assertEqual((dst / "app.exe").read_text(encoding="utf-8"), "old_v1")

    def test_builtin_updater_uses_no_window_flags(self):
        from unittest.mock import MagicMock
        from gab.core.win_utils import NO_WINDOW_FLAGS

        svc = UpdaterService()
        tool = ToolConfig(
            id="t_builtin_upd",
            name="BuiltinUpd",
            update=UpdateConfig(builtin_updater_cmd="echo hi"),
        )
        fake_proc = MagicMock()
        fake_proc.pid = 2222
        with (
            patch("gab.services.updater.runner_service.is_tool_running", return_value=False),
            patch("gab.services.updater.runner_service.find_root_conflict", return_value=None),
            patch("gab.services.updater.runner_service.emit_system_log"),
            patch("gab.services.updater.subprocess.Popen", return_value=fake_proc) as mock_popen,
        ):
            res = svc.execute_tool_update(tool)
        self.assertTrue(res["success"])
        mock_popen.assert_called_once()
        self.assertEqual(mock_popen.call_args.kwargs.get("creationflags"), NO_WINDOW_FLAGS)

    def test_release_update_verifies_crc_and_download_integrity(self):
        from gab.services.updater import UpdaterService as _UpdaterService

        svc = _UpdaterService()
        with tempfile.TemporaryDirectory() as tmp:
            tool = ToolConfig(
                id="t_upd_crc",
                name="CrcTool",
                adapter_id="generic",
                root_dir=tmp,
                update=UpdateConfig(
                    method=UpdateMethod.GITHUB_RELEASE,
                    github_repo="owner/repo",
                    current_version="v1.0.0",
                ),
            )
            fake_rel = {
                "found": True,
                "source": "api",
                "tag_name": "v1.1.0",
                "assets": [
                    {
                        "name": "CrcTool-win-x64.zip",
                        "browser_download_url": "https://example.com/crc.zip",
                        "size": 4,
                    }
                ],
            }

            def fake_download(**kwargs):
                Path(kwargs["dest_path"]).write_bytes(b"ZIP!")
                return {"downloaded_bytes": 4, "total_bytes": 4, "source_mode": "direct"}

            with (
                patch.object(svc, "release_dir_occupations"),
                patch("gab.services.updater.fetch_latest_github_release", return_value=fake_rel),
                patch("gab.services.updater.download_github_release_asset", side_effect=fake_download),
                patch("gab.services.updater.safe_extract_zip") as mock_extract,
                patch.object(UpdaterService, "safe_extract_and_merge"),
                patch("gab.services.updater.config_manager.patch_tool_fields"),
                patch("gab.services.updater.config_manager.save_tool"),
                patch("gab.services.updater.config_manager.save"),
                patch("gab.services.updater.runner_service.emit_system_log"),
            ):
                svc._run_github_release_update(tool)
            mock_extract.assert_called_once()
            self.assertTrue(mock_extract.call_args.kwargs.get("verify_crc"))
            self.assertEqual(svc.get_tool_update_progress(tool.id)["status"], "completed")

    def test_release_update_cancellation_cleans_temp_and_skips_dir_occupation(self):
        import threading
        from gab.services.github_release_client import DownloadCancelledError
        from gab.services.updater import UpdaterService as _UpdaterService

        svc = _UpdaterService()
        started_ev = threading.Event()
        temp_paths = []

        with tempfile.TemporaryDirectory() as tmp:
            tool = ToolConfig(
                id="t_upd_cancel",
                name="CancelTool",
                adapter_id="generic",
                root_dir=tmp,
                update=UpdateConfig(
                    method=UpdateMethod.GITHUB_RELEASE,
                    github_repo="owner/repo",
                    current_version="v1.0.0",
                ),
            )
            fake_rel = {
                "found": True,
                "source": "api",
                "tag_name": "v1.2.0",
                "assets": [
                    {
                        "name": "CancelTool-win-x64.zip",
                        "browser_download_url": "https://example.com/cancel.zip",
                        "size": 1024,
                    }
                ],
            }

            def fake_download(**kwargs):
                dest = Path(kwargs["dest_path"])
                temp_paths.append(dest)
                dest.write_bytes(b"partial")
                started_ev.set()
                cancel_ev = kwargs["cancel_event"]
                assert cancel_ev is not None
                assert cancel_ev.wait(timeout=3.0), "cancel_event 未被置位"
                raise DownloadCancelledError("更新已取消")

            with (
                patch("gab.services.updater.config_manager.get_tool", return_value=tool),
                patch("gab.services.updater.config_manager.list_tools", return_value=[tool]),
                patch("gab.services.updater.config_manager.list_processes", return_value=[]),
                patch("gab.services.updater.runner_service.find_root_conflict", return_value=None),
                patch("gab.services.updater.runner_service.emit_system_log"),
                patch("gab.services.updater.runner_service.broadcast_event"),
                patch.object(svc, "release_dir_occupations") as mock_release_occ,
                patch.object(UpdaterService, "safe_extract_and_merge") as mock_merge,
                patch("gab.services.updater.fetch_latest_github_release", return_value=fake_rel),
                patch("gab.services.updater.download_github_release_asset", side_effect=fake_download),
            ):
                res = svc.execute_tool_update(tool)
                self.assertTrue(res["success"])
                self.assertTrue(started_ev.wait(timeout=3.0))

                cancel_res = svc.cancel_tool_update(tool.id)
                self.assertTrue(cancel_res["success"])
                self.assertEqual(cancel_res["status"], "cancelling")

                deadline = time.time() + 3.0
                while time.time() < deadline:
                    prog = svc.get_tool_update_progress(tool.id)
                    if prog.get("status") == "cancelled":
                        break
                    time.sleep(0.05)

                final_prog = svc.get_tool_update_progress(tool.id)
                self.assertEqual(final_prog["status"], "cancelled")
                self.assertEqual(svc.list_active_update_tasks(), {})
                mock_release_occ.assert_not_called()
                mock_merge.assert_not_called()
                for p in temp_paths:
                    self.assertFalse(p.exists(), "取消后临时下载文件未被清理")

    def test_concurrent_root_dir_update_blocked_and_sibling_version_synced(self):
        from gab.services.updater import UpdaterService as _UpdaterService

        svc = _UpdaterService()
        with tempfile.TemporaryDirectory() as tmp:
            t1 = ToolConfig(
                id="t_sib_1",
                name="SharedToolA",
                game_id="g1",
                adapter_id="generic",
                root_dir=tmp,
                update=UpdateConfig(
                    method=UpdateMethod.GITHUB_RELEASE,
                    github_repo="owner/repo",
                    current_version="v1.0.0",
                ),
            )
            t2 = ToolConfig(
                id="t_sib_2",
                name="SharedToolB",
                game_id="g2",
                adapter_id="generic",
                root_dir=tmp,
                update=UpdateConfig(
                    method=UpdateMethod.GITHUB_RELEASE,
                    github_repo="owner/repo",
                    current_version="v1.0.0",
                ),
            )
            saved_tools = {}

            def fake_save_tool(t):
                saved_tools[t.id] = t

            with (
                patch("gab.services.updater.config_manager.list_tools", return_value=[t1, t2]),
                patch("gab.services.updater.config_manager.list_processes", return_value=[]),
                patch("gab.services.updater.config_manager.save_tool", side_effect=fake_save_tool),
                patch("gab.services.updater.runner_service.find_root_conflict", return_value=None),
                patch("gab.services.updater.runner_service.broadcast_event"),
            ):
                # 模拟 t1 已处于活跃下载态，t2 指向同一 root_dir 必须被互斥拦截
                svc._set_task_state(
                    t1.id,
                    {"status": "downloading", "percent": 40, "message": "下载中", "cancellable": True},
                    tool=t1,
                    broadcast=False,
                )
                blocked = svc.execute_tool_update(t2)
                self.assertFalse(blocked["success"])
                self.assertIn("已在更新中", blocked["error"])

                # 覆盖阶段 cancellable=False 必须拒绝取消
                svc._update_task_fields(t1.id, {"status": "extracting", "cancellable": False}, broadcast=False)
                with patch("gab.services.updater.config_manager.get_tool", return_value=t2):
                    deny = svc.cancel_tool_update(t2.id)
                    self.assertFalse(deny["success"])
                    self.assertIn("覆盖安装阶段", deny["error"])

                # 版本同步应同步到兄弟工具，且不污染其名称与 game_id
                t1.update.current_version = "v2.0.0"
                t1.update.latest_version = "v2.0.0"
                svc._sync_sibling_versions(t1)
                self.assertEqual(saved_tools["t_sib_1"].update.current_version, "v2.0.0")
                self.assertEqual(saved_tools["t_sib_2"].update.current_version, "v2.0.0")
                self.assertEqual(saved_tools["t_sib_2"].name, "SharedToolB")
                self.assertEqual(saved_tools["t_sib_2"].game_id, "g2")

    def test_update_method_dispatch_respects_explicit_method(self):
        from gab.services.updater import UpdaterService as _UpdaterService

        svc = _UpdaterService()
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / ".git").mkdir()
            tool_release = ToolConfig(
                id="t_disp_rel",
                name="ReleasePreferred",
                root_dir=tmp,
                update=UpdateConfig(
                    method=UpdateMethod.GITHUB_RELEASE,
                    github_repo="owner/repo",
                    builtin_updater_cmd="updater.exe",
                ),
            )
            self.assertEqual(svc._resolve_execution_strategy(tool_release, tmp), "github_release")

            tool_git = ToolConfig(
                id="t_disp_git",
                name="GitPreferred",
                root_dir=tmp,
                update=UpdateConfig(
                    method=UpdateMethod.GIT_PULL,
                    github_repo="owner/repo",
                    builtin_updater_cmd="updater.exe",
                ),
            )
            self.assertEqual(svc._resolve_execution_strategy(tool_git, tmp), "git_pull")

            tool_builtin = ToolConfig(
                id="t_disp_bi",
                name="BuiltinPreferred",
                root_dir=tmp,
                update=UpdateConfig(
                    method=UpdateMethod.BUILTIN,
                    github_repo="owner/repo",
                    builtin_updater_cmd="updater.exe",
                ),
            )
            self.assertEqual(svc._resolve_execution_strategy(tool_builtin, tmp), "builtin")

    def test_adapter_cli_options_preserve_label_and_deduplicate_same_alias(self):
        from gab.adapters.registry import adapter_registry
        from tests.adapter_fixtures import use_sample_adapters_in_registry

        with use_sample_adapters_in_registry():
            zzz = adapter_registry.get_adapter_exact("zzzauto")
            self.assertIsNotNone(zzz)
            assert zzz is not None

            summary = zzz.get_summary()
            self.assertTrue(summary.get("cli_presets"))
            cli_options = summary.get("cli_options") or []
            by_flag = {opt["flag"]: opt for opt in cli_options}
            self.assertIn("-o", by_flag)
            self.assertEqual(by_flag["-o"].get("label"), "运行一条龙")
            self.assertTrue(by_flag["-o"].get("default"))
            self.assertIn("--hibernate", by_flag)
            self.assertEqual(by_flag["--hibernate"].get("display"), "--hibernate")
            self.assertEqual(by_flag["--hibernate"].get("label"), "完成后休眠")

            inspected = zzz.inspect_cli_options(run_probe=False)
            inspected_by_flag = {opt["flag"]: opt for opt in inspected["options"]}
            self.assertEqual(inspected_by_flag["--hibernate"]["display"], "--hibernate")
            self.assertEqual(inspected_by_flag["--hibernate"]["label"], "完成后休眠")
