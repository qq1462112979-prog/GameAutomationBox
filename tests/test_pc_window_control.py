# -*- coding: utf-8 -*-
"""
PC 游戏自启动 CLI 参数自查、窗口校准与执行作用域单元测试
"""

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from gab.api.server import app
from gab.core.models import GameEntry, ToolConfig, WindowControlConfig
from gab.services.game_env import GameEnvironmentManager
from gab.services.pc_launch_inspector import (
    build_pc_window_cli_args,
    classify_cmdline_tokens,
    detect_pc_engine_fingerprint,
    should_apply_window_control,
)
from gab.services.window_manager import WindowManager


class TestPcLaunchInspector(unittest.TestCase):
    def test_window_control_defaults_and_scope(self):
        game = GameEntry(name="TestPC", platform="pc")
        self.assertEqual(game.window_control.apply_scope, "automation_only")
        self.assertEqual(game.window_control.launch_args_mode, "preset")
        self.assertFalse(game.window_control.win32_enforce)

        self.assertTrue(should_apply_window_control(game.window_control, is_automation=True))
        self.assertFalse(should_apply_window_control(game.window_control, is_automation=False))

        always_cfg = WindowControlConfig(apply_scope="always")
        self.assertEqual(always_cfg.apply_scope, "automation_only")
        self.assertFalse(should_apply_window_control(always_cfg, is_automation=False))
        self.assertTrue(should_apply_window_control(always_cfg, is_automation=True))

        # 即使内存中绕过校验器写入历史值 always，手动单启游戏仍必须拦截
        always_cfg.apply_scope = "always"
        self.assertFalse(should_apply_window_control(always_cfg, is_automation=False))
        self.assertTrue(should_apply_window_control(always_cfg, is_automation=True))

        off_cfg = WindowControlConfig(apply_scope="off")
        self.assertFalse(should_apply_window_control(off_cfg, is_automation=True))
        self.assertFalse(should_apply_window_control(off_cfg, is_automation=False))

    def test_detect_unity_and_launcher_risk(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            exe = root / "Launcher.exe"
            exe.write_bytes(b"MZ")
            (root / "UnityPlayer.dll").write_bytes(b"")
            (root / "MyGame_Data").mkdir()

            fp = detect_pc_engine_fingerprint(str(exe))
            self.assertEqual(fp["engine"], "unity")
            self.assertTrue(fp["has_launcher_risk"])
            self.assertIn("UnityPlayer.dll", fp["evidence"])
            self.assertGreaterEqual(len(fp["suggestions"]), 1)

    def test_detect_unreal_fingerprint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            exe = root / "Game-Win64-Shipping.exe"
            exe.write_bytes(b"MZ")
            (root / "Engine" / "Binaries").mkdir(parents=True)

            fp = detect_pc_engine_fingerprint(str(exe))
            self.assertEqual(fp["engine"], "unreal")
            self.assertIn("Engine/Binaries", fp["evidence"])

    def test_build_pc_window_cli_args_modes(self):
        unity_cfg = WindowControlConfig(
            window_mode="borderless",
            target_width=1280,
            target_height=720,
            target_monitor=2,
            custom_launch_args="-nolog",
        )
        self.assertEqual(
            build_pc_window_cli_args(unity_cfg, detected_engine="unity"),
            ["-popupwindow", "-screen-fullscreen", "0", "-screen-width", "1280", "-screen-height", "720", "-monitor", "2", "-nolog"],
        )

        ue_cfg = WindowControlConfig(window_mode="windowed", target_width=1600, target_height=900)
        self.assertEqual(
            build_pc_window_cli_args(ue_cfg, detected_engine="unreal"),
            ["-windowed", "-ResX=1600", "-ResY=900"],
        )

        none_cfg = WindowControlConfig(launch_args_mode="none", window_mode="borderless", target_width=1280, target_height=720)
        self.assertEqual(build_pc_window_cli_args(none_cfg, detected_engine="unity"), [])

        custom_cfg = WindowControlConfig(
            launch_args_mode="custom",
            window_mode="borderless",
            target_width=1280,
            target_height=720,
            custom_launch_args="-dx11 -windowed",
        )
        self.assertEqual(build_pc_window_cli_args(custom_cfg, detected_engine="unity"), ["-dx11", "-windowed"])

    def test_classify_cmdline_tokens_redacts_secrets(self):
        res = classify_cmdline_tokens([
            "-popupwindow",
            "-screen-width", "1280",
            "-screen-height", "720",
            "--auth_token=secret123456",
            "--ticket", "abc999xyz",
            "-culture=zh-Hans",
        ])
        self.assertEqual(res["safe_args"], ["-popupwindow", "-screen-width", "1280", "-screen-height", "720", "-culture=zh-Hans"])
        self.assertTrue(res["has_redacted"])
        self.assertIn("--auth_token=***", res["redacted_args"])
        self.assertNotIn("secret123456", " ".join(res["safe_args"]))
        self.assertNotIn("abc999xyz", " ".join(res["other_args"]))


class TestWindowManagerCalibrationAndScope(unittest.TestCase):
    def test_apply_window_profile_calculates_client_area_and_handles_anticheat(self):
        wm = WindowManager()
        state = {
            "style": 0x00CF0000,  # WS_OVERLAPPEDWINDOW
            "win_rect": (100, 100, 1936, 1119),
            "cli_rect": (0, 0, 1820, 980),
        }

        def _fake_set_long(_hwnd, _idx, new_style):
            state["style"] = new_style
            return 0

        def _fake_set_pos(_hwnd, _after, x, y, w, h, flags):
            if flags & 0x0020:  # SWP_FRAMECHANGED -> 模拟去边框后边框只剩 0x0 (或 16x39 -> 0x0)
                cw = state["cli_rect"][2]
                ch = state["cli_rect"][3]
                state["win_rect"] = (state["win_rect"][0], state["win_rect"][1], state["win_rect"][0] + cw, state["win_rect"][1] + ch)
            if not (flags & 0x0001):  # 非 SWP_NOSIZE
                cur_x = state["win_rect"][0] if (flags & 0x0002) else x
                cur_y = state["win_rect"][1] if (flags & 0x0002) else y
                state["win_rect"] = (cur_x, cur_y, cur_x + w, cur_y + h)
                state["cli_rect"] = (0, 0, w, h)
            return True

        mock_gui = MagicMock()
        mock_gui.GetWindowRect.side_effect = lambda _h: state["win_rect"]
        mock_gui.GetClientRect.side_effect = lambda _h: state["cli_rect"]
        mock_gui.GetWindowLong.side_effect = lambda _h, _idx: state["style"]
        mock_gui.GetWindowText.return_value = "Game"
        mock_gui.SetWindowLong.side_effect = _fake_set_long
        mock_gui.SetWindowPos.side_effect = _fake_set_pos

        fake_con = SimpleNamespace(
            GWL_STYLE=-16,
            WS_CAPTION=0x00C00000,
            WS_THICKFRAME=0x00040000,
            WS_MINIMIZEBOX=0x00020000,
            WS_MAXIMIZEBOX=0x00010000,
            WS_SYSMENU=0x00080000,
            SW_RESTORE=9,
            SW_MINIMIZE=6,
            SW_SHOWNOACTIVATE=4,
            SWP_FRAMECHANGED=0x0020,
            SWP_NOMOVE=0x0002,
            SWP_NOSIZE=0x0001,
            SWP_NOZORDER=0x0004,
            SWP_NOACTIVATE=0x0010,
        )

        cfg = WindowControlConfig(
            win32_enforce=True,
            window_mode="borderless",
            target_width=1280,
            target_height=720,
            target_monitor=2,
        )

        fake_monitors = [
            {"index": 1, "is_primary": True, "left": 0, "top": 0, "width": 1920, "height": 1080, "work_left": 0, "work_top": 0, "work_w": 1920, "work_h": 1040, "label": "显示器 1"},
            {"index": 2, "is_primary": False, "left": 1920, "top": 0, "width": 1920, "height": 1080, "work_left": 1920, "work_top": 0, "work_w": 1920, "work_h": 1040, "label": "显示器 2"},
        ]

        with (
            patch("gab.services.window_manager.HAS_WIN32", True),
            patch("gab.services.window_manager.win32gui", mock_gui),
            patch("gab.services.window_manager.win32con", fake_con),
            patch.object(wm, "list_monitors", return_value=fake_monitors),
            patch.object(wm, "collect_pids_for_game", return_value=[555]),
            patch.object(wm, "find_windows_for_pids", return_value=[{"hwnd": 999, "pid": 555, "title": "Game"}]),
        ):
            res = wm.apply_window_profile(seed_pids=[555], win_cfg=cfg, wait_sec=0.0)
            self.assertTrue(res["found"])
            self.assertTrue(res["applied"])
            self.assertFalse(res["degraded"])
            self.assertTrue(res["after"]["borderless"])
            self.assertEqual(res["after"]["client_w"], 1280)
            self.assertEqual(res["after"]["client_h"], 720)
            # 应定位至第 2 块显示器工作区居中位置 (>= 1920)
            self.assertGreaterEqual(res["after"]["window_x"], 1920)

        # 反作弊保护窗口句柄导致拒绝访问时，应降级放行而不抛异常
        mock_gui_deny = MagicMock()
        mock_gui_deny.GetWindowRect.return_value = (0, 0, 1920, 1080)
        mock_gui_deny.GetClientRect.return_value = (0, 0, 1920, 1080)
        mock_gui_deny.GetWindowLong.return_value = 0x00CF0000
        mock_gui_deny.SetWindowLong.side_effect = PermissionError("Access is denied")

        with (
            patch("gab.services.window_manager.HAS_WIN32", True),
            patch("gab.services.window_manager.win32gui", mock_gui_deny),
            patch("gab.services.window_manager.win32con", fake_con),
            patch.object(wm, "collect_pids_for_game", return_value=[555]),
            patch.object(wm, "find_windows_for_pids", return_value=[{"hwnd": 999, "pid": 555, "title": "Game"}]),
        ):
            res_deny = wm.apply_window_profile(seed_pids=[555], win_cfg=cfg, wait_sec=0.0)
            self.assertTrue(res_deny["found"])
            self.assertFalse(res_deny["applied"])
            self.assertTrue(res_deny["degraded"])
            self.assertIn("Access is denied", res_deny["reason"])

    def test_automation_only_scope_skips_manual_launch_and_injects_in_automation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            exe = root / "UnityGame.exe"
            exe.write_bytes(b"MZ")
            (root / "UnityPlayer.dll").write_bytes(b"")

            game = GameEntry(
                id="g_pc_1",
                name="UnityPC",
                platform="pc",
                game_exec_path=str(exe),
                window_control=WindowControlConfig(
                    apply_scope="automation_only",
                    window_mode="borderless",
                    target_width=1280,
                    target_height=720,
                ),
            )
            tool = ToolConfig(id="t_pc", name="DailyTool", game_id=game.id)
            mgr = GameEnvironmentManager()

            with patch.object(mgr, "launch_local_executable", return_value={"success": True, "already_running": False, "pid": 100}) as mock_launch:
                mgr.launch_game_entry(game)
                self.assertEqual(mock_launch.call_args.kwargs.get("extra_args"), [])

            with (
                patch.object(mgr, "check_game_alive", side_effect=[False, True]),
                patch.object(mgr, "launch_local_executable", return_value={"success": True, "already_running": False, "pid": 200}) as mock_auto_launch,
            ):
                mgr.launch_pc_game_client(
                    game,
                    tool,
                    wait_sec=3,
                    ctx=None,
                    emit_log=lambda *_: None,
                    interruptible_sleep=lambda *_: True,
                )
                self.assertEqual(
                    mock_auto_launch.call_args.kwargs.get("extra_args"),
                    ["-popupwindow", "-screen-fullscreen", "0", "-screen-width", "1280", "-screen-height", "720"],
                )

    def test_pc_probe_and_test_window_routes(self):
        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            exe = root / "Game.exe"
            exe.write_bytes(b"MZ")
            (root / "UnityPlayer.dll").write_bytes(b"")

            r_probe = client.get("/api/games/probe-pc-launch", params={"exec_path": str(exe)})
            self.assertEqual(r_probe.status_code, 200)
            self.assertEqual(r_probe.json()["fingerprint"]["engine"], "unity")

            r_mon = client.get("/api/window/monitors")
            self.assertEqual(r_mon.status_code, 200)
            self.assertTrue(r_mon.json()["success"])
            self.assertIsInstance(r_mon.json()["monitors"], list)

            fake_proc = MagicMock()
            fake_proc.info = {
                "pid": 4242,
                "name": "Game.exe",
                "exe": str(exe),
                "cmdline": [str(exe), "-popupwindow", "--auth_token=secret123", "-lang=cn"],
            }
            with patch("gab.services.pc_launch_inspector.psutil.process_iter", return_value=[fake_proc]):
                r_live = client.get("/api/games/probe-pc-launch", params={"exec_path": str(exe)})
                self.assertEqual(r_live.status_code, 200)
                live_items = r_live.json()["live_processes"]
                self.assertEqual(len(live_items), 1)
                self.assertTrue(live_items[0]["has_safe_args"])
                self.assertEqual(live_items[0]["safe_args"], ["-popupwindow"])
                self.assertNotIn("other_args_str", live_items[0])
                self.assertNotIn("redacted_args", live_items[0])

            with patch(
                "gab.api.routers.games.game_env_manager.test_pc_window_launch",
                return_value={"success": True, "found": True, "client_w": 1280, "client_h": 720, "cli_args": ["-popupwindow"], "message": "ok"},
            ) as mock_test:
                r_test = client.post(
                    "/api/games/test-pc-window",
                    json={
                        "name": "UnityTest",
                        "game_exec_path": str(exe),
                        "window_control": {"window_mode": "borderless", "target_width": 1280, "target_height": 720},
                    },
                )
                self.assertEqual(r_test.status_code, 200)
                self.assertTrue(r_test.json()["found"])
                mock_test.assert_called_once()

    def test_post_launch_state_focus_brings_window_to_front_without_enforce(self):
        cfg = WindowControlConfig(win32_enforce=False, post_launch_state="focus")
        self.assertEqual(cfg.post_launch_state, "focus")
        self.assertEqual(WindowControlConfig(post_launch_state="invalid_val").post_launch_state, "normal")

        wm = WindowManager()
        mock_gui = MagicMock()
        mock_gui.GetWindowRect.return_value = (100, 100, 1380, 820)
        mock_gui.GetClientRect.return_value = (0, 0, 1280, 720)
        mock_gui.GetWindowLong.return_value = 0x00CF0000
        mock_gui.GetWindowText.return_value = "Game"
        fake_con = SimpleNamespace(GWL_STYLE=-16, WS_CAPTION=0x00C00000, WS_THICKFRAME=0x00040000)

        with (
            patch("gab.services.window_manager.HAS_WIN32", True),
            patch("gab.services.window_manager.win32gui", mock_gui),
            patch("gab.services.window_manager.win32con", fake_con),
            patch.object(wm, "collect_pids_for_game", return_value=[777]),
            patch.object(wm, "find_windows_for_pids", return_value=[{"hwnd": 888, "pid": 777, "title": "Game"}]),
            patch.object(wm, "_bring_hwnd_to_front") as mock_front,
        ):
            res = wm.apply_window_profile(seed_pids=[777], win_cfg=cfg, wait_sec=0.0)
            self.assertTrue(res["found"])
            self.assertTrue(res["applied"])
            mock_front.assert_called_once_with(888)

    def test_bring_hwnd_to_front_lifts_zorder_and_uses_queue_attach_on_lock(self):
        wm = WindowManager()
        mock_gui = MagicMock()
        mock_gui.IsWindow.return_value = True
        mock_gui.IsWindowVisible.return_value = True
        mock_gui.GetWindowLong.return_value = 0
        mock_gui.GetForegroundWindow.side_effect = [500, 888]
        mock_gui.SetForegroundWindow.side_effect = [RuntimeError("locked"), None]
        fake_con = SimpleNamespace(
            SW_RESTORE=9,
            SW_SHOW=5,
            GWL_EXSTYLE=-20,
            WS_EX_TOPMOST=0x00000008,
            HWND_TOPMOST=-1,
            HWND_NOTOPMOST=-2,
            SWP_NOMOVE=0x0002,
            SWP_NOSIZE=0x0001,
            SWP_SHOWWINDOW=0x0040,
        )

        with (
            patch("gab.services.window_manager.HAS_WIN32", True),
            patch("gab.services.window_manager.os.name", "nt"),
            patch("gab.services.window_manager.win32gui", mock_gui),
            patch("gab.services.window_manager.win32con", fake_con),
            patch("gab.services.window_manager.ctypes.windll.user32") as mock_u32,
            patch("gab.services.window_manager._get_window_thread_pid", side_effect=[(111, 10), (222, 20)]),
        ):
            mock_u32.IsIconic.return_value = 0
            mock_u32.AttachThreadInput.return_value = 1
            wm._bring_hwnd_to_front(888)

        # 应执行 HWND_TOPMOST -> HWND_NOTOPMOST 物理抬升 Z 序，并初始化输入队列后附加线程
        top_calls = [c.args[1] for c in mock_gui.SetWindowPos.call_args_list]
        self.assertEqual(top_calls, [-1, -2])
        mock_u32.PeekMessageW.assert_called_once()
        self.assertGreaterEqual(mock_u32.AttachThreadInput.call_count, 2)

