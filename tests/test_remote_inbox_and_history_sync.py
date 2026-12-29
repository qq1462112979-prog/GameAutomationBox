# -*- coding: utf-8 -*-
"""远程离线通知箱、每日运行日报与按月历史同步清单测试"""

import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List
from unittest import mock

from fastapi.testclient import TestClient

from gab.api import server as server_module
from gab.api.server import app
from gab.core.config import config_manager
from gab.core.models import GameEntry, ProcessConfig, RemoteAccessConfig, ToolEntry
from gab.services.history_store import HistoryStore
from gab.services.remote_access import remote_auth_manager
from gab.services.remote_devices import remote_device_store
from gab.services.remote_inbox import RemoteInboxService, remote_inbox_service


class TestHistorySyncManifest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.store = HistoryStore(
            history_dir_getter=lambda: self.root / "history",
            hot_file_getter=lambda: self.root / "run_history.json",
        )

    def tearDown(self):
        self._tmp.cleanup()

    def test_manifest_deterministic_and_changes_on_upsert_and_active_status(self):
        self.store.upsert_record({
            "run_id": "r1",
            "tool_id": "proc_a",
            "tool_name": "原神日常",
            "game_id": "game_a",
            "start_time": "2026-12-26 08:00:00",
            "end_time": "2026-12-26 08:10:00",
            "duration_seconds": 600.0,
            "status": "completed",
            "exit_code": 0,
        })
        self.store.upsert_record({
            "run_id": "r2",
            "tool_id": "proc_b",
            "tool_name": "星铁日常",
            "game_id": "game_b",
            "start_time": "2026-11-30 20:00:00",
            "duration_seconds": 60.0,
            "status": "completed",
            "exit_code": 0,
        })
        self.store.upsert_record({
            "run_id": "r_live",
            "tool_id": "proc_a",
            "tool_name": "原神日常",
            "start_time": "2026-12-26 09:00:00",
            "duration_seconds": 30.0,
            "status": "running",
        })

        m1 = self.store.build_sync_manifest(active_run_ids={"r_live"})
        m2 = self.store.build_sync_manifest(active_run_ids={"r_live"})
        self.assertEqual(m1["schema_version"], 1)
        self.assertTrue(m1["generated_at"])
        self.assertEqual(m1["months"], m2["months"])
        self.assertEqual([m["month"] for m in m1["months"]], ["2026-12", "2026-11"])

        dec = m1["months"][0]
        self.assertEqual(dec["record_count"], 2)
        self.assertEqual(dec["abnormal_count"], 0)
        self.assertEqual(dec["latest_start_time"], "2026-12-26 09:00:00")
        self.assertTrue(dec["etag"].startswith("sha256:"))
        self.assertEqual(m1["months"][1]["record_count"], 1)
        self.assertEqual(m1["months"][1]["latest_start_time"], "2026-11-30 20:00:00")

        # 活跃集合变化会规范化 running 状态并改变 ETag
        stale = self.store.build_sync_manifest(active_run_ids=set())
        stale_dec = stale["months"][0]
        self.assertEqual(stale_dec["record_count"], 2)
        self.assertEqual(stale_dec["abnormal_count"], 1)
        self.assertNotEqual(stale_dec["etag"], dec["etag"])

        # 记录状态 upsert 后 ETag 必须变化
        self.store.upsert_record({
            "run_id": "r1",
            "tool_id": "proc_a",
            "tool_name": "原神日常",
            "game_id": "game_a",
            "start_time": "2026-12-26 08:00:00",
            "end_time": "2026-12-26 08:10:00",
            "duration_seconds": 600.0,
            "status": "failed",
            "exit_code": 1,
        })
        changed = self.store.build_sync_manifest(active_run_ids={"r_live"})
        changed_dec = changed["months"][0]
        self.assertEqual(changed_dec["abnormal_count"], 1)
        self.assertNotEqual(changed_dec["etag"], dec["etag"])


class TestRemoteInboxService(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.inbox_path = self.root / "history" / "remote_inbox.json"
        self.store = HistoryStore(
            history_dir_getter=lambda: self.root / "history",
            hot_file_getter=lambda: self.root / "run_history.json",
        )
        self._orig_remote = config_manager.config.remote.model_copy(deep=True)
        self._orig_games = list(config_manager.config.games)
        self._orig_tools = list(config_manager.config.tools)
        self._orig_processes = list(config_manager.config.processes)
        self._store_patch = mock.patch.object(config_manager, "_history_store", self.store)
        self._store_patch.start()
        config_manager.config.games = [
            GameEntry(id="game_a", name="原神"),
            GameEntry(id="game_b", name="星穹铁道"),
        ]
        config_manager.config.tools = [
            ToolEntry(id="tool_a", game_id="game_a", name="原神脚本"),
            ToolEntry(id="tool_b", game_id="game_b", name="星铁脚本"),
        ]
        config_manager.config.processes = [
            ProcessConfig(id="proc_a", tool_id="tool_a", name="原神日常"),
            ProcessConfig(id="proc_b", tool_id="tool_b", name="星铁日常"),
        ]

    def tearDown(self):
        self._store_patch.stop()
        config_manager.config.remote = self._orig_remote
        config_manager.config.games = self._orig_games
        config_manager.config.tools = self._orig_tools
        config_manager.config.processes = self._orig_processes
        self._tmp.cleanup()

    def _seed_daily_records(self):
        records = [
            {
                "run_id": "r1",
                "tool_id": "proc_a",
                "tool_name": "原神日常",
                "start_time": "2026-12-26 08:00:00",
                "duration_seconds": 600.0,
                "status": "completed",
                "exit_code": 0,
            },
            {
                "run_id": "r2",
                "tool_id": "proc_b",
                "tool_name": "星铁日常",
                "start_time": "2026-12-26 09:00:00",
                "duration_seconds": 120.0,
                "status": "failed",
                "exit_code": 1,
            },
            {
                "run_id": "r3",
                "tool_id": "proc_a",
                "tool_name": "原神日常",
                "start_time": "2026-12-26 10:00:00",
                "duration_seconds": 180.0,
                "status": "stuck",
            },
            {
                "run_id": "r4",
                "tool_id": "proc_b",
                "tool_name": "星铁日常",
                "start_time": "2026-12-26 11:00:00",
                "duration_seconds": 30.0,
                "status": "terminated",
            },
            {
                "run_id": "r5_live",
                "tool_id": "proc_a",
                "tool_name": "原神日常",
                "start_time": "2026-12-26 12:00:00",
                "duration_seconds": 50.0,
                "status": "running",
            },
            {
                "run_id": "r6_zombie",
                "tool_id": "proc_a",
                "tool_name": "原神日常",
                "start_time": "2026-12-26 07:00:00",
                "duration_seconds": 0.0,
                "status": "running",
            },
        ]
        for rec in records:
            self.store.upsert_record(rec)

    def test_append_dedupe_replace_and_broadcast(self):
        svc = RemoteInboxService(storage_path=self.inbox_path)
        events: List[Dict[str, Any]] = []
        svc.set_broadcast_callback(lambda event, payload: events.append({"event": event, "payload": payload}))

        first = svc.append_event(
            kind="daily_report",
            severity="info",
            title="t1",
            summary="s1",
            item_id="daily_report:2026-12-26",
            dedupe_key="daily_report:2026-12-26",
            payload={"v": 1},
        )
        self.assertEqual(first["seq"], 1)
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["event"], "remote_inbox_updated")
        self.assertEqual(events[0]["payload"]["latest_seq"], 1)

        dup = svc.append_event(
            kind="daily_report",
            severity="info",
            title="t1-updated",
            summary="s2",
            item_id="daily_report:2026-12-26",
            dedupe_key="daily_report:2026-12-26",
            payload={"v": 2},
        )
        self.assertEqual(dup["seq"], 1)
        self.assertEqual(dup["payload"], {"v": 1})
        self.assertEqual(len(events), 1)

        replaced = svc.append_event(
            kind="daily_report",
            severity="warning",
            title="t2",
            summary="s2",
            item_id="daily_report:2026-12-26",
            dedupe_key="daily_report:2026-12-26",
            payload={"v": 2},
            replace_existing=True,
        )
        self.assertEqual(replaced["seq"], 2)
        self.assertEqual(replaced["id"], "daily_report:2026-12-26")
        self.assertEqual(replaced["severity"], "warning")
        self.assertEqual(len(events), 2)

        all_items = svc.list_items(since_seq=0)
        self.assertEqual(len(all_items["items"]), 1)
        self.assertEqual(all_items["items"][0]["seq"], 2)
        self.assertEqual(all_items["latest_seq"], 2)

        incremental = svc.list_items(since_seq=first["seq"])
        self.assertEqual(len(incremental["items"]), 1)
        self.assertEqual(incremental["items"][0]["id"], "daily_report:2026-12-26")
        self.assertEqual(incremental["items"][0]["payload"], {"v": 2})

    def test_persistence_truncation_monotonic_seq_and_pagination(self):
        svc = RemoteInboxService(storage_path=self.inbox_path, max_items=3)
        seqs: List[int] = []
        for idx in range(5):
            item = svc.append_event(
                kind="run_failed" if idx % 2 == 0 else "queue_completed",
                severity="error" if idx % 2 == 0 else "success",
                title=f"item-{idx}",
                summary=f"summary-{idx}",
            )
            seqs.append(int(item["seq"]))
        self.assertEqual(seqs, [1, 2, 3, 4, 5])

        reloaded = RemoteInboxService(storage_path=self.inbox_path, max_items=3)
        listed = reloaded.list_items(since_seq=0, limit=50)
        self.assertEqual([it["seq"] for it in listed["items"]], [3, 4, 5])
        self.assertEqual(listed["latest_seq"], 5)

        sixth = reloaded.append_event(kind="run_failed", severity="error", title="item-5", summary="s")
        self.assertEqual(sixth["seq"], 6)

        # since_seq=0 返回最新尾页；since_seq>0 返回头页并带 has_more
        tail = reloaded.list_items(since_seq=0, limit=2)
        self.assertEqual([it["seq"] for it in tail["items"]], [5, 6])
        self.assertFalse(tail["has_more"])
        head = reloaded.list_items(since_seq=1, limit=2)
        self.assertEqual([it["seq"] for it in head["items"]], [4, 5])
        self.assertTrue(head["has_more"])
        next_page = reloaded.list_items(since_seq=5, limit=2)
        self.assertEqual([it["seq"] for it in next_page["items"]], [6])
        self.assertFalse(next_page["has_more"])

        filtered = reloaded.list_items(since_seq=0, limit=50, kind="queue_completed")
        self.assertTrue(all(it["kind"] == "queue_completed" for it in filtered["items"]))
        self.assertEqual(len(reloaded.list_items(since_seq=0, limit=0)["items"]), 1)

    def test_generate_daily_report_aggregation_and_force_refresh(self):
        self._seed_daily_records()
        svc = RemoteInboxService(storage_path=self.inbox_path)

        report = svc.generate_daily_report(
            date_str="2026-12-26",
            force=False,
            active_run_ids={"r5_live"},
        )
        self.assertEqual(report["id"], "daily_report:2026-12-26")
        self.assertEqual(report["title"], "2026-12-26 运行日报")
        self.assertIn("共执行 6 次，成功 1 次，异常 4 次", report["summary"])
        self.assertEqual(report["severity"], "error")
        self.assertEqual(report["payload"]["total_runs"], 6)
        self.assertEqual(report["payload"]["completed"], 1)
        self.assertEqual(report["payload"]["failed"], 1)
        self.assertEqual(report["payload"]["stuck"], 1)
        self.assertEqual(report["payload"]["terminated"], 2)
        self.assertEqual(report["payload"]["running"], 1)
        self.assertEqual(report["payload"]["abnormal"], 4)
        self.assertEqual(report["payload"]["total_duration_seconds"], 980.0)
        self.assertEqual(report["payload"]["unique_processes"], 2)

        games = {g["game_id"]: g for g in report["payload"]["games"]}
        self.assertEqual(games["game_a"]["total"], 4)
        self.assertEqual(games["game_a"]["completed"], 1)
        self.assertEqual(games["game_a"]["abnormal"], 2)
        self.assertEqual(games["game_b"]["total"], 2)
        self.assertEqual(games["game_b"]["abnormal"], 2)
        abnormal_items = report["payload"]["abnormal_items"]
        self.assertEqual(len(abnormal_items), 4)
        self.assertEqual(abnormal_items[0]["run_id"], "r4")
        self.assertEqual(abnormal_items[0]["game_name"], "星穹铁道")

        # 重复生成不推进 seq，强制刷新推进 seq 且保持同 id
        cached = svc.generate_daily_report(date_str="2026-12-26", force=False, active_run_ids={"r5_live"})
        self.assertEqual(cached["seq"], report["seq"])
        refreshed = svc.generate_daily_report(date_str="2026-12-26", force=True, active_run_ids={"r5_live"})
        self.assertGreater(refreshed["seq"], report["seq"])
        self.assertEqual(refreshed["id"], report["id"])

    def test_generate_daily_report_empty_and_warning_and_invalid_date(self):
        svc = RemoteInboxService(storage_path=self.inbox_path)
        empty = svc.generate_daily_report(date_str="2026-12-25", force=False, active_run_ids=set())
        self.assertEqual(empty["payload"]["total_runs"], 0)
        self.assertEqual(empty["summary"], "当日无自动化运行记录")
        self.assertEqual(empty["severity"], "info")

        self.store.upsert_record({
            "run_id": "w1",
            "tool_id": "proc_a",
            "tool_name": "原神日常",
            "start_time": "2026-12-27 08:00:00",
            "duration_seconds": 10.0,
            "status": "terminated",
        })
        warn = svc.generate_daily_report(date_str="2026-12-27", force=False, active_run_ids=set())
        self.assertEqual(warn["severity"], "warning")

        self.store.upsert_record({
            "run_id": "ok1",
            "tool_id": "proc_a",
            "tool_name": "原神日常",
            "start_time": "2026-12-24 08:00:00",
            "duration_seconds": 20.0,
            "status": "completed",
        })
        ok = svc.generate_daily_report(date_str="2026-12-24", force=False, active_run_ids=set())
        self.assertEqual(ok["severity"], "success")

        with self.assertRaises(ValueError):
            svc.generate_daily_report(date_str="2026-02-30")
        with self.assertRaises(ValueError):
            svc.generate_daily_report(date_str="20261226")

    def test_background_daily_report_threshold_and_persistence(self):
        config_manager.config.remote = RemoteAccessConfig(
            daily_report_enabled=True,
            daily_report_time="23:30",
        )
        svc = RemoteInboxService(storage_path=self.inbox_path)
        self.assertFalse(svc._maybe_generate_daily_report(now=datetime(2026, 12, 26, 23, 0)))
        self.assertTrue(svc._maybe_generate_daily_report(now=datetime(2026, 12, 26, 23, 35)))
        self.assertFalse(svc._maybe_generate_daily_report(now=datetime(2026, 12, 26, 23, 50)))

        reloaded = RemoteInboxService(storage_path=self.inbox_path)
        self.assertFalse(reloaded._maybe_generate_daily_report(now=datetime(2026, 12, 26, 23, 55)))
        self.assertEqual(reloaded.list_items(since_seq=0)["items"][0]["id"], "daily_report:2026-12-26")

        config_manager.config.remote = RemoteAccessConfig(
            daily_report_enabled=False,
            daily_report_time="23:30",
        )
        disabled = RemoteInboxService(storage_path=self.root / "disabled.json")
        self.assertFalse(disabled._maybe_generate_daily_report(now=datetime(2026, 12, 27, 23, 59)))


class TestRemoteInboxAndSyncApi(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.store = HistoryStore(
            history_dir_getter=lambda: self.root / "history",
            hot_file_getter=lambda: self.root / "run_history.json",
        )
        self._orig_remote = config_manager.config.remote.model_copy(deep=True)
        self._store_patch = mock.patch.object(config_manager, "_history_store", self.store)
        self._store_patch.start()
        remote_inbox_service.set_storage_path(self.root / "history" / "remote_inbox.json")
        remote_device_store.set_storage_path(self.root / "remote_devices.json")
        self._orig_failed = dict(remote_auth_manager._failed_attempts)
        self._orig_pair_attempts = dict(remote_auth_manager._pair_attempts)
        remote_auth_manager._failed_attempts.clear()
        remote_auth_manager._pair_attempts.clear()

    def tearDown(self):
        self._store_patch.stop()
        config_manager.config.remote = self._orig_remote
        remote_inbox_service.set_storage_path(None)
        remote_device_store.set_storage_path(None)
        remote_auth_manager._failed_attempts = self._orig_failed
        remote_auth_manager._pair_attempts = self._orig_pair_attempts
        self._tmp.cleanup()

    def _seed(self):
        self.store.upsert_record({
            "run_id": "api1",
            "tool_id": "proc_a",
            "tool_name": "原神日常",
            "start_time": "2026-12-26 08:00:00",
            "duration_seconds": 60.0,
            "status": "completed",
            "exit_code": 0,
        })
        self.store.upsert_record({
            "run_id": "api2",
            "tool_id": "proc_a",
            "tool_name": "原神日常",
            "start_time": "2026-12-26 09:00:00",
            "duration_seconds": 30.0,
            "status": "failed",
            "exit_code": 1,
        })

    def test_local_sync_manifest_inbox_daily_report_and_handshake(self):
        self._seed()
        local_client = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 52010))

        manifest_resp = local_client.get("/api/history/sync-manifest")
        self.assertEqual(manifest_resp.status_code, 200)
        manifest = manifest_resp.json()
        self.assertTrue(manifest["success"])
        self.assertEqual(manifest["schema_version"], 1)
        self.assertEqual(manifest["months"][0]["month"], "2026-12")
        self.assertEqual(manifest["months"][0]["record_count"], 2)
        self.assertEqual(manifest["months"][0]["abnormal_count"], 1)
        self.assertTrue(manifest["months"][0]["etag"].startswith("sha256:"))

        empty_inbox = local_client.get("/api/remote/inbox")
        self.assertEqual(empty_inbox.status_code, 200)
        self.assertEqual(empty_inbox.json()["items"], [])
        self.assertEqual(empty_inbox.json()["latest_seq"], 0)

        trigger = local_client.post(
            "/api/remote/inbox/daily-report",
            json={"date": "2026-12-26", "force": True},
        )
        self.assertEqual(trigger.status_code, 200)
        trigger_data = trigger.json()
        self.assertTrue(trigger_data["success"])
        self.assertEqual(trigger_data["item"]["id"], "daily_report:2026-12-26")
        self.assertEqual(trigger_data["item"]["severity"], "error")
        self.assertEqual(trigger_data["report"]["total_runs"], 2)

        bad_date = local_client.post("/api/remote/inbox/daily-report", json={"date": "2026-13-40"})
        self.assertEqual(bad_date.status_code, 400)

        inbox = local_client.get("/api/remote/inbox?since_seq=0&limit=10").json()
        self.assertEqual(inbox["latest_seq"], 1)
        self.assertEqual(len(inbox["items"]), 1)
        self.assertEqual(inbox["items"][0]["kind"], "daily_report")

        handshake = local_client.get("/api/remote/handshake").json()
        self.assertTrue(handshake["capabilities"]["offline_inbox"])
        self.assertTrue(handshake["capabilities"]["calendar_sync_manifest"])

    def test_remote_config_daily_report_settings_validation(self):
        local_client = TestClient(app, base_url="http://127.0.0.1:8765", client=("127.0.0.1", 52011))
        with mock.patch.object(config_manager, "save", return_value=None):
            resp = local_client.post(
                "/api/remote/config",
                json={"daily_report_enabled": False, "daily_report_time": "22:15"},
            )
            self.assertEqual(resp.status_code, 200)
            data = resp.json()
            self.assertFalse(data["daily_report_enabled"])
            self.assertEqual(data["daily_report_time"], "22:15")

            info = local_client.get("/api/remote/info").json()
            self.assertFalse(info["daily_report_enabled"])
            self.assertEqual(info["daily_report_time"], "22:15")

            put_resp = local_client.put(
                "/api/remote/config",
                json={"daily_report_enabled": True, "daily_report_time": "00:05"},
            )
            self.assertEqual(put_resp.status_code, 200)
            self.assertTrue(put_resp.json()["daily_report_enabled"])
            self.assertEqual(put_resp.json()["daily_report_time"], "00:05")

            for bad_time in ("24:00", "23:60", "abc", "7:30"):
                bad = local_client.post("/api/remote/config", json={"daily_report_time": bad_time})
                self.assertEqual(bad.status_code, 400, f"time {bad_time!r} should be rejected")

    def test_new_endpoints_require_auth_for_non_local_clients(self):
        config_manager.config.remote = RemoteAccessConfig(
            enabled=True,
            require_pin=True,
            pin_code="246810",
            auth_secret="inbox-auth-test-secret",
        )
        remote_client = TestClient(app, base_url="http://192.168.1.50:8765", client=("192.168.1.50", 53010))

        for path in ("/api/history/sync-manifest", "/api/remote/inbox"):
            unauth = remote_client.get(path)
            self.assertEqual(unauth.status_code, 401, path)
            self.assertTrue(unauth.json().get("auth_required"))

        unauth_post = remote_client.post("/api/remote/inbox/daily-report", json={"date": "2026-12-26"})
        self.assertEqual(unauth_post.status_code, 401)

        for path in ("/api/history/sync-manifest", "/api/remote/inbox", "/api/remote/inbox/daily-report"):
            self.assertNotIn(path, server_module._PUBLIC_AUTH_PATHS)

        login = remote_client.post("/api/remote/auth", json={"pin": "246810"})
        self.assertEqual(login.status_code, 200)
        token = login.json()["token"]
        self.assertTrue(token.startswith("v2:"))
        headers = {"Authorization": f"Bearer {token}"}

        self.assertEqual(remote_client.get("/api/history/sync-manifest", headers=headers).status_code, 200)
        self.assertEqual(remote_client.get("/api/remote/inbox", headers=headers).status_code, 200)
        authed_report = remote_client.post(
            "/api/remote/inbox/daily-report",
            headers=headers,
            json={"date": "2026-12-26"},
        )
        self.assertEqual(authed_report.status_code, 200)
        self.assertEqual(authed_report.json()["item"]["id"], "daily_report:2026-12-26")


if __name__ == "__main__":
    unittest.main()
