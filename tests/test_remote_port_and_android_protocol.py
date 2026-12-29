# -*- coding: utf-8 -*-
"""监听端口链路、二维码 SVG 契约、局域网/虚拟局域网端点与独立 Android 客户端本地协议测试"""

import tempfile
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from gab.api.server import app
from gab.core.config import config_manager
from gab.services.app_lifecycle import restart_backend_process
from gab.services.remote_access import (
    build_access_endpoints,
    generate_qr_svg,
    is_local_request,
    is_remote_listen_host,
    remote_auth_manager,
    resolve_configured_listen_host,
)
from gab.services.remote_devices import remote_device_store


class TestRemotePortAndAndroidProtocol(unittest.TestCase):
    def setUp(self):
        self._tmp_dir = tempfile.TemporaryDirectory()
        self._orig_remote = config_manager.config.remote.model_copy(deep=True)
        self._orig_port = config_manager.config.port
        self._orig_runtime_host = remote_auth_manager.runtime_listen_host
        self._orig_runtime_port = remote_auth_manager.runtime_port
        self._orig_failed = dict(remote_auth_manager._failed_attempts)
        self._orig_pair_attempts = dict(remote_auth_manager._pair_attempts)
        remote_device_store.set_storage_path(Path(self._tmp_dir.name) / "remote_devices.json")
        remote_auth_manager._failed_attempts.clear()
        remote_auth_manager._pair_attempts.clear()

    def tearDown(self):
        config_manager.config.remote = self._orig_remote
        config_manager.config.port = self._orig_port
        remote_auth_manager.set_runtime_binding(self._orig_runtime_host, self._orig_runtime_port)
        remote_auth_manager._failed_attempts = self._orig_failed
        remote_auth_manager._pair_attempts = self._orig_pair_attempts
        remote_device_store.set_storage_path(None)
        self._tmp_dir.cleanup()

    def test_qr_svg_contains_xml_namespace_for_img_data_uri(self):
        svg = generate_qr_svg("http://192.168.5.8:8765/m?pair=abc123")
        self.assertIn("<svg", svg)
        self.assertIn('xmlns="http://www.w3.org/2000/svg"', svg)
        self.assertIn("</svg>", svg)

    def test_port_config_persistence_needs_restart_and_lifecycle_args(self):
        local_client = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 52000))
        remote_auth_manager.set_runtime_binding("127.0.0.1", 8765)

        # 非法端口拒绝
        with mock.patch.object(config_manager, "save", return_value=None):
            bad = local_client.post("/api/remote/config", json={"port": 80})
            self.assertEqual(bad.status_code, 400)

            # 合法端口 + 启用远程监听 + 指定主机别名
            resp = local_client.post(
                "/api/remote/config",
                json={
                    "enabled": True,
                    "port": 9765,
                    "require_pin": True,
                    "pin_code": "135790",
                    "server_name": "客厅挂机主机",
                },
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.json()
            self.assertEqual(data["configured_port"], 9765)
            self.assertEqual(data["runtime_port"], 8765)
            self.assertTrue(data["needs_restart"])
            self.assertEqual(data["server_name"], "客厅挂机主机")

        # instance-info 同步反映真实运行时与待生效端口
        inst = local_client.get("/api/system/instance-info").json()
        self.assertEqual(inst["runtime_port"], 8765)
        self.assertEqual(inst["configured_port"], 9765)
        self.assertTrue(inst["needs_restart"])

        # restart_backend_process 透传最新 --host 与 --port 并报告 port_changed
        captured_cmd = []
        res = restart_backend_process(
            source_label="单测",
            popen_fn=lambda cmd, **kwargs: captured_cmd.extend(cmd),
            shutdown_fn=lambda **kwargs: None,
        )
        self.assertTrue(res["success"])
        self.assertEqual(res["target_port"], 9765)
        self.assertEqual(res["target_host"], "0.0.0.0")
        self.assertTrue(res["port_changed"])
        self.assertIn("--host", captured_cmd)
        self.assertIn("0.0.0.0", captured_cmd)
        self.assertIn("--port", captured_cmd)
        self.assertIn("9765", captured_cmd)

    def test_lan_and_virtual_lan_endpoints_and_listen_host_resolution(self):
        fake_lans = [
            {"ip": "192.168.5.8", "iface": "以太网 7", "kind": "primary", "label": "首选局域网 (以太网 7)", "priority": 0},
            {"ip": "100.88.12.34", "iface": "Tailscale", "kind": "vpn", "label": "Tailscale (Tailscale)", "priority": 1},
            {"ip": "10.147.20.5", "iface": "ZeroTier One", "kind": "vpn", "label": "ZeroTier (ZeroTier One)", "priority": 1},
        ]
        config_manager.config.remote.enabled = True
        config_manager.config.remote.listen_host = ""
        config_manager.config.remote.custom_remote_urls = []
        config_manager.config.remote.custom_remote_url = "https://gab.example.com"

        with mock.patch("gab.services.remote_access.get_lan_addresses", return_value=fake_lans):
            eps = build_access_endpoints(port=9765, remote_cfg=config_manager.config.remote)

        kinds = [ep["kind"] for ep in eps]
        self.assertIn("custom", kinds)
        self.assertIn("primary", kinds)
        self.assertIn("vpn", kinds)
        self.assertIn("local", kinds)
        vpn_eps = [ep for ep in eps if ep["kind"] == "vpn"]
        self.assertEqual(len(vpn_eps), 2)
        self.assertEqual(vpn_eps[0]["desktop_url"], "http://100.88.12.34:9765/")
        self.assertEqual(vpn_eps[0]["mobile_url"], "http://100.88.12.34:9765/m")

        # 指定网卡 IP 也应识别为远程监听
        config_manager.config.remote.listen_host = "100.88.12.34"
        resolved = resolve_configured_listen_host(config_manager.config.remote)
        self.assertEqual(resolved, "100.88.12.34")
        self.assertTrue(is_remote_listen_host(resolved))
        self.assertFalse(is_remote_listen_host("127.0.0.1"))

    def test_handshake_cors_mobile_shell_and_device_session_revocation(self):
        config_manager.config.remote.enabled = True
        config_manager.config.remote.require_pin = True
        config_manager.config.remote.pin_code = "246810"
        config_manager.config.remote.auth_secret = "android-protocol-test-secret"
        config_manager.config.remote.allow_mobile_app_cors = True

        remote_client = TestClient(app, base_url="http://192.168.1.50:8765", client=("192.168.1.50", 53000))
        local_client = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 53001))

        # 1. 公开握手接口 + 跨源探活头
        hs = remote_client.get("/api/remote/handshake", headers={"Origin": "http://127.0.0.1:8765"})
        self.assertEqual(hs.status_code, 200)
        hs_data = hs.json()
        self.assertTrue(hs_data["ok"])
        self.assertEqual(hs_data["api_version"], "2.0")
        self.assertTrue(hs_data["capabilities"]["device_sessions"])
        self.assertTrue(hs_data["capabilities"]["ws_frame_auth"])
        self.assertEqual(hs.headers.get("access-control-allow-origin"), "*")

        # 2. Tauri Mobile / Capacitor CORS 预检放行，恶意 Origin 拦截
        pre_ok = remote_client.options("/api/state", headers={"Origin": "http://tauri.localhost"})
        self.assertEqual(pre_ok.status_code, 204)
        self.assertEqual(pre_ok.headers.get("access-control-allow-origin"), "http://tauri.localhost")

        pre_cap = remote_client.options("/api/state", headers={"Origin": "capacitor://localhost"})
        self.assertEqual(pre_cap.status_code, 204)

        pre_evil = remote_client.options("/api/state", headers={"Origin": "https://evil.example.com"})
        self.assertEqual(pre_evil.status_code, 403)

        # 3. 模拟 Android 客户端使用 PIN 登录并上报设备信息
        login = remote_client.post(
            "/api/remote/auth",
            headers={"Origin": "http://tauri.localhost"},
            json={
                "pin": "246810",
                "remember": True,
                "device_name": "Xiaomi 14",
                "client_type": "android_app",
                "app_version": "0.1.0",
            },
        )
        self.assertEqual(login.status_code, 200)
        login_data = login.json()
        token = login_data["token"]
        device_id = login_data["device_id"]
        self.assertTrue(token.startswith("v2:"))
        self.assertTrue(device_id)

        # 使用 Authorization: Bearer 访问受保护接口
        state_resp = remote_client.get(
            "/api/state",
            headers={"Authorization": f"Bearer {token}", "Origin": "http://tauri.localhost"},
        )
        self.assertEqual(state_resp.status_code, 200)
        self.assertEqual(state_resp.headers.get("access-control-allow-origin"), "http://tauri.localhost")

        # 4. 本机查看已授权设备并单设备踢下线
        devs_resp = local_client.get("/api/remote/devices")
        self.assertEqual(devs_resp.status_code, 200)
        devices = devs_resp.json()["devices"]
        self.assertTrue(any(d["device_id"] == device_id and d["device_name"] == "Xiaomi 14" for d in devices))

        del_resp = local_client.delete(f"/api/remote/devices/{device_id}")
        self.assertEqual(del_resp.status_code, 200)

        # 被踢设备原令牌立刻失效 (401)
        revoked_check = remote_client.get("/api/state", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(revoked_check.status_code, 401)

    def test_ws_frame_auth_and_app_multi_endpoint_pairing_qr(self):
        config_manager.config.remote.enabled = True
        config_manager.config.remote.require_pin = True
        config_manager.config.remote.pin_code = "998877"
        config_manager.config.remote.auth_secret = "ws-frame-test-secret"
        config_manager.config.remote.allow_mobile_app_cors = True

        remote_client = TestClient(app, base_url="http://192.168.1.50:8765", client=("192.168.1.50", 54000))
        local_client = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 54001))

        # 1. Android App 模式配对二维码包含多候选地址与一次性配对码
        fake_lans = [
            {"ip": "192.168.5.8", "iface": "以太网", "kind": "primary", "label": "首选局域网", "priority": 0},
            {"ip": "100.64.10.2", "iface": "Tailscale", "kind": "vpn", "label": "Tailscale", "priority": 1},
        ]
        with mock.patch("gab.services.remote_access.get_lan_addresses", return_value=fake_lans):
            qr_resp = local_client.post(
                "/api/remote/pairing-qr",
                json={"base_url": "http://192.168.5.8:8765", "with_pairing_code": True, "mode": "app"},
            )
        self.assertEqual(qr_resp.status_code, 200)
        qr_data = qr_resp.json()
        self.assertEqual(qr_data["mode"], "app")
        self.assertTrue(qr_data["url"].startswith("gab://pair?"))
        self.assertIn('xmlns="http://www.w3.org/2000/svg"', qr_data["svg"])
        self.assertIn("http://100.64.10.2:8765", qr_data["app_payload"]["candidate_urls"])

        # 2. 用配对码换取设备令牌
        code = qr_data["app_payload"]["code"]
        pair_resp = remote_client.post(
            "/api/remote/pair",
            json={"code": code, "device_name": "Pixel 9", "client_type": "android_app"},
        )
        self.assertEqual(pair_resp.status_code, 200)
        token = pair_resp.json()["token"]

        # 3. WebSocket 首帧鉴权 (/ws?auth=frame) —— 无需把 token 放在 URL query 中
        with remote_client.websocket_connect(
            "/ws?auth=frame",
            headers={"Origin": "http://tauri.localhost"},
        ) as ws:
            ws.send_json({"type": "auth", "token": token})
            first = ws.receive_json()
            self.assertEqual(first["type"], "auth_ok")
            second = ws.receive_json()
            self.assertEqual(second["type"], "init_logs")

        # 错 token 首帧应以 4401 关闭
        with remote_client.websocket_connect("/ws?auth=frame") as ws_bad:
            ws_bad.send_json({"type": "auth", "token": "bad.token"})
            with self.assertRaises(WebSocketDisconnect) as ctx:
                ws_bad.receive_json()
            self.assertEqual(ctx.exception.code, 4401)

    def test_security_fixes_empty_pin_pair_ratelimit_and_proxy_header(self):
        # 1. 空 PIN 时 verify_pin_with_ratelimit 严格返回 False
        config_manager.config.remote.pin_code = ""
        ok, _msg = remote_auth_manager.verify_pin_with_ratelimit("", "192.168.1.99")
        self.assertFalse(ok)

        # 2. X-Forwarded-Proto 存在时禁止误判为本机回环
        self.assertFalse(
            is_local_request({"host": "127.0.0.1:8765", "x-forwarded-proto": "https"}, "127.0.0.1")
        )

        # 3. /api/remote/pair 连续错误触发 429 防爆破限流
        remote_client = TestClient(app, base_url="http://192.168.1.77:8765", client=("192.168.1.77", 55000))
        for _ in range(8):
            r = remote_client.post("/api/remote/pair", json={"code": "wrong-code"})
            self.assertEqual(r.status_code, 401)
        r_limit = remote_client.post("/api/remote/pair", json={"code": "wrong-code"})
        self.assertEqual(r_limit.status_code, 429)

    def test_remote_network_ttl_cache_and_refresh_query_bypass(self):
        from gab.services import remote_network

        remote_network.invalidate_lan_cache()
        remote_network.invalidate_firewall_cache()

        probe_sample = [
            {"ip": "192.168.5.8", "iface": "以太网", "kind": "primary", "label": "首选局域网 (以太网)", "priority": 0}
        ]
        with mock.patch("gab.services.remote_network._probe_lan_addresses", return_value=probe_sample) as mock_probe:
            first = remote_network.get_lan_addresses()
            second = remote_network.get_lan_addresses()
            self.assertEqual(first, probe_sample)
            self.assertEqual(second, probe_sample)
            self.assertEqual(mock_probe.call_count, 1)

            # force_refresh=True 必须跳过缓存重新探测
            third = remote_network.get_lan_addresses(force_refresh=True)
            self.assertEqual(third, probe_sample)
            self.assertEqual(mock_probe.call_count, 2)

        # GET /api/remote/info 单次请求仅探测一次网卡，连续请求命中缓存；?refresh=true 强制重新探测
        remote_network.invalidate_lan_cache()
        remote_network.invalidate_firewall_cache()
        local_client = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 55100))
        fake_fw = {"supported": True, "allowed": True, "rule_name": "GameAutomationBox_Remote_8765", "stale_rules": [], "message": "ok"}

        with (
            mock.patch("gab.services.remote_network._probe_lan_addresses", return_value=probe_sample) as mock_probe,
            mock.patch("gab.api.routers.remote.get_firewall_status", return_value=fake_fw) as mock_fw,
        ):
            r1 = local_client.get("/api/remote/info")
            r2 = local_client.get("/api/remote/info")
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(mock_probe.call_count, 1)
            self.assertEqual(mock_fw.call_args_list[-1].kwargs, {})

            r3 = local_client.get("/api/remote/info?refresh=true")
            self.assertEqual(r3.status_code, 200)
            self.assertEqual(mock_probe.call_count, 2)
            self.assertEqual(mock_fw.call_args_list[-1].kwargs, {"force_refresh": True})

    def test_open_access_remote_client_is_tracked_and_removable(self):
        config_manager.config.remote.enabled = True
        config_manager.config.remote.require_pin = False

        remote_client = TestClient(
            app,
            base_url="http://192.168.5.8:8765",
            client=("192.168.5.42", 55200),
            headers={
                "User-Agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8)",
                "X-GAB-Device-Id": "dev_pixel8_lan",
                "X-GAB-Client-Type": "mobile_pwa",
            },
        )
        r_state = remote_client.get("/api/state")
        self.assertEqual(r_state.status_code, 200)

        local_client = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 55201))
        r_info = local_client.get("/api/remote/info")
        self.assertEqual(r_info.status_code, 200)
        devices = r_info.json()["devices"]
        matched = [d for d in devices if d["device_id"] == "dev_pixel8_lan"]
        self.assertEqual(len(matched), 1)
        self.assertEqual(matched[0]["auth_mode"], "open_access")
        self.assertEqual(matched[0]["client_type"], "mobile_pwa")
        self.assertEqual(matched[0]["last_ip"], "192.168.5.42")

        r_del = local_client.delete("/api/remote/devices/dev_pixel8_lan")
        self.assertEqual(r_del.status_code, 200)
        self.assertFalse(any(d["device_id"] == "dev_pixel8_lan" for d in r_del.json()["devices"]))

    def test_capacitor_android_origins_cors_ws_and_deduplicated_device_tracking(self):
        config_manager.config.remote.enabled = True
        config_manager.config.remote.require_pin = False
        config_manager.config.remote.allow_mobile_app_cors = True

        remote_client = TestClient(
            app,
            base_url="http://192.168.5.8:13579",
            client=("192.168.5.10", 55300),
        )
        local_client = TestClient(
            app,
            base_url="http://127.0.0.1:13579",
            client=("127.0.0.1", 55301),
        )

        # 1. 标准 Capacitor Android 无端口 Origin（含独立 capacitor.localhost 与默认 localhost）均通过预检
        for allowed_origin in (
            "http://capacitor.localhost",
            "https://capacitor.localhost",
            "http://localhost",
            "https://localhost",
        ):
            pre = remote_client.options(
                "/api/state",
                headers={
                    "Origin": allowed_origin,
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": "x-gab-device-id,x-gab-client-type,x-gab-device-name,x-gab-app-version",
                },
            )
            self.assertEqual(pre.status_code, 204, msg=f"failed for origin {allowed_origin}")
            self.assertEqual(pre.headers.get("access-control-allow-origin"), allowed_origin)
            self.assertEqual(pre.headers.get("access-control-allow-credentials"), "true")

        # 2. 带显式端口的任意本地开发服务器 Origin 必须继续拒绝
        for blocked_origin in ("http://localhost:5173", "http://localhost:3000", "http://127.0.0.1:8080"):
            pre_bad = remote_client.options("/api/state", headers={"Origin": blocked_origin})
            self.assertEqual(pre_bad.status_code, 403, msg=f"should block {blocked_origin}")

        # 3. 模拟 Android Capacitor App 免 PIN 模式访问 /api/state + /api/history/sync-manifest + /ws
        encoded_name = "%E5%B0%8F%E7%B1%B3%2015"  # "小米 15"
        api_headers = {
            "Origin": "http://capacitor.localhost",
            "X-GAB-Device-Id": "dev_android_mi15",
            "X-GAB-Client-Type": "android_app",
            "X-GAB-Device-Name": encoded_name,
            "X-GAB-App-Version": "1.1.0",
        }
        r_state = remote_client.get("/api/state", headers=api_headers)
        self.assertEqual(r_state.status_code, 200)
        self.assertEqual(r_state.headers.get("access-control-allow-origin"), "http://capacitor.localhost")

        r_manifest = remote_client.get("/api/history/sync-manifest", headers=api_headers)
        self.assertEqual(r_manifest.status_code, 200)
        self.assertEqual(r_manifest.headers.get("access-control-allow-origin"), "http://capacitor.localhost")

        with remote_client.websocket_connect(
            f"/ws?device_id=dev_android_mi15&client_type=android_app&device_name={encoded_name}&app_version=1.1.0",
            headers={"Origin": "http://capacitor.localhost"},
        ) as ws:
            first = ws.receive_json()
            self.assertEqual(first["type"], "init_logs")

        # 4. 设备管理仅保留 1 条去重后的 Android 客户端记录，且中文设备名与版本号已正确解码
        devs_resp = local_client.get("/api/remote/devices")
        self.assertEqual(devs_resp.status_code, 200)
        from_phone = [d for d in devs_resp.json()["devices"] if d.get("last_ip") == "192.168.5.10"]
        self.assertEqual(len(from_phone), 1)
        self.assertEqual(from_phone[0]["device_id"], "dev_android_mi15")
        self.assertEqual(from_phone[0]["client_type"], "android_app")
        self.assertEqual(from_phone[0]["device_name"], "小米 15")
        self.assertEqual(from_phone[0]["app_version"], "1.1.0")


if __name__ == "__main__":
    unittest.main()
