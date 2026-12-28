# -*- coding: utf-8 -*-
"""模拟器窗口控制与控制台能力探测单元测试"""

import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from fastapi.testclient import TestClient

from gab.api.server import app
from gab.core.models import GameEntry, ToolConfig, WindowControlConfig
from gab.services.emulator_driver import (
    AdbHelper,
    BlueStacksDriver,
    GenericEmulatorDriver,
    LDPlayerDriver,
    MEmuDriver,
    MuMu12Driver,
    NoxDriver,
    emulator_driver_manager,
)
from gab.services.emulator_window_inspector import (
    apply_emulator_host_window,
    apply_emulator_prelaunch_config,
    inspect_emulator_instance_window,
    probe_emulator_console_capabilities,
    probe_emulator_window_profile,
)
from gab.services.game_env import GameEnvironmentManager


class TestEmulatorWindowControl(unittest.TestCase):
    def test_window_control_emulator_fields_and_normalization(self):
        cfg = WindowControlConfig(
            apply_scope="always",
            emu_sync_resolution=True,
            emu_android_width=1280,
            emu_android_height=720,
            emu_android_dpi=240,
            emu_lock_window="LOCK",
            win32_enforce=True,
            target_monitor=2,
            pos_x=100,
            pos_y=50,
        )
        self.assertEqual(cfg.apply_scope, "automation_only")
        self.assertTrue(cfg.emu_sync_resolution)
        self.assertEqual(cfg.emu_android_width, 1280)
        self.assertEqual(cfg.emu_android_height, 720)
        self.assertEqual(cfg.emu_android_dpi, 240)
        self.assertEqual(cfg.emu_lock_window, "lock")

        # 手动单启游戏 (is_automation=False) 永不生效
        res_manual_pre = apply_emulator_prelaunch_config("unused", 0, cfg, is_automation=False)
        self.assertFalse(res_manual_pre["applied"])
        res_manual_host = apply_emulator_host_window("unused", index=0, win_cfg=cfg, is_automation=False)
        self.assertFalse(res_manual_host["applied"])

        fallback = WindowControlConfig(emu_lock_window="invalid_val")
        self.assertEqual(fallback.emu_lock_window, "keep")

    def test_probe_console_capabilities_enforces_pe_safety_and_parses_help(self):
        with tempfile.TemporaryDirectory() as tmp:
            console = Path(tmp) / "ldconsole.exe"
            console.write_bytes(b"MZ")
            drv = LDPlayerDriver(tmp, str(console))

            # 若 PE 头校验判定为 GUI 程序，严禁执行 --help 子进程
            with (
                patch("gab.services.emulator_window_inspector.is_gui_executable", return_value=True),
                patch("gab.services.emulator_window_inspector.subprocess.run") as mock_run,
            ):
                caps_gui = probe_emulator_console_capabilities(drv)
                mock_run.assert_not_called()
                self.assertFalse(caps_gui["console_verified"])
                self.assertFalse(caps_gui["supports_android_resolution"])

            help_out = (
                "Commands:\n"
                "list2\n"
                "modify <--index mnq_idx> [--resolution <w,h,dpi>] [--lockwindow <1 | 0>]\n"
            ).encode("utf-8")
            with (
                patch("gab.services.emulator_window_inspector.is_gui_executable", return_value=False),
                patch(
                    "gab.services.emulator_window_inspector.subprocess.run",
                    return_value=subprocess.CompletedProcess([], 0, stdout=help_out, stderr=b""),
                ),
            ):
                caps_ok = probe_emulator_console_capabilities(drv)
                self.assertTrue(caps_ok["console_verified"])
                self.assertTrue(caps_ok["supports_android_resolution"])
                self.assertTrue(caps_ok["supports_lock_window"])
                self.assertTrue(caps_ok["supports_read_resolution"])

            gen_drv = GenericEmulatorDriver(tmp, str(console))
            caps_gen = probe_emulator_console_capabilities(gen_drv)
            self.assertFalse(caps_gen["supports_android_resolution"])
            self.assertTrue(caps_gen["supports_host_win32"])

    def test_inspect_ldplayer_list2_reads_resolution_and_window_metrics(self):
        with tempfile.TemporaryDirectory() as tmp:
            console = Path(tmp) / "ldconsole.exe"
            console.write_bytes(b"MZ")
            drv = LDPlayerDriver(tmp, str(console))
            raw_list2 = "0,雷电模拟器-0,0,0,0,-1,-1,1280,720,240\n1,雷电多开-1,1002,0,1,4321,4322,1920,1080,280\n".encode("gbk")

            with (
                patch.object(emulator_driver_manager, "get_driver", return_value=drv),
                patch.object(drv, "is_running", return_value=True),
                patch("gab.services.emulator_window_inspector.is_gui_executable", return_value=False),
                patch("gab.services.emulator_window_inspector.subprocess.check_output", return_value=raw_list2),
                patch("gab.services.emulator_window_inspector._is_valid_hwnd", return_value=True),
                patch(
                    "gab.services.emulator_window_inspector.window_manager.inspect_window",
                    return_value={"hwnd": 1002, "window_w": 1300, "window_h": 760, "client_w": 1280, "client_h": 720, "window_x": 1920, "window_y": 0},
                ),
            ):
                info = inspect_emulator_instance_window(tmp, index=1)
                self.assertTrue(info["is_running"])
                self.assertEqual(info["instance_name"], "雷电多开-1")
                self.assertEqual(info["pid"], 4321)
                self.assertEqual(info["top_hwnd"], 1002)
                self.assertEqual(info["android_width"], 1920)
                self.assertEqual(info["android_height"], 1080)
                self.assertEqual(info["android_dpi"], 280)
                self.assertEqual(info["window"]["window_x"], 1920)

    def test_prelaunch_config_writes_when_stopped_and_skips_when_running(self):
        with tempfile.TemporaryDirectory() as tmp:
            console = Path(tmp) / "ldconsole.exe"
            console.write_bytes(b"MZ")
            drv = LDPlayerDriver(tmp, str(console))
            cfg = WindowControlConfig(
                apply_scope="automation_only",
                emu_sync_resolution=True,
                emu_android_width=1280,
                emu_android_height=720,
                emu_android_dpi=0,
                emu_lock_window="lock",
            )

            stopped_inst = {"is_running": False, "android_width": 1920, "android_height": 1080, "android_dpi": 280}
            ld_caps = {
                "driver_name": "ldplayer",
                "driver_label": "雷电模拟器 (LDPlayer)",
                "supports_android_resolution": True,
                "supports_lock_window": True,
            }

            with (
                patch.object(emulator_driver_manager, "get_driver", return_value=drv),
                patch("gab.services.emulator_window_inspector.probe_emulator_console_capabilities", return_value=ld_caps),
                patch("gab.services.emulator_window_inspector.inspect_emulator_instance_window", return_value=stopped_inst),
                patch(
                    "gab.services.emulator_window_inspector.subprocess.run",
                    return_value=subprocess.CompletedProcess([], 0, stdout=b"", stderr=b""),
                ) as mock_run,
            ):
                res = apply_emulator_prelaunch_config(tmp, 1, cfg, is_automation=True)
                self.assertTrue(res["applied"])
                called_cmd = mock_run.call_args.args[0]
                self.assertEqual(
                    called_cmd,
                    [str(console), "modify", "--index", "1", "--resolution", "1280,720,240", "--lockwindow", "1"],
                )

            # 手动启动时若 scope=automation_only 应跳过
            res_manual = apply_emulator_prelaunch_config(tmp, 1, cfg, is_automation=False)
            self.assertFalse(res_manual["applied"])
            self.assertTrue(res_manual["skipped"])

            # 运行中时不得强杀，仅安全跳过并提示
            running_inst = {"is_running": True, "android_width": 1920, "android_height": 1080}
            with (
                patch.object(emulator_driver_manager, "get_driver", return_value=drv),
                patch("gab.services.emulator_window_inspector.probe_emulator_console_capabilities", return_value=ld_caps),
                patch("gab.services.emulator_window_inspector.inspect_emulator_instance_window", return_value=running_inst),
            ):
                res_run = apply_emulator_prelaunch_config(tmp, 1, cfg, is_automation=True)
                self.assertFalse(res_run["applied"])
                self.assertTrue(res_run["skipped_running"])
                self.assertIn("1280×720", res_run["reason"])

    def test_prelaunch_config_supports_nox_and_memu_and_mumu(self):
        with tempfile.TemporaryDirectory() as tmp:
            nox_exe = Path(tmp) / "NoxConsole.exe"
            memu_exe = Path(tmp) / "memuc.exe"
            mumu_exe = Path(tmp) / "MuMuManager.exe"
            for p in (nox_exe, memu_exe, mumu_exe):
                p.write_bytes(b"MZ")

            cfg = WindowControlConfig(
                apply_scope="always",
                emu_sync_resolution=True,
                emu_android_width=1280,
                emu_android_height=720,
                emu_android_dpi=240,
            )
            stopped = {"is_running": False}

            nox_drv = NoxDriver(tmp, str(nox_exe))
            with (
                patch.object(emulator_driver_manager, "get_driver", return_value=nox_drv),
                patch("gab.services.emulator_window_inspector.probe_emulator_console_capabilities", return_value={"driver_name": "nox", "supports_android_resolution": True}),
                patch("gab.services.emulator_window_inspector.inspect_emulator_instance_window", return_value=stopped),
                patch("gab.services.emulator_window_inspector.subprocess.run", return_value=subprocess.CompletedProcess([], 0)) as mock_run,
            ):
                res = apply_emulator_prelaunch_config(tmp, 2, cfg, is_automation=True)
                self.assertTrue(res["applied"])
                self.assertEqual(mock_run.call_args.args[0], [str(nox_exe), "modify", "-index:2", "-resolution:1280,720,240"])

            memu_drv = MEmuDriver(tmp, str(memu_exe))
            with (
                patch.object(emulator_driver_manager, "get_driver", return_value=memu_drv),
                patch("gab.services.emulator_window_inspector.probe_emulator_console_capabilities", return_value={"driver_name": "memu", "supports_android_resolution": True}),
                patch("gab.services.emulator_window_inspector.inspect_emulator_instance_window", return_value=stopped),
                patch("gab.services.emulator_window_inspector.subprocess.run", return_value=subprocess.CompletedProcess([], 0)) as mock_run,
            ):
                res = apply_emulator_prelaunch_config(tmp, 0, cfg, is_automation=True)
                self.assertTrue(res["applied"])
                self.assertEqual(mock_run.call_args.args[0], [str(memu_exe), "setconfigex", "-i", "0", "custom_resolution", "1280 720 240"])

            mumu_drv = MuMu12Driver(tmp, str(mumu_exe))
            with (
                patch.object(emulator_driver_manager, "get_driver", return_value=mumu_drv),
                patch("gab.services.emulator_window_inspector.probe_emulator_console_capabilities", return_value={"driver_name": "mumu12", "supports_android_resolution": True}),
                patch("gab.services.emulator_window_inspector.inspect_emulator_instance_window", return_value=stopped),
                patch("gab.services.emulator_window_inspector._resolve_mumu_resolution_keys", return_value=("resolution_width.custom", "resolution_height.custom")),
                patch("gab.services.emulator_window_inspector.subprocess.run", return_value=subprocess.CompletedProcess([], 0)) as mock_run,
            ):
                res = apply_emulator_prelaunch_config(tmp, 0, cfg, is_automation=True)
                self.assertTrue(res["applied"])
                called_cmds = [c.args[0] for c in mock_run.call_args_list]
                self.assertIn([str(mumu_exe), "setting", "-v", "0", "-k", "resolution_width.custom", "-val", "1280"], called_cmds)

    def test_apply_emulator_host_window_isolates_instance_pid_and_keeps_border_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            drv = LDPlayerDriver(tmp, str(Path(tmp) / "ldconsole.exe"))
            cfg = WindowControlConfig(
                apply_scope="always",
                window_mode="borderless",  # 应被宿主窗口强制保护覆写为 keep
                win32_enforce=True,
                target_monitor=2,
                pos_x=10,
                pos_y=20,
            )
            fake_inst = {"instance_name": "雷电-1", "pid": 0, "window": {"hwnd": 888}}

            with (
                patch.object(emulator_driver_manager, "get_driver", return_value=drv),
                patch.object(drv, "get_running_pids", return_value={1111: "雷电模拟器 #0 (主窗口)", 2222: "雷电模拟器 #1 (主窗口)", 3333: "雷电模拟器 #1 (虚拟内核)"}),
                patch("gab.services.emulator_window_inspector.inspect_emulator_instance_window", return_value=fake_inst),
                patch(
                    "gab.services.emulator_window_inspector.window_manager.apply_window_profile",
                    return_value={"found": True, "applied": True, "after": {"window_w": 1300, "window_h": 760, "client_w": 1280, "client_h": 720, "window_x": 1930, "window_y": 20}},
                ) as mock_apply,
            ):
                res = apply_emulator_host_window(tmp, index=1, win_cfg=cfg, game_name="FGO", is_automation=True)
                self.assertTrue(res["applied"])
                self.assertEqual(mock_apply.call_args.kwargs["seed_pids"], [2222, 3333])
                passed_cfg = mock_apply.call_args.kwargs["win_cfg"]
                self.assertEqual(passed_cfg.window_mode, "keep")

    def test_ensure_emulator_ready_runs_prelaunch_and_host_calibration(self):
        with tempfile.TemporaryDirectory() as tmp:
            drv = LDPlayerDriver(tmp, str(Path(tmp) / "ldconsole.exe"))
            game = GameEntry(
                id="g_emu_1",
                name="FGO-Test",
                platform="emulator",
                emulator_dir=tmp,
                emulator_index=0,
                window_control=WindowControlConfig(
                    apply_scope="automation_only",
                    emu_sync_resolution=True,
                    emu_android_width=1280,
                    emu_android_height=720,
                    win32_enforce=True,
                    target_monitor=2,
                ),
            )
            tool = ToolConfig(id="t_emu", name="AutoFGO", game_id=game.id)
            mgr = GameEnvironmentManager()

            with (
                patch.object(emulator_driver_manager, "get_driver", return_value=drv),
                patch.object(drv, "is_running", side_effect=[False, True]),
                patch.object(emulator_driver_manager, "resolve_adb_address", return_value="127.0.0.1:5555"),
                patch.object(emulator_driver_manager, "launch_instance", return_value=True) as mock_launch,
                patch("gab.services.emulator_window_inspector.apply_emulator_prelaunch_config") as mock_pre,
                patch("gab.services.emulator_window_inspector.apply_emulator_host_window", return_value={"found": True, "applied": True, "after": {"window_w": 1280, "window_h": 720, "window_x": 1920, "window_y": 0}}) as mock_host,
                patch("gab.services.game_env.AdbHelper.resolve_adb_executable", return_value="adb.exe"),
                patch("gab.services.game_env.AdbHelper.is_boot_completed", return_value=True),
            ):
                mgr.ensure_emulator_ready(
                    tool=tool,
                    wait_sec=5,
                    game=game,
                    ctx=SimpleNamespace(stop_requested=False),
                    emit_log=lambda *_: None,
                    interruptible_sleep=lambda *_: True,
                )
                mock_pre.assert_called_once()
                mock_launch.assert_called_once_with(tmp, 0)
                mock_host.assert_called_once()

    def test_emulator_probe_and_test_window_routes(self):
        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        with tempfile.TemporaryDirectory() as tmp:
            with patch(
                "gab.services.emulator_window_inspector.probe_emulator_console_capabilities",
                return_value={"driver_name": "ldplayer", "driver_label": "雷电模拟器", "supports_android_resolution": True},
            ):
                r_probe = client.get(f"/api/games/probe-emulator-window?emu_dir={tmp}&index=0")
                self.assertEqual(r_probe.status_code, 200)
                self.assertTrue(r_probe.json()["success"])
                self.assertEqual(r_probe.json()["capabilities"]["driver_name"], "ldplayer")

            with patch(
                "gab.services.emulator_window_inspector.test_emulator_window_launch",
                return_value={"success": True, "found": True, "message": "安卓 1280×720 · 宿主外框 1300×760 @ (1920, 0)"},
            ):
                r_test = client.post(
                    "/api/games/test-emulator-window",
                    json={"name": "FGO", "emulator_dir": tmp, "emulator_index": 0, "window_control": {"win32_enforce": True}},
                )
                self.assertEqual(r_test.status_code, 200)
                self.assertTrue(r_test.json()["found"])


class TestBlueStacksDriverAndWindowControl(unittest.TestCase):
    def _write_sample_conf(self, path: Path) -> None:
        path.write_text(
            'bst.feature.rooting="0"\n'
            'bst.instance.Nougat32.display_name="BlueStacks 0"\n'
            'bst.instance.Nougat32.status.adb_port="5555"\n'
            'bst.instance.Nougat32.fb_width="1280"\n'
            'bst.instance.Nougat32.fb_height="720"\n'
            'bst.instance.Nougat32.dpi="240"\n'
            'bst.instance.Pie64_1.display_name="BlueStacks 1"\n'
            'bst.instance.Pie64_1.status.adb_port="5565"\n'
            'bst.instance.Pie64_1.fb_width="1600"\n'
            'bst.instance.Pie64_1.fb_height="900"\n'
            'bst.instance.Pie64_1.dpi="280"\n',
            encoding="utf-8",
        )

    def test_detection_known_exes_and_hd_adb_resolution(self):
        with tempfile.TemporaryDirectory() as tmp:
            emu_dir = Path(tmp)
            (emu_dir / "HD-Player.exe").write_bytes(b"MZ")
            (emu_dir / "HD-Adb.exe").write_bytes(b"MZ")
            self._write_sample_conf(emu_dir / "bluestacks.conf")

            drv = emulator_driver_manager.get_driver(tmp)
            self.assertIsInstance(drv, BlueStacksDriver)
            assert isinstance(drv, BlueStacksDriver)
            self.assertEqual(drv.get_adb_address(0), "127.0.0.1:5555")
            self.assertEqual(drv.get_adb_address(1), "127.0.0.1:5565")
            self.assertEqual(drv.get_adb_address(2), "127.0.0.1:5575")

            self.assertEqual(AdbHelper.resolve_adb_executable(tmp), str(emu_dir / "HD-Adb.exe"))
            known = emulator_driver_manager.get_known_emulator_exes()
            self.assertEqual(known.get("hd-player.exe"), "BlueStacks (主窗口)")
            self.assertIn("bstkvmmgr.exe", known)

    def test_multi_instance_process_isolation_launch_and_quit(self):
        with tempfile.TemporaryDirectory() as tmp:
            emu_dir = Path(tmp)
            player = emu_dir / "HD-Player.exe"
            player.write_bytes(b"MZ")
            self._write_sample_conf(emu_dir / "bluestacks.conf")
            drv = BlueStacksDriver(tmp, str(player))

            fake_procs = [
                SimpleNamespace(
                    info={
                        "pid": 1001,
                        "name": "HD-Player.exe",
                        "exe": str(player),
                        "cmdline": [str(player), "--instance", "Nougat32"],
                    }
                ),
                SimpleNamespace(
                    info={
                        "pid": 1002,
                        "name": "HD-Player.exe",
                        "exe": str(player),
                        "cmdline": [str(player), "--instance", "Pie64_1"],
                    }
                ),
            ]
            with patch("gab.services.emulator_driver.psutil.process_iter", return_value=fake_procs):
                self.assertTrue(drv.is_running(0))
                self.assertTrue(drv.is_running(1))
                self.assertFalse(drv.is_running(2))
                pid_map = drv.get_running_pids()
                self.assertEqual(pid_map[1001], "BlueStacks #0 (Nougat32) (主窗口)")
                self.assertEqual(pid_map[1002], "BlueStacks #1 (Pie64_1) (主窗口)")

            with patch("gab.services.emulator_bluestacks.launch_detached_process") as mock_launch:
                self.assertTrue(drv.launch(1))
                mock_launch.assert_called_once_with([str(player), "--instance", "Pie64_1"], cwd=tmp)

            terminated: list[int] = []
            with (
                patch("gab.services.emulator_driver.psutil.process_iter", return_value=fake_procs),
                patch(
                    "gab.services.emulator_driver.psutil.Process",
                    side_effect=lambda pid: SimpleNamespace(terminate=lambda: terminated.append(pid)),
                ),
            ):
                self.assertTrue(drv.quit(1))
                self.assertEqual(terminated, [1002])

    def test_capabilities_inspect_and_prelaunch_resolution_sync(self):
        with tempfile.TemporaryDirectory() as tmp:
            emu_dir = Path(tmp)
            (emu_dir / "HD-Player.exe").write_bytes(b"MZ")
            conf_path = emu_dir / "bluestacks.conf"
            self._write_sample_conf(conf_path)
            drv = BlueStacksDriver(tmp, str(emu_dir / "HD-Player.exe"))

            with patch("gab.services.emulator_window_inspector.subprocess.run") as mock_run:
                caps = probe_emulator_console_capabilities(drv)
                mock_run.assert_not_called()
                self.assertEqual(caps["driver_name"], "bluestacks")
                self.assertTrue(caps["console_verified"])
                self.assertTrue(caps["supports_android_resolution"])
                self.assertTrue(caps["supports_read_resolution"])
                self.assertFalse(caps["supports_lock_window"])

            with (
                patch.object(drv, "is_running", return_value=False),
                patch.object(emulator_driver_manager, "get_driver", return_value=drv),
            ):
                inst = inspect_emulator_instance_window(tmp, index=1)
                self.assertEqual(inst["driver_name"], "bluestacks")
                self.assertEqual(inst["instance_name"], "BlueStacks 1")
                self.assertEqual(inst["android_width"], 1600)
                self.assertEqual(inst["android_height"], 900)
                self.assertEqual(inst["android_dpi"], 280)

                win_cfg = WindowControlConfig(
                    apply_scope="always",
                    emu_sync_resolution=True,
                    emu_android_width=1920,
                    emu_android_height=1080,
                    emu_android_dpi=320,
                )
                pre = apply_emulator_prelaunch_config(tmp, index=1, win_cfg=win_cfg, is_automation=True)
                self.assertTrue(pre["applied"])
                self.assertTrue(pre["supported"])

            conf_text = conf_path.read_text(encoding="utf-8")
            self.assertIn('bst.feature.rooting="0"', conf_text)
            self.assertIn('bst.instance.Pie64_1.fb_width="1920"', conf_text)
            self.assertIn('bst.instance.Pie64_1.fb_height="1080"', conf_text)
            self.assertIn('bst.instance.Pie64_1.dpi="320"', conf_text)
            # 确认未误改其他实例配置
            self.assertIn('bst.instance.Nougat32.fb_width="1280"', conf_text)


if __name__ == "__main__":
    unittest.main()

