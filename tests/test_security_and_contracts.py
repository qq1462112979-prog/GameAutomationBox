# -*- coding: utf-8 -*-
"""
GAB WinUtils 安全、配置迁移、远程鉴权边界、安全防护与遗留契约治理测试
"""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from gab.core.config import ConfigManager
from gab.core.models import GABSystemConfig, GameEntry, ToolConfig
from gab.core.win_utils import (
    decode_console_bytes,
    split_safe_command,
    taskkill_by_image,
    taskkill_by_pid,
)
from gab.services.game_env import game_env_manager
from gab.services.remote_access import RemoteAuthManager, is_local_request
from gab.services.remote_devices import remote_device_store
from gab.services.window_manager import window_manager


class TestWinUtilsAndWindowManager(unittest.TestCase):
    def test_decode_console_bytes_utf8_and_gbk(self):
        self.assertEqual(decode_console_bytes("测试输出".encode("utf-8")), "测试输出")
        self.assertEqual(decode_console_bytes("中文GBK输出".encode("gbk")), "中文GBK输出")
        self.assertEqual(decode_console_bytes(b""), "")

    def test_window_manager_annotations(self):
        # 确保注解可正常求值且不抛 NameError
        _ = window_manager.find_gab_window_hwnd.__annotations__


class TestConfigAndWinUtilsSecurity(unittest.TestCase):
    def test_patch_tool_fields_preserves_concurrent_user_edits(self):
        from gab.core.models import ProcessConfig, ToolEntry

        mgr = ConfigManager.__new__(ConfigManager)
        import threading

        mgr._lock = threading.RLock()
        mgr.config = GABSystemConfig(
            tools=[ToolEntry(id="t1", name="ToolA", web_ui_url="", notes="old")],
            processes=[ProcessConfig(id="p1", tool_id="t1", name="FlowA", cli_args="--old")],
        )

        with patch.object(ConfigManager, "save", return_value=None):
            # 模拟后台线程持有旧快照，但用户先修改了工具备注
            orig_tool = mgr.get_tool("t1")
            assert orig_tool is not None
            user_updated = orig_tool.model_copy(update={"notes": "user-new-note"})
            mgr.save_tool(user_updated)

            # 后台线程仅局部更新 web_ui_url，绝不应覆盖用户新保存的 notes
            patched = mgr.patch_tool_fields("t1", web_ui_url="http://127.0.0.1:12701", require_admin=True)
            self.assertIsNotNone(patched)
            assert patched is not None
            self.assertEqual(patched.notes, "user-new-note")
            self.assertEqual(patched.web_ui_url, "http://127.0.0.1:12701")
            self.assertTrue(patched.require_admin)

            # 流程运行时状态回写同样不得覆盖用户并发修改的流程参数
            orig_proc = mgr.get_process("p1")
            assert orig_proc is not None
            user_proc = orig_proc.model_copy(update={"cli_args": "--new-user-arg"})
            mgr.save_process(user_proc)
            patched_proc = mgr.patch_process_fields("p1", last_status="running")
            self.assertIsNotNone(patched_proc)
            assert patched_proc is not None
            self.assertEqual(patched_proc.cli_args, "--new-user-arg")
            self.assertEqual(patched_proc.last_status, "running")

    def test_v1_migration_binds_tools_to_games(self):
        raw = {
            "games": [],
            "tools": [
                {
                    "id": "t1",
                    "name": "MaaFgo",
                    "game_name": "FGO",
                    "emulator_dir": r"C:\LD",
                    "emulator_index": 2,
                    "cli_args": "--autostart",
                }
            ],
            "queues": [],
            "schedules": [],
        }
        cfg = ConfigManager._migrate_v1_raw_to_v2(raw)
        self.assertEqual(cfg.schema_version, 2)
        self.assertEqual(len(cfg.games), 1)
        self.assertEqual(cfg.games[0].name, "FGO")
        self.assertEqual(cfg.games[0].platform, "emulator")
        self.assertEqual(cfg.games[0].emulator_dir, r"C:\LD")
        self.assertEqual(cfg.games[0].emulator_index, 2)
        self.assertEqual(len(cfg.tools), 1)
        self.assertEqual(cfg.tools[0].game_id, cfg.games[0].id)
        self.assertEqual([p.id for p in cfg.processes], ["t1"])
        self.assertEqual(cfg.processes[0].tool_id, cfg.tools[0].id)
        self.assertEqual(cfg.processes[0].cli_args, "--autostart")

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


class TestRemoteAuthAndApi(unittest.TestCase):
    def setUp(self):
        self._tmp_dir = tempfile.TemporaryDirectory()
        remote_device_store.set_storage_path(Path(self._tmp_dir.name) / "remote_devices.json")

    def tearDown(self):
        remote_device_store.set_storage_path(None)
        self._tmp_dir.cleanup()

    def test_token_and_pairing_code(self):
        mgr = RemoteAuthManager()
        tok = mgr.issue_token()
        self.assertTrue(mgr.verify_token(tok))
        self.assertFalse(mgr.verify_token(tok + "tamper"))

        pair = mgr.create_pairing_code(ttl_sec=60)
        self.assertTrue(mgr.consume_pairing_code(pair["code"]))
        # 一次性消费后应立即失效
        self.assertFalse(mgr.consume_pairing_code(pair["code"]))

    def test_is_local_request(self):
        self.assertTrue(is_local_request({"host": "127.0.0.1:8765"}, "127.0.0.1"))
        self.assertFalse(is_local_request({"host": "192.168.1.10:8765"}, "192.168.1.10"))
        self.assertFalse(is_local_request({"host": "127.0.0.1:8765", "x-forwarded-for": "8.8.8.8"}, "127.0.0.1"))

    def test_fastapi_smoke(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app

        client = TestClient(app)
        resp_state = client.get("/api/state")
        self.assertEqual(resp_state.status_code, 200)
        data = resp_state.json()
        self.assertIn("config", data)
        self.assertIn("adapters", data)

        resp_mon = client.get("/api/window/monitors")
        self.assertEqual(resp_mon.status_code, 200)
        self.assertTrue(resp_mon.json()["success"])

    def test_open_external_url_validation_and_local_guard(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app

        local_client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        for ok_url in (
            "https://github.com/xlxyvergil/MaaFgo/releases/tag/v1.0.0",
            "http://127.0.0.1:13579/m",
            "http://192.168.5.8:13579/",
            "https://gab.example.com",
        ):
            with patch("gab.api.server.webbrowser.open", return_value=True) as mock_open:
                resp_ok = local_client.post(
                    "/api/system/open-url",
                    json={"url": ok_url},
                )
                self.assertEqual(resp_ok.status_code, 200, f"Expected 200 for {ok_url!r}")
                self.assertTrue(resp_ok.json()["success"])
                mock_open.assert_called_once_with(ok_url, new=2)

        for bad_url in (
            "",
            "http://",
            "https:///",
            "ftp://example.com/file",
            "javascript:alert(1)",
            "data:text/html,hi",
            "http://user:pass@example.com/",
            "http://127.0.0.1:8765/m bad",
            "file:///C:/Windows/System32/calc.exe",
        ):
            resp_bad = local_client.post("/api/system/open-url", json={"url": bad_url})
            self.assertEqual(resp_bad.status_code, 400, f"Expected 400 for {bad_url!r}")

        remote_client = TestClient(app, base_url="http://192.168.1.88", client=("192.168.1.88", 50000))
        resp_remote = remote_client.post(
            "/api/system/open-url",
            json={"url": "https://github.com/xlxyvergil/MaaFgo/releases"},
        )
        self.assertEqual(resp_remote.status_code, 403)


class TestRemoteSecurityBoundaries(unittest.TestCase):
    def test_pin_ratelimit_ignores_spoofed_xff_and_bounds_cache(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.core.config import config_manager
        from gab.services.remote_access import remote_auth_manager

        orig_remote = config_manager.config.remote.model_copy(deep=True)
        orig_attempts = dict(remote_auth_manager._failed_attempts)
        try:
            config_manager.config.remote.enabled = True
            config_manager.config.remote.require_pin = True
            config_manager.config.remote.pin_code = "654321"
            config_manager.config.remote.auth_secret = ""
            remote_auth_manager._failed_attempts.clear()

            with patch.object(config_manager, "save"):
                key1 = remote_auth_manager._signing_key()
                self.assertEqual(len(key1), 32)
                self.assertTrue(bool(config_manager.config.remote.auth_secret))

            remote_client = TestClient(app, base_url="http://192.168.1.88", client=("192.168.1.88", 50000))
            for idx in range(8):
                r = remote_client.post(
                    "/api/remote/auth",
                    json={"pin": "000000"},
                    headers={"X-Forwarded-For": f"10.0.0.{idx + 1}"},
                )
                self.assertEqual(r.status_code, 401)

            r_locked = remote_client.post(
                "/api/remote/auth",
                json={"pin": "654321"},
                headers={"X-Forwarded-For": "10.0.0.99"},
            )
            self.assertEqual(r_locked.status_code, 429)

            remote_auth_manager._failed_attempts["stale_ip"] = [1.0]
            ok, _ = remote_auth_manager.verify_pin_with_ratelimit("000000", "203.0.113.5")
            self.assertFalse(ok)
            self.assertNotIn("stale_ip", remote_auth_manager._failed_attempts)
        finally:
            config_manager.config.remote = orig_remote
            remote_auth_manager._failed_attempts = orig_attempts

    def test_local_only_endpoints_reject_remote_and_ws_blocks_cswsh(self):
        from fastapi.testclient import TestClient
        from starlette.websockets import WebSocketDisconnect
        from gab.api.server import app
        from gab.core.config import config_manager

        orig_remote = config_manager.config.remote.model_copy(deep=True)
        try:
            config_manager.config.remote.enabled = True
            config_manager.config.remote.require_pin = False

            remote_client = TestClient(app, base_url="http://192.168.1.88", client=("192.168.1.88", 50000))
            guarded_calls = [
                ("POST", "/api/remote/config", {"enabled": False}),
                ("POST", "/api/remote/generate-pin", None),
                ("POST", "/api/remote/firewall-allow", None),
                ("POST", "/api/remote/restart-server", None),
                ("POST", "/api/settings", {}),
                ("POST", "/api/dialog/pick", {"mode": "folder"}),
                ("POST", "/api/system/exit", None),
                ("POST", "/api/system/tray-notify", {"message": "hi"}),
                ("POST", "/api/history/nonexistent/open-file", None),
                ("POST", "/api/adapters/draft", {"adapter_id": "x", "name": "x"}),
                ("POST", "/api/games/test-pc-window", {}),
                ("POST", "/api/tools/inspect", {"path": r"C:\Windows"}),
                ("POST", "/api/tools/inspect-cli", {"exec_path": "x"}),
            ]
            for method, path, payload in guarded_calls:
                resp = remote_client.request(method, path, json=payload) if payload is not None else remote_client.request(method, path)
                self.assertEqual(resp.status_code, 403, f"{method} {path} should return 403 for remote client")

            local_client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
            with self.assertRaises(WebSocketDisconnect) as ctx:
                with local_client.websocket_connect("/ws", headers={"Origin": "https://evil.example.com"}):
                    pass
            self.assertEqual(ctx.exception.code, 4403)
        finally:
            config_manager.config.remote = orig_remote


class TestSecurityAndDataIntegrityPhase0(unittest.TestCase):
    def test_adapter_traversal_and_create_injection_blocked(self):
        import tempfile
        from pathlib import Path
        from gab.adapters.registry import AdapterRegistry
        from gab.adapters.schema import AdapterSpec

        with self.assertRaises(Exception):
            AdapterSpec(adapter_id="../../evil", name="Evil")

        with tempfile.TemporaryDirectory() as tmp:
            reg = AdapterRegistry(specs_dir=Path(tmp))
            bad = reg.save_adapter_yaml("../../evil", "adapter_id: ../../evil\nname: Evil\n")
            self.assertFalse(bad["success"])

            saved = reg.save_adapter_yaml(
                "my_custom_tool",
                'adapter_id: my_custom_tool\nname: \'Quote"Tool\'\ndescription: "desc: with \'quotes\'"\n',
            )
            self.assertTrue(saved["success"])
            detail = reg.get_adapter_detail("my_custom_tool")
            self.assertIsNotNone(detail)
            assert detail is not None
            self.assertEqual(detail["name"], 'Quote"Tool')

    def test_adapter_draft_builder_prefills_from_local_dir_without_saving(self):
        import tempfile
        from pathlib import Path
        import yaml
        from gab.adapters.registry import AdapterRegistry

        with tempfile.TemporaryDirectory() as tmp:
            specs_dir = Path(tmp) / "specs"
            tool_dir = Path(tmp) / "demo_cli_tool"
            (tool_dir / "config").mkdir(parents=True)
            (tool_dir / "logs").mkdir(parents=True)
            (tool_dir / "version.txt").write_text("1.2.3\n", encoding="utf-8")
            (tool_dir / "config" / "app.json").write_text("{}", encoding="utf-8")
            (tool_dir / "logs" / "run.log").write_text("ok\n", encoding="utf-8")
            (tool_dir / "run.py").write_text(
                "import sys\n"
                "if '--help' in sys.argv:\n"
                "    print('Options:\\n  -o, --auto    Auto run\\n  --port PORT  Listen port')\n",
                encoding="utf-8",
            )

            reg = AdapterRegistry(specs_dir=specs_dir)
            draft = reg.build_adapter_draft(
                adapter_id="demo_cli_tool",
                name="Demo CLI Tool",
                root_dir=str(tool_dir),
            )
            self.assertTrue(draft["success"])
            self.assertTrue(draft["is_draft"])
            # 草稿阶段严禁写入正式适配器列表或磁盘
            self.assertIsNone(reg.get_adapter_exact("demo_cli_tool"))
            self.assertFalse((specs_dir / "demo_cli_tool.yml").exists())

            parsed = yaml.safe_load(draft["raw_yaml"])
            self.assertEqual(parsed["adapter_id"], "demo_cli_tool")
            self.assertIn("run.py", parsed["detection"]["cli_candidates"])
            self.assertIn("run.py", parsed["detection"]["signature_files"])
            self.assertEqual(parsed["runtime"]["execution_mode"], "cli")
            flag_tokens = [f["flag"] for f in parsed["cli_parameters"]["flags"]]
            self.assertIn("--auto", flag_tokens)
            self.assertIn("--port", flag_tokens)
            self.assertEqual(draft["probe_summary"]["current_version"], "1.2.3")


    def test_snapshot_restore_rejects_cross_tool_idor(self):
        import tempfile
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.core.config import config_manager
        from gab.core.models import ProcessConfig, ToolEntry
        from gab.services.config_snapshot import config_snapshot_service

        orig_tools = list(config_manager.config.tools)
        orig_processes = list(config_manager.config.processes)
        with tempfile.TemporaryDirectory() as tmp:
            cfg_file = os.path.join(tmp, "cfg.json")
            with open(cfg_file, "w", encoding="utf-8") as f:
                f.write('{"a": 1}')

            t_a = ToolEntry(id="tool_snap_a", name="A", root_dir=tmp)
            t_b = ToolEntry(id="tool_snap_b", name="B", root_dir=tmp)
            p_a = ProcessConfig(id="proc_snap_a", tool_id=t_a.id, name="FlowA")
            p_b = ProcessConfig(id="proc_snap_b", tool_id=t_b.id, name="FlowB")
            config_manager.config.tools = [t_a, t_b]
            config_manager.config.processes = [p_a, p_b]
            try:
                snap = config_snapshot_service.create_snapshot(
                    tool_id=p_a.id,
                    root_dir=tmp,
                    rel_paths=["cfg.json"],
                    kind="manual_backup",
                )
                self.assertTrue(snap["success"])
                snap_id = snap["snapshot_id"]

                client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
                resp = client.post(f"/api/processes/{p_b.id}/config-snapshots/{snap_id}/restore")
                self.assertEqual(resp.status_code, 400)
            finally:
                config_manager.config.tools = orig_tools
                config_manager.config.processes = orig_processes

    def test_corrupt_config_creates_backup_and_schedule_id_validated(self):
        import tempfile
        from pathlib import Path
        from gab.core import config as cfg_mod
        from gab.core.models import ScheduleItem

        with self.assertRaises(Exception):
            ScheduleItem(id='bad" /rl HIGHEST', name="Inject")
        with self.assertRaises(Exception):
            ScheduleItem(id="ok_id", name="BadTime", daily_time="99:99")

        with tempfile.TemporaryDirectory() as tmp:
            tmp_cfg = Path(tmp) / "gab_config.json"
            tmp_cfg.write_text("{corrupt json", encoding="utf-8")
            with patch.object(cfg_mod, "CONFIG_FILE", tmp_cfg):
                mgr = object.__new__(cfg_mod.ConfigManager)
                mgr._lock = __import__("threading").RLock()
                mgr.config = mgr._load_or_create_default()
                backups = list(Path(tmp).glob("gab_config.corrupt.*.json"))
                self.assertEqual(len(backups), 1)
                self.assertEqual(backups[0].read_text(encoding="utf-8"), "{corrupt json")

    def test_anomaly_report_filename_is_sanitized_within_reports_dir(self):
        import threading
        from gab.core import config as cfg_mod
        from gab.core.models import AnomalyReport

        with tempfile.TemporaryDirectory() as tmp:
            reports_dir = Path(tmp) / "reports"
            reports_dir.mkdir(parents=True)
            anomalies_file = Path(tmp) / "anomalies.json"
            with (
                patch.object(cfg_mod, "REPORTS_DIR", reports_dir),
                patch.object(cfg_mod, "ANOMALIES_FILE", anomalies_file),
            ):
                mgr = object.__new__(cfg_mod.ConfigManager)
                mgr._lock = threading.RLock()
                report = AnomalyReport(
                    id="../../evil",
                    timestamp="2026-01-01T00:00:00",
                    tool_id="../..\\bad/tool",
                    tool_name="Tool",
                    anomaly_type="crash_exit",
                    summary="boom",
                    runtime_seconds=1.0,
                    policy_taken="terminate",
                )
                mgr.save_anomaly(report)
                created = list(reports_dir.glob("*.md"))
                self.assertEqual(len(created), 1)
                self.assertEqual(created[0].parent.resolve(), reports_dir.resolve())
                self.assertNotIn("..", created[0].name)
                self.assertFalse((Path(tmp) / "evil.md").exists())

    def test_remote_config_rejects_invalid_pin_atomically(self):
        import tempfile
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.core.config import config_manager

        orig_remote = config_manager.config.remote.model_copy(deep=True)
        try:
            config_manager.config.remote.enabled = False
            config_manager.config.remote.require_pin = True
            config_manager.config.remote.pin_code = "123456"
            config_manager.config.remote.custom_remote_url = "http://127.0.0.1:8765"
            config_manager.config.remote.token_ttl_hours = 168

            client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
            with patch.object(config_manager, "save"):
                resp = client.post(
                    "/api/remote/config",
                    json={
                        "enabled": True,
                        "require_pin": True,
                        "pin_code": "12",
                        "custom_remote_url": "http://evil.example.com",
                        "token_ttl_hours": 999,
                    },
                )
            self.assertEqual(resp.status_code, 400)
            self.assertFalse(config_manager.config.remote.enabled)
            self.assertTrue(config_manager.config.remote.require_pin)
            self.assertEqual(config_manager.config.remote.pin_code, "123456")
            self.assertEqual(config_manager.config.remote.custom_remote_url, "http://127.0.0.1:8765")
            self.assertEqual(config_manager.config.remote.token_ttl_hours, 168)
        finally:
            config_manager.config.remote = orig_remote

    def test_adapter_save_rejects_empty_slug_and_filename_collision(self):
        import tempfile
        from pathlib import Path
        from gab.adapters.registry import AdapterRegistry

        with tempfile.TemporaryDirectory() as tmp:
            specs_dir = Path(tmp)
            reg = AdapterRegistry(specs_dir=specs_dir)
            bad_empty = reg.save_adapter_yaml("adapter_", "adapter_id: adapter_\nname: Empty Slug\n")
            self.assertFalse(bad_empty["success"])
            self.assertFalse((specs_dir / ".yml").exists())

            ok = reg.save_adapter_yaml("foo", "adapter_id: foo\nname: Foo\n")
            self.assertTrue(ok["success"])
            self.assertTrue((specs_dir / "foo.yml").exists())

            bad_collision = reg.save_adapter_yaml(
                "adapter_foo", "adapter_id: adapter_foo\nname: Collision\n"
            )
            self.assertFalse(bad_collision["success"])
            stub_text = (specs_dir / "foo.yml").read_text(encoding="utf-8")
            self.assertIn("adapter_id: foo", stub_text)

    def test_icon_endpoint_rejects_unconfigured_host_paths(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app

        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        r1 = client.get("/api/games/icon", params={"path": r"C:\Windows\System32\notepad.exe"})
        self.assertEqual(r1.status_code, 403)
        r2 = client.get("/api/games/icon", params={"package": "com.foo.bar", "emu_dir": r"C:\Windows"})
        self.assertEqual(r2.status_code, 403)


class TestLegacyContractGovernance(unittest.TestCase):
    def test_single_entry_model_migrations_and_config_scrubbing(self):
        from gab.core.config import ConfigManager
        from gab.core.models import (
            GABSystemConfig,
            GameEntry,
            OnStuckPolicy,
            ProcessControlPolicy,
            ScheduleItem,
            TaskQueueConfig,
            WatchdogConfig,
        )

        # 1. 模型入口单次迁移旧值
        wd = WatchdogConfig.model_validate({"on_stuck_policy": "retry_task", "max_retries": 0})
        self.assertEqual(wd.on_stuck_policy, OnStuckPolicy.TERMINATE_AND_NEXT)
        self.assertEqual(wd.max_retries, 1)

        q = TaskQueueConfig.model_validate({"post_action": "close_tools"})
        self.assertEqual(q.post_action, "close_games")
        sc = ScheduleItem.model_validate({"post_action": "sleep_pc"})
        self.assertEqual(sc.post_action, "system_sleep")

        g = GameEntry.model_validate({
            "name": "G",
            "process_policy": "night_idle",
            "policy_custom_config": {"post_action_success": "close_emulator", "post_action_failure": "terminate_all"},
        })
        self.assertEqual(g.process_policy, ProcessControlPolicy.STANDARD)
        self.assertEqual(g.policy_custom_config["post_on_success"], "close_all")
        self.assertEqual(g.policy_custom_config["post_on_failure"], "kill_all")

        # 2. v1 配置加载迁移：旧工具死字段被清洗，游戏级模拟器/进程字段由 GameEntry 统一接管
        raw_v1 = {
            "games": [
                {
                    "id": "g1",
                    "name": "Game1",
                    "platform": "emulator",
                    "emulator_dir": "",
                    "process_policy": "keep_alive",
                }
            ],
            "tools": [
                {
                    "id": "t1",
                    "game_id": "g1",
                    "name": "T1",
                    "emulator_dir": r"D:\LegacyLD",
                    "emulator_index": 2,
                    "auto_start_emulator": True,
                    "close_emulator_after": True,
                    "process_policy": "standard",
                    "watchdog": {
                        "kill_game_on_stuck": True,
                        "game_process_names": ["LegacyGame.exe"],
                    },
                }
            ],
            "queues": [],
            "schedules": [],
        }
        migrated = ConfigManager._migrate_v1_raw_to_v2(raw_v1)
        self.assertEqual(migrated.schema_version, 2)
        self.assertEqual(migrated.games[0].emulator_dir, r"D:\LegacyLD")
        self.assertEqual(migrated.games[0].emulator_index, 2)
        self.assertEqual(migrated.games[0].game_process_names, ["LegacyGame.exe"])
        self.assertEqual(len(migrated.tools), 1)
        self.assertEqual(len(migrated.processes), 1)
        self.assertEqual(migrated.processes[0].id, "t1")
        tool_dump = migrated.tools[0].model_dump()
        for legacy_key in ("emulator_dir", "emulator_index", "auto_start_emulator", "close_emulator_after", "process_policy"):
            self.assertNotIn(legacy_key, tool_dump)
        self.assertFalse(migrated.processes[0].watchdog.kill_game_on_stuck)
        self.assertEqual(migrated.processes[0].watchdog.game_process_names, [])

        # 3. 已绑定 GameEntry 时，resolve_game_policy 完全由游戏条目与流程覆盖字段决定
        dirty_tool = ToolConfig(
            id="t2",
            game_id="g1",
            name="T2",
            emulator_index_override=None,
        )
        bound_game = GameEntry(
            id="g2",
            name="Game2",
            platform="pc",
            emulator_dir="",
            process_policy=ProcessControlPolicy.KEEP_ALIVE,
        )
        policy = game_env_manager.resolve_game_policy(bound_game, dirty_tool)
        self.assertEqual(policy["emu_dir"], "")
        self.assertEqual(policy["emu_index"], 0)
        self.assertFalse(policy["pre_start"])
        self.assertEqual(policy["post_on_success"], "keep_alive")

        # 4. 未绑定 GameEntry 时同样不得回退读取已废弃的 ToolConfig 旧字段
        orphan_policy = game_env_manager.resolve_game_policy(None, dirty_tool)
        self.assertEqual(orphan_policy["platform"], "pc")
        self.assertEqual(orphan_policy["emu_dir"], "")
        self.assertEqual(orphan_policy["emu_index"], 0)
        self.assertFalse(orphan_policy["pre_start"])
        self.assertEqual(orphan_policy["post_on_success"], "keep_alive")
        self.assertEqual(orphan_policy["game_procs"], [])

    def test_p3_shared_io_cli_probe_and_adapter_ssot(self):
        import subprocess
        import zipfile
        from pathlib import Path
        from gab.core.io_utils import read_app_package_version, safe_extract_zip, write_text_atomic
        from gab.core.win_utils import run_safe_cli_probe
        from gab.adapters.registry import adapter_registry
        from gab.adapters.schema import is_valid_adapter_id

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pkg = root / "package.json"
            write_text_atomic(pkg, '{"version": "9.8.7"}')
            self.assertEqual(read_app_package_version(root), "9.8.7")
            self.assertEqual(read_app_package_version(root / "missing", fallback="1.2.3"), "1.2.3")

            # safe_extract_zip normal + traversal defense
            good_zip = root / "good.zip"
            with zipfile.ZipFile(good_zip, "w") as zf:
                zf.writestr("sub/hello.txt", "world")
            out_dir = root / "out"
            safe_extract_zip(good_zip, out_dir, verify_crc=True)
            self.assertEqual((out_dir / "sub" / "hello.txt").read_text(encoding="utf-8"), "world")

            bad_zip = root / "bad.zip"
            with zipfile.ZipFile(bad_zip, "w") as zf:
                zf.writestr("../escape.txt", "oops")
            with self.assertRaises(RuntimeError):
                safe_extract_zip(bad_zip, root / "out_bad")

            # run_safe_cli_probe blocks GUI executable and decodes CUI output
            fake_exe = root / "cli.exe"
            fake_exe.write_bytes(b"MZ")
            called = []

            def _fake_run(cmd, **kwargs):
                called.append(cmd)
                return subprocess.CompletedProcess(cmd, 0, stdout=b"ok-stdout", stderr=b"err-stderr")

            rc_gui, txt_gui = run_safe_cli_probe(
                [str(fake_exe), "--help"],
                is_gui_fn=lambda _: True,
                run_fn=_fake_run,
            )
            self.assertIsNone(rc_gui)
            self.assertEqual(txt_gui, "")
            self.assertEqual(called, [])

            rc_cui, txt_cui = run_safe_cli_probe(
                [str(fake_exe), "--help"],
                combine_stderr=True,
                is_gui_fn=lambda _: False,
                run_fn=_fake_run,
            )
            self.assertEqual(rc_cui, 0)
            self.assertEqual(txt_cui, "ok-stdouterr-stderr")

        self.assertTrue(is_valid_adapter_id("zzz_auto-1"))
        self.assertFalse(is_valid_adapter_id("../bad"))
        from tests.adapter_fixtures import use_sample_adapters_in_registry

        with use_sample_adapters_in_registry():
            zzz = adapter_registry.get_adapter("zzzauto")
            self.assertIsNotNone(zzz)
            seqs = {s.key: s.label_map for s in zzz.spec.config_schema.task_sequences}
            self.assertIn("one_dragon_group", seqs)
            self.assertIn("one_dragon_app_legacy", seqs)
            self.assertEqual(seqs["one_dragon_group"], seqs["one_dragon_app_legacy"])
            self.assertGreaterEqual(len(seqs["one_dragon_group"]), 20)
