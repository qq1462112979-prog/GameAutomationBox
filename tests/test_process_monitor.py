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
            patch("gab.services.process_monitor.psutil.process_iter", return_value=fake_procs),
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
        with patch("gab.services.process_anchors.psutil.process_iter", return_value=fake_procs):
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
        with patch("gab.services.process_anchors.psutil.process_iter", return_value=[]):
            api_res = client.get("/api/games/probe-processes", params={"platform": "pc", "exec_path": r"J:\X\App.exe"})
        self.assertEqual(api_res.status_code, 200)
        self.assertTrue(api_res.json()["success"])

