# -*- coding: utf-8 -*-
"""
GAB 单实例互斥、残留后端清理与 /api/system/instance-info 单元测试
"""

import socket
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from gab.core import instance_guard


class TestInstanceGuard(unittest.TestCase):
    def test_try_acquire_mutex_handles_already_exists_and_access_denied(self):
        instance_guard._GLOBAL_MUTEX_HANDLE = None
        fake_kernel32 = MagicMock()
        last_err = {"val": 0}

        def _get_err():
            return last_err["val"]

        def _set_err(val):
            last_err["val"] = val

        with (
            patch("gab.core.instance_guard.os.name", "nt"),
            patch("gab.core.instance_guard.ctypes.WinDLL", return_value=fake_kernel32),
            patch("gab.core.instance_guard.ctypes.get_last_error", side_effect=_get_err),
            patch("gab.core.instance_guard.ctypes.set_last_error", side_effect=_set_err),
        ):
            fake_kernel32.CreateMutexW.return_value = 0
            last_err["val"] = 5
            self.assertFalse(instance_guard.try_acquire_instance_mutex("Global\\TestMutex"))

            def _exists(*args):
                last_err["val"] = 183
                return 1234

            fake_kernel32.CreateMutexW.side_effect = _exists
            self.assertFalse(instance_guard.try_acquire_instance_mutex("Global\\TestMutex"))
            fake_kernel32.CloseHandle.assert_called_with(1234)

            def _ok(*args):
                last_err["val"] = 0
                return 5678

            fake_kernel32.CreateMutexW.side_effect = _ok
            self.assertTrue(instance_guard.try_acquire_instance_mutex("Global\\TestMutex"))
            instance_guard.release_instance_mutex()
            fake_kernel32.CloseHandle.assert_called_with(5678)

    def test_is_gab_backend_process_distinguishes_unrelated_python(self):
        cases = [
            ("pythonw.exe", ["pythonw.exe", r"J:\_worktrees\issue-18\run_gab.py", "--silent"], True),
            ("GameAutomationBox_Server.exe", ["GameAutomationBox_Server.exe"], True),
            ("pythonw.exe", ["pythonw.exe", r"D:\Monitor\monitor_widget.pyw"], False),
            ("python.exe", ["python.exe", "-u", "./agent/main.py"], False),
        ]
        for name, cmd, expected in cases:
            proc = MagicMock()
            proc.name.return_value = name
            proc.cmdline.return_value = cmd
            self.assertEqual(instance_guard.is_gab_backend_process(proc), expected)

    def test_is_gab_backend_process_requires_gab_directory_for_real_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            unrelated_root = tmp_path / "unrelated"
            unrelated_root.mkdir()
            unrelated_script = unrelated_root / "run_gab.py"
            unrelated_script.write_text("print('not gab')\n", encoding="utf-8")

            fake_gab_root = tmp_path / "fake_gab"
            (fake_gab_root / "gab").mkdir(parents=True)
            (fake_gab_root / "gab" / "__init__.py").write_text("", encoding="utf-8")
            fake_script = fake_gab_root / "run_gab.py"
            fake_script.write_text("print('gab')\n", encoding="utf-8")

            proc_unrelated = MagicMock()
            proc_unrelated.name.return_value = "python.exe"
            proc_unrelated.cmdline.return_value = ["python.exe", str(unrelated_script)]
            proc_unrelated.cwd.return_value = ""
            self.assertFalse(instance_guard.is_gab_backend_process(proc_unrelated))

            proc_gab = MagicMock()
            proc_gab.name.return_value = "pythonw.exe"
            proc_gab.cmdline.return_value = ["pythonw.exe", str(fake_script), "--silent"]
            proc_gab.cwd.return_value = ""
            self.assertTrue(instance_guard.is_gab_backend_process(proc_gab))

            repo_root = Path(instance_guard.__file__).resolve().parents[2]
            proc_repo = MagicMock()
            proc_repo.name.return_value = "python.exe"
            proc_repo.cmdline.return_value = ["python.exe", str(repo_root / "run_gab.py")]
            proc_repo.cwd.return_value = ""
            self.assertTrue(instance_guard.is_gab_backend_process(proc_repo))

    def test_find_available_port_detects_wildcard_listen_via_loopback(self):
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.bind(("0.0.0.0", 0))
        srv.listen(1)
        busy_port = srv.getsockname()[1]
        try:
            self.assertFalse(instance_guard.is_port_truly_available("127.0.0.1", busy_port))
            self.assertNotEqual(instance_guard.find_available_port("127.0.0.1", busy_port, max_tries=10), busy_port)
        finally:
            srv.close()

    def test_resolve_same_dir_foreign_and_hung_scenarios(self):
        base_dir = Path(r"J:\二游自动化日常")
        old_proc = MagicMock(pid=34128)
        old_proc.create_time.return_value = time.time() - 600.0

        # 1. 同目录健康实例：唤起桌面窗口，不清理进程
        opened = []
        with (
            patch("gab.core.instance_guard.find_other_gab_backend_processes", return_value=[old_proc]),
            patch(
                "gab.core.instance_guard._probe_processes",
                return_value={"reachable": True, "has_instance_info": True, "port": 8765, "base_dir": str(base_dir), "web_exists": True},
            ),
            patch("gab.core.instance_guard.focus_existing_gab_window", return_value=False),
            patch("gab.core.instance_guard._reclaim_processes") as mock_reclaim,
        ):
            self.assertEqual(
                instance_guard.resolve_existing_instance_conflict(base_dir, "", "127.0.0.1", 8765, opened.append),
                "exit_handled",
            )
            self.assertEqual(opened, ["http://127.0.0.1:8765"])
            mock_reclaim.assert_not_called()

        # 2. 跨目录/失效资源残留实例：自动清理并接管
        with (
            patch("gab.core.instance_guard.find_other_gab_backend_processes", return_value=[old_proc]),
            patch(
                "gab.core.instance_guard._probe_processes",
                return_value={"reachable": True, "has_instance_info": True, "port": 8765, "base_dir": r"J:\_worktrees\issue-18", "web_exists": False, "running_tools_count": 0},
            ),
            patch("gab.core.instance_guard._reclaim_processes", return_value=[]) as mock_reclaim,
            patch("gab.core.instance_guard.try_acquire_instance_mutex", return_value=True),
        ):
            self.assertEqual(
                instance_guard.resolve_existing_instance_conflict(base_dir, "", "127.0.0.1", 8765, lambda _: None),
                "proceed_start",
            )
            mock_reclaim.assert_called_once()

        # 3. 无响应老进程：不等待长超时，立即清理
        with (
            patch("gab.core.instance_guard.find_other_gab_backend_processes", return_value=[old_proc]),
            patch("gab.core.instance_guard._probe_processes", return_value={"reachable": False, "port": 8765}),
            patch("gab.core.instance_guard._reclaim_processes", return_value=[]) as mock_reclaim,
            patch("gab.core.instance_guard.try_acquire_instance_mutex", return_value=True),
        ):
            t0 = time.time()
            res = instance_guard.resolve_existing_instance_conflict(base_dir, "", "127.0.0.1", 8765, lambda _: None)
            self.assertEqual(res, "proceed_start")
            self.assertLess(time.time() - t0, 2.0)
            mock_reclaim.assert_called_once()

        # 4. 外部有效目录正在执行任务：安全中止，不强杀
        with (
            patch("gab.core.instance_guard.find_other_gab_backend_processes", return_value=[old_proc]),
            patch(
                "gab.core.instance_guard._probe_processes",
                return_value={"reachable": True, "has_instance_info": True, "port": 8765, "base_dir": r"D:\GAB_Prod", "web_exists": True, "running_tools_count": 1},
            ),
            patch("gab.core.instance_guard._reclaim_processes") as mock_reclaim,
        ):
            self.assertEqual(
                instance_guard.resolve_existing_instance_conflict(base_dir, "", "127.0.0.1", 8765, lambda _: None),
                "exit_abort",
            )
            mock_reclaim.assert_not_called()

    def test_release_existing_port_ignores_non_gab_process(self):
        conn = SimpleNamespace(laddr=SimpleNamespace(port=8765), status="LISTEN", pid=99999)
        non_gab = MagicMock()
        non_gab.name.return_value = "node.exe"
        with (
            patch("psutil.net_connections", return_value=[conn]),
            patch("psutil.CONN_LISTEN", "LISTEN"),
            patch("psutil.Process", return_value=non_gab),
        ):
            instance_guard.release_existing_port(8765)
            non_gab.terminate.assert_not_called()

    def test_api_system_instance_info_endpoint(self):
        from fastapi.testclient import TestClient
        from gab.api.server import app

        resp = TestClient(app).get("/api/system/instance-info")
        self.assertEqual(resp.status_code, 200)
        data = resp.json()
        self.assertIn("pid", data)
        self.assertIn("base_dir", data)
        self.assertTrue(data["web_exists"])


if __name__ == "__main__":
    unittest.main()
