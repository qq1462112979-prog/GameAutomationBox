# -*- coding: utf-8 -*-
"""适配器三层目录、在线订阅校验、GitHub 防限流选包与上游 Release .zip 安装器单元测试"""

import hashlib
import json
import os
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from gab.adapters.registry import AdapterRegistry
from gab.api.server import app
from gab.core.config import config_manager
from gab.core.models import GABSystemConfig, GameEntry, GlobalPresetSettings
from gab.services.adapter_catalog import AdapterCatalogService, build_adapter_catalog_index
from gab.services.github_release_client import (
    DownloadCancelledError,
    classify_windows_release_assets,
    clear_github_release_cache,
    fetch_latest_github_release,
    get_github_rate_limit_status,
    resolve_github_auth_token,
    select_best_windows_asset,
)
from gab.services.tool_installer import ToolInstallerService


SAMPLE_ADAPTER_YAML = """\
adapter_id: "demo_tool"
name: "DemoTool"
version: "1.1.0"
min_gab_version: "1.0.0"
author: "GAB"
description: "Demo automation script"
tags:
  - "DemoGame"
detection:
  signature_files:
    - "DemoTool.exe"
  cli_candidates:
    - "DemoTool.exe"
  gui_candidates:
    - "DemoTool.exe"
cli_parameters:
  default_args: "--autostart"
  supports_help_probe: false
versioning:
  update_method: "github_release"
  github_repo: "owner/demo-tool"
  installable: true
  default_install_folder: "DemoTool"
  asset_include_patterns:
    - "*win*x64*.zip"
  asset_exclude_patterns:
    - "*lite*"
  strip_top_dir: "auto"
  install_notes: "首次安装请先在 GUI 绑定设备"
runtime:
  execution_mode: "cli"
  takeover_mode: "none"
"""


class TestGitHubRateLimitAndAssetSelection(unittest.TestCase):
    def setUp(self) -> None:
        clear_github_release_cache()

    def tearDown(self) -> None:
        clear_github_release_cache()

    def test_classify_windows_assets_respects_patterns_and_excludes_non_zip(self) -> None:
        assets = [
            {"name": "DemoTool-win-x64-lite.zip", "size": 100, "browser_download_url": "https://example/lite.zip"},
            {"name": "DemoTool-win-x64-full.7z", "size": 200, "browser_download_url": "https://example/full.7z"},
            {"name": "DemoTool-win-x64-full.zip", "size": 300, "browser_download_url": "https://example/full.zip"},
            {"name": "DemoTool-linux-x64.zip", "size": 400, "browser_download_url": "https://example/linux.zip"},
            {"name": "DemoTool-Setup.exe", "size": 500, "browser_download_url": "https://example/setup.exe"},
        ]
        res = classify_windows_release_assets(
            assets,
            tool_name="DemoTool",
            include_patterns=["*win*x64*.zip"],
            exclude_patterns=["*lite*"],
        )
        self.assertEqual(res["recommended"]["name"], "DemoTool-win-x64-full.zip")
        self.assertEqual([a["name"] for a in res["zip_assets"]], ["DemoTool-win-x64-full.zip"])
        self.assertEqual(
            [a["name"] for a in res["non_zip_assets"]],
            ["DemoTool-win-x64-full.7z", "DemoTool-Setup.exe"],
        )

        # 纯 .7z / .exe 仓库时 recommended 必须为 None，不自动尝试解压 .7z
        only_7z = [a for a in assets if not str(a["name"]).endswith(".zip")]
        self.assertIsNone(select_best_windows_asset(only_7z, tool_name="DemoTool"))

    def test_release_etag_304_cache_and_403_cooldown_fallback(self) -> None:
        resp_200 = MagicMock(
            status_code=200,
            headers={"ETag": '"etag-v1"'},
            json=lambda: {
                "tag_name": "v1.0.0",
                "html_url": "https://github.com/owner/r1/releases/tag/v1.0.0",
                "body": "notes",
                "published_at": "2027-01-01T00:00:00Z",
                "assets": [{"name": "r1-win-x64.zip", "size": 123, "browser_download_url": "https://dl/r1.zip"}],
            },
        )
        resp_304 = MagicMock(status_code=304, headers={})

        with patch("gab.services.github_release_client.github_get", side_effect=[resp_200, resp_304]) as mock_get:
            first = fetch_latest_github_release("owner/r1", {"proxies": {}})
            self.assertTrue(first["found"])
            self.assertFalse(first["cached"])

            # TTL 内再次调用不发网络请求
            second = fetch_latest_github_release("owner/r1", {"proxies": {}})
            self.assertTrue(second["cached"])
            self.assertEqual(mock_get.call_count, 1)

            # 模拟缓存过期后携带 If-None-Match 命中 304
            from gab.services import github_release_client as grc

            grc._RELEASE_CACHE["owner/r1"]["fetched_at"] = time.time() - 999.0
            third = fetch_latest_github_release("owner/r1", {"proxies": {}})
            self.assertTrue(third["cached"])
            self.assertEqual(third["tag_name"], "v1.0.0")
            self.assertEqual(mock_get.call_count, 2)
            sent_headers = mock_get.call_args_list[1].args[1]
            self.assertEqual(sent_headers.get("If-None-Match"), '"etag-v1"')

        # 触发 403 限流后进入冷却期，下一次直接跳过 api.github.com 走网页回退
        clear_github_release_cache()
        resp_403 = MagicMock(
            status_code=403,
            headers={"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(int(time.time()) + 300)},
            text="API rate limit exceeded",
        )
        resp_web_302 = MagicMock(
            status_code=302,
            headers={"location": "https://github.com/owner/r2/releases/tag/v2.0.0"},
        )
        resp_assets_200 = MagicMock(
            status_code=200,
            text='<a href="/owner/r2/releases/download/v2.0.0/r2-win-x64.zip">zip</a>',
        )
        resp_web_302_b = MagicMock(
            status_code=302,
            headers={"location": "https://github.com/owner/r3/releases/tag/v3.0.0"},
        )
        resp_assets_200_b = MagicMock(
            status_code=200,
            text='<a href="/owner/r3/releases/download/v3.0.0/r3-win-x64.zip">zip</a>',
        )

        with patch(
            "gab.services.github_release_client.github_get",
            side_effect=[resp_403, resp_web_302, resp_assets_200, resp_web_302_b, resp_assets_200_b],
        ) as mock_get:
            r2 = fetch_latest_github_release("owner/r2", {"proxies": {}})
            self.assertTrue(r2["found"])
            self.assertEqual(r2["source"], "web")
            self.assertTrue(get_github_rate_limit_status()["limited"])

            # 第二次查不同仓库应直接跳过 api.github.com（只发 2 次网页请求）
            r3 = fetch_latest_github_release("owner/r3", {"proxies": {}})
            self.assertTrue(r3["found"])
            self.assertEqual(r3["tag_name"], "v3.0.0")
            called_urls = [c.args[0] for c in mock_get.call_args_list]
            self.assertEqual(sum("api.github.com" in u for u in called_urls), 1)

    def test_settings_github_token_sanitized_and_preserved_on_unrelated_save(self) -> None:
        orig_cfg = config_manager.config.model_copy(deep=True)
        try:
            config_manager.config = GABSystemConfig(settings=GlobalPresetSettings())
            with patch.object(config_manager, "save", return_value=None):
                client = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 50000))
                # 1. 保存 token，响应必须脱敏并标记 has_github_token=True
                r1 = client.post(
                    "/api/settings",
                    json={"github_token": "ghp_secret_test_token", "adapter_catalog_url": "https://example.com/index.json"},
                )
                self.assertEqual(r1.status_code, 200)
                body1 = r1.json()["settings"]
                self.assertEqual(body1["github_token"], "")
                self.assertTrue(body1["has_github_token"])
                self.assertEqual(resolve_github_auth_token(), "ghp_secret_test_token")

                # 2. 保存其他偏好（不传 token）时不得误清空已保存的 token
                r2 = client.post("/api/settings", json={"ui_density": "compact"})
                self.assertEqual(r2.status_code, 200)
                self.assertTrue(r2.json()["settings"]["has_github_token"])
                self.assertEqual(resolve_github_auth_token(), "ghp_secret_test_token")

                # 3. /api/state 也必须脱敏
                st = client.get("/api/state").json()["config"]["settings"]
                self.assertEqual(st["github_token"], "")
                self.assertTrue(st["has_github_token"])

                # 4. 显式 clear_github_token=True 才清空
                r3 = client.post("/api/settings", json={"clear_github_token": True})
                self.assertEqual(r3.status_code, 200)
                self.assertFalse(r3.json()["settings"]["has_github_token"])
                self.assertEqual(config_manager.config.settings.github_token, "")
        finally:
            config_manager.config = orig_cfg


class TestThreeLayerRegistryAndCatalog(unittest.TestCase):
    def test_three_layer_catalog_install_override_reset_and_sha256_guard(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            builtin_dir = root / "builtin"
            user_dir = root / "user"
            catalog_dir = user_dir / "catalog"
            upstream_dir = root / "upstream_adapters"
            upstream_dir.mkdir(parents=True)
            (upstream_dir / "demo_tool.yml").write_text(SAMPLE_ADAPTER_YAML, encoding="utf-8")

            index_data = build_adapter_catalog_index(upstream_dir, path_prefix="adapters")
            self.assertEqual(len(index_data["adapters"]), 1)
            self.assertEqual(index_data["adapters"][0]["adapter_id"], "demo_tool")
            self.assertTrue(index_data["adapters"][0]["installable"])

            reg = AdapterRegistry(specs_dir=builtin_dir, user_specs_dir=user_dir, catalog_specs_dir=catalog_dir)
            svc = AdapterCatalogService(registry=reg)

            def _fake_fetch(url: str, net_cfg, *, etag: str = "", timeout: int = 12):
                if url.endswith("index.json"):
                    return {"not_modified": False, "text": json.dumps(index_data), "etag": '"idx1"', "source_mode": "direct"}
                if url.endswith("adapters/demo_tool.yml"):
                    return {"not_modified": False, "text": SAMPLE_ADAPTER_YAML, "etag": "", "source_mode": "direct"}
                raise RuntimeError(f"unexpected url: {url}")

            with patch("gab.services.adapter_catalog._fetch_static_text", side_effect=_fake_fetch):
                cat = svc.list_catalog_adapters(force_refresh=True)
                self.assertTrue(cat["success"])
                self.assertEqual(cat["adapters"][0]["status"], "not_installed")

                # 安装到 Layer 1 (catalog)
                inst = svc.install_catalog_adapter("demo_tool")
                self.assertTrue(inst["success"])
                ad = reg.get_adapter_exact("demo_tool")
                self.assertIsNotNone(ad)
                assert ad is not None
                self.assertEqual(ad.source_layer, "catalog")
                self.assertEqual(ad.delete_action, "delete")

                # 用户手工编辑写入 Layer 2 (local override)
                edited_yaml = SAMPLE_ADAPTER_YAML.replace("DemoTool", "DemoTool Custom")
                save_res = reg.save_adapter_yaml("demo_tool", edited_yaml)
                self.assertTrue(save_res["success"])
                ad_override = reg.get_adapter_exact("demo_tool")
                assert ad_override is not None
                self.assertEqual(ad_override.source_layer, "local")
                self.assertTrue(ad_override.is_user_override)
                self.assertEqual(ad_override.delete_action, "reset")

                # 目录状态应标记 overridden_locally 且更新目录不冲掉本地覆写
                cat2 = svc.list_catalog_adapters()
                self.assertEqual(cat2["adapters"][0]["status"], "overridden_locally")
                reinst = svc.install_catalog_adapter("demo_tool")
                self.assertTrue(reinst["success"])
                self.assertTrue(reinst["overridden_locally"])
                self.assertEqual(reg.get_adapter("demo_tool").name, "DemoTool Custom")

                # 删除 Layer 2 覆写后自动回退到 Layer 1 目录版本
                del_res = reg.delete_adapter("demo_tool")
                self.assertTrue(del_res["success"])
                self.assertEqual(del_res["action"], "reset")
                self.assertEqual(reg.get_adapter("demo_tool").source_layer, "catalog")
                self.assertEqual(reg.get_adapter("demo_tool").name, "DemoTool")

                # 卸载 Layer 1 目录版本
                uninst = svc.uninstall_catalog_adapter("demo_tool")
                self.assertTrue(uninst["success"])
                self.assertIsNone(reg.get_adapter_exact("demo_tool"))

            # SHA256 篡改必须被拦截
            tampered_index = json.loads(json.dumps(index_data))
            tampered_index["adapters"][0]["sha256"] = "0" * 64

            def _fake_tampered(url: str, net_cfg, *, etag: str = "", timeout: int = 12):
                if url.endswith("index.json"):
                    return {"not_modified": False, "text": json.dumps(tampered_index), "etag": "", "source_mode": "direct"}
                return {"not_modified": False, "text": SAMPLE_ADAPTER_YAML, "etag": "", "source_mode": "direct"}

            with patch("gab.services.adapter_catalog._fetch_static_text", side_effect=_fake_tampered):
                bad = svc.install_catalog_adapter("demo_tool", force_refresh=True)
                self.assertFalse(bad["success"])
                self.assertIn("SHA256", bad["error"])

            # min_gab_version 不兼容时拦截安装
            future_index = json.loads(json.dumps(index_data))
            future_index["adapters"][0]["min_gab_version"] = "99.0.0"

            def _fake_future(url: str, net_cfg, *, etag: str = "", timeout: int = 12):
                return {"not_modified": False, "text": json.dumps(future_index), "etag": "", "source_mode": "direct"}

            with patch("gab.services.adapter_catalog._fetch_static_text", side_effect=_fake_future):
                cat_future = svc.list_catalog_adapters(force_refresh=True)
                self.assertEqual(cat_future["adapters"][0]["status"], "incompatible")
                blocked = svc.install_catalog_adapter("demo_tool")
                self.assertFalse(blocked["success"])
                self.assertIn("99.0.0", blocked["error"])


class TestUpstreamToolInstaller(unittest.TestCase):
    def _wait_terminal(self, svc: ToolInstallerService, install_id: str, timeout: float = 5.0) -> dict:
        deadline = time.time() + timeout
        while time.time() < deadline:
            st = svc.get_install_status(install_id)
            if st.get("status") in ("completed", "failed", "cancelled"):
                return st
            time.sleep(0.05)
        return svc.get_install_status(install_id)

    def test_preview_install_and_transactional_zip_install_to_portable_tools_dir(self) -> None:
        orig_cfg = config_manager.config.model_copy(deep=True)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            tools_dir = root / "tools"
            tools_dir.mkdir(parents=True)
            builtin_dir = root / "builtin"
            user_dir = root / "user"
            reg = AdapterRegistry(specs_dir=builtin_dir, user_specs_dir=user_dir)
            self.assertTrue(reg.save_adapter_yaml("demo_tool", SAMPLE_ADAPTER_YAML)["success"])

            # 构造一个带单一顶层目录的真实 .zip 测试包
            src_zip = root / "release_pkg.zip"
            with zipfile.ZipFile(src_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
                zf.writestr("DemoTool-v1.5.0/DemoTool.exe", b"MZ\x90\x00" + b"\x00" * 128)
                zf.writestr("DemoTool-v1.5.0/README.txt", "hello")

            rel_payload = {
                "found": True,
                "source": "api",
                "cached": False,
                "tag_name": "v1.5.0",
                "release_url": "https://github.com/owner/demo-tool/releases/tag/v1.5.0",
                "published_at": "2027-01-01T00:00:00Z",
                "release_notes": "release v1.5.0",
                "assets": [
                    {
                        "name": "DemoTool-win-x64.zip",
                        "size": src_zip.stat().st_size,
                        "browser_download_url": "https://github.com/owner/demo-tool/releases/download/v1.5.0/DemoTool-win-x64.zip",
                    },
                    {
                        "name": "DemoTool-win-x64.7z",
                        "size": 1024,
                        "browser_download_url": "https://github.com/owner/demo-tool/releases/download/v1.5.0/DemoTool-win-x64.7z",
                    },
                ],
            }

            def _fake_download(browser_download_url, dest_path, net_cfg, **kwargs):
                on_attempt = kwargs.get("on_attempt")
                if on_attempt:
                    on_attempt("mirror", browser_download_url)
                data = src_zip.read_bytes()
                Path(dest_path).write_bytes(data)
                return {"downloaded_bytes": len(data), "total_bytes": len(data), "source_mode": "mirror"}

            svc = ToolInstallerService()
            try:
                config_manager.config = GABSystemConfig(games=[GameEntry(id="g_demo", name="DemoGame")])
                with (
                    patch("gab.services.tool_installer.adapter_registry", reg),
                    patch("gab.adapters.tool_inspector.adapter_registry", reg),
                    patch("gab.services.tool_installer.get_local_tools_dir", return_value=tools_dir),
                    patch("gab.core.win_utils.get_app_base_dir", return_value=root),
                    patch("gab.services.tool_manager.get_app_base_dir", return_value=root),
                    patch("gab.services.tool_installer.fetch_latest_github_release", return_value=rel_payload),
                    patch("gab.services.tool_installer.download_github_release_asset", side_effect=_fake_download),
                    patch.object(config_manager, "save", return_value=None),
                ):
                    prev = svc.preview_install("demo_tool")
                    self.assertTrue(prev["success"])
                    self.assertTrue(prev["has_supported_zip"])
                    self.assertEqual(prev["recommended_asset"]["name"], "DemoTool-win-x64.zip")
                    self.assertEqual(len(prev["non_zip_assets"]), 1)

                    start = svc.start_install(
                        adapter_id="demo_tool",
                        game_id="g_demo",
                        tool_name="DemoTool",
                        install_mode="portable",
                        folder_name="DemoTool",
                        create_default_process=True,
                    )
                    self.assertTrue(start["success"])
                    final = self._wait_terminal(svc, start["install_id"])
                    self.assertEqual(final["status"], "completed", final)
                    self.assertTrue((tools_dir / "DemoTool" / "DemoTool.exe").is_file())
                    self.assertEqual(len(config_manager.list_tools()), 1)
                    self.assertEqual(config_manager.list_tools()[0].update.current_version, "v1.5.0")
                    self.assertEqual(len(config_manager.list_processes()), 1)

                    # 目标目录已非空时再次安装必须被拒绝
                    blocked = svc.start_install(
                        adapter_id="demo_tool",
                        install_mode="portable",
                        folder_name="DemoTool",
                    )
                    self.assertFalse(blocked["success"])
                    self.assertIn("非空", blocked["error"])
            finally:
                config_manager.config = orig_cfg

    def test_install_cancellation_cleans_staging_and_leaves_no_target_dir(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            tools_dir = root / "tools"
            tools_dir.mkdir(parents=True)
            reg = AdapterRegistry(specs_dir=root / "builtin", user_specs_dir=root / "user")
            self.assertTrue(reg.save_adapter_yaml("demo_tool", SAMPLE_ADAPTER_YAML)["success"])

            rel_payload = {
                "found": True,
                "source": "api",
                "tag_name": "v1.5.0",
                "assets": [
                    {
                        "name": "DemoTool-win-x64.zip",
                        "size": 1000,
                        "browser_download_url": "https://github.com/owner/demo-tool/releases/download/v1.5.0/DemoTool-win-x64.zip",
                    }
                ],
            }
            entered_dl = threading.Event()

            def _slow_download(browser_download_url, dest_path, net_cfg, **kwargs):
                cancel_ev = kwargs.get("cancel_event")
                entered_dl.set()
                deadline = time.time() + 3.0
                while time.time() < deadline:
                    if cancel_ev is not None and cancel_ev.is_set():
                        raise DownloadCancelledError("安装已取消")
                    time.sleep(0.02)
                raise AssertionError("cancel_event was not triggered")

            svc = ToolInstallerService()
            with (
                patch("gab.services.tool_installer.adapter_registry", reg),
                patch("gab.services.tool_installer.get_local_tools_dir", return_value=tools_dir),
                patch("gab.services.tool_installer.fetch_latest_github_release", return_value=rel_payload),
                patch("gab.services.tool_installer.download_github_release_asset", side_effect=_slow_download),
            ):
                start = svc.start_install(
                    adapter_id="demo_tool",
                    install_mode="portable",
                    folder_name="DemoCancel",
                )
                self.assertTrue(start["success"])
                self.assertTrue(entered_dl.wait(timeout=2.0))
                cancel_res = svc.cancel_install(start["install_id"])
                self.assertTrue(cancel_res["success"])
                final = self._wait_terminal(svc, start["install_id"])
                self.assertEqual(final["status"], "cancelled")
                self.assertFalse((tools_dir / "DemoCancel").exists())
                # 确认 staging 临时目录已清理干净
                leftovers = [p.name for p in tools_dir.iterdir() if p.name.startswith(".gab_install_")]
                self.assertEqual(leftovers, [])

    def test_shared_payload_dir_resolver_and_progress_tracker(self) -> None:
        from gab.core.io_utils import resolve_extracted_payload_dir
        from gab.services.github_release_client import DownloadProgressTracker

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            inner = root / "DemoTool-v1"
            inner.mkdir()
            (root / "__MACOSX").mkdir()
            self.assertEqual(resolve_extracted_payload_dir(root, "auto"), inner)
            self.assertEqual(resolve_extracted_payload_dir(root, "never"), root)

            (root / "README.txt").write_text("hi", encoding="utf-8")
            self.assertEqual(resolve_extracted_payload_dir(root, "auto"), root)

        ticks = []
        cancel_ev = threading.Event()
        tracker = DownloadProgressTracker(ticks.append, min_interval=0.05, cancel_event=cancel_ev)
        # 紧邻构造时刻应被节流
        tracker(512 * 1024, 2 * 1024 * 1024)
        self.assertEqual(ticks, [])

        time.sleep(0.06)
        tracker(1024 * 1024, 2 * 1024 * 1024)
        self.assertEqual(len(ticks), 1)
        self.assertEqual(ticks[0]["percent"], 50)
        self.assertIn("MB/s", ticks[0]["speed_str"])

        # 取消后不再上报
        cancel_ev.set()
        time.sleep(0.06)
        tracker(2 * 1024 * 1024, 2 * 1024 * 1024)
        self.assertEqual(len(ticks), 1)


if __name__ == "__main__":
    unittest.main()
