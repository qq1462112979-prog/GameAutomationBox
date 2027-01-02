# -*- coding: utf-8 -*-
"""
GAB 进程识别、模拟器驱动 PID 采集与多信号锚定单元测试
"""

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from gab.core.models import GameEntry, ToolConfig
from gab.services.emulator_driver import (
    EmulatorDriverManager,
    LDPlayerDriver,
    NoxDriver,
    emulator_driver_manager,
)
from gab.services.process_anchors import (
    extract_game_and_emu_anchors,
    is_ignored_helper_exe,
    is_safe_anchor_dir,
    match_game_or_emu_by_path,
    probe_game_process_candidates,
)
from gab.services.process_monitor import KNOWN_EMULATOR_EXES, ProcessMonitorService


class _FakeProc:
    def __init__(self, pid, ppid, name, exe, rss_mb=100.0, cmdline=None):
        self.info = {
            "pid": pid,
            "ppid": ppid,
            "name": name,
            "exe": exe,
            "memory_info": SimpleNamespace(rss=int(rss_mb * 1024 * 1024)),
            "create_time": 1000.0,
            "cmdline": cmdline or [exe],
        }


class TestEmulatorDriverPidAndSingleSource(unittest.TestCase):
    def setUp(self):
        emulator_driver_manager.invalidate_pid_cache()

    def tearDown(self):
        emulator_driver_manager.invalidate_pid_cache()

    def test_known_emulator_exes_comes_from_driver_single_source(self):
        from_mgr = EmulatorDriverManager.get_known_emulator_exes()
        self.assertEqual(KNOWN_EMULATOR_EXES, from_mgr)
        for key in ("ld9boxheadless.exe", "ld9boxsvc.exe", "mumunxdevice.exe", "memu.exe", "noxvmhandle.exe"):
            self.assertIn(key, KNOWN_EMULATOR_EXES)

    def test_ldplayer_and_nox_driver_parse_running_pids(self):
        ld_drv = LDPlayerDriver(r"J:\LDPlayer14", r"J:\LDPlayer14\ldconsole.exe")
        sample_ld = (
            "0,雷电模拟器,1234,5678,1,1111,2222,1920,1080,280\n"
            "1,雷电模拟器-1,0,0,0,-1,-1,1920,1080,280\n"
        ).encode("gbk")
        with patch("gab.services.emulator_driver.subprocess.check_output", return_value=sample_ld):
            pids = ld_drv.get_running_pids()
        self.assertEqual(pids[1111], "雷电模拟器 #0 (主窗口)")
        self.assertEqual(pids[2222], "雷电模拟器 #0 (虚拟内核)")
        self.assertEqual(len(pids), 2)

        nox_drv = NoxDriver(r"J:\Nox", r"J:\Nox\NoxConsole.exe")
        sample_nox = "0,夜神模拟器,Nox_0,111,222,3333,4444\n1,夜神1,Nox_1,0,0,-1,0\n".encode("utf-8")
        with patch("gab.services.emulator_driver.subprocess.check_output", return_value=sample_nox):
            nox_pids = nox_drv.get_running_pids()
        self.assertEqual(nox_pids, {3333: "夜神模拟器 #0 (主窗口)"})

    def test_collect_running_emulator_pids_uses_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "ldconsole.exe").write_text("", encoding="utf-8")
            with patch.object(LDPlayerDriver, "get_running_pids", return_value={9001: "雷电模拟器 #0 (虚拟内核)"}) as mock_get:
                res1 = emulator_driver_manager.collect_running_emulator_pids([tmp])
                res2 = emulator_driver_manager.collect_running_emulator_pids([tmp])
                self.assertEqual(res1, {9001: "雷电模拟器 #0 (虚拟内核)"})
                self.assertEqual(res2, {9001: "雷电模拟器 #0 (虚拟内核)"})
                self.assertEqual(mock_get.call_count, 1)

                emulator_driver_manager.invalidate_pid_cache(tmp)
                emulator_driver_manager.collect_running_emulator_pids([tmp])
                self.assertEqual(mock_get.call_count, 2)


class TestProcessAnchorsAndMultiSignalScan(unittest.TestCase):
    def test_safe_anchor_dir_and_path_matching(self):
        self.assertFalse(is_safe_anchor_dir("c:"))
        self.assertFalse(is_safe_anchor_dir("c:/program files"))
        self.assertTrue(is_safe_anchor_dir("j:/games/endfield"))
        self.assertTrue(is_ignored_helper_exe("QtWebEngineProcess.exe"))
        self.assertTrue(is_ignored_helper_exe("ldplayerservice.exe"))

        games = [
            GameEntry(
                id="g_pc",
                name="终末地",
                platform="pc",
                game_exec_path=r"J:\Games\Endfield\Launcher.exe",
            ),
            GameEntry(
                id="g_emu",
                name="FGO",
                platform="emulator",
                emulator_dir=r"J:\leidian\LDPlayer14",
            ),
        ]
        anchors = extract_game_and_emu_anchors(configured_games=games)
        # 同目录下真实游戏本体自动命中，噪声辅助进程被忽略
        self.assertEqual(
            match_game_or_emu_by_path("j:/games/endfield/bin/endfieldclient.exe", "endfieldclient.exe", anchors),
            ("game", "终末地 游戏客户端"),
        )
        self.assertIsNone(
            match_game_or_emu_by_path("j:/games/endfield/unitycrashhandler64.exe", "unitycrashhandler64.exe", anchors)
        )
        self.assertIsNone(
            match_game_or_emu_by_path("j:/leidian/ldplayer14/ldplayerservice.exe", "ldplayerservice.exe", anchors)
        )

    def test_scan_active_processes_multi_signal_and_tree_propagation(self):
        games = [
            GameEntry(
                id="g_end",
                name="终末地",
                platform="pc",
                game_exec_path=r"J:\Games\Endfield\Launcher.exe",
            ),
            GameEntry(
                id="g_fgo",
                name="FGO",
                platform="emulator",
                emulator_dir=r"J:\leidian\LDPlayer14",
            ),
        ]
        fake_procs = [
            # 1) 驱动原生 PID 命中未来改名的雷电内核
            _FakeProc(1001, 500, "Ld15FutureKernel.exe", r"C:\Program Files\ldplayer15box\Ld15FutureKernel.exe", 600.0),
            # 2) 已知模拟器外壳 + 由其拉起的跨目录未收录子内核（进程树传播）
            _FakeProc(1002, 1, "dnplayer.exe", r"J:\leidian\LDPlayer14\dnplayer.exe", 200.0),
            _FakeProc(1003, 1002, "UnknownChildVM.exe", r"C:\Program Files\sharedvm\UnknownChildVM.exe", 400.0),
            # 3) 常驻服务与 ADB 辅助应被忽略，不混入模拟器运行态
            _FakeProc(1004, 1, "ldplayerservice.exe", r"J:\leidian\LDPlayer14\ldplayerservice.exe", 20.0),
            # 4) PC 游戏目录锚定：启动器名是 Launcher.exe，真实游戏本体名是 EndfieldGame.exe（不在硬编码名单）
            _FakeProc(2001, 1, "EndfieldGame.exe", r"J:\Games\Endfield\Game\EndfieldGame.exe", 1800.0),
        ]

        with (
            patch("psutil.process_iter", return_value=fake_procs),
            patch("gab.services.process_monitor.ProcessMonitorService._collect_listening_ports_by_pid", return_value={}),
            patch("gab.services.process_monitor.ProcessMonitorService._append_adb_game_processes"),
            patch.object(
                emulator_driver_manager,
                "collect_running_emulator_pids",
                return_value={1001: "雷电模拟器 #0 (虚拟内核)"},
            ),
        ):
            res = ProcessMonitorService.scan_active_processes(configured_tools=[], configured_games=games)

        emu_names = [x["name"] for x in res["emulators"]]
        game_names = [x["name"] for x in res["games"]]
        self.assertIn("Ld15FutureKernel.exe", emu_names)
        self.assertIn("dnplayer.exe", emu_names)
        self.assertIn("UnknownChildVM.exe", emu_names)
        self.assertNotIn("ldplayerservice.exe", emu_names)
        self.assertEqual(game_names, ["EndfieldGame.exe"])

    def test_probe_game_process_candidates_and_api_endpoint(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app

        fake_procs = [
            _FakeProc(3001, 1, "CustomGame.exe", r"J:\Games\Custom\CustomGame.exe", 512.0),
            _FakeProc(3002, 1, "CrashReporter.exe", r"J:\Games\Custom\CrashReporter.exe", 15.0),
        ]
        with patch("psutil.process_iter", return_value=fake_procs):
            res = probe_game_process_candidates(
                platform="pc",
                exec_path=r"J:\Games\Custom\Launcher.exe",
                configured_tools=[ToolConfig(id="t1", name="T1")],
            )
        names = [c["name"] for c in res["candidates"]]
        self.assertIn("Launcher.exe", names)
        self.assertIn("CustomGame.exe", names)
        self.assertNotIn("CrashReporter.exe", names)

        client = TestClient(app)
        with patch("psutil.process_iter", return_value=[]):
            api_res = client.get("/api/games/probe-processes", params={"platform": "pc", "exec_path": r"J:\X\App.exe"})
        self.assertEqual(api_res.status_code, 200)
        self.assertTrue(api_res.json()["success"])


class TestPhase1ProcessAndAdapterHardening(unittest.TestCase):
    def test_signature_scoring_blocks_bare_main_py_and_prefix_collision(self):
        from gab.adapters.registry import adapter_registry

        tool = ToolConfig(
            id="t_sig_test",
            name="SigTool",
            adapter_id="generic",
            root_dir=r"D:\Tools\maa",
            cli_exec_path=r"D:\Tools\maa\main.py",
            gui_exec_path=r"D:\Tools\maa\app.exe",
        )
        sig = adapter_registry.get_adapter("generic").extract_process_signature(tool)

        sc_unrelated, _, _ = ProcessMonitorService._score_signature_for_process(
            sig,
            "python.exe",
            "c:/python/python.exe",
            "c:/python/python.exe d:/other_app/main.py",
            ["C:\\Python\\python.exe", "D:\\other_app\\main.py"],
            [],
        )
        self.assertEqual(sc_unrelated, 0)

        sc_sibling, _, _ = ProcessMonitorService._score_signature_for_process(
            sig,
            "app.exe",
            "d:/tools/maa_v2/app.exe",
            "d:/tools/maa_v2/app.exe",
            ["D:\\Tools\\maa_v2\\app.exe"],
            [],
        )
        self.assertEqual(sc_sibling, 0)

        sc_real, _, _ = ProcessMonitorService._score_signature_for_process(
            sig,
            "python.exe",
            "d:/tools/maa/python.exe",
            "d:/tools/maa/python.exe d:/tools/maa/main.py",
            ["D:\\Tools\\maa\\python.exe", "D:\\Tools\\maa\\main.py"],
            [],
        )
        self.assertGreaterEqual(sc_real, 300)

    def test_zzzauto_hints_and_default_watchdog_and_runner_isolation(self):
        from fastapi.testclient import TestClient
        from gab.adapters.config_engine import _pick_sequence_spec
        from gab.adapters.registry import adapter_registry
        from gab.api.server import app
        from gab.core.config import config_manager
        from gab.services.runner import runner_service
        from tests.adapter_fixtures import use_sample_adapters_in_registry

        self.enterContext(use_sample_adapters_in_registry())
        zzz = adapter_registry.get_adapter("zzzauto")
        self.assertIn("onedragon", zzz.get_process_hints())
        self.assertNotIn("ZenlessZoneZero.exe", zzz.get_associated_processes())
        tool_with_args = ToolConfig(id="t_h", name="H", adapter_id="zzzauto", cli_args="--custom-token secretword")
        self.assertNotIn("secretword", zzz.get_process_hints(tool_with_args))

        orig_tools = list(config_manager.config.tools)
        orig_processes = list(config_manager.config.processes)
        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        try:
            with patch.object(config_manager, "save"):
                r = client.post(
                    "/api/tools",
                    json={"id": "t_be_dw_test", "name": "BattleEd", "adapter_id": "maafgo_battle_editor"},
                )
                self.assertEqual(r.status_code, 200)
                self.assertEqual(r.json()["tool"]["process_count"], 0)

                r_proc = client.post(
                    "/api/processes",
                    json={"id": "p_be_dw_test", "tool_id": "t_be_dw_test", "name": "BattleEdFlow"},
                )
            self.assertEqual(r_proc.status_code, 200)
            wd = r_proc.json()["process"]["watchdog"]
            self.assertEqual(wd["max_duration_minutes"], 480)
            self.assertEqual(wd["on_stuck_policy"], "ignore")
        finally:
            config_manager.config.tools = orig_tools
            config_manager.config.processes = orig_processes

        maafgo = adapter_registry.get_adapter("maafgo")
        with tempfile.TemporaryDirectory() as tmp:
            cfg_dir = Path(tmp) / "config"
            cfg_dir.mkdir()
            (cfg_dir / "config.json").write_text('{"instances": [{"id": "inst_1", "name": "A", "tasks": []}]}', encoding="utf-8")
            _, _, _, _, _, _, err = _pick_sequence_spec(maafgo.spec, tmp, instance_id="missing_inst")
            self.assertIn("missing_inst", err)

        with tempfile.TemporaryDirectory() as tmp:
            t1 = ToolConfig(id="t_root_1", name="T1", root_dir=tmp)
            t2 = ToolConfig(id="t_root_2", name="T2", root_dir=tmp)
            ctx1 = runner_service.try_reserve_tool(t1, trigger_source="manual")
            self.assertIsNotNone(ctx1)
            assert ctx1 is not None
            try:
                self.assertIsNone(runner_service.try_reserve_tool(t2, trigger_source="webui_takeover"))
                f1 = Path(tmp) / "t1.log"
                f2 = Path(tmp) / "t2.log"
                ctx1.run_record.log_file = str(f1)
                t_other = ToolConfig(id="t_other_dir", name="Other", root_dir="")
                ctx_other = runner_service.try_reserve_tool(t_other, trigger_source="manual")
                self.assertIsNotNone(ctx_other)
                assert ctx_other is not None
                ctx_other.run_record.log_file = str(f2)
                try:
                    runner_service.make_tool_logger(t1.id)("only for t1")
                    self.assertIn("only for t1", f1.read_text(encoding="utf-8"))
                    self.assertFalse(f2.exists())
                finally:
                    ctx_other.close_log_file()
                    runner_service.active_contexts.pop(t_other.id, None)
            finally:
                ctx1.close_log_file()
                runner_service.active_contexts.pop(t1.id, None)


if __name__ == "__main__":
    unittest.main()


class TestProcessMonitorAdbCache(unittest.TestCase):
    def setUp(self):
        ProcessMonitorService.invalidate_adb_cache()

    def tearDown(self):
        ProcessMonitorService.invalidate_adb_cache()

    def test_adb_probe_uses_ttl_cache_and_invalidates_on_kill(self):
        game = GameEntry(
            id="g_fgo",
            name="FGO",
            platform="emulator",
            emulator_dir=r"C:\LDPlayer",
            emulator_index=0,
            android_package="com.bilibili.fatego",
            adb_address="127.0.0.1:5555",
        )
        results_1 = {"summary": {"total_running": 0, "total_memory_mb": 0.0}, "emulators": [{"name": "dnplayer.exe"}], "games": []}
        results_2 = {"summary": {"total_running": 0, "total_memory_mb": 0.0}, "emulators": [{"name": "dnplayer.exe"}], "games": []}
        results_3 = {"summary": {"total_running": 0, "total_memory_mb": 0.0}, "emulators": [{"name": "dnplayer.exe"}], "games": []}

        with (
            patch("gab.services.emulator_driver.emulator_driver_manager.is_instance_running", return_value=True),
            patch("gab.services.emulator_driver.AdbHelper.get_package_pid", return_value=4321) as mock_pid,
            patch("gab.services.emulator_driver.AdbHelper.force_stop_package", return_value=True),
        ):
            ProcessMonitorService._append_adb_game_processes(results_1, [game])
            ProcessMonitorService._append_adb_game_processes(results_2, [game])
            # 第二次轮询应命中 TTL 缓存，不会重复拉起 adb
            self.assertEqual(mock_pid.call_count, 1)
            self.assertEqual(len(results_2["games"]), 1)
            self.assertEqual(results_2["games"][0]["pid"], 4321)

            # kill_process 后应主动清理缓存，下一次轮询重新探测
            res = ProcessMonitorService.kill_process(
                adb_address="127.0.0.1:5555",
                android_package="com.bilibili.fatego",
                emu_dir=r"C:\LDPlayer",
            )
            self.assertTrue(res["success"])
            ProcessMonitorService._append_adb_game_processes(results_3, [game])
            self.assertEqual(mock_pid.call_count, 2)

    def test_kill_process_terminates_full_process_tree(self):
        from unittest.mock import MagicMock

        parent = MagicMock()
        child = MagicMock()
        parent.children.return_value = [child]
        with (
            patch("psutil.Process", return_value=parent),
            patch("gab.services.process_monitor.taskkill_by_pid", return_value=True) as mock_taskkill,
        ):
            res = ProcessMonitorService.kill_process(pid=4321)
        self.assertTrue(res["success"])
        parent.children.assert_called_once_with(recursive=True)
        child.kill.assert_called_once()
        parent.kill.assert_called_once()
        mock_taskkill.assert_called_once_with(4321, tree=True)


class TestProcessMonitorClassification(unittest.TestCase):
    def setUp(self):
        from tests.adapter_fixtures import use_sample_adapters_in_registry

        self.enterContext(use_sample_adapters_in_registry())

    def test_emulator_and_game_names_not_overwritten_by_tool_or_adapter(self):
        from gab.core.models import ToolEntry
        from gab.services import process_monitor as pm_mod
        from gab.services.process_monitor import KNOWN_EMULATOR_EXES

        self.assertFalse(hasattr(pm_mod, "KNOWN_GAME_EXES"))
        self.assertIn("ld9boxheadless.exe", KNOWN_EMULATOR_EXES)
        self.assertIn("ld9boxsvc.exe", KNOWN_EMULATOR_EXES)
        self.assertIn("mumunxdevice.exe", KNOWN_EMULATOR_EXES)
        self.assertIn("memu.exe", KNOWN_EMULATOR_EXES)

        games = [
            GameEntry(
                id="game_fgo",
                name="FGO",
                platform="emulator",
                game_process_names=["dnplayer.exe", "Ld9BoxHeadless.exe", "CustomClient.exe"],
            ),
            GameEntry(
                id="game_zzz",
                name="绝区零",
                platform="pc",
                game_process_names=["ZenlessZoneZero.exe"],
            ),
        ]
        tools = [
            ToolEntry(
                id="t_maafgo",
                game_id="game_fgo",
                name="MaaFgo",
                adapter_id="maafgo",
                cli_exec_path=r"C:\Tools\MaaFgo\MaaFgo.exe",
            ),
            ToolEntry(
                id="t_zzz",
                game_id="game_zzz",
                name="ZZZAuto",
                adapter_id="zzzauto",
                cli_exec_path=r"C:\Tools\ZZZ\OneDragon-Launcher.exe",
            ),
            ToolEntry(
                id="t_orphan",
                game_id="",
                name="OrphanTool",
                adapter_id="generic",
            ),
        ]

        targets = ProcessMonitorService.get_target_process_names(configured_tools=tools, configured_games=games)
        self.assertEqual(targets["ld9boxheadless.exe"], KNOWN_EMULATOR_EXES["ld9boxheadless.exe"])
        self.assertEqual(targets["dnplayer.exe"], KNOWN_EMULATOR_EXES["dnplayer.exe"])
        self.assertEqual(targets["zenlesszonezero.exe"], "绝区零 游戏客户端")
        self.assertEqual(targets["customclient.exe"], "FGO 游戏客户端")
        self.assertNotIn("starrail.exe", targets)
        self.assertNotIn("legacyonly.exe", targets)
        # 未绑定 GameEntry 的孤立工具不得再读取任何遗留流程字段充当游戏进程
        self.assertNotIn("orphangame.exe", targets)
        self.assertEqual(targets["bbchannel.exe"], "MaaFgo 关联进程")

    def test_record_process_item_routes_ld9box_and_custom_games_correctly(self):
        results = {
            "summary": {"total_running": 0, "total_memory_mb": 0.0},
            "emulators": [],
            "games": [],
            "tools": [],
            "others": [],
        }
        ProcessMonitorService._record_process_item(
            results, {"pid": 1, "name": "Ld9BoxHeadless.exe"}, "ld9boxheadless.exe", "雷电模拟器 (虚拟内核)", 512.0
        )
        ProcessMonitorService._record_process_item(
            results, {"pid": 2, "name": "CustomClient.exe"}, "customclient.exe", "终末地 游戏客户端", 1024.0
        )
        ProcessMonitorService._record_process_item(
            results, {"pid": 3, "name": "Helper.exe"}, "helper.exe", "MaaFgo 关联进程", 32.0
        )

        self.assertEqual([x["name"] for x in results["emulators"]], ["Ld9BoxHeadless.exe"])
        self.assertEqual([x["name"] for x in results["games"]], ["CustomClient.exe"])
        self.assertEqual([x["name"] for x in results["others"]], ["Helper.exe"])

