# -*- coding: utf-8 -*-
"""
GAB 执行模式解析、CLI 帮助解析、同目录脚本并发与执行总结契约测试
"""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from gab.adapters.registry import adapter_registry
from gab.core.config import ConfigManager
from gab.core.models import GameEntry, ProcessConfig, ResolvedProcess, ToolConfig, ToolEntry


class TestExecutionModeAndCliHelpParsing(unittest.TestCase):
    def test_parse_cli_help_text_formats_and_subcommands(self):
        from gab.adapters.base import parse_cli_help_text

        argparse_help = (
            "\x1b[1musage:\x1b[0m tool.py [-h] [--autostart] {run,init,status} ...\n\n"
            "positional arguments:\n"
            "  {run,init,status}     sub-command help\n"
            "    run                 Run daily automation tasks\n"
            "    init                Initialize workspace config\n\n"
            "options:\n"
            "  -h, --help            show this help message and exit\n"
            "  --autostart  Start automatically without prompt\n"
            "  -i INSTANCE, --instance INSTANCE\n"
            "                        Target instance name\n"
            "  --mode {auto,manual}  Select running mode\n"
            "  --port=PORT           HTTP listening port\n"
        )
        parsed = parse_cli_help_text(argparse_help)
        by_flag = {(item["kind"], item["flag"]): item for item in parsed}

        self.assertIn(("subcommand", "run"), by_flag)
        self.assertEqual(by_flag[("subcommand", "run")]["desc"], "Run daily automation tasks")
        self.assertIn(("subcommand", "init"), by_flag)
        self.assertIn(("subcommand", "status"), by_flag)  # 未展开的枚举项兜底保留

        self.assertIn(("option", "--autostart"), by_flag)
        self.assertFalse(by_flag[("option", "--autostart")]["takes_value"])
        self.assertEqual(by_flag[("option", "--autostart")]["desc"], "Start automatically without prompt")

        self.assertIn(("option", "-i"), by_flag)
        self.assertEqual(by_flag[("option", "-i")]["long"], "--instance")
        self.assertTrue(by_flag[("option", "-i")]["takes_value"])
        self.assertEqual(by_flag[("option", "-i")]["value_hint"], "INSTANCE")
        self.assertEqual(by_flag[("option", "-i")]["desc"], "Target instance name")

        self.assertIn(("option", "--mode"), by_flag)
        self.assertEqual(by_flag[("option", "--mode")]["value_hint"], "{auto,manual}")
        self.assertIn(("option", "--port"), by_flag)
        self.assertEqual(by_flag[("option", "--port")]["value_hint"], "PORT")

        typer_help = (
            "╭─ Options ────────────────────────────────────────────────────────╮\n"
            "│ --port    -p      INTEGER  Port to bind  [default: 8000]         │\n"
            "│ --debug / --no-debug       Toggle debug mode                     │\n"
            "╰──────────────────────────────────────────────────────────────────╯\n"
            "╭─ Commands ───────────────────────────────────────────────────────╮\n"
            "│ serve             Start local web dashboard                      │\n"
            "╰──────────────────────────────────────────────────────────────────╯\n"
        )
        typer_parsed = parse_cli_help_text(typer_help)
        typer_map = {(item["kind"], item["flag"]): item for item in typer_parsed}
        self.assertIn(("option", "-p"), typer_map)
        self.assertEqual(typer_map[("option", "-p")]["long"], "--port")
        self.assertEqual(typer_map[("option", "-p")]["value_hint"], "INTEGER")
        self.assertIn(("option", "--debug"), typer_map)
        self.assertIn(("subcommand", "serve"), typer_map)

        cobra_go_help = (
            "Usage:\n"
            "  mytool [command]\n\n"
            "Available Commands:\n"
            "  completion  Generate the autocompletion script\n"
            "  sync        Synchronize remote config\n\n"
            "Flags:\n"
            "  -c, --config string   config file (default is $HOME/.mytool.yaml)\n"
            "  -port int             listen port\n"
            "  -v, --verbose         verbose output\n"
        )
        cg_parsed = parse_cli_help_text(cobra_go_help)
        cg_map = {(item["kind"], item["flag"]): item for item in cg_parsed}
        self.assertIn(("subcommand", "completion"), cg_map)
        self.assertIn(("subcommand", "sync"), cg_map)
        self.assertIn(("option", "-c"), cg_map)
        self.assertEqual(cg_map[("option", "-c")]["long"], "--config")
        self.assertEqual(cg_map[("option", "-c")]["value_hint"], "string")
        self.assertIn(("option", "-port"), cg_map)
        self.assertEqual(cg_map[("option", "-port")]["value_hint"], "int")
        self.assertIn(("option", "-v"), cg_map)

    def test_execution_mode_resolution_and_gui_pe_probe_guard(self):
        from gab.services.process_launcher import resolve_execution_target
        from gab.adapters.base import AdapterSpec, GenericScriptAdapter, YamlDeclarativeAdapter

        with tempfile.TemporaryDirectory() as tmp:
            gui_exe = Path(tmp) / "PureGuiApp.exe"
            gui_exe.write_bytes(b"MZ" + b"\x00" * 64)

            spec_gui = AdapterSpec(
                adapter_id="gui_tool",
                name="GuiTool",
                detection={"signature_files": ["PureGuiApp.exe"], "gui_candidates": ["PureGuiApp.exe"]},
                runtime={"execution_mode": "gui_observe", "takeover_mode": "native_window"},
            )
            ad_gui = YamlDeclarativeAdapter(spec=spec_gui, raw_yaml="", file_path="")

            inspected = ad_gui.inspect_directory(tmp)
            self.assertTrue(inspected["valid"])
            self.assertEqual(inspected["execution_mode"], "gui_observe")
            self.assertEqual(inspected["cli_exec_path"], "")
            self.assertEqual(os.path.normpath(inspected["gui_exec_path"]), os.path.normpath(str(gui_exe)))
            self.assertEqual(inspected["cli_probe_status"], "skipped_gui_mode")

            # generic 适配器 (execution_mode: auto) 遇到 PE GUI 程序时，安全拦截 --help 探测并推导为 gui_observe
            generic_ad = GenericScriptAdapter()
            with (
                patch("gab.adapters.base.is_gui_executable", return_value=True),
                patch("gab.adapters.base.subprocess.run") as mock_sub_run,
            ):
                cli_res = generic_ad.inspect_cli_options(exec_path=str(gui_exe), root_dir=tmp, run_probe=True)
                mock_sub_run.assert_not_called()
                self.assertEqual(cli_res["probe_status"], "skipped_gui_binary")
                self.assertEqual(cli_res["execution_mode"], "gui_observe")

    def test_runner_resolves_execution_mode_targets(self):
        from gab.adapters.base import AdapterSpec, YamlDeclarativeAdapter
        from gab.services.runner import RunnerService

        spec_gui = AdapterSpec(
            adapter_id="gui_only_ad",
            name="GuiOnly",
            runtime={"execution_mode": "gui_observe"},
        )
        ad_gui = YamlDeclarativeAdapter(spec=spec_gui, raw_yaml="", file_path="")
        tool_gui = ToolConfig(
            id="t_gui",
            name="GuiTool",
            adapter_id="gui_only_ad",
            root_dir=r"C:\Tools\Gui",
            cli_exec_path="",
            gui_exec_path="GuiClient.exe",
            gui_args="--minimized",
        )

        spec_cfg = AdapterSpec(
            adapter_id="cfg_driven_ad",
            name="CfgDriven",
            runtime={"execution_mode": "config_driven"},
        )
        ad_cfg = YamlDeclarativeAdapter(spec=spec_cfg, raw_yaml="", file_path="")
        tool_cfg = ToolConfig(
            id="t_cfg",
            name="CfgTool",
            adapter_id="cfg_driven_ad",
            root_dir=r"C:\Tools\Cfg",
            cli_exec_path="worker.exe",
            cli_args="",
        )

        from gab.services.process_launcher import format_mode_label, resolve_execution_target

        with patch("gab.adapters.registry.adapter_registry.get_adapter", return_value=ad_gui):
            ep, args, mode, eff_gui = resolve_execution_target(tool_gui, override_args="", use_gui=False)
            self.assertEqual(mode, "gui_observe")
            self.assertTrue(eff_gui)
            self.assertTrue(ep.endswith("GuiClient.exe"))
            self.assertEqual(args, "--minimized")
            self.assertEqual(format_mode_label(mode, eff_gui, "task"), "GUI 观测")

        with patch("gab.adapters.registry.adapter_registry.get_adapter", return_value=ad_cfg):
            ep, args, mode, eff_gui = resolve_execution_target(tool_cfg, override_args="", use_gui=False)
            self.assertEqual(mode, "config_driven")
            self.assertFalse(eff_gui)
            self.assertTrue(ep.endswith("worker.exe"))
            self.assertEqual(args, "")
            self.assertEqual(format_mode_label(mode, eff_gui, "task"), "配置驱动")

    def test_execution_mode_override_and_api_state_effective_mode(self):
        import tempfile
        from pathlib import Path
        from gab.services.process_launcher import resolve_execution_target
        from gab.adapters.base import AdapterSpec, GenericScriptAdapter, YamlDeclarativeAdapter
        from gab.adapters.registry import adapter_registry
        from gab.api.routers.system import _sanitized_config_dump
        from gab.core.config import config_manager
        from gab.services.runner import RunnerService

        spec_hybrid = AdapterSpec(
            adapter_id="hybrid_cli_gui",
            name="HybridCliGui",
            cli_parameters={"default_args": "--autostart", "supports_help_probe": False},
            runtime={"execution_mode": "cli"},
        )
        ad_hybrid = YamlDeclarativeAdapter(spec=spec_hybrid, raw_yaml="", file_path="")

        tool_overridden = ToolConfig(
            id="t_ov",
            name="HybridTool",
            adapter_id="hybrid_cli_gui",
            execution_mode_override="GUI_OBSERVE",
            root_dir=r"C:\Tools\Hybrid",
            cli_exec_path="Hybrid.exe",
            cli_args="--autostart",
            gui_exec_path="Hybrid.exe",
            gui_args="--minimized",
        )
        self.assertEqual(tool_overridden.execution_mode_override, "gui_observe")
        self.assertEqual(ad_hybrid.get_execution_mode(tool_overridden), "gui_observe")

        # 无效值自动清洗为空，回退到适配器默认
        tool_invalid = ToolConfig(id="t_bad", name="Bad", adapter_id="hybrid_cli_gui", execution_mode_override="invalid_mode")
        self.assertEqual(tool_invalid.execution_mode_override, "")
        self.assertEqual(ad_hybrid.get_execution_mode(tool_invalid), "cli")

        # 覆盖为 gui_observe 后，RunnerService 与 allows_help_probe 同步走 GUI 观测逻辑
        allowed, status, _ = ad_hybrid.allows_help_probe(exec_path="", root_dir="", tool=tool_overridden)
        self.assertFalse(allowed)
        self.assertEqual(status, "disabled_by_adapter")

        spec_cli_prob = AdapterSpec(
            adapter_id="cli_probable",
            name="CliProbable",
            cli_parameters={"supports_help_probe": True},
            runtime={"execution_mode": "cli"},
        )
        ad_cli_prob = YamlDeclarativeAdapter(spec=spec_cli_prob, raw_yaml="", file_path="")
        allowed_ov, status_ov, _ = ad_cli_prob.allows_help_probe(exec_path="", root_dir="", tool=tool_overridden)
        self.assertFalse(allowed_ov)
        self.assertEqual(status_ov, "skipped_gui_mode")

        with patch("gab.adapters.registry.adapter_registry.get_adapter", return_value=ad_hybrid):
            ep, args, mode, eff_gui = resolve_execution_target(tool_overridden, override_args="", use_gui=False)
            self.assertEqual(mode, "gui_observe")
            self.assertTrue(eff_gui)
            self.assertEqual(args, "--minimized")
            self.assertTrue(ep.endswith("Hybrid.exe"))

        # /api/state 下发的流程预设直接附带后端单一事实源 effective_execution_mode（含 generic+PE GUI 判定）
        with tempfile.TemporaryDirectory() as tmp:
            gui_exe = Path(tmp) / "PureGuiAuto.exe"
            gui_exe.write_bytes(b"MZ" + b"\x00" * 64)
            t_generic_gui = ToolEntry(
                id="t_gen_gui",
                name="GenericGui",
                adapter_id="generic",
                root_dir=tmp,
                cli_exec_path=str(gui_exe),
            )
            t_hybrid_entry = ToolEntry(
                id="t_ov",
                name="HybridTool",
                adapter_id="hybrid_cli_gui",
                root_dir=r"C:\Tools\Hybrid",
                cli_exec_path="Hybrid.exe",
                gui_exec_path="Hybrid.exe",
            )
            p_generic_gui = ProcessConfig(
                id="p_gen_gui",
                tool_id=t_generic_gui.id,
                name="GenericFlow",
                cli_args="",
            )
            p_hybrid = ProcessConfig(
                id="p_ov",
                tool_id=t_hybrid_entry.id,
                name="HybridFlow",
                execution_mode_override="gui_observe",
                cli_args="--autostart",
                gui_args="--minimized",
            )
            orig_tools = list(config_manager.config.tools)
            orig_processes = list(config_manager.config.processes)
            try:
                config_manager.config.tools = [t_generic_gui, t_hybrid_entry]
                config_manager.config.processes = [p_generic_gui, p_hybrid]
                with (
                    patch("gab.adapters.base.is_gui_executable", return_value=True),
                    patch.object(adapter_registry, "get_adapter", side_effect=lambda aid: ad_hybrid if aid == "hybrid_cli_gui" else GenericScriptAdapter()),
                ):
                    dumped = _sanitized_config_dump()
                    procs_dump = dumped["processes"]
                    self.assertEqual(procs_dump[0]["effective_execution_mode"], "gui_observe")
                    self.assertEqual(procs_dump[1]["effective_execution_mode"], "gui_observe")
                    self.assertEqual(dumped["tools"][0]["name"], "GenericGui")
            finally:
                config_manager.config.tools = orig_tools
                config_manager.config.processes = orig_processes


class TestBattleEditorAdapterAndCleanup(unittest.TestCase):
    def setUp(self):
        from tests.adapter_fixtures import use_sample_adapters_in_registry

        self.enterContext(use_sample_adapters_in_registry())

    def test_legacy_web_ui_start_cmd_ignored_and_removed(self):
        legacy = ToolConfig(name="LegacyTool", web_ui_start_cmd="old.cmd")
        self.assertFalse(hasattr(legacy, "web_ui_start_cmd"))

        from gab.adapters.registry import adapter_registry
        adapter_registry.reload()
        maafgo = adapter_registry.get_adapter_exact("maafgo")
        self.assertIsNotNone(maafgo)
        self.assertNotIn(18765, maafgo.get_detect_ports())
        self.assertNotIn("BattleEditor", maafgo.get_process_hints())
        self.assertNotIn("dnplayer.exe", maafgo.get_associated_processes())
        self.assertFalse(hasattr(maafgo.spec.web_service, "default_start_cmd"))
        self.assertEqual(maafgo.get_web_launch_mode(), "gui")
        self.assertTrue(maafgo.requires_game_env())

    def test_maafgo_config_port_resolution_and_battle_editor_contract(self):
        from gab.adapters.registry import adapter_registry

        adapter_registry.reload()
        maafgo = adapter_registry.get_adapter_exact("maafgo")
        editor = adapter_registry.get_adapter_exact("maafgo_battle_editor")
        self.assertIsNotNone(maafgo)
        self.assertIsNotNone(editor)
        self.assertEqual(editor.spec.web_service.default_port, 18765)
        self.assertEqual(editor.get_reclaim_ports(), [18765])
        self.assertEqual(editor.get_web_launch_mode(), "cli")
        self.assertFalse(editor.requires_game_env())

        with tempfile.TemporaryDirectory() as tmpdir:
            for rel in (
                "MaaFgo.exe",
                "config/maa_option.json",
                "agent/battle_editor/main.py",
                "agent/battle_editor/server.py",
                "打开编队编辑器.cmd",
            ):
                p = os.path.join(tmpdir, rel)
                os.makedirs(os.path.dirname(p), exist_ok=True)
                with open(p, "w", encoding="utf-8") as f:
                    f.write("")

            mxu_cfg = os.path.join(tmpdir, "config", "mxu-MaaFgo.json")
            with open(mxu_cfg, "w", encoding="utf-8") as f:
                f.write('{"settings": {"webServerEnabled": true, "webServerPort": 12709}}')

            best = adapter_registry.match_best_adapter(tmpdir)
            self.assertEqual(best.adapter_id, "maafgo")

            inspected_maafgo = maafgo.inspect_directory(tmpdir)
            self.assertEqual(inspected_maafgo["web_ui_url"], "http://127.0.0.1:12709")

            with open(mxu_cfg, "w", encoding="utf-8") as f:
                f.write('{"settings": {"webServerEnabled": false, "webServerPort": 12709}}')
            inspected_disabled = maafgo.inspect_directory(tmpdir)
            self.assertEqual(inspected_disabled["web_ui_url"], "")

            inspected_editor = editor.inspect_directory(tmpdir)
            self.assertTrue(inspected_editor["valid"])
            self.assertEqual(inspected_editor["adapter_id"], "maafgo_battle_editor")
            self.assertEqual(inspected_editor["cli_args"], "--project-root . --port 18765")
            self.assertEqual(inspected_editor["web_ui_url"], "http://127.0.0.1:18765")
            self.assertNotIn("web_ui_start_cmd", inspected_editor)

    def test_web_takeover_probe_and_csp_detection(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading
        from fastapi.testclient import TestClient
        from gab.api.server import app
        from gab.core.config import config_manager
        from gab.services.runner import runner_service

        class _CspHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'")
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

            def log_message(self, format, *args):
                pass

        srv = ThreadingHTTPServer(("127.0.0.1", 0), _CspHandler)
        port = srv.server_address[1]
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()

        orig_tools = list(config_manager.config.tools)
        orig_processes = list(config_manager.config.processes)
        tool_entry = ToolEntry(
            id="tool_web_entry",
            name="TestEditor",
            adapter_id="maafgo_battle_editor",
            web_ui_url=f"http://127.0.0.1:{port}",
        )
        proc = ProcessConfig(
            id="proc_web_test",
            tool_id=tool_entry.id,
            name="TestEditorFlow",
        )
        resolved = ResolvedProcess.from_entities(proc, tool_entry)
        config_manager.config.tools = orig_tools + [tool_entry]
        config_manager.config.processes = orig_processes + [proc]
        try:
            with (
                patch.object(config_manager, "save"),
                patch.object(config_manager, "patch_tool_fields"),
                patch.object(config_manager, "save_tool"),
                patch.object(config_manager, "save_process"),
            ):
                res = runner_service.takeover_web_service(resolved, auto_start=False)
                self.assertTrue(res["success"])
                self.assertTrue(res["ready"])
                self.assertFalse(res["embeddable"])
                self.assertIn("frame-ancestors", res["block_reason"])

                client = TestClient(app)
                api_resp = client.post(f"/api/processes/{proc.id}/web-takeover?auto_start=false")
                self.assertEqual(api_resp.status_code, 200)
                body = api_resp.json()
                self.assertTrue(body["ready"])
                self.assertFalse(body["embeddable"])
        finally:
            config_manager.config.tools = orig_tools
            config_manager.config.processes = orig_processes
            srv.shutdown()
            srv.server_close()

    def test_probe_http_requires_http_response_not_tcp_only(self):
        import socket
        from gab.services.web_takeover import web_takeover_service

        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.bind(("127.0.0.1", 0))
        sock.listen(1)
        port = sock.getsockname()[1]
        try:
            # 仅完成 TCP listen 但未返回合法 HTTP 响应时，不应误判为 Web 服务已就绪
            probe = web_takeover_service.probe_http_web_endpoint(f"http://127.0.0.1:{port}", port, timeout=0.3)
            self.assertFalse(probe["ready"])
        finally:
            sock.close()

    def test_same_root_dir_scoring_distinguishes_battle_editor_from_maafgo(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        import psutil
        from gab.services.process_monitor import ProcessMonitorService

        maafgo_tool = ToolConfig(
            id="tool_maafgo_test",
            name="MaaFgo",
            adapter_id="maafgo",
            root_dir=r"J:\leidian\MaaFgo",
            cli_exec_path="MaaFgo.exe",
            gui_exec_path="MaaFgo.exe",
            web_ui_url="http://127.0.0.1:12701",
        )
        editor_tool = ToolConfig(
            id="tool_editor_test",
            name="MaaFgo 战斗编辑器",
            adapter_id="maafgo_battle_editor",
            root_dir=r"J:\leidian\MaaFgo",
            cli_exec_path="agent/battle_editor/main.py",
            gui_exec_path="打开编队编辑器.cmd",
            web_ui_url="http://127.0.0.1:18765",
        )

        fake_procs = [
            SimpleNamespace(info={
                "pid": 31884,
                "name": "python.exe",
                "exe": r"J:\python\python.exe",
                "cmdline": ["python.exe", r"J:\leidian\MaaFgo\agent\battle_editor\main.py", "--project-root", ".", "--port", "18765"],
                "memory_info": SimpleNamespace(rss=26 * 1024 * 1024),
                "create_time": 1000.0,
            }),
            SimpleNamespace(info={
                "pid": 33208,
                "name": "MaaFgo.exe",
                "exe": r"J:\leidian\MaaFgo\MaaFgo.exe",
                "cmdline": [r"J:\leidian\MaaFgo\MaaFgo.exe"],
                "memory_info": SimpleNamespace(rss=120 * 1024 * 1024),
                "create_time": 900.0,
            }),
            SimpleNamespace(info={
                "pid": 44556,
                "name": "BBchannel.exe",
                "exe": r"J:\bbc\BBchannel.exe",
                "cmdline": [r"J:\bbc\BBchannel.exe"],
                "memory_info": SimpleNamespace(rss=40 * 1024 * 1024),
                "create_time": 950.0,
            }),
        ]
        fake_conns = [
            SimpleNamespace(status=psutil.CONN_LISTEN, pid=31884, laddr=SimpleNamespace(port=18765)),
            SimpleNamespace(status=psutil.CONN_LISTEN, pid=33208, laddr=SimpleNamespace(port=12701)),
        ]

        tools = [maafgo_tool, editor_tool]
        targets = ProcessMonitorService.get_target_process_names(configured_tools=tools)
        self.assertNotIn("maafgo.exe", targets)
        self.assertIn("bbchannel.exe", targets)

        with patch("psutil.process_iter", return_value=fake_procs), \
             patch("psutil.net_connections", return_value=fake_conns), \
             patch("time.time", return_value=1100.0):
            res = ProcessMonitorService.scan_active_processes(
                target_names=targets,
                configured_tools=tools,
                configured_games=[],
                running_tools_summary={},
            )

        tool_items = {it["pid"]: it for it in res["tools"]}
        self.assertIn(31884, tool_items)
        self.assertIn(33208, tool_items)
        self.assertEqual(tool_items[31884]["tool_id"], "tool_editor_test")
        self.assertEqual(tool_items[31884]["role"], "web_service")
        self.assertEqual(tool_items[31884]["entry_label"], "main.py")
        self.assertEqual(tool_items[31884]["ports"], [18765])
        self.assertIn("Web 服务后端", tool_items[31884]["display_name"])

        self.assertEqual(tool_items[33208]["tool_id"], "tool_maafgo_test")
        self.assertEqual(tool_items[33208]["role"], "gui")
        self.assertEqual(tool_items[33208]["ports"], [12701])
        self.assertIn("客户端 (GUI)", tool_items[33208]["display_name"])

        other_pids = [it["pid"] for it in res["others"]]
        self.assertEqual(other_pids, [44556])

        presence = res["tool_presence"]
        self.assertTrue(presence["tool_editor_test"]["web_running"])
        self.assertFalse(presence["tool_editor_test"]["task_running"])
        self.assertFalse(presence["tool_editor_test"]["gui_running"])
        self.assertEqual(presence["tool_editor_test"]["web_ports"], [18765])

        self.assertTrue(presence["tool_maafgo_test"]["gui_running"])
        self.assertTrue(presence["tool_maafgo_test"]["web_running"])
        self.assertFalse(presence["tool_maafgo_test"]["task_running"])
        self.assertEqual(presence["tool_maafgo_test"]["web_ports"], [12701])

    def test_runner_run_kind_separates_service_from_task(self):
        from gab.services.runner import runner_service

        svc_tool = ToolConfig(
            id="tool_test_svc_kind",
            name="ServiceOnly",
            adapter_id="maafgo_battle_editor",
            web_ui_url="http://127.0.0.1:18765",
        )
        task_tool = ToolConfig(
            id="tool_test_task_kind",
            name="TaskRun",
            adapter_id="generic",
        )
        try:
            ctx_svc = runner_service.try_reserve_tool(svc_tool, trigger_source="webui_takeover", source_label="WebUI 接管")
            ctx_task = runner_service.try_reserve_tool(task_tool, trigger_source="manual")
            self.assertIsNotNone(ctx_svc)
            self.assertIsNotNone(ctx_task)
            self.assertEqual(ctx_svc.run_kind, "service")
            self.assertEqual(ctx_task.run_kind, "task")
            summary = runner_service.get_running_tools_summary()
            self.assertEqual(summary[svc_tool.id]["run_kind"], "service")
            self.assertEqual(summary[svc_tool.id]["web_port"], 18765)
            self.assertEqual(summary[task_tool.id]["run_kind"], "task")
        finally:
            runner_service.active_contexts.pop(svc_tool.id, None)
            runner_service.active_contexts.pop(task_tool.id, None)

    def test_clear_global_logs_and_retry_gap_reservation(self):
        from unittest.mock import patch
        import tempfile
        from gab.services.runner import runner_service
        from gab.core.models import TaskRunRecord, WatchdogConfig

        events = []
        listener = lambda ev: events.append(ev)
        runner_service.add_ws_listener(listener)
        try:
            runner_service.emit_system_log("hello")
            self.assertGreater(len(runner_service.global_logs), 0)
            runner_service.clear_global_logs()
            self.assertEqual(runner_service.global_logs, [])
            self.assertTrue(any(e.get("type") == "logs_cleared" for e in events))
        finally:
            runner_service.remove_ws_listener(listener)

        with tempfile.TemporaryDirectory() as tmpdir:
            fake_exe = os.path.join(tmpdir, "dummy.bat")
            with open(fake_exe, "w", encoding="utf-8") as f:
                f.write("@echo off\n")

            tool = ToolConfig(
                id="tool_retry_gap_test",
                name="RetryGapTool",
                adapter_id="generic",
                root_dir=tmpdir,
                cli_exec_path=fake_exe,
                watchdog=WatchdogConfig(enabled=True, max_retries=1),
            )
            observed_running_during_retry = []

            def fake_execute(**kwargs):
                attempt = kwargs["attempt"]
                status = "failed" if attempt == 1 else "completed"
                return TaskRunRecord(
                    tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status=status
                ), {"game_crashed": False}

            def fake_sleep(ctx, sec):
                observed_running_during_retry.append(runner_service.is_tool_running(tool.id))
                observed_running_during_retry.append(runner_service.try_reserve_tool(tool) is None)
                return True

            with patch("gab.services.runner.execute_single_attempt", side_effect=fake_execute), \
                 patch.object(runner_service, "_interruptible_sleep", side_effect=fake_sleep), \
                 patch("gab.services.runner.config_manager.add_history_record"), \
                 patch("gab.services.runner.config_manager.save_anomaly"), \
                 patch("gab.services.runner.config_manager.save"), \
                 patch("gab.services.runner.remote_inbox_service.append_event"):
                rec = runner_service.run_tool_sync(tool)

            self.assertEqual(rec.status, "completed")
            self.assertEqual(observed_running_during_retry, [True, True])
            self.assertFalse(runner_service.is_tool_running(tool.id))

    def test_root_dir_conflict_blocks_until_active_context_removed(self):
        from unittest.mock import MagicMock
        from gab.core.models import TaskRunRecord
        from gab.services.log_watchdog import ActiveProcessContext
        from gab.services.runner import RunnerService

        with tempfile.TemporaryDirectory() as tmpdir:
            t1 = ToolConfig(id="t_conf_1", name="T1", root_dir=tmpdir)
            t2 = ToolConfig(id="t_conf_2", name="T2", root_dir=tmpdir)
            runner = RunnerService()
            ctx = ActiveProcessContext(
                t1,
                TaskRunRecord(tool_id=t1.id, tool_name=t1.name, start_time="2026-01-01 00:00:00"),
                process=None,
            )
            fake_proc = MagicMock()
            fake_proc.poll.return_value = 0
            ctx.process = fake_proc
            ctx.phase = "finishing"
            ctx.is_active = True
            runner.active_contexts[t1.id] = ctx
            try:
                conflict = runner.find_root_conflict(t2)
                self.assertIsNotNone(conflict)
                assert conflict is not None
                self.assertEqual(conflict["tool_id"], t1.id)
                self.assertIsNone(runner.try_reserve_tool(t2))
                # 即使已请求停止，只要仍在 finishing/快照还原中未从 active_contexts 摘除，就必须拦截同目录启动
                ctx.stop_requested = True
                self.assertIsNotNone(runner.find_root_conflict(t2))
                ctx.is_active = False
                self.assertIsNone(runner.find_root_conflict(t2))
            finally:
                runner.active_contexts.pop(t1.id, None)

    def test_stop_during_preparing_prevents_orphan_process_launch(self):
        from unittest.mock import MagicMock
        from gab.core.models import TaskRunRecord
        from gab.services.log_watchdog import ActiveProcessContext
        from gab.services.process_launcher import execute_single_attempt
        from gab.services.runner import RunnerService

        with tempfile.TemporaryDirectory() as tmpdir:
            bat = os.path.join(tmpdir, "dummy.bat")
            with open(bat, "w", encoding="utf-8") as f:
                f.write("@echo off\n")
            tool = ToolConfig(
                id="tool_stop_race_1",
                name="StopRaceTool",
                adapter_id="generic",
                root_dir=tmpdir,
                cli_exec_path=bat,
            )
            runner = RunnerService()
            ctx_before = ActiveProcessContext(
                tool,
                TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00"),
                process=None,
            )
            ctx_before.stop_requested = True
            with (
                patch("gab.services.process_launcher.config_manager.add_history_record"),
                patch("gab.services.process_launcher.config_manager.patch_tool_fields"),
                patch("gab.services.process_launcher.config_manager.save_anomaly"),
                patch("gab.services.process_launcher.config_manager.save"),
                patch("gab.services.process_launcher.remote_inbox_service.append_event"),
                patch("gab.services.process_launcher.process_monitor_service.find_existing_instance_pid", return_value=None),
                patch("gab.services.process_launcher.web_takeover_service.reclaim_tool_web_ports"),
                patch.object(runner, "broadcast_event"),
                patch.object(runner, "emit_system_log"),
                patch("gab.services.process_launcher.subprocess.Popen") as mock_popen,
            ):
                rec_before, _ = execute_single_attempt(runner, tool, "", False, ctx=ctx_before)
            self.assertEqual(rec_before.status, "terminated")
            mock_popen.assert_not_called()

            ctx_race = ActiveProcessContext(
                tool,
                TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00"),
                process=None,
            )
            fake_proc = MagicMock()
            fake_proc.pid = 4321
            fake_proc.poll.return_value = None
            fake_proc.stdin = None
            fake_proc.stdout = None

            def fake_popen(*args, **kwargs):
                # 模拟停止指令在 Popen 返回前竞态到达
                ctx_race.stop_requested = True
                return fake_proc

            with (
                patch("gab.services.process_launcher.config_manager.add_history_record"),
                patch("gab.services.process_launcher.config_manager.patch_tool_fields"),
                patch("gab.services.process_launcher.config_manager.save_anomaly"),
                patch("gab.services.process_launcher.config_manager.save"),
                patch("gab.services.process_launcher.remote_inbox_service.append_event"),
                patch("gab.services.process_launcher.process_monitor_service.find_existing_instance_pid", return_value=None),
                patch("gab.services.process_launcher.web_takeover_service.reclaim_tool_web_ports"),
                patch.object(runner, "broadcast_event"),
                patch.object(runner, "emit_system_log"),
                patch.object(runner, "terminate_process_tree") as mock_term,
                patch("gab.services.process_launcher.subprocess.Popen", side_effect=fake_popen),
            ):
                rec_race, _ = execute_single_attempt(runner, tool, "", False, ctx=ctx_race)
            self.assertEqual(rec_race.status, "terminated")
            mock_term.assert_called_once_with(4321, tool_id=tool.id)

    def test_web_takeover_stop_fallback_requires_pid_ownership(self):
        from unittest.mock import MagicMock
        from gab.services.web_takeover import WebTakeoverService

        svc = WebTakeoverService()
        tool = ToolConfig(
            id="t_web_own",
            name="WebOwn",
            adapter_id="generic",
            web_ui_url="http://127.0.0.1:18765",
        )
        runner = MagicMock()
        runner.is_tool_running.return_value = False
        with (
            patch.object(svc, "_resolve_active_tool_endpoint", return_value=(None, [])),
            patch.object(svc, "find_listening_pid_on_port", return_value=4321),
            patch.object(svc, "_collect_tool_owned_pids", return_value=set()),
            patch.object(svc, "_is_pid_owned_by_tool", return_value=(False, "other.exe")),
        ):
            res = svc.stop_web_service(tool, runner)
        self.assertFalse(res["success"])
        runner.terminate_process_tree.assert_not_called()

        with (
            patch.object(svc, "_resolve_active_tool_endpoint", return_value=(None, [])),
            patch.object(svc, "find_listening_pid_on_port", return_value=4321),
            patch.object(svc, "_collect_tool_owned_pids", return_value={4321}),
            patch.object(svc, "_is_pid_owned_by_tool", return_value=(True, "tool.exe")),
        ):
            res_ok = svc.stop_web_service(tool, runner)
        self.assertTrue(res_ok["success"])
        runner.terminate_process_tree.assert_called_once_with(4321)


class TestRunnerRuntimeContract(unittest.TestCase):
    def test_runner_summary_target_label_and_ws_contract(self):
        from pathlib import Path
        from gab.core.models import GameEntry, ToolConfig, TaskRunRecord
        from gab.core.config import config_manager
        from gab.services.runner import RunnerService
        from gab.services.log_watchdog import ActiveProcessContext

        runner = RunnerService()
        game = GameEntry(
            id="g_ws_test",
            name="测试游戏",
            platform="emulator",
            emulator_index=2,
        )
        tool = ToolConfig(id="t_ws_test", name="测试脚本", game_id="g_ws_test", emulator_index_override=4)
        orig_games = list(config_manager.config.games)
        try:
            config_manager.config.games = [game]
            ctx = ActiveProcessContext(
                tool=tool,
                run_record=TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status="running"),
                process=None,
            )
            runner.active_contexts[tool.id] = ctx
            summary = runner.get_running_tools_summary()
            self.assertIn(tool.id, summary)
            self.assertEqual(summary[tool.id]["target_label"], "测试游戏 · 模拟器 #4")
        finally:
            config_manager.config.games = orig_games

        api_js = Path("gab/web/js/core/api.js").read_text(encoding="utf-8")
        for evt in ("init_logs", "log", "logs_cleared", "monitor_tick", "status_change", "queue_update", "schedule_update", "anomaly", "process_refresh"):
            self.assertIn(f'"{evt}"', api_js)

        ctx_src = ActiveProcessContext(
            tool=tool,
            run_record=TaskRunRecord(tool_id=tool.id, tool_name=tool.name, start_time="2026-01-01 00:00:00", status="running"),
            process=None,
            trigger_source="schedule",
            source_id="sched_1",
            source_label="定时 · 日常计划",
        )
        runner.active_contexts[tool.id] = ctx_src
        try:
            config_manager.config.games = [game]
            summary2 = runner.get_running_tools_summary()
            self.assertEqual(summary2[tool.id]["trigger_source"], "schedule")
            self.assertEqual(summary2[tool.id]["source_id"], "sched_1")
            self.assertEqual(summary2[tool.id]["source_label"], "定时 · 日常计划")
        finally:
            runner.active_contexts.pop(tool.id, None)
            config_manager.config.games = orig_games
