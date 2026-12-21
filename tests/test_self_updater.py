# -*- coding: utf-8 -*-
"""GAB 自身版本检测与便携版平滑升级单元测试。"""

import hashlib
import io
import json
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from gab.api.server import app
from gab.services.github_release_client import (
    download_github_release_asset,
    fetch_latest_github_release,
)
from gab.services.self_updater import APP_SERVER_EXE_NAME, SelfUpdaterService


def _make_zip_bytes(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for arcname, data in entries.items():
            zf.writestr(arcname, data)
    return buf.getvalue()


class TestGabSelfUpdater(unittest.TestCase):
    def test_check_self_update_compares_version_and_caches(self):
        svc = SelfUpdaterService()
        fake_rel = {
            "found": True,
            "tag_name": "v9.9.0",
            "release_url": "https://github.com/qq1462112979-prog/GameAutomationBox/releases/tag/v9.9.0",
            "release_notes": "新增功能与修复",
            "published_at": "2026-11-30T00:00:00Z",
            "assets": [
                {
                    "name": "GameAutomationBox_v9.9.0.zip",
                    "browser_download_url": "https://github.com/qq1462112979-prog/GameAutomationBox/releases/download/v9.9.0/GameAutomationBox_v9.9.0.zip",
                    "size": 10 * 1024 * 1024,
                }
            ],
        }
        with (
            patch.object(svc, "get_current_version", return_value="0.5.3"),
            patch.object(svc, "is_portable_install", return_value=True),
            patch("gab.services.self_updater.fetch_latest_github_release", return_value=fake_rel) as mock_fetch,
        ):
            res = svc.check_self_update(force=True)
            self.assertTrue(res["success"])
            self.assertTrue(res["has_update"])
            self.assertEqual(res["latest_version"], "v9.9.0")
            self.assertTrue(res["is_portable"])
            self.assertEqual(res["recommended_asset"]["name"], "GameAutomationBox_v9.9.0.zip")

            cached = svc.check_self_update(force=False)
            self.assertEqual(cached["latest_version"], "v9.9.0")
            mock_fetch.assert_called_once()

    def test_prepare_portable_payload_strips_single_root_removes_data_and_blocks_zip_slip(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            good_zip = tmp_dir / "gab.zip"
            good_zip.write_bytes(
                _make_zip_bytes(
                    {
                        "GameAutomationBox_v0.6.0/GameAutomationBox_Server.exe": b"MZ_NEW",
                        "GameAutomationBox_v0.6.0/data/gab_config.json": b'{"overwrite": true}',
                        "GameAutomationBox_v0.6.0/data/adapters/new.yml": b"x: 1",
                        "GameAutomationBox_v0.6.0/tools/README.txt": b"readme",
                        "GameAutomationBox_v0.6.0/bin/GameAutomationBox.exe": b"TAURI_NEW",
                    }
                )
            )
            extract_dir = tmp_dir / "ext"
            src_dir = Path(SelfUpdaterService.prepare_portable_payload(str(good_zip), str(extract_dir)))
            self.assertTrue((src_dir / APP_SERVER_EXE_NAME).is_file())
            self.assertTrue((src_dir / "bin" / "GameAutomationBox.exe").is_file())
            self.assertFalse((src_dir / "data").exists(), "必须删除更新包内空 data/ 以免覆盖用户配置")
            self.assertFalse((src_dir / "tools").exists(), "必须删除更新包内 tools/ 以免干扰本地托管脚本")

            bad_zip = tmp_dir / "bad.zip"
            bad_zip.write_bytes(_make_zip_bytes({"../../evil.txt": b"bad"}))
            with self.assertRaises(RuntimeError):
                SelfUpdaterService.prepare_portable_payload(str(bad_zip), str(tmp_dir / "ext_bad"))

    def test_start_self_upgrade_guards_source_mode_and_active_tasks(self):
        svc = SelfUpdaterService()
        with patch.object(svc, "_has_active_tasks", return_value=True):
            res_busy = svc.start_self_upgrade()
            self.assertFalse(res_busy["success"])
            self.assertIn("正在运行", res_busy["error"])

        with (
            patch.object(svc, "_has_active_tasks", return_value=False),
            patch.object(svc, "is_portable_install", return_value=False),
            patch.object(svc, "is_git_source_install", return_value=False),
        ):
            res_src = svc.start_self_upgrade()
            self.assertFalse(res_src["success"])
            self.assertTrue(res_src.get("portable_required"))

    def test_start_self_upgrade_sets_checking_status_and_allows_retry(self):
        import threading

        svc = SelfUpdaterService()
        with (
            patch.object(svc, "_has_active_tasks", return_value=False),
            patch.object(svc, "is_portable_install", return_value=True),
            patch.object(svc, "get_cached_check", return_value=None),
        ):
            with patch.object(
                svc,
                "check_self_update",
                return_value={"has_update": False, "error": "已是最新版本"},
            ) as mock_check:
                res = svc.start_self_upgrade()
                self.assertFalse(res["success"])
                self.assertEqual(svc.get_status()["task"]["status"], "idle")
                self.assertEqual(mock_check.call_count, 1)

            entered = threading.Event()
            release = threading.Event()

            def slow_check(force=True):
                entered.set()
                release.wait(timeout=2.0)
                return {"has_update": False, "error": "已是最新版本"}

            with patch.object(svc, "check_self_update", side_effect=slow_check) as mock_slow:
                results = {}

                def run_first():
                    results["first"] = svc.start_self_upgrade()

                t = threading.Thread(target=run_first)
                t.start()
                self.assertTrue(entered.wait(timeout=2.0))
                res_dup = svc.start_self_upgrade()
                self.assertFalse(res_dup["success"])
                self.assertIn("已在后台进行中", res_dup["error"])
                release.set()
                t.join(timeout=3.0)
                self.assertEqual(mock_slow.call_count, 1)
            self.assertEqual(svc.get_status()["task"]["status"], "idle")

    def test_download_worker_restores_current_txt_on_relaunch_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "GAB_Portable"
            old_ver_dir = root / "versions" / "v0.6.1"
            old_ver_dir.mkdir(parents=True)
            (old_ver_dir / APP_SERVER_EXE_NAME).write_bytes(b"OLD_SERVER")
            (root / "GameAutomationBox.exe").write_bytes(b"OLD_LAUNCHER")
            (root / "current.txt").write_text("v0.6.1\n", encoding="utf-8")

            zip_bytes = _make_zip_bytes(
                {
                    "GameAutomationBox_v0.6.2/GameAutomationBox.exe": b"NEW_LAUNCHER",
                    "GameAutomationBox_v0.6.2/versions/v0.6.2/GameAutomationBox_Server.exe": b"NEW_SERVER",
                }
            )

            def fake_download(**kwargs):
                Path(kwargs["dest_path"]).write_bytes(zip_bytes)
                return {"downloaded_bytes": len(zip_bytes), "total_bytes": len(zip_bytes), "source_mode": "direct"}

            def fail_popen(*args, **kwargs):
                raise OSError("relaunch failed")

            svc = SelfUpdaterService()
            fake_runner = SimpleNamespace(
                emit_system_log=lambda *a, **kw: None,
            )
            with (
                patch("gab.services.self_updater.get_app_base_dir", return_value=root),
                patch("gab.services.self_updater.get_runtime_dir", return_value=old_ver_dir),
                patch("gab.services.self_updater.get_network_config", return_value={"proxies": {}, "mirror_prefix": ""}),
                patch.object(svc, "is_versioned_install", return_value=True),
                patch("gab.services.self_updater.download_github_release_asset", side_effect=fake_download),
                patch("gab.services.runner.runner_service", fake_runner),
            ):
                svc._download_and_apply_worker(
                    download_url="https://example.com/gab.zip",
                    asset_name="GameAutomationBox_v0.6.2.zip",
                    target_ver="v0.6.2",
                    popen_fn=fail_popen,
                    shutdown_fn=lambda **kw: None,
                )
            self.assertEqual((root / "current.txt").read_text(encoding="utf-8"), "v0.6.1\n")
            self.assertEqual(svc.get_status()["task"]["status"], "failed")

    def test_self_update_api_routes_and_local_guard(self):
        local_client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 51000))
        r_status = local_client.get("/api/system/self-update/status")
        self.assertEqual(r_status.status_code, 200)
        self.assertTrue(r_status.json()["success"])
        self.assertIn("current_version", r_status.json())

        with patch(
            "gab.api.routers.system.self_updater_service.check_self_update",
            return_value={"success": True, "current_version": "0.5.3", "latest_version": "v0.5.4", "has_update": True},
        ):
            r_check = local_client.get("/api/system/self-update/check?force=true")
            self.assertEqual(r_check.status_code, 200)
            self.assertEqual(r_check.json()["latest_version"], "v0.5.4")

        with patch(
            "gab.api.routers.system.self_updater_service.start_self_upgrade",
            return_value={"success": True, "target_version": "v0.5.4"},
        ):
            r_apply = local_client.post("/api/system/self-update/apply")
            self.assertEqual(r_apply.status_code, 200)
            self.assertTrue(r_apply.json()["success"])

        from gab.core.config import config_manager
        remote_client = TestClient(app, base_url="http://192.168.1.50", client=("192.168.1.50", 51000))
        with patch.object(config_manager.config.remote, "require_pin", False):
            r_remote_apply = remote_client.post("/api/system/self-update/apply")
        self.assertEqual(r_remote_apply.status_code, 403)
        self.assertEqual(json.loads(r_remote_apply.text)["detail"], "仅允许本机桌面客户端访问该接口")

    def test_github_release_403_plus_web_404_preserves_error(self):
        fake_403 = SimpleNamespace(status_code=403, text="rate limit", headers={})
        fake_404 = SimpleNamespace(status_code=404, text="Not Found", headers={})

        with patch("gab.services.github_release_client.github_get", side_effect=[fake_403, fake_404]):
            res_err = fetch_latest_github_release("owner/private-repo", {"proxies": {}})
            self.assertFalse(res_err["found"])
            self.assertFalse(res_err["no_releases"])
            self.assertIn("403", res_err["error"])

    def test_check_self_update_preserves_api_url_and_source(self):
        svc = SelfUpdaterService()
        fake_rel = {
            "found": True,
            "source": "api",
            "tag_name": "v0.6.1",
            "release_url": "https://github.com/qq1462112979-prog/GameAutomationBox/releases/tag/v0.6.1",
            "release_notes": "notes",
            "published_at": "2026-12-03T06:44:22Z",
            "assets": [
                {
                    "name": "GameAutomationBox_v0.6.1.zip",
                    "url": "https://api.github.com/repos/qq1462112979-prog/GameAutomationBox/releases/assets/825921702",
                    "browser_download_url": "https://github.com/qq1462112979-prog/GameAutomationBox/releases/download/v0.6.1/GameAutomationBox_v0.6.1.zip",
                    "size": 2048,
                }
            ],
        }
        with (
            patch.object(svc, "get_current_version", return_value="0.6.0"),
            patch.object(svc, "is_portable_install", return_value=True),
            patch("gab.services.self_updater.fetch_latest_github_release", return_value=fake_rel),
        ):
            res = svc.check_self_update(force=True)
            self.assertTrue(res["has_update"])
            self.assertEqual(res["source"], "api")
            self.assertEqual(
                res["recommended_asset"]["api_url"],
                "https://api.github.com/repos/qq1462112979-prog/GameAutomationBox/releases/assets/825921702",
            )
            self.assertEqual(res["recommended_asset"]["size"], 2048)

    def test_download_github_release_asset_handles_private_api_redirect_and_fallback(self):
        class _FakeResp:
            def __init__(self, status_code: int, headers: dict, chunks: list[bytes]):
                self.status_code = status_code
                self.headers = headers
                self._chunks = chunks
                self.closed = False

            def iter_content(self, chunk_size: int = 1024):
                return iter(self._chunks)

            def close(self):
                self.closed = True

        seen_calls = []

        def _fake_req(url, headers, proxies, timeout=20, stream=False, allow_redirects=True):
            seen_calls.append((url, dict(headers), allow_redirects))
            if "api.github.com" in url:
                return _FakeResp(
                    302,
                    {"location": "https://release-assets.githubusercontent.com/signed-zip?sig=abc"},
                    [],
                )
            if "release-assets.githubusercontent.com" in url:
                return _FakeResp(200, {"content-length": "6"}, [b"PK\x03", b"\x04ok"])
            return _FakeResp(404, {}, [])

        with tempfile.TemporaryDirectory() as tmp:
            # 镜像与直连 404 后自动回退至 API 资产通道，并两段式跟随预签名重定向（避免向签名链接透传 Authorization）
            seen_calls.clear()
            dest_api = Path(tmp) / "api.zip"
            progress_events = []
            with (
                patch("gab.services.github_release_client.resolve_github_auth_token", return_value="tok_456"),
                patch("gab.services.github_release_client._request_with_proxy_fallback", side_effect=_fake_req),
            ):
                res2 = download_github_release_asset(
                    browser_download_url="https://github.com/owner/repo/releases/download/v0.6.1/app.zip",
                    dest_path=str(dest_api),
                    net_cfg={"proxies": {}, "mirror_prefix": "https://ghfast.top/"},
                    api_asset_url="https://api.github.com/repos/owner/repo/releases/assets/99",
                    release_source="api",
                    on_progress=lambda got, total: progress_events.append((got, total)),
                )
            self.assertEqual(res2["source_mode"], "api")
            self.assertEqual(dest_api.read_bytes(), b"PK\x03\x04ok")
            self.assertEqual(progress_events[-1], (6, 6))
            self.assertTrue(seen_calls[0][0].startswith("https://ghfast.top/"))
            self.assertTrue(seen_calls[1][0].startswith("https://github.com/"))
            self.assertIn("api.github.com", seen_calls[2][0])
            self.assertEqual(seen_calls[2][1].get("Authorization"), "Bearer tok_456")
            self.assertFalse(seen_calls[2][2])
            self.assertIn("release-assets.githubusercontent.com", seen_calls[3][0])
            self.assertNotIn("Authorization", seen_calls[3][1])

            # 无令牌时保留原始 404 并附带私有仓库提示
            dest_fail = Path(tmp) / "fail.zip"
            with (
                patch("gab.services.github_release_client.resolve_github_auth_token", return_value=""),
                patch("gab.services.github_release_client._request_with_proxy_fallback", side_effect=_fake_req),
            ):
                with self.assertRaises(RuntimeError) as ctx:
                    download_github_release_asset(
                        browser_download_url="https://github.com/owner/repo/releases/download/v0.6.1/app.zip",
                        dest_path=str(dest_fail),
                        net_cfg={"proxies": {}, "mirror_prefix": ""},
                        api_asset_url="https://api.github.com/repos/owner/repo/releases/assets/99",
                        release_source="api",
                    )
                self.assertIn("404", str(ctx.exception))
                self.assertIn("GITHUB_TOKEN", str(ctx.exception))
                self.assertFalse(dest_fail.exists())

    def test_download_github_release_asset_rejects_truncated_stream(self):
        class _FakeResp:
            def __init__(self, status_code: int, headers: dict, chunks: list[bytes]):
                self.status_code = status_code
                self.headers = headers
                self._chunks = chunks
                self.closed = False

            def iter_content(self, chunk_size: int = 1024):
                return iter(self._chunks)

            def close(self):
                self.closed = True

        with tempfile.TemporaryDirectory() as tmp:
            dest_header = Path(tmp) / "trunc_header.zip"
            resp_header = _FakeResp(200, {"content-length": "10"}, [b"1234"])
            with patch("gab.services.github_release_client._request_with_proxy_fallback", return_value=resp_header):
                with self.assertRaises(RuntimeError) as ctx_header:
                    download_github_release_asset(
                        browser_download_url="https://example.com/a.zip",
                        dest_path=str(dest_header),
                        net_cfg={"proxies": {}, "mirror_prefix": ""},
                    )
            self.assertIn("不完整", str(ctx_header.exception))
            self.assertFalse(dest_header.exists())

            dest_size = Path(tmp) / "trunc_size.zip"
            resp_size = _FakeResp(200, {}, [b"1234"])
            with patch("gab.services.github_release_client._request_with_proxy_fallback", return_value=resp_size):
                with self.assertRaises(RuntimeError):
                    download_github_release_asset(
                        browser_download_url="https://example.com/b.zip",
                        dest_path=str(dest_size),
                        net_cfg={"proxies": {}, "mirror_prefix": ""},
                        expected_size=10,
                    )
            self.assertFalse(dest_size.exists())

    def test_verify_zip_sha256_accepts_valid_and_rejects_mismatch(self):
        with tempfile.TemporaryDirectory() as tmp:
            zpath = Path(tmp) / "GameAutomationBox_v0.6.2.zip"
            zpath.write_bytes(b"sample_zip_bytes")
            digest = hashlib.sha256(b"sample_zip_bytes").hexdigest()

            SelfUpdaterService.verify_zip_sha256(
                zpath,
                f"{digest}  GameAutomationBox_v0.6.2.zip\n",
                "GameAutomationBox_v0.6.2.zip",
            )
            with self.assertRaises(RuntimeError):
                SelfUpdaterService.verify_zip_sha256(
                    zpath,
                    f"{'0' * 64}  GameAutomationBox_v0.6.2.zip\n",
                    "GameAutomationBox_v0.6.2.zip",
                )

    def test_resolve_versioned_payload_and_apply_versioned_staging_preserves_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "GAB_Portable"
            old_ver_dir = root / "versions" / "v0.6.1"
            old_ver_dir.mkdir(parents=True)
            (old_ver_dir / APP_SERVER_EXE_NAME).write_bytes(b"OLD_SERVER")
            (root / "GameAutomationBox.exe").write_bytes(b"OLD_LAUNCHER")
            (root / "current.txt").write_text("v0.6.1\n", encoding="utf-8")
            data_cfg = root / "data" / "gab_config.json"
            data_cfg.parent.mkdir(parents=True)
            data_cfg.write_text('{"keep_me": true}', encoding="utf-8")

            zip_file = Path(tmp) / "GameAutomationBox_v0.6.2.zip"
            zip_file.write_bytes(
                _make_zip_bytes(
                    {
                        "GameAutomationBox_v0.6.2/GameAutomationBox.exe": b"NEW_LAUNCHER",
                        "GameAutomationBox_v0.6.2/current.txt": b"v0.6.2\n",
                        "GameAutomationBox_v0.6.2/data/gab_config.json": b'{"keep_me": false}',
                        "GameAutomationBox_v0.6.2/versions/v0.6.2/GameAutomationBox_Server.exe": b"NEW_SERVER",
                        "GameAutomationBox_v0.6.2/versions/v0.6.2/bin/GameAutomationBox.exe": b"NEW_TAURI",
                    }
                )
            )
            src_dir = Path(SelfUpdaterService.prepare_portable_payload(str(zip_file), str(Path(tmp) / "ext")))
            payload_dir, new_launcher, is_ver = SelfUpdaterService.resolve_versioned_payload(src_dir)
            self.assertTrue(is_ver)
            self.assertIsNotNone(new_launcher)

            target_dir, relaunch_exe = SelfUpdaterService.apply_versioned_staging(
                payload_dir=payload_dir,
                new_launcher=new_launcher,
                target_ver="v0.6.2",
                base_dir=root,
                current_runtime_dir=old_ver_dir,
            )
            self.assertEqual(target_dir.name, "v0.6.2")
            self.assertEqual(relaunch_exe, root / "GameAutomationBox.exe")
            self.assertEqual((target_dir / APP_SERVER_EXE_NAME).read_bytes(), b"NEW_SERVER")
            self.assertEqual((root / "GameAutomationBox.exe").read_bytes(), b"NEW_LAUNCHER")
            self.assertEqual((root / "current.txt").read_text(encoding="utf-8").strip(), "v0.6.2")
            self.assertEqual(data_cfg.read_text(encoding="utf-8"), '{"keep_me": true}')

    def test_cleanup_old_versions_retains_active_and_previous_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            versions = root / "versions"
            v1 = versions / "v0.6.0"
            v2 = versions / "v0.6.1"
            v3 = versions / "v0.6.2"
            stale_tmp = versions / ".staging_abc"
            for idx, d in enumerate((v1, v2, v3, stale_tmp), start=1):
                d.mkdir(parents=True)
                (d / APP_SERVER_EXE_NAME).write_bytes(b"MZ")
                os.utime(d, (1700000000 + idx * 100, 1700000000 + idx * 100))

            (root / "GameAutomationBox.exe").write_bytes(b"L")
            (root / "current.txt").write_text("v0.6.2\n", encoding="utf-8")

            with (
                patch.object(SelfUpdaterService, "is_versioned_install", return_value=True),
                patch("gab.services.self_updater.get_app_base_dir", return_value=root),
                patch("gab.services.self_updater.get_runtime_dir", return_value=v3),
            ):
                removed = SelfUpdaterService.cleanup_old_versions(max_keep=2)
                self.assertGreaterEqual(removed, 2)
                self.assertFalse(stale_tmp.exists())
                self.assertFalse(v1.exists())
                self.assertTrue(v2.exists())
                self.assertTrue(v3.exists())

                # 默认策略 (max_keep=1) 仅保留当前运行版本，自动清理旧版本目录
                self.assertTrue(SelfUpdaterService.has_stale_versions())
                removed_default = SelfUpdaterService.cleanup_old_versions()
                self.assertEqual(removed_default, 1)
                self.assertFalse(v2.exists())
                self.assertTrue(v3.exists())
                self.assertFalse(SelfUpdaterService.has_stale_versions())

    def test_win_utils_versioned_layout_separates_root_and_runtime_dir(self):
        from gab.core import win_utils

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "GAB_App"
            ver_dir = root / "versions" / "v0.6.2"
            ver_dir.mkdir(parents=True)
            server_exe = ver_dir / APP_SERVER_EXE_NAME
            launcher_exe = root / "GameAutomationBox.exe"
            server_exe.write_bytes(b"MZ")
            launcher_exe.write_bytes(b"MZ")

            with (
                patch.object(win_utils, "is_frozen_app", return_value=True),
                patch.object(sys, "executable", str(server_exe)),
            ):
                self.assertEqual(win_utils.get_runtime_dir(), ver_dir.resolve())
                self.assertEqual(win_utils.get_app_base_dir(), root.resolve())
                cmd_launcher, args_launcher = win_utils.build_self_launch_command(["--tray"], prefer_launcher=True)
                self.assertEqual(Path(cmd_launcher).resolve(), launcher_exe.resolve())
                self.assertEqual(args_launcher, ["--tray"])
                cmd_direct, _ = win_utils.build_self_launch_command(["--elevated-child"], prefer_launcher=False)
                self.assertEqual(Path(cmd_direct).resolve(), server_exe.resolve())

    def test_git_source_update_check_pull_and_worker_sync_deps(self):
        import shutil
        import subprocess
        from gab.services.git_source_updater import apply_git_source_pull, check_git_source_update

        if not shutil.which("git"):
            self.skipTest("系统未安装 git，跳过 Git 源码更新集成测试")

        def _git(cwd: Path, *args: str) -> str:
            res = subprocess.run(
                ["git", *args],
                cwd=str(cwd),
                capture_output=True,
                text=True,
                encoding="utf-8",
                check=True,
            )
            return res.stdout.strip()

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            remote_bare = tmp_dir / "remote.git"
            seed = tmp_dir / "seed"
            local = tmp_dir / "local"

            _git(tmp_dir, "init", "--bare", str(remote_bare))
            _git(tmp_dir, "clone", str(remote_bare), str(seed))
            _git(seed, "config", "user.email", "test@example.com")
            _git(seed, "config", "user.name", "GAB Test")
            _git(seed, "checkout", "-b", "main")
            (seed / "run_gab.py").write_text("print('v1')\n", encoding="utf-8")
            (seed / "requirements.txt").write_text("fastapi>=0.115.0,<1.0\n", encoding="utf-8")
            (seed / "package.json").write_text('{"version": "0.7.2"}\n', encoding="utf-8")
            _git(seed, "add", ".")
            _git(seed, "commit", "-m", "init gab")
            _git(seed, "push", "-u", "origin", "main")
            _git(remote_bare, "symbolic-ref", "HEAD", "refs/heads/main")

            _git(tmp_dir, "clone", str(remote_bare), str(local))
            _git(local, "config", "user.email", "test@example.com")
            _git(local, "config", "user.name", "GAB Test")

            # 远端推送新提交（含 requirements.txt 与 src-tauri/ 变更）
            (seed / "requirements.txt").write_text("fastapi>=0.115.0,<1.0\nhttpx>=0.27.0,<1.0\n", encoding="utf-8")
            (seed / "src-tauri").mkdir()
            (seed / "src-tauri" / "lib.rs").write_text("// updated\n", encoding="utf-8")
            _git(seed, "add", ".")
            _git(seed, "commit", "-m", "feat: bump deps and desktop")
            _git(seed, "push", "origin", "main")

            chk = check_git_source_update(local, "0.7.2", {"proxies": {}}, "qq1462112979-prog/GameAutomationBox")
            self.assertTrue(chk["success"])
            self.assertTrue(chk["has_update"])
            self.assertTrue(chk["is_git_source"])
            self.assertEqual(chk["git_info"]["behind"], 1)
            self.assertTrue(chk["git_info"]["requirements_changed"])
            self.assertTrue(chk["git_info"]["desktop_changed"])

            # 本地有脏改动时必须拒绝拉取
            (local / "run_gab.py").write_text("print('dirty')\n", encoding="utf-8")
            with self.assertRaises(RuntimeError):
                apply_git_source_pull(local, {"proxies": {}})

            # 还原脏改动后测试完整 SelfUpdaterService Git 升级闭环
            _git(local, "checkout", "--", "run_gab.py")
            svc = SelfUpdaterService()
            launched = []
            shutdowns = []
            fake_wm = SimpleNamespace(close=lambda: None, _frontend_proc=None)
            fake_tray = SimpleNamespace(stop=lambda: None)

            with (
                patch("gab.services.self_updater.get_app_base_dir", return_value=local),
                patch("gab.services.git_source_updater.is_git_source_repo", return_value=True),
                patch("gab.services.self_updater.is_git_source_repo", return_value=True),
                patch.object(svc, "is_portable_install", return_value=False),
                patch.object(svc, "_has_active_tasks", return_value=False),
                patch.object(svc, "get_current_version", return_value="0.7.2"),
                patch("gab.services.self_updater.build_self_launch_command", return_value=("pythonw.exe", ["run_gab.py", "--sync-deps"])),
                patch("gab.services.runner.runner_service", SimpleNamespace(emit_system_log=lambda *a, **kw: None)),
                patch("gab.services.tray_service.tray_service", fake_tray),
                patch("gab.services.window_manager.window_manager", fake_wm),
            ):
                svc._git_source_upgrade_worker(
                    target_ver=chk["latest_version"],
                    popen_fn=lambda cmd, **kw: launched.append((cmd, kw)),
                    shutdown_fn=lambda **kw: shutdowns.append(kw),
                )

            self.assertEqual(len(launched), 1)
            self.assertEqual(len(shutdowns), 1)
            self.assertIn("--sync-deps", launched[0][0])
            self.assertIn("httpx", (local / "requirements.txt").read_text(encoding="utf-8"))
            self.assertEqual(svc.get_status()["task"]["status"], "applying")


if __name__ == "__main__":
    unittest.main()

