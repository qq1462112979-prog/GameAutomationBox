# -*- coding: utf-8 -*-
"""按月分片运行历史存储、回填迁移与日历统计 API 测试"""

import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from gab.api.server import app
from gab.core import config as config_mod
from gab.core.config import config_manager
from gab.core.models import TaskRunRecord
from gab.services.history_store import HistoryStore, UNASSIGNED_GAME_ID


class TestHistoryStoreAndCalendar(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.hot_file = self.root / "run_history.json"
        self.history_dir = self.root / "history"
        self.store = HistoryStore(
            history_dir_getter=lambda: self.history_dir,
            hot_file_getter=lambda: self.hot_file,
        )

    def tearDown(self):
        self._tmp.cleanup()

    def test_backfill_from_legacy_hot_file_and_upsert(self):
        legacy_records = [
            {
                "run_id": "old00001",
                "tool_id": "proc_a",
                "tool_name": "原神日常",
                "start_time": "2026-11-30 23:55:00",
                "end_time": "2026-12-01 00:10:00",
                "duration_seconds": 900.0,
                "status": "completed",
                "exit_code": 0,
                "command_line": "run.exe",
                "log_file": "",
            },
            {
                "run_id": "cur00001",
                "tool_id": "proc_a",
                "tool_name": "原神日常",
                "start_time": "2026-12-02 08:00:00",
                "end_time": "2026-12-02 08:05:00",
                "duration_seconds": 300.0,
                "status": "failed",
                "exit_code": 1,
                "command_line": "run.exe",
                "log_file": "",
            },
        ]
        self.hot_file.write_text(json.dumps(legacy_records, ensure_ascii=False), encoding="utf-8")

        months = self.store.list_available_months()
        self.assertEqual(months, ["2026-12", "2026-11"])

        # 跨午夜任务归属 start_time 所在自然月/日（2026-11-30）
        nov_records = self.store.load_month_records("2026-11")
        self.assertEqual(len(nov_records), 1)
        self.assertEqual(nov_records[0]["run_id"], "old00001")

        # Upsert 更新同 run_id 不重复插入
        self.store.upsert_record({
            **legacy_records[1],
            "status": "completed",
            "duration_seconds": 320.0,
        })
        dec_records = self.store.load_month_records("2026-12")
        self.assertEqual(len(dec_records), 1)
        self.assertEqual(dec_records[0]["status"], "completed")
        self.assertEqual(dec_records[0]["duration_seconds"], 320.0)

        # 跨月份 find_by_run_id
        found = self.store.find_by_run_id("old00001")
        self.assertIsNotNone(found)
        assert found is not None
        self.assertEqual(found["tool_name"], "原神日常")

    def test_calendar_stats_aggregation_zombie_running_and_streaks(self):
        records = [
            # 12-26 完成 2 次
            {
                "run_id": "r1",
                "tool_id": "proc_gi",
                "tool_name": "原神日常",
                "start_time": "2026-12-26 08:00:00",
                "duration_seconds": 600.0,
                "status": "completed",
            },
            {
                "run_id": "r2",
                "tool_id": "proc_sr",
                "tool_name": "崩铁清体",
                "game_id": "game_sr",
                "game_name": "崩坏：星穹铁道",
                "managed_tool_id": "mtool_sr",
                "start_time": "2026-12-26 09:00:00",
                "duration_seconds": 300.0,
                "status": "completed",
            },
            # 12-27 1 失败 + 1 僵尸 running（不在 active_run_ids，应归为 terminated/abnormal）
            {
                "run_id": "r3",
                "tool_id": "proc_gi",
                "tool_name": "原神日常",
                "start_time": "2026-12-27 08:00:00",
                "duration_seconds": 120.0,
                "status": "failed",
            },
            {
                "run_id": "r4_zombie",
                "tool_id": "proc_gi",
                "tool_name": "原神日常",
                "start_time": "2026-12-27 08:15:00",
                "duration_seconds": 0.0,
                "status": "running",
            },
            # 12-28 1 真实活跃 running（不计入成功率分母）+ 1 stuck
            {
                "run_id": "r5_live",
                "tool_id": "proc_sr",
                "tool_name": "崩铁清体",
                "game_id": "game_sr",
                "game_name": "崩坏：星穹铁道",
                "start_time": "2026-12-28 10:00:00",
                "duration_seconds": 50.0,
                "status": "running",
            },
            {
                "run_id": "r6_stuck",
                "tool_id": "proc_deleted",
                "tool_name": "旧脚本",
                "start_time": "2026-12-28 07:30:00",
                "duration_seconds": 180.0,
                "status": "stuck",
            },
        ]
        for rec in records:
            self.store.upsert_record(rec)

        lookup = {
            "proc_gi": ("game_gi", "原神", "mtool_gi"),
            "proc_sr": ("game_sr", "崩坏：星穹铁道", "mtool_sr"),
        }

        stats = self.store.build_calendar_stats(
            month="2026-12",
            process_lookup=lookup,
            active_run_ids={"r5_live"},
            today=date(2026, 12, 28),
        )
        summary = stats["summary"]
        self.assertEqual(summary["total_runs"], 6)
        self.assertEqual(summary["active_days"], 3)
        self.assertEqual(summary["completed"], 2)
        self.assertEqual(summary["failed"], 1)
        self.assertEqual(summary["stuck"], 1)
        self.assertEqual(summary["terminated"], 1)  # r4_zombie
        self.assertEqual(summary["running"], 1)  # r5_live
        self.assertEqual(summary["abnormal"], 3)
        # finalized = 2 completed + 3 abnormal = 5 -> 40.0%
        self.assertEqual(summary["success_rate"], 40.0)
        self.assertEqual(summary["longest_streak_days"], 3)
        self.assertEqual(summary["current_streak_days"], 3)
        self.assertEqual(summary["max_daily_runs"], 2)
        self.assertEqual(len(stats["days"]), 31)

        day27 = next(d for d in stats["days"] if d["date"] == "2026-12-27")
        self.assertEqual(day27["failed"], 1)
        self.assertEqual(day27["terminated"], 1)
        self.assertEqual(day27["abnormal"], 2)

        # 按游戏过滤（老记录 proc_gi 通过 lookup 回填成功）
        gi_stats = self.store.build_calendar_stats(
            month="2026-12",
            game_id="game_gi",
            process_lookup=lookup,
            active_run_ids={"r5_live"},
            today=date(2026, 12, 28),
        )
        self.assertEqual(gi_stats["summary"]["total_runs"], 3)

        # 未归类过滤（proc_deleted）
        unassigned = self.store.query_records(
            date_str="2026-12-28",
            game_id=UNASSIGNED_GAME_ID,
            process_lookup=lookup,
            active_run_ids={"r5_live"},
        )
        self.assertEqual(len(unassigned), 1)
        self.assertEqual(unassigned[0]["run_id"], "r6_stuck")

        # 仅异常过滤
        abnormal_day27 = self.store.query_records(
            date_str="2026-12-27",
            status="abnormal",
            process_lookup=lookup,
            active_run_ids={"r5_live"},
        )
        self.assertEqual(len(abnormal_day27), 2)
        self.assertEqual({r["run_id"] for r in abnormal_day27}, {"r3", "r4_zombie"})


class TestHistoryCalendarApi(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.hot_file = self.root / "run_history.json"
        self.log_file = self.root / "archived.log"
        self.log_file.write_text("[INFO] archived run ok\n", encoding="utf-8")
        self.client = TestClient(app)

    def tearDown(self):
        self._tmp.cleanup()

    def test_calendar_and_archived_log_endpoints(self):
        with patch.object(config_mod, "HISTORY_FILE", self.hot_file):
            # 写入一条早期月份记录（确保归档）
            archived_rec = TaskRunRecord(
                run_id="arch0001",
                tool_id="proc_test",
                tool_name="归档测试流程",
                game_id="game_alpha",
                game_name="测试游戏",
                managed_tool_id="tool_alpha",
                start_time="2026-09-15 09:00:00",
                end_time="2026-09-15 09:05:00",
                duration_seconds=300.0,
                status="completed",
                exit_code=0,
                command_line="runner.exe --daily",
                log_file=str(self.log_file),
            )
            config_manager.add_history_record(archived_rec)

            # 模拟热缓存被后续记录挤掉（清空热文件但保留月分片）
            self.hot_file.write_text("[]", encoding="utf-8")

            res_cal = self.client.get("/api/history/calendar", params={"month": "2026-09", "game_id": "game_alpha"})
            self.assertEqual(res_cal.status_code, 200)
            body = res_cal.json()
            self.assertTrue(body["success"])
            self.assertEqual(body["summary"]["total_runs"], 1)
            self.assertEqual(body["summary"]["success_rate"], 100.0)

            res_day = self.client.get("/api/history", params={"date": "2026-09-15"})
            self.assertEqual(res_day.status_code, 200)
            day_body = res_day.json()
            self.assertEqual(day_body["total"], 1)
            self.assertEqual(day_body["records"][0]["run_id"], "arch0001")

            # 点击归档记录打开日志抽屉仍可命中
            res_log = self.client.get("/api/history/arch0001/log")
            self.assertEqual(res_log.status_code, 200)
            self.assertIn("archived run ok", res_log.json()["content"])

            # 年度聚合接口验证
            res_year = self.client.get("/api/history/calendar/year", params={"year": 2026, "game_id": "game_alpha"})
            self.assertEqual(res_year.status_code, 200)
            year_body = res_year.json()
            self.assertTrue(year_body["success"])
            self.assertEqual(year_body["year"], 2026)
            self.assertEqual(year_body["summary"]["total_runs"], 1)
            self.assertEqual(len(year_body["days"]), 365)

            # 非法月份/年份/日期参数返回 400
            self.assertEqual(self.client.get("/api/history/calendar", params={"month": "2026-13"}).status_code, 400)
            self.assertEqual(self.client.get("/api/history/calendar/year", params={"year": 1990}).status_code, 400)
            self.assertEqual(self.client.get("/api/history", params={"date": "bad-date"}).status_code, 400)


if __name__ == "__main__":
    unittest.main()
