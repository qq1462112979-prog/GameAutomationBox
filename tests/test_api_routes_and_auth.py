# -*- coding: utf-8 -*-
"""
远程鉴权中间件、WebSocket 鉴权、适配器/调度路由及执行链路补充单元测试
所有配置修改均在临时隔离状态中完成并在 tearDown 还原，避免污染工作区 data/ 目录。
"""

import os
import tempfile
import unittest
from pathlib import Path
from typing import Any, cast
from unittest.mock import patch

from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from gab.adapters.registry import AdapterRegistry
from gab.api import server as server_module
from gab.api.server import app
from gab.core.config import config_manager
from gab.core.models import OnStuckPolicy, ScheduleItem, TaskQueueConfig, TaskRunRecord, ToolConfig, WatchdogConfig
from gab.services.log_watchdog import ActiveProcessContext, finish_resident_process
from gab.services.process_launcher import build_launch_command
from gab.services.remote_access import remote_auth_manager
from gab.services.remote_devices import remote_device_store
from gab.services.runner import runner_service
from gab.services.scheduler import scheduler_service


class TestRemoteAuthMiddlewareAndWebSocket(unittest.TestCase):
    def setUp(self):
        self._orig_remote = config_manager.config.remote.model_copy(deep=True)
        self._tmp_dir = tempfile.TemporaryDirectory()
        remote_device_store.set_storage_path(Path(self._tmp_dir.name) / "remote_devices.json")

    def tearDown(self):
        config_manager.config.remote = self._orig_remote
        remote_device_store.set_storage_path(None)
        self._tmp_dir.cleanup()

    def test_http_auth_middleware_and_pair_lifecycle(self):
        config_manager.config.remote.enabled = True
        config_manager.config.remote.require_pin = True
        config_manager.config.remote.pin_code = "135790"
        config_manager.config.remote.auth_secret = "unit-test-secret-key"

        remote_client = TestClient(app, base_url="http://192.168.1.50", client=("192.168.1.50", 51000))
        local_client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 51000))

        # 未登录远程访问受保护 API 返回 401
        r_unauth = remote_client.get("/api/state")
        self.assertEqual(r_unauth.status_code, 401)
        self.assertTrue(r_unauth.json()["auth_required"])

        # auth-status 公开可达
        r_status = remote_client.get("/api/remote/auth-status")
        self.assertEqual(r_status.status_code, 200)
        self.assertTrue(r_status.json()["auth_required"])
        self.assertFalse(r_status.json()["authenticated"])

        # PIN 登录签发 token 并写入 cookie，Header/Cookie 均可通过校验
        r_auth = remote_client.post("/api/remote/auth", json={"pin": "135790", "remember": True})
        self.assertEqual(r_auth.status_code, 200)
        token = r_auth.json()["token"]
        self.assertEqual(remote_client.get("/api/state", headers={"X-GAB-Token": token}).status_code, 200)
        self.assertEqual(remote_client.get("/api/state").status_code, 200)

        # 登出后清除 cookie，再次访问需鉴权接口恢复 401
        r_logout = remote_client.post("/api/remote/logout")
        self.assertEqual(r_logout.status_code, 200)
        self.assertEqual(remote_client.get("/api/state").status_code, 401)

        # 一次性配对码兑换会话凭证
        pair = remote_auth_manager.create_pairing_code(ttl_sec=60)
        r_pair = remote_client.post("/api/remote/pair", json={"code": pair["code"]})
        self.assertEqual(r_pair.status_code, 200)
        self.assertEqual(remote_client.get("/api/state").status_code, 200)
        # 配对码只能使用一次
        self.assertEqual(remote_client.post("/api/remote/pair", json={"code": pair["code"]}).status_code, 401)

        # 本机回环免密直通
        self.assertEqual(local_client.get("/api/state").status_code, 200)

    def test_websocket_auth_rejects_unauthenticated_and_accepts_valid_token(self):
        config_manager.config.remote.enabled = True
        config_manager.config.remote.require_pin = True
        config_manager.config.remote.pin_code = "246810"
        config_manager.config.remote.auth_secret = "ws-test-secret-key"

        remote_client = TestClient(app, base_url="http://192.168.1.50", client=("192.168.1.50", 51000))
        with self.assertRaises(WebSocketDisconnect) as ctx:
            with remote_client.websocket_connect("/ws"):
                pass
        self.assertEqual(ctx.exception.code, 4401)

        token = remote_auth_manager.issue_token()
        with remote_client.websocket_connect(f"/ws?token={token}") as ws:
            hello = ws.receive_json()
            self.assertEqual(hello["type"], "init_logs")
            self.assertIn("running_tools", hello["data"])

    def test_csrf_origin_and_referer_checks_for_state_changing_api(self):
        local_client = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 50000))

        bad_headers_cases = [
            {"Sec-Fetch-Site": "cross-site"},
            {"Origin": "null"},
            {"Origin": "http://127.0.0.1:9999"},
            {"Origin": "http://evil.example.com"},
            {"Referer": "http://127.0.0.1:9999/page"},
            {"Referer": "https://evil.example.com/page"},
        ]
        for headers in bad_headers_cases:
            resp = local_client.post("/api/remote/logout", headers=headers)
            self.assertEqual(resp.status_code, 403, f"Expected 403 for headers {headers!r}")

        ok_cases = [
            {},
            {"Origin": "http://127.0.0.1:8765"},
            {"Referer": "http://127.0.0.1:8765/m"},
            {"Sec-Fetch-Site": "same-origin", "Origin": "http://127.0.0.1:8765"},
        ]
        for headers in ok_cases:
            resp = local_client.post("/api/remote/logout", headers=headers)
            self.assertEqual(resp.status_code, 200, f"Expected 200 for headers {headers!r}")

    def test_websocket_rejects_mismatched_origin_port_and_allows_matching_host(self):
        local_client = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 50000))
        with self.assertRaises(WebSocketDisconnect) as ctx:
            with local_client.websocket_connect("/ws", headers={"Origin": "http://127.0.0.1:9999"}):
                pass
        self.assertEqual(ctx.exception.code, 4403)

        with self.assertRaises(WebSocketDisconnect) as ctx_null:
            with local_client.websocket_connect("/ws", headers={"Origin": "null"}):
                pass
        self.assertEqual(ctx_null.exception.code, 4403)

        with local_client.websocket_connect(
            "/ws",
            headers={"Host": "127.0.0.1:8765", "Origin": "http://127.0.0.1:8765"},
        ) as ws:
            hello = ws.receive_json()
            self.assertEqual(hello["type"], "init_logs")

    def test_non_loopback_empty_pin_fail_closed_and_docs_gated(self):
        config_manager.config.remote.enabled = True
        config_manager.config.remote.require_pin = True
        config_manager.config.remote.pin_code = ""

        remote_client = TestClient(app, base_url="http://192.168.1.50", client=("192.168.1.50", 51000))
        local_client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 51000))

        self.assertEqual(remote_client.get("/api/state").status_code, 403)
        self.assertEqual(remote_client.get("/docs").status_code, 401)
        self.assertEqual(remote_client.get("/openapi.json").status_code, 401)
        self.assertEqual(remote_client.get("/m").status_code, 200)
        r_status = remote_client.get("/api/remote/auth-status")
        self.assertEqual(r_status.status_code, 200)
        self.assertTrue(r_status.json()["auth_required"])
        self.assertFalse(r_status.json()["authenticated"])

        with self.assertRaises(WebSocketDisconnect) as ctx:
            with remote_client.websocket_connect("/ws"):
                pass
        self.assertEqual(ctx.exception.code, 4401)

        self.assertEqual(local_client.get("/api/state").status_code, 200)
        self.assertEqual(local_client.get("/openapi.json").status_code, 200)


class TestAdaptersAndScheduleRouters(unittest.TestCase):
    def setUp(self):
        self._orig_queues = list(config_manager.config.queues)
        self._orig_schedules = list(config_manager.config.schedules)

    def tearDown(self):
        config_manager.config.queues = self._orig_queues
        config_manager.config.schedules = self._orig_schedules

    def test_adapter_router_crud_and_directory_test(self):
        with tempfile.TemporaryDirectory() as tmp:
            specs_dir = Path(tmp) / "specs"
            tool_dir = Path(tmp) / "sample_tool"
            tool_dir.mkdir(parents=True)
            (tool_dir / "marker.txt").write_text("ok", encoding="utf-8")

            iso_reg = AdapterRegistry(specs_dir=specs_dir)
            client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))

            with patch("gab.api.routers.adapters.adapter_registry", iso_reg):
                r_list = client.get("/api/adapters")
                self.assertEqual(r_list.status_code, 200)
                self.assertGreaterEqual(len(r_list.json()["adapters"]), 1)

                r_draft = client.post(
                    "/api/adapters/draft",
                    json={"adapter_id": "demo_ad", "name": "Demo Adapter", "description": "unit test", "root_dir": str(tool_dir)},
                )
                self.assertEqual(r_draft.status_code, 200)
                self.assertTrue(r_draft.json()["success"])

                new_yaml = (
                    "adapter_id: demo_ad\n"
                    "name: Demo Updated\n"
                    "detection:\n"
                    "  signature_files:\n"
                    "    - marker.txt\n"
                )
                r_save = client.post("/api/adapters/demo_ad", json={"raw_yaml": new_yaml})
                self.assertEqual(r_save.status_code, 200)

                r_detail = client.get("/api/adapters/demo_ad")
                self.assertEqual(r_detail.status_code, 200)

                r_test = client.post("/api/adapters/demo_ad/test", json={"root_dir": str(tool_dir)})
                self.assertEqual(r_test.status_code, 200)
                self.assertTrue(r_test.json()["matched"])

                r_del = client.delete("/api/adapters/demo_ad")
                self.assertEqual(r_del.status_code, 200)
                self.assertEqual(client.get("/api/adapters/demo_ad").status_code, 404)

                # 草稿预填接口 + 草稿级目录实测（保存前不污染列表）
                (tool_dir / "main.py").write_text(
                    "import sys\n"
                    "if '--help' in sys.argv:\n"
                    "    print('Options:\\n  --dry-check  Dry check option')\n",
                    encoding="utf-8",
                )
                r_draft = client.post(
                    "/api/adapters/draft",
                    json={"adapter_id": "draft_ad", "name": "Draft Adapter", "root_dir": str(tool_dir)},
                )
                self.assertEqual(r_draft.status_code, 200)
                draft_payload = r_draft.json()
                self.assertTrue(draft_payload["is_draft"])
                self.assertEqual(client.get("/api/adapters/draft_ad").status_code, 404)

                r_draft_test = client.post(
                    "/api/adapters/draft_ad/test",
                    json={"root_dir": str(tool_dir), "raw_yaml": draft_payload["raw_yaml"]},
                )
                self.assertEqual(r_draft_test.status_code, 200)
                self.assertTrue(r_draft_test.json()["matched"])

    def test_queue_and_schedule_crud_router(self):
        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        with (
            patch.object(config_manager, "save"),
            patch("gab.api.routers.queues_schedules.windows_scheduler_service.unregister_schedule", return_value={"success": True}),
            patch.object(scheduler_service, "get_schedule_states", return_value={"sched_ut": {"running": True}}),
            patch.object(scheduler_service, "stop_schedule") as mock_stop,
        ):
            r_q = client.post("/api/queues", json=TaskQueueConfig(id="q_ut", name="UT Queue").model_dump())
            self.assertEqual(r_q.status_code, 200)

            r_q2 = client.post("/api/queues", json=TaskQueueConfig(id="q_ut_2", name="UT Queue 2").model_dump())
            self.assertEqual(r_q2.status_code, 200)

            r_q_bad = client.delete("/api/queues/bad!id")
            self.assertEqual(r_q_bad.status_code, 400)

            r_q_miss = client.delete("/api/queues/nonexistent_q")
            self.assertEqual(r_q_miss.status_code, 404)

            with patch.object(scheduler_service, "get_queue_state", return_value={"running": True, "queue_id": "q_ut_2"}):
                r_q_busy = client.delete("/api/queues/q_ut_2")
                self.assertEqual(r_q_busy.status_code, 409)

            with patch.object(scheduler_service, "get_queue_state", return_value={"running": False}):
                r_q_del = client.delete("/api/queues/q_ut_2")
                self.assertEqual(r_q_del.status_code, 200)
                self.assertIsNone(config_manager.get_queue("q_ut_2"))
                if len(config_manager.config.queues) == 1:
                    only_id = config_manager.config.queues[0].id
                    r_q_last = client.delete(f"/api/queues/{only_id}")
                    self.assertEqual(r_q_last.status_code, 400)

            r_s = client.post(
                "/api/schedules",
                json=ScheduleItem(
                    id="sched_ut",
                    name="UT Sched",
                    sync_to_windows=False,
                    target_type="queue",
                    target_id="q_ut",
                ).model_dump(),
            )
            self.assertEqual(r_s.status_code, 200)

            r_del = client.delete("/api/schedules/sched_ut")
            self.assertEqual(r_del.status_code, 200)
            mock_stop.assert_called_once_with("sched_ut")

    def test_schedule_delete_validates_id_existence_and_sync_failure(self):
        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        with (
            patch.object(config_manager, "save"),
            patch(
                "gab.api.routers.queues_schedules.windows_scheduler_service.unregister_schedule",
                return_value={"success": False, "error": "boom"},
            ) as mock_unreg,
            patch.object(scheduler_service, "get_schedule_states", return_value={}),
            patch.object(runner_service, "emit_system_log") as mock_log,
        ):
            r_bad = client.delete("/api/schedules/bad!id")
            self.assertEqual(r_bad.status_code, 400)
            mock_unreg.assert_not_called()

            r_missing = client.delete("/api/schedules/no_such_sched")
            self.assertEqual(r_missing.status_code, 404)
            mock_unreg.assert_not_called()

            config_manager.config.schedules.append(ScheduleItem(id="sched_del", name="Del"))
            r_ok = client.delete("/api/schedules/sched_del")
            self.assertEqual(r_ok.status_code, 200)
            self.assertFalse(r_ok.json()["windows_sync"]["success"])
            mock_unreg.assert_called_once_with("sched_del")
            mock_log.assert_called()
            self.assertIsNone(config_manager.get_schedule("sched_del"))


class TestLauncherAndResidentWatchdog(unittest.TestCase):
    def test_build_launch_command_python_and_bat_and_exe(self):
        with tempfile.TemporaryDirectory() as tmp:
            py_script = os.path.join(tmp, "run.py")
            bat_script = os.path.join(tmp, "run.bat")
            exe_bin = os.path.join(tmp, "app.exe")
            for p in (py_script, bat_script, exe_bin):
                Path(p).write_text("", encoding="utf-8")

            tool = ToolConfig(id="t_cmd", name="CmdTool", root_dir=tmp)

            cmd_py, env_py, cwd_py, _ = build_launch_command(tool, py_script, '--flag "a b"', tmp)
            self.assertIsInstance(cmd_py, str)
            self.assertIn(f'-u "{py_script}" --flag "a b"', cmd_py)
            self.assertEqual(env_py["PYTHONUNBUFFERED"], "1")
            self.assertEqual(cwd_py, tmp)

            cmd_bat, _, _, _ = build_launch_command(tool, bat_script, "--auto", tmp)
            self.assertTrue(cmd_bat.startswith("cmd.exe /d /c "))
            self.assertIn(bat_script, cmd_bat)

            cmd_exe, _, _, _ = build_launch_command(tool, exe_bin, "--headless", tmp)
            self.assertEqual(cmd_exe, f'"{exe_bin}" --headless')

    def test_finish_resident_process_cli_vs_gui(self):
        events: list[tuple[str, object]] = []
        terminated: list[int] = []

        tool_res = ToolConfig(
            id="t_res_cli",
            name="ResCli",
            watchdog=WatchdogConfig(resident_mode=True, on_stuck_policy=OnStuckPolicy.TERMINATE_AND_NEXT),
        )
        run_rec = TaskRunRecord(tool_id=tool_res.id, tool_name=tool_res.name, start_time="2026-01-01T00:00:00")
        ctx = ActiveProcessContext(tool=tool_res, run_record=run_rec, process=None, use_gui=False)
        finish_resident_process(
            ctx=ctx,
            broadcast_fn=lambda evt, payload: events.append((evt, payload)),
            terminate_fn=lambda pid, _names: terminated.append(pid),
        )
        self.assertTrue(any("resident_mode" in log for log in ctx.log_lines))
        self.assertTrue(any(evt == "log" for evt, _ in events))
        self.assertEqual(terminated, [])

        class _StubProc:
            def __init__(self, pid: int):
                self.pid = pid
                self.stdin = None
                self.terminate_called = False

            def poll(self):
                return None

            def terminate(self):
                self.terminate_called = True

            def wait(self, timeout: float = 0.0):
                raise TimeoutError("still alive")

        tool_cli = ToolConfig(
            id="t_nonres_cli",
            name="NonResCli",
            watchdog=WatchdogConfig(resident_mode=False, on_stuck_policy=OnStuckPolicy.TERMINATE_AND_NEXT),
        )
        run_rec2 = TaskRunRecord(tool_id=tool_cli.id, tool_name=tool_cli.name, start_time="2026-01-01T00:00:00")
        stub_proc = _StubProc(4242)
        ctx2 = ActiveProcessContext(tool=tool_cli, run_record=run_rec2, process=cast(Any, stub_proc), use_gui=False)
        finish_resident_process(
            ctx=ctx2,
            broadcast_fn=lambda evt, payload: events.append((evt, payload)),
            terminate_fn=lambda pid, _names: terminated.append(pid),
        )
        self.assertTrue(stub_proc.terminate_called)
        self.assertEqual(terminated, [4242])

    def test_adapter_user_overlay_and_qr_svg(self):
        from gab.services.remote_access import generate_qr_svg

        svg = generate_qr_svg("http://192.168.1.10:8765/m?pair=123456")
        self.assertTrue(svg.startswith("<svg "))
        self.assertIn("<path ", svg)

        with tempfile.TemporaryDirectory() as tmp:
            builtin_dir = Path(tmp) / "builtin"
            user_dir = Path(tmp) / "user"
            builtin_dir.mkdir(parents=True)
            (builtin_dir / "demo_base.yml").write_text(
                "adapter_id: demo_base\nname: Builtin Name\n",
                encoding="utf-8",
            )
            reg = AdapterRegistry(specs_dir=builtin_dir, user_specs_dir=user_dir)
            self.assertEqual(reg.get_adapter("demo_base").name, "Builtin Name")

            # 内置适配器受保护不可直接删除
            del_builtin = reg.delete_adapter("demo_base")
            self.assertFalse(del_builtin["success"])

            # 保存覆盖写入 user_specs_dir 而非 builtin_dir
            save_res = reg.save_adapter_yaml("demo_base", "adapter_id: demo_base\nname: User Override\n")
            self.assertTrue(save_res["success"])
            self.assertEqual(reg.get_adapter("demo_base").name, "User Override")
            self.assertTrue((user_dir / "demo_base.yml").exists())
            self.assertIn("Builtin Name", (builtin_dir / "demo_base.yml").read_text(encoding="utf-8"))

            # 删除用户覆盖层后自动回退至内置规格
            del_override = reg.delete_adapter("demo_base")
            self.assertTrue(del_override["success"])
            self.assertEqual(reg.get_adapter("demo_base").name, "Builtin Name")

    def test_tool_icon_cache_control_and_update_after_save(self):
        import io
        from PIL import Image
        from gab.core.models import GameEntry

        orig_tools = list(config_manager.config.tools)
        orig_games = list(config_manager.config.games)
        try:
            with tempfile.TemporaryDirectory() as tmp:
                game_dir = Path(tmp) / "game"
                tool_dir = Path(tmp) / "tool"
                game_dir.mkdir(parents=True)
                tool_dir.mkdir(parents=True)

                game_icon_path = game_dir / "game.png"
                tool_icon_path = tool_dir / "icon.png"

                buf_game = io.BytesIO()
                Image.new("RGBA", (32, 32), (255, 0, 0, 255)).save(buf_game, format="PNG")
                game_icon_path.write_bytes(buf_game.getvalue())

                buf_tool = io.BytesIO()
                Image.new("RGBA", (32, 32), (0, 255, 0, 255)).save(buf_tool, format="PNG")
                tool_icon_path.write_bytes(buf_tool.getvalue())

                game = GameEntry(id="g_icon_test", name="IconGame", game_exec_path=str(game_icon_path))
                new_tool = ToolConfig(id="t_icon_test", name="IconTool", game_id="g_icon_test")
                config_manager.config.games = [game]
                config_manager.config.tools = [new_tool]

                client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))

                # 1. 新建卡片无自身路径时回退到游戏图标；未带版本参数时禁止长期强缓存
                r_unversioned = client.get(f"/api/tools/{new_tool.id}/icon", params={"size": 32})
                self.assertEqual(r_unversioned.status_code, 200)
                self.assertEqual(r_unversioned.headers.get("cache-control"), "no-cache")
                with Image.open(io.BytesIO(r_unversioned.content)) as im1:
                    self.assertEqual(im1.getpixel((0, 0)), (255, 0, 0, 255))

                # 2. 带版本签名 v 时启用私有短缓存
                r_versioned = client.get(f"/api/tools/{new_tool.id}/icon", params={"size": 32, "v": "sig1_1"})
                self.assertEqual(r_versioned.status_code, 200)
                self.assertEqual(r_versioned.headers.get("cache-control"), "private, max-age=120")

                # 3. 保存工具目录后，再次请求图标应立即返回工具自身图标（而非旧游戏图标）
                with patch.object(config_manager, "save"):
                    updated_payload = new_tool.model_dump()
                    updated_payload["root_dir"] = str(tool_dir)
                    r_save = client.post("/api/tools", json=updated_payload)
                    self.assertEqual(r_save.status_code, 200)

                r_after = client.get(f"/api/tools/{new_tool.id}/icon", params={"size": 32, "v": "sig2_2"})
                self.assertEqual(r_after.status_code, 200)
                with Image.open(io.BytesIO(r_after.content)) as im2:
                    self.assertEqual(im2.getpixel((0, 0)), (0, 255, 0, 255))

                # 4. 游戏图标接口同样按版本参数 v 区分缓存策略
                r_game_unver = client.get("/api/games/icon", params={"path": str(game_icon_path), "size": 32})
                self.assertEqual(r_game_unver.status_code, 200)
                self.assertEqual(r_game_unver.headers.get("cache-control"), "no-cache")

                r_game_ver = client.get("/api/games/icon", params={"path": str(game_icon_path), "size": 32, "v": "1"})
                self.assertEqual(r_game_ver.status_code, 200)
                self.assertEqual(r_game_ver.headers.get("cache-control"), "private, max-age=60")
        finally:
            config_manager.config.tools = orig_tools
            config_manager.config.games = orig_games


class TestNextPreviewRouting(unittest.TestCase):
    def _client(self) -> TestClient:
        return TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))

    def test_unbuilt_dist_returns_503_with_build_hint(self):
        with tempfile.TemporaryDirectory() as tmp:
            web_dir = Path(tmp) / "web"
            web_dir.mkdir(parents=True)
            with patch.object(server_module, "WEB_DIR", web_dir):
                resp = self._client().get("/next")
                self.assertEqual(resp.status_code, 503)
                self.assertIn("npm --prefix frontend run build", resp.text)
                self.assertIn("http://127.0.0.1:5173/next/", resp.text)
                self.assertIn('href="/"', resp.text)

    def test_built_dist_spa_fallback_and_assets(self):
        with tempfile.TemporaryDirectory() as tmp:
            web_dir = Path(tmp) / "web"
            dist_dir = web_dir / "dist"
            assets_dir = dist_dir / "assets"
            assets_dir.mkdir(parents=True)
            (dist_dir / "index.html").write_text("<!doctype html><div id=\"app\">next</div>", encoding="utf-8")
            (assets_dir / "app.js").write_text("console.log('next-preview');", encoding="utf-8")

            with patch.object(server_module, "WEB_DIR", web_dir):
                client = self._client()

                r_root = client.get("/next")
                self.assertEqual(r_root.status_code, 200)
                self.assertIn('id="app"', r_root.text)
                self.assertIn("no-store", r_root.headers.get("cache-control", ""))

                r_slash = client.get("/next/")
                self.assertEqual(r_slash.status_code, 200)
                self.assertIn("no-store", r_slash.headers.get("cache-control", ""))

                r_spa = client.get("/next/dashboard")
                self.assertEqual(r_spa.status_code, 200)
                self.assertIn('id="app"', r_spa.text)
                self.assertIn("no-store", r_spa.headers.get("cache-control", ""))

                r_asset = client.get("/next/assets/app.js")
                self.assertEqual(r_asset.status_code, 200)
                self.assertIn("next-preview", r_asset.text)
                self.assertNotIn("no-store", r_asset.headers.get("cache-control", ""))

                r_missing = client.get("/next/assets/missing.js")
                self.assertEqual(r_missing.status_code, 404)

    def test_path_traversal_never_leaks_files_outside_dist(self):
        with tempfile.TemporaryDirectory() as tmp:
            web_dir = Path(tmp) / "web"
            dist_dir = web_dir / "dist"
            dist_dir.mkdir(parents=True)
            (dist_dir / "index.html").write_text("<html>ok</html>", encoding="utf-8")
            (Path(tmp) / "secret.txt").write_text("TOP-SECRET-PARENT", encoding="utf-8")
            (web_dir / "secret.txt").write_text("TOP-SECRET-WEB", encoding="utf-8")

            with patch.object(server_module, "WEB_DIR", web_dir):
                client = self._client()
                for url in (
                    "/next/..%2Fsecret.txt",
                    "/next/..%2F..%2Fsecret.txt",
                ):
                    resp = client.get(url)
                    self.assertEqual(resp.status_code, 404, f"Expected 404 for {url}")
                    self.assertNotIn("TOP-SECRET", resp.text)
                    self.assertNotIn("TOP-SECRET", str(dict(resp.headers)))

    def test_root_and_mobile_serve_built_dist_when_present(self):
        with tempfile.TemporaryDirectory() as tmp:
            web_dir = Path(tmp) / "web"
            dist_dir = web_dir / "dist"
            dist_dir.mkdir(parents=True)
            (dist_dir / "index.html").write_text("<!doctype html><div id=\"app\">built-react</div>", encoding="utf-8")
            (web_dir / "index.html").write_text("<!doctype html><div id=\"legacy\">legacy-pc</div>", encoding="utf-8")
            (web_dir / "mobile.html").write_text("<!doctype html><div id=\"legacy-m\">legacy-mobile</div>", encoding="utf-8")

            with patch.object(server_module, "WEB_DIR", web_dir):
                client = self._client()

                for url in ("/", "/m", "/m/", "/mobile"):
                    resp = client.get(url, follow_redirects=False)
                    self.assertEqual(resp.status_code, 200, f"Expected 200 for {url}")
                    self.assertIn("built-react", resp.text, f"Expected built dist for {url}")
                    self.assertIn("no-store", resp.headers.get("cache-control", ""), f"Expected no-store for {url}")

                r_legacy = client.get("/legacy")
                self.assertEqual(r_legacy.status_code, 200)
                self.assertIn("legacy-pc", r_legacy.text)
                self.assertNotIn("built-react", r_legacy.text)
                self.assertIn("no-store", r_legacy.headers.get("cache-control", ""))

                r_legacy_m = client.get("/legacy/m")
                self.assertEqual(r_legacy_m.status_code, 200)
                self.assertIn("legacy-mobile", r_legacy_m.text)
                self.assertNotIn("built-react", r_legacy_m.text)
                self.assertIn("no-store", r_legacy_m.headers.get("cache-control", ""))

    def test_root_and_mobile_fallback_to_legacy_when_dist_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            web_dir = Path(tmp) / "web"
            web_dir.mkdir(parents=True)
            (web_dir / "index.html").write_text("<!doctype html><div id=\"legacy\">legacy-pc</div>", encoding="utf-8")
            (web_dir / "mobile.html").write_text("<!doctype html><div id=\"legacy-m\">legacy-mobile</div>", encoding="utf-8")

            with patch.object(server_module, "WEB_DIR", web_dir):
                client = self._client()

                r_root = client.get("/")
                self.assertEqual(r_root.status_code, 200)
                self.assertIn("legacy-pc", r_root.text)
                self.assertIn("no-store", r_root.headers.get("cache-control", ""))

                r_m = client.get("/m", follow_redirects=False)
                self.assertEqual(r_m.status_code, 200)
                self.assertIn("legacy-mobile", r_m.text)
                self.assertIn("no-store", r_m.headers.get("cache-control", ""))

                r_legacy = client.get("/legacy")
                self.assertEqual(r_legacy.status_code, 200)
                self.assertIn("legacy-pc", r_legacy.text)

                r_legacy_m = client.get("/legacy/m")
                self.assertEqual(r_legacy_m.status_code, 200)
                self.assertIn("legacy-mobile", r_legacy_m.text)


if __name__ == "__main__":
    unittest.main()

