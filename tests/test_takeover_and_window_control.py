# -*- coding: utf-8 -*-
"""
GAB 工具接管契约、WebUI 端口探测与 Win32 进程窗口接管测试
"""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from gab.adapters.registry import adapter_registry
from gab.core.config import ConfigManager
from gab.core.models import GameEntry, ProcessConfig, ResolvedProcess, ToolConfig, ToolEntry
from gab.services.process_monitor import ProcessMonitorService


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
        owner_entry = ToolEntry(
            id="t_dyn",
            name="DynWeb",
            adapter_id="multi_dyn_web",
            web_ui_url="http://127.0.0.1:18000",
        )
        tool = ToolConfig(
            id="p_dyn",
            tool_id=owner_entry.id,
            name="DynWebFlow",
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
            patch("gab.services.web_takeover.config_manager.get_tool", return_value=owner_entry),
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

        sample_tool = ResolvedProcess.from_entities(
            ProcessConfig(id="p_win", tool_id="t_win", name="ZZZAutoFlow"),
            ToolEntry(id="t_win", name="ZZZAuto", adapter_id="zzzauto"),
        )
        with (
            patch("gab.api.routers.processes.config_manager.get_resolved_process", return_value=sample_tool),
            patch(
                "gab.api.routers.processes.runner_service.takeover_tool_window",
                return_value={"success": True, "ready": True, "found": True, "hwnd": 100200, "pid": 4567, "message": "ok"},
            ) as mock_takeover,
        ):
            client = TestClient(server_mod.app)
            resp = client.post("/api/processes/p_win/window-takeover?action=focus&auto_start=false")
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertTrue(body["success"])
            self.assertEqual(body["hwnd"], 100200)
            mock_takeover.assert_called_once_with(sample_tool, action="focus", auto_start=False)
