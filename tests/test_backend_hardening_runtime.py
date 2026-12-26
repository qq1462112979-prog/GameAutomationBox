# -*- coding: utf-8 -*-
"""
Milestone 0 后端运行时加固单元测试：
1. ProcessMonitorService 单飞非阻塞缓存快照 & ADB 并发探测防惊群
2. WSConnectionManager 并发广播超时剔除慢客户端 & 日志批量合并 (log_batch)
3. GET /api/history/{run_id}/log 有界尾部读取、UTF-8 边界对齐与截断元数据
4. 清理失效公开路径 /api/remote/status & log_watchdog 超长行保护
"""

import asyncio
import io
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, List, Optional, Tuple, cast
from unittest.mock import patch

from fastapi.testclient import TestClient

from gab.api import server as server_module
from gab.api.routers.system_diagnostics import (
    MAX_HISTORY_LOG_TAIL_BYTES,
    _read_bounded_tail_utf8,
)
from gab.api.server import WSConnectionManager, app
from gab.core.config import config_manager
from gab.core.models import GameEntry, TaskRunRecord, ToolConfig
from gab.services.log_watchdog import (
    MAX_STDOUT_LINE_CHARS,
    ActiveProcessContext,
    build_log_batch_message,
    stdout_reader_loop,
)
from gab.services.process_monitor import ProcessMonitorService


class _FakeWebSocket:
    def __init__(self, delay_sec: float = 0.0, fail: bool = False):
        self.delay_sec = delay_sec
        self.fail = fail
        self.received: List[Tuple[float, Dict[str, Any]]] = []
        self.closed = False
        self.close_code: Optional[int] = None

    async def accept(self) -> None:
        return None

    async def send_json(self, message: Dict[str, Any]) -> None:
        if self.delay_sec > 0:
            await asyncio.sleep(self.delay_sec)
        if self.fail:
            raise RuntimeError("broken pipe")
        self.received.append((time.monotonic(), message))

    async def close(self, code: int = 1000) -> None:
        self.closed = True
        self.close_code = code


class TestProcessMonitorSingleFlightSnapshot(unittest.TestCase):
    def setUp(self):
        ProcessMonitorService.wait_for_refresh(timeout=2.0)
        ProcessMonitorService.reset_snapshot_cache()
        ProcessMonitorService.invalidate_adb_cache()

    def tearDown(self):
        ProcessMonitorService.wait_for_refresh(timeout=2.0)
        ProcessMonitorService.reset_snapshot_cache()
        ProcessMonitorService.invalidate_adb_cache()

    def test_game_processes_http_is_non_blocking_and_single_flight(self):
        scan_started = threading.Event()
        allow_finish = threading.Event()
        scan_calls = 0
        scan_lock = threading.Lock()

        fake_result = {
            "summary": {"total_running": 1, "total_memory_mb": 256.5},
            "emulators": [],
            "games": [{"pid": 9001, "name": "DemoGame.exe", "display_name": "Demo 游戏客户端", "memory_mb": 256.5}],
            "tools": [],
            "others": [],
            "tool_presence": {},
        }

        def _slow_scan(**_kwargs: Any) -> Dict[str, Any]:
            nonlocal scan_calls
            with scan_lock:
                scan_calls += 1
            scan_started.set()
            allow_finish.wait(timeout=3.0)
            return fake_result

        client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
        with patch.object(ProcessMonitorService, "scan_active_processes", side_effect=_slow_scan):
            t0 = time.monotonic()
            responses = [client.get("/api/system/game-processes") for _ in range(5)]
            elapsed = time.monotonic() - t0

            # 所有 5 个冷启动请求应立即非阻塞返回，不会被 3s 慢扫描阻塞
            self.assertLess(elapsed, 1.0)
            for resp in responses:
                self.assertEqual(resp.status_code, 200)
                body = resp.json()
                self.assertTrue(body["success"])
                self.assertFalse(body["cached"])
                self.assertTrue(body["refreshing"])
                self.assertEqual(body["data"]["summary"]["total_running"], 0)

            self.assertTrue(scan_started.wait(timeout=1.0))
            # 尽管发起了 5 次并发/连续请求，后台只应存在 1 次单飞扫描
            self.assertEqual(scan_calls, 1)

            allow_finish.set()
            self.assertTrue(ProcessMonitorService.wait_for_refresh(timeout=2.0))

            # 后台刷新完成后，下一次查询直接命中缓存且不再触发新扫描
            resp_warm = client.get("/api/system/game-processes")
            self.assertEqual(resp_warm.status_code, 200)
            warm_body = resp_warm.json()
            self.assertTrue(warm_body["success"])
            self.assertTrue(warm_body["cached"])
            self.assertFalse(warm_body["stale"])
            self.assertFalse(warm_body["refreshing"])
            self.assertGreater(warm_body["updated_at"], 0.0)
            self.assertEqual(warm_body["data"]["summary"]["total_running"], 1)
            self.assertEqual(warm_body["data"]["games"][0]["pid"], 9001)
            self.assertEqual(scan_calls, 1)

            # refresh=true 应非阻塞返回旧缓存并异步触发一次新刷新
            resp_force = client.get("/api/system/game-processes?refresh=true")
            self.assertEqual(resp_force.status_code, 200)
            force_body = resp_force.json()
            self.assertTrue(force_body["cached"])
            self.assertTrue(force_body["stale"])
            self.assertTrue(ProcessMonitorService.wait_for_refresh(timeout=2.0))
            self.assertEqual(scan_calls, 2)

    def test_force_refresh_while_scanning_queues_at_most_one_followup(self):
        first_entered = threading.Event()
        release_first = threading.Event()
        call_count = 0
        active_count = 0
        max_concurrent = 0
        guard = threading.Lock()

        def _tracked_scan(**_kwargs: Any) -> Dict[str, Any]:
            nonlocal call_count, active_count, max_concurrent
            with guard:
                call_count += 1
                idx = call_count
                active_count += 1
                if active_count > max_concurrent:
                    max_concurrent = active_count
            try:
                if idx == 1:
                    first_entered.set()
                    release_first.wait(timeout=3.0)
                return {
                    "summary": {"total_running": idx, "total_memory_mb": 10.0 * idx},
                    "emulators": [],
                    "games": [],
                    "tools": [],
                    "others": [],
                    "tool_presence": {},
                }
            finally:
                with guard:
                    active_count -= 1

        with patch.object(ProcessMonitorService, "scan_active_processes", side_effect=_tracked_scan):
            ProcessMonitorService.get_cached_snapshot(force_refresh=True)
            self.assertTrue(first_entered.wait(timeout=1.0))

            # 在首轮扫描进行中连续触发 4 次 force_refresh，不应并发堆叠线程
            for _ in range(4):
                ProcessMonitorService.get_cached_snapshot(force_refresh=True)

            release_first.set()
            self.assertTrue(ProcessMonitorService.wait_for_refresh(timeout=2.0))

        self.assertEqual(max_concurrent, 1)
        self.assertEqual(call_count, 2)
        snap = ProcessMonitorService.get_cached_snapshot(max_age_sec=60.0)
        self.assertEqual(snap["summary"]["total_running"], 2)

    def test_adb_probe_single_flight_prevents_concurrent_stampede(self):
        game = GameEntry(
            id="g_adb_sf",
            name="FGO",
            platform="emulator",
            emulator_dir=r"C:\LDPlayer",
            emulator_index=0,
            android_package="com.bilibili.fatego",
            adb_address="127.0.0.1:5555",
        )
        probe_calls = 0
        probe_lock = threading.Lock()

        def _slow_adb_pid(_addr: str, _pkg: str, _emu_dir: str) -> int:
            nonlocal probe_calls
            with probe_lock:
                probe_calls += 1
            time.sleep(0.15)
            return 7788

        results_list: List[Dict[str, Any]] = [
            {"summary": {"total_running": 0, "total_memory_mb": 0.0}, "emulators": [{"name": "dnplayer.exe"}], "games": []}
            for _ in range(5)
        ]

        with (
            patch("gab.services.emulator_driver.emulator_driver_manager.is_instance_running", return_value=True),
            patch("gab.services.emulator_driver.AdbHelper.get_package_pid", side_effect=_slow_adb_pid),
        ):
            threads = [
                threading.Thread(
                    target=ProcessMonitorService._append_adb_game_processes,
                    args=(res, [game]),
                )
                for res in results_list
            ]
            for t in threads:
                t.start()
            for t in threads:
                t.join(timeout=3.0)

        self.assertEqual(probe_calls, 1)
        for res in results_list:
            self.assertEqual(len(res["games"]), 1)
            self.assertEqual(res["games"][0]["pid"], 7788)


class TestWebSocketBroadcastAndLogBatching(unittest.TestCase):
    def test_concurrent_broadcast_drops_slow_socket_without_stalling_healthy_client(self):
        async def _scenario() -> None:
            mgr = WSConnectionManager(send_timeout_sec=0.15, log_batch_window_sec=0.05)
            slow_ws = _FakeWebSocket(delay_sec=3.0)
            fast_ws = _FakeWebSocket(delay_sec=0.0)
            dead_ws = _FakeWebSocket(fail=True)

            await mgr.connect(cast(Any, slow_ws))
            await mgr.connect(cast(Any, fast_ws))
            await mgr.connect(cast(Any, dead_ws))

            t_start = time.monotonic()
            await mgr._broadcast_async({"type": "monitor_tick", "data": {"ok": True}})
            total_elapsed = time.monotonic() - t_start

            # fast_ws 应在超时阈值之前立即收到帧（证明并发扇出，非串行等待）
            self.assertEqual(len(fast_ws.received), 1)
            fast_latency = fast_ws.received[0][0] - t_start
            self.assertLess(fast_latency, 0.1)
            self.assertEqual(fast_ws.received[0][1]["type"], "monitor_tick")

            # 整轮广播受 timeout=0.15s 上界保护，不会被 3s 慢客户端拖死
            self.assertLess(total_elapsed, 0.6)
            self.assertTrue(slow_ws.closed)
            self.assertTrue(dead_ws.closed)
            self.assertEqual(len(slow_ws.received), 0)
            self.assertEqual(mgr.active_connections, [cast(Any, fast_ws)])

            await mgr.close_all()

        asyncio.run(_scenario())

    def test_ws_log_batching_single_burst_ordering_and_clear(self):
        async def _scenario() -> None:
            mgr = WSConnectionManager(
                send_timeout_sec=1.0,
                log_batch_window_sec=0.06,
                log_batch_max_size=10,
            )
            mgr.loop = asyncio.get_running_loop()
            ws = _FakeWebSocket()
            await mgr.connect(cast(Any, ws))

            # 1) 单条日志在时间窗结束后保留单行 "log" 向下兼容格式
            mgr.broadcast_from_thread(
                {"type": "log", "timestamp": "12:00:01", "data": {"tool_id": "t1", "line": "single line"}}
            )
            await asyncio.sleep(0.12)
            self.assertEqual(len(ws.received), 1)
            self.assertEqual(ws.received[0][1]["type"], "log")
            self.assertEqual(ws.received[0][1]["data"]["line"], "single line")

            # 2) 突发 5 条日志在时间窗内合并为 1 帧 "log_batch"
            ws.received.clear()
            for idx in range(5):
                mgr.broadcast_from_thread(
                    {
                        "type": "log",
                        "timestamp": f"12:00:0{idx}",
                        "data": {"tool_id": "t1", "line": f"burst-{idx}"},
                    }
                )
            await asyncio.sleep(0.12)
            self.assertEqual(len(ws.received), 1)
            batch_msg = ws.received[0][1]
            self.assertEqual(batch_msg["type"], "log_batch")
            self.assertEqual(batch_msg["timestamp"], "12:00:04")
            self.assertEqual(len(batch_msg["items"]), 5)
            self.assertEqual([it["line"] for it in batch_msg["items"]], [f"burst-{i}" for i in range(5)])
            self.assertEqual(batch_msg["items"][0]["tool_id"], "t1")

            # 3) 非日志事件到达时应先冲刷缓冲日志，保证因果顺序
            ws.received.clear()
            mgr.broadcast_from_thread(
                {"type": "log", "timestamp": "12:01:00", "data": {"tool_id": "t1", "line": "before-status-1"}}
            )
            mgr.broadcast_from_thread(
                {"type": "log", "timestamp": "12:01:00", "data": {"tool_id": "t1", "line": "before-status-2"}}
            )
            mgr.broadcast_from_thread(
                {"type": "status_change", "timestamp": "12:01:01", "data": {"tool_id": "t1", "status": "success"}}
            )
            await asyncio.sleep(0.05)
            self.assertEqual([m[1]["type"] for m in ws.received], ["log_batch", "status_change"])

            # 4) logs_cleared 到达时应丢弃未发出的清空前缓冲日志
            ws.received.clear()
            mgr.broadcast_from_thread(
                {"type": "log", "timestamp": "12:02:00", "data": {"tool_id": "t1", "line": "stale-before-clear"}}
            )
            mgr.broadcast_from_thread(
                {"type": "logs_cleared", "timestamp": "12:02:01", "data": {}}
            )
            await asyncio.sleep(0.1)
            self.assertEqual([m[1]["type"] for m in ws.received], ["logs_cleared"])

            # 5) 超过 log_batch_max_size 时立即冲刷不等待定时器
            ws.received.clear()
            for idx in range(10):
                mgr.broadcast_from_thread(
                    {"type": "log", "timestamp": "12:03:00", "data": {"tool_id": "t2", "line": f"cap-{idx}"}}
                )
            await asyncio.sleep(0.02)
            self.assertEqual(len(ws.received), 1)
            self.assertEqual(ws.received[0][1]["type"], "log_batch")
            self.assertEqual(len(ws.received[0][1]["items"]), 10)

            await mgr.close_all()

        asyncio.run(_scenario())

    def test_build_log_batch_message_and_stdout_line_cap(self):
        msg = build_log_batch_message(
            [{"tool_id": "t1", "line": "a", "timestamp": "09:00:01"}],
        )
        self.assertEqual(msg["type"], "log_batch")
        self.assertEqual(msg["timestamp"], "09:00:01")
        self.assertEqual(len(msg["items"]), 1)

        huge_line = ("A" * (MAX_STDOUT_LINE_CHARS + 500) + "\n").encode("utf-8")
        fake_proc = SimpleNamespace(stdout=io.BytesIO(huge_line))
        tool = ToolConfig(id="t_cap", name="CapTool")
        ctx = ActiveProcessContext(
            tool,
            TaskRunRecord(tool_id="t_cap", tool_name="CapTool", start_time="2026-12-25 00:00:00"),
            process=cast(Any, fake_proc),
        )
        emitted: List[Dict[str, Any]] = []
        stdout_reader_loop(ctx, lambda ev, data: emitted.append({"ev": ev, "data": data}))
        self.assertEqual(len(emitted), 1)
        self.assertIn("[truncated]", emitted[0]["data"]["line"])
        self.assertLessEqual(len(emitted[0]["data"]["line"]), MAX_STDOUT_LINE_CHARS + 64)


class TestBoundedHistoryLogReading(unittest.TestCase):
    def test_utf8_boundary_tail_bytes_and_tail_lines_via_api(self):
        with tempfile.TemporaryDirectory() as tmp:
            log_file = Path(tmp) / "run_utf8.log"
            # 每行均包含多字节中文字符，确保任意字节偏移都可能落入 UTF-8 字符中间
            lines = [f"第{i:03d}行：中文日志内容校验边界测试\n" for i in range(1, 51)]
            full_text = "".join(lines)
            full_bytes = full_text.encode("utf-8")
            log_file.write_bytes(full_bytes)

            # 对多个连续字节偏移验证永不产生 UTF-8 乱码替换符 (\ufffd)
            for byte_limit in (19, 20, 21, 35, 50, 128):
                content, truncated, total_b, ret_b = _read_bounded_tail_utf8(str(log_file), max_bytes=byte_limit)
                self.assertTrue(truncated)
                self.assertEqual(total_b, len(full_bytes))
                self.assertLessEqual(ret_b, byte_limit)
                self.assertGreater(ret_b, 0)
                self.assertNotIn("\ufffd", content)
                self.assertTrue(full_text.endswith(content))

            fake_history = [
                {
                    "run_id": "run_utf8_1",
                    "tool_name": "DemoTool",
                    "start_time": "2026-12-25 10:00:00",
                    "status": "success",
                    "duration_seconds": 12.5,
                    "command_line": "demo.exe --run",
                    "log_file": str(log_file),
                },
                {
                    "run_id": "run_missing_1",
                    "tool_name": "MissingTool",
                    "start_time": "2026-12-25 10:05:00",
                    "status": "failed",
                    "duration_seconds": 1.0,
                    "command_line": "missing.exe",
                    "log_file": str(Path(tmp) / "not_exists.log"),
                },
            ]

            client = TestClient(app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))
            with patch.object(config_manager, "load_history", return_value=fake_history):
                # 1) 小文件默认读取：未截断，字段完整兼容
                r_default = client.get("/api/history/run_utf8_1/log")
                self.assertEqual(r_default.status_code, 200)
                d_default = r_default.json()
                self.assertTrue(d_default["success"])
                self.assertEqual(d_default["run_id"], "run_utf8_1")
                self.assertEqual(d_default["log_path"], str(log_file))
                self.assertEqual(d_default["path"], str(log_file))
                self.assertFalse(d_default["truncated"])
                self.assertEqual(d_default["total_bytes"], len(full_bytes))
                self.assertEqual(d_default["returned_bytes"], len(full_bytes))
                self.assertEqual(d_default["content"], full_text)

                # 2) 指定较小 tail_bytes：触发截断且 UTF-8 无乱码
                r_tail = client.get("/api/history/run_utf8_1/log", params={"tail_bytes": 100})
                self.assertEqual(r_tail.status_code, 200)
                d_tail = r_tail.json()
                self.assertTrue(d_tail["success"])
                self.assertTrue(d_tail["truncated"])
                self.assertEqual(d_tail["total_bytes"], len(full_bytes))
                self.assertLessEqual(d_tail["returned_bytes"], 100)
                self.assertNotIn("\ufffd", d_tail["content"])
                self.assertTrue(full_text.endswith(d_tail["content"]))

                # 3) 指定 tail_lines=3：只返回最后 3 行并标记 truncated=True
                r_lines = client.get("/api/history/run_utf8_1/log", params={"tail_lines": 3})
                self.assertEqual(r_lines.status_code, 200)
                d_lines = r_lines.json()
                self.assertTrue(d_lines["success"])
                self.assertTrue(d_lines["truncated"])
                self.assertEqual(d_lines["content"], "".join(lines[-3:]))
                self.assertEqual(d_lines["returned_bytes"], len("".join(lines[-3:]).encode("utf-8")))

                # 4) 超过上限的 tail_bytes 自动钳制而不报 422
                r_clamp = client.get("/api/history/run_utf8_1/log", params={"tail_bytes": MAX_HISTORY_LOG_TAIL_BYTES * 10})
                self.assertEqual(r_clamp.status_code, 200)
                self.assertTrue(r_clamp.json()["success"])

                # 5) 物理文件缺失：安全返回元数据与提示内容
                r_missing = client.get("/api/history/run_missing_1/log")
                self.assertEqual(r_missing.status_code, 200)
                d_missing = r_missing.json()
                self.assertFalse(d_missing["success"])
                self.assertFalse(d_missing["truncated"])
                self.assertEqual(d_missing["total_bytes"], 0)
                self.assertEqual(d_missing["returned_bytes"], 0)
                self.assertIn("未找到物理日志文件", d_missing["content"])


class TestPublicAuthPathsCleanup(unittest.TestCase):
    def setUp(self):
        self._orig_remote = config_manager.config.remote.model_copy(deep=True)

    def tearDown(self):
        config_manager.config.remote = self._orig_remote

    def test_dead_remote_status_removed_from_public_auth_paths(self):
        self.assertNotIn("/api/remote/status", server_module._PUBLIC_AUTH_PATHS)
        self.assertIn("/api/remote/auth-status", server_module._PUBLIC_AUTH_PATHS)

        config_manager.config.remote.enabled = True
        config_manager.config.remote.require_pin = True
        config_manager.config.remote.pin_code = "123456"
        config_manager.config.remote.auth_secret = "runtime-hardening-secret"

        remote_client = TestClient(app, base_url="http://192.168.1.88", client=("192.168.1.88", 51000))
        # /api/remote/status 不再属于公开白名单，未认证远程请求应返回 401 而非绕过鉴权
        resp = remote_client.get("/api/remote/status")
        self.assertEqual(resp.status_code, 401)
        self.assertEqual(remote_client.get("/api/remote/auth-status").status_code, 200)


if __name__ == "__main__":
    unittest.main()
