# -*- coding: utf-8 -*-
"""GAB 自身版本检测与便携版平滑升级单元测试。"""

import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from gab.api.server import app
from gab.services.github_release_client import fetch_latest_github_release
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
                        "GameAutomationBox_v0.6.0/bin/GameAutomationBox.exe": b"TAURI_NEW",
                    }
                )
            )
            extract_dir = tmp_dir / "ext"
            src_dir = Path(SelfUpdaterService.prepare_portable_payload(str(good_zip), str(extract_dir)))
            self.assertTrue((src_dir / APP_SERVER_EXE_NAME).is_file())
            self.assertTrue((src_dir / "bin" / "GameAutomationBox.exe").is_file())
            self.assertFalse((src_dir / "data").exists(), "必须删除更新包内空 data/ 以免覆盖用户配置")

            bad_zip = tmp_dir / "bad.zip"
            bad_zip.write_bytes(_make_zip_bytes({"../../evil.txt": b"bad"}))
            with self.assertRaises(RuntimeError):
                SelfUpdaterService.prepare_portable_payload(str(bad_zip), str(tmp_dir / "ext_bad"))

    def test_build_windows_apply_script_is_ascii_and_excludes_data(self):
        script = SelfUpdaterService.build_windows_apply_script(
            src_dir=r"C:\Temp\src",
            target_dir=r"D:\GAB_Prod",
            current_pid=12345,
            relaunch_exe=r"D:\GAB_Prod\GameAutomationBox_Server.exe",
            temp_root=r"C:\Temp",
        )
        script.encode("ascii")
        self.assertIn("/XD data", script)
        self.assertIn("12345", script)
        self.assertIn("GameAutomationBox_Server.exe", script)

    def test_start_self_upgrade_guards_source_mode_and_active_tasks(self):
        svc = SelfUpdaterService()
        with patch.object(svc, "_has_active_tasks", return_value=True):
            res_busy = svc.start_self_upgrade()
            self.assertFalse(res_busy["success"])
            self.assertIn("正在运行", res_busy["error"])

        with (
            patch.object(svc, "_has_active_tasks", return_value=False),
            patch.object(svc, "is_portable_install", return_value=False),
        ):
            res_src = svc.start_self_upgrade()
            self.assertFalse(res_src["success"])
            self.assertTrue(res_src.get("portable_required"))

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

        remote_client = TestClient(app, base_url="http://192.168.1.50", client=("192.168.1.50", 51000))
        r_remote_apply = remote_client.post("/api/system/self-update/apply")
        self.assertEqual(r_remote_apply.status_code, 403)
        self.assertEqual(json.loads(r_remote_apply.text)["detail"], "仅允许本机桌面客户端访问该接口")

    def test_github_release_403_plus_web_404_preserves_error_and_uses_gh_fallback(self):
        fake_403 = SimpleNamespace(status_code=403, text="rate limit", headers={})
        fake_404 = SimpleNamespace(status_code=404, text="Not Found", headers={})

        with (
            patch("gab.services.github_release_client.github_get", side_effect=[fake_403, fake_404]),
            patch("gab.services.github_release_client._fetch_release_via_gh_cli", return_value=None),
        ):
            res_err = fetch_latest_github_release("owner/private-repo", {"proxies": {}})
            self.assertFalse(res_err["found"])
            self.assertFalse(res_err["no_releases"])
            self.assertIn("403", res_err["error"])

        gh_payload = {
            "found": True,
            "no_releases": False,
            "source": "gh",
            "tag_name": "v0.5.3",
            "release_url": "https://github.com/owner/private-repo/releases/tag/v0.5.3",
            "release_notes": "notes",
            "published_at": "2026-11-29T00:00:00Z",
            "assets": [{"name": "GameAutomationBox_v0.5.3.zip", "browser_download_url": "https://example.com/a.zip", "size": 1024}],
            "error": "",
        }
        with (
            patch("gab.services.github_release_client.github_get", side_effect=[fake_403, fake_404]),
            patch("gab.services.github_release_client._fetch_release_via_gh_cli", return_value=gh_payload),
        ):
            res_gh = fetch_latest_github_release("owner/private-repo", {"proxies": {}})
            self.assertTrue(res_gh["found"])
            self.assertEqual(res_gh["source"], "gh")
            self.assertEqual(res_gh["tag_name"], "v0.5.3")


if __name__ == "__main__":
    unittest.main()

