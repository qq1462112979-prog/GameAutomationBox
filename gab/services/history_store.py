# -*- coding: utf-8 -*-
"""按月分片运行历史存储、旧数据无损回填与日历统计聚合服务"""

import calendar
import hashlib
import json
import re
import threading
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

from gab.core.io_utils import write_text_atomic

YEAR_PATTERN = re.compile(r"^\d{4}$")
MONTH_PATTERN = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
DATE_PATTERN = re.compile(r"^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$")

MONTH_SHARD_MAX_RECORDS = 5000
VALID_STATUSES = frozenset({"completed", "failed", "stuck", "terminated", "running"})
ABNORMAL_STATUSES = frozenset({"failed", "stuck", "terminated"})
UNASSIGNED_GAME_ID = "__unassigned__"

ProcessLookup = Dict[str, Tuple[str, str, str]]


def extract_month(record: Dict[str, Any]) -> Optional[str]:
    """从记录 start_time 提取本地自然月 YYYY-MM"""
    raw = str(record.get("start_time") or "").strip()
    if len(raw) >= 7:
        candidate = raw[:7]
        if MONTH_PATTERN.match(candidate):
            return candidate
    return None


def extract_date(record: Dict[str, Any]) -> Optional[str]:
    """从记录 start_time 提取本地自然日 YYYY-MM-DD"""
    raw = str(record.get("start_time") or "").strip()
    if len(raw) >= 10:
        candidate = raw[:10]
        if DATE_PATTERN.match(candidate):
            return candidate
    return None


def normalize_effective_status(record: Dict[str, Any], active_run_ids: Set[str]) -> str:
    """规范化统计状态：非活跃的遗留 running 记录视为 terminated，避免污染成功率"""
    status = str(record.get("status") or "").strip().lower()
    run_id = str(record.get("run_id") or "")
    if status == "running" and run_id not in active_run_ids:
        return "terminated"
    if status in VALID_STATUSES:
        return status
    return "terminated"


def _sort_records_desc(records: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    return sorted(
        records,
        key=lambda item: (str(item.get("start_time") or ""), str(item.get("run_id") or "")),
        reverse=True,
    )


def _compute_streaks(active_dates: Set[str], year: int, mon: int, today_str: str) -> Tuple[int, int]:
    """计算指定月份内的最长连续运行天数与截至参考日的当前连续运行天数"""
    _, num_days = calendar.monthrange(year, mon)
    longest = 0
    running_streak = 0

    for day_num in range(1, num_days + 1):
        day_key = f"{year:04d}-{mon:02d}-{day_num:02d}"
        if day_key in active_dates:
            running_streak += 1
            if running_streak > longest:
                longest = running_streak
        else:
            running_streak = 0

    month_prefix = f"{year:04d}-{mon:02d}"
    if today_str.startswith(month_prefix) and DATE_PATTERN.match(today_str):
        anchor_day = int(today_str[8:10])
        if f"{year:04d}-{mon:02d}-{anchor_day:02d}" not in active_dates and anchor_day > 1:
            # 今日尚未执行时，兼容展示截至昨日的连击（若昨日活跃）
            if f"{year:04d}-{mon:02d}-{anchor_day - 1:02d}" in active_dates:
                anchor_day -= 1
    else:
        anchor_day = num_days

    current = 0
    for day_num in range(anchor_day, 0, -1):
        day_key = f"{year:04d}-{mon:02d}-{day_num:02d}"
        if day_key in active_dates:
            current += 1
        else:
            break

    return longest, current


def _compute_year_streaks(active_dates: Set[str], year: int, today_str: str) -> Tuple[int, int]:
    """计算指定自然年内的最长连续运行天数与截至参考日的当前连续运行天数"""
    start_d = date(year, 1, 1)
    end_d = date(year, 12, 31)
    longest = 0
    running_streak = 0

    cur = start_d
    while cur <= end_d:
        if cur.strftime("%Y-%m-%d") in active_dates:
            running_streak += 1
            if running_streak > longest:
                longest = running_streak
        else:
            running_streak = 0
        cur += timedelta(days=1)

    if today_str.startswith(f"{year:04d}-") and DATE_PATTERN.match(today_str):
        anchor = date(int(today_str[0:4]), int(today_str[5:7]), int(today_str[8:10]))
        if anchor.strftime("%Y-%m-%d") not in active_dates and anchor > start_d:
            prev_day = anchor - timedelta(days=1)
            if prev_day.strftime("%Y-%m-%d") in active_dates:
                anchor = prev_day
    else:
        anchor = end_d

    current = 0
    probe = anchor
    while probe >= start_d:
        if probe.strftime("%Y-%m-%d") in active_dates:
            current += 1
            probe -= timedelta(days=1)
        else:
            break

    return longest, current


class HistoryStore:
    """线程安全的按月分片运行历史管理器（纯 JSON 原子写入，零外部依赖）"""

    def __init__(
        self,
        history_dir_getter: Callable[[], Path],
        hot_file_getter: Callable[[], Path],
    ):
        self._lock = threading.RLock()
        self._history_dir_getter = history_dir_getter
        self._hot_file_getter = hot_file_getter
        self._migrated_dirs: Set[str] = set()

    def _get_history_dir(self) -> Path:
        return self._history_dir_getter()

    def _get_hot_file(self) -> Path:
        return self._hot_file_getter()

    def _shard_path(self, month: str) -> Path:
        return self._get_history_dir() / f"{month}.json"

    def _read_json_list(self, path: Path) -> List[Dict[str, Any]]:
        if not path.exists():
            return []
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                return [item for item in raw if isinstance(item, dict)]
        except Exception:
            return []
        return []

    def _write_shard(self, month: str, records: List[Dict[str, Any]]) -> None:
        history_dir = self._get_history_dir()
        history_dir.mkdir(parents=True, exist_ok=True)
        ordered = _sort_records_desc(records)[:MONTH_SHARD_MAX_RECORDS]
        write_text_atomic(
            self._shard_path(month),
            json.dumps(ordered, ensure_ascii=False, indent=2),
        )

    def _ensure_migrated(self) -> None:
        """首次访问时自动将旧 data/run_history.json 无损回填到按月分片"""
        with self._lock:
            history_dir = self._get_history_dir()
            dir_key = str(history_dir.resolve())
            if dir_key in self._migrated_dirs:
                return

            hot_file = self._get_hot_file()
            hot_records = self._read_json_list(hot_file)
            if hot_records:
                grouped: Dict[str, List[Dict[str, Any]]] = {}
                for rec in hot_records:
                    month = extract_month(rec)
                    if not month:
                        continue
                    grouped.setdefault(month, []).append(rec)

                for month, incoming in grouped.items():
                    existing = self._read_json_list(self._shard_path(month))
                    by_id: Dict[str, Dict[str, Any]] = {}
                    # 已有分片记录优先保留，缺失的从热记录回填
                    for rec in incoming:
                        rid = str(rec.get("run_id") or "")
                        if rid:
                            by_id[rid] = rec
                    for rec in existing:
                        rid = str(rec.get("run_id") or "")
                        if rid:
                            by_id[rid] = rec
                    merged = list(by_id.values())
                    if len(merged) != len(existing) or not self._shard_path(month).exists():
                        self._write_shard(month, merged)

            self._migrated_dirs.add(dir_key)

    def upsert_record(self, record_dict: Dict[str, Any]) -> None:
        """按 run_id 更新或插入记录至对应月份分片"""
        month = extract_month(record_dict)
        if not month:
            return
        run_id = str(record_dict.get("run_id") or "")
        if not run_id:
            return

        with self._lock:
            self._ensure_migrated()
            items = self._read_json_list(self._shard_path(month))
            updated = False
            for idx, item in enumerate(items):
                if str(item.get("run_id") or "") == run_id:
                    items[idx] = dict(record_dict)
                    updated = True
                    break
            if not updated:
                items.insert(0, dict(record_dict))
            self._write_shard(month, items)

    def list_available_months(self) -> List[str]:
        """列出所有已有分片的自然月（倒序 YYYY-MM）"""
        with self._lock:
            self._ensure_migrated()
            history_dir = self._get_history_dir()
            if not history_dir.exists():
                return []
            months = [
                p.stem
                for p in history_dir.glob("*.json")
                if MONTH_PATTERN.match(p.stem)
            ]
            months.sort(reverse=True)
            return months

    def load_month_records(self, month: str) -> List[Dict[str, Any]]:
        """读取指定自然月的全部历史记录（倒序）"""
        if not MONTH_PATTERN.match(month):
            raise ValueError(f"无效的月份格式: {month}，应为 YYYY-MM")
        with self._lock:
            self._ensure_migrated()
            return _sort_records_desc(self._read_json_list(self._shard_path(month)))

    def find_by_run_id(self, run_id: str) -> Optional[Dict[str, Any]]:
        """跨所有月份分片按 run_id 检索历史记录（从最新月份开始）"""
        if not run_id:
            return None
        with self._lock:
            self._ensure_migrated()
            for month in self.list_available_months():
                for item in self._read_json_list(self._shard_path(month)):
                    if str(item.get("run_id") or "") == run_id:
                        return item
            return None

    @staticmethod
    def enrich_record(
        record: Dict[str, Any],
        process_lookup: Optional[ProcessLookup] = None,
    ) -> Dict[str, Any]:
        """为老历史记录补齐缺失的 game_id / game_name / managed_tool_id"""
        enriched = dict(record)
        if process_lookup:
            proc_id = str(enriched.get("tool_id") or "")
            mapped = process_lookup.get(proc_id)
            if mapped:
                mapped_game_id, mapped_game_name, mapped_managed_tool_id = mapped
                if not enriched.get("game_id") and mapped_game_id:
                    enriched["game_id"] = mapped_game_id
                if not enriched.get("game_name") and mapped_game_name:
                    enriched["game_name"] = mapped_game_name
                if not enriched.get("managed_tool_id") and mapped_managed_tool_id:
                    enriched["managed_tool_id"] = mapped_managed_tool_id
        return enriched

    @staticmethod
    def _matches_filters(
        enriched: Dict[str, Any],
        effective_status: str,
        game_id: Optional[str] = None,
        tool_id: Optional[str] = None,
        status: Optional[str] = None,
    ) -> bool:
        if game_id:
            rec_game = str(enriched.get("game_id") or "")
            if game_id == UNASSIGNED_GAME_ID:
                if rec_game:
                    return False
            elif rec_game != game_id:
                return False

        if tool_id:
            rec_proc_id = str(enriched.get("tool_id") or "")
            rec_managed_id = str(enriched.get("managed_tool_id") or "")
            if rec_proc_id != tool_id and rec_managed_id != tool_id:
                return False

        if status:
            normalized_filter = status.strip().lower()
            if normalized_filter == "abnormal":
                if effective_status not in ABNORMAL_STATUSES:
                    return False
            elif normalized_filter in VALID_STATUSES:
                if effective_status != normalized_filter:
                    return False

        return True

    def query_records(
        self,
        date_str: Optional[str] = None,
        month: Optional[str] = None,
        game_id: Optional[str] = None,
        tool_id: Optional[str] = None,
        status: Optional[str] = None,
        limit: int = 100,
        process_lookup: Optional[ProcessLookup] = None,
        active_run_ids: Optional[Set[str]] = None,
    ) -> List[Dict[str, Any]]:
        """按日期或月份及可选维度筛选历史明细记录"""
        active_set = active_run_ids or set()
        safe_limit = max(1, min(limit, MONTH_SHARD_MAX_RECORDS))

        if date_str:
            if not DATE_PATTERN.match(date_str):
                raise ValueError(f"无效的日期格式: {date_str}，应为 YYYY-MM-DD")
            raw_records = self.load_month_records(date_str[:7])
            raw_records = [r for r in raw_records if extract_date(r) == date_str]
        elif month:
            raw_records = self.load_month_records(month)
        else:
            raw_records = []
            for m in self.list_available_months():
                raw_records.extend(self.load_month_records(m))
                if len(raw_records) >= safe_limit * 2:
                    break

        results: List[Dict[str, Any]] = []
        for rec in raw_records:
            enriched = self.enrich_record(rec, process_lookup)
            eff_status = normalize_effective_status(enriched, active_set)
            if not self._matches_filters(
                enriched,
                eff_status,
                game_id=game_id,
                tool_id=tool_id,
                status=status,
            ):
                continue
            enriched["effective_status"] = eff_status
            results.append(enriched)
            if len(results) >= safe_limit:
                break

        return results

    def build_calendar_stats(
        self,
        month: Optional[str] = None,
        game_id: Optional[str] = None,
        tool_id: Optional[str] = None,
        status: Optional[str] = None,
        process_lookup: Optional[ProcessLookup] = None,
        active_run_ids: Optional[Set[str]] = None,
        today: Optional[date] = None,
    ) -> Dict[str, Any]:
        """构建指定自然月的日历统计视图数据（月度 KPI + 每日聚合数组 + 可用月份）"""
        ref_today = today or datetime.now().date()
        today_str = ref_today.strftime("%Y-%m-%d")
        target_month = (month or ref_today.strftime("%Y-%m")).strip()
        if not MONTH_PATTERN.match(target_month):
            raise ValueError(f"无效的月份格式: {target_month}，应为 YYYY-MM")

        year = int(target_month[:4])
        mon = int(target_month[5:7])
        _, num_days = calendar.monthrange(year, mon)

        records = self.query_records(
            month=target_month,
            game_id=game_id,
            tool_id=tool_id,
            status=status,
            limit=MONTH_SHARD_MAX_RECORDS,
            process_lookup=process_lookup,
            active_run_ids=active_run_ids,
        )

        # 初始化当月每一天的聚合桶
        buckets: Dict[str, Dict[str, Any]] = {}
        day_processes: Dict[str, Set[str]] = {}
        for day_num in range(1, num_days + 1):
            day_key = f"{year:04d}-{mon:02d}-{day_num:02d}"
            buckets[day_key] = {
                "date": day_key,
                "total": 0,
                "completed": 0,
                "failed": 0,
                "stuck": 0,
                "terminated": 0,
                "running": 0,
                "abnormal": 0,
                "total_duration_seconds": 0.0,
                "unique_processes": 0,
            }
            day_processes[day_key] = set()

        total_completed = 0
        total_failed = 0
        total_stuck = 0
        total_terminated = 0
        total_running = 0
        total_duration = 0.0

        for rec in records:
            day_key = extract_date(rec)
            if not day_key or day_key not in buckets:
                continue
            bucket = buckets[day_key]
            eff_status = str(rec.get("effective_status") or "terminated")
            dur_raw = rec.get("duration_seconds", 0.0)
            try:
                dur = max(0.0, float(dur_raw or 0.0))
            except (TypeError, ValueError):
                dur = 0.0

            bucket["total"] += 1
            bucket["total_duration_seconds"] += dur
            total_duration += dur

            proc_key = str(rec.get("tool_id") or rec.get("tool_name") or "")
            if proc_key:
                day_processes[day_key].add(proc_key)

            if eff_status == "completed":
                bucket["completed"] += 1
                total_completed += 1
            elif eff_status == "failed":
                bucket["failed"] += 1
                bucket["abnormal"] += 1
                total_failed += 1
            elif eff_status == "stuck":
                bucket["stuck"] += 1
                bucket["abnormal"] += 1
                total_stuck += 1
            elif eff_status == "running":
                bucket["running"] += 1
                total_running += 1
            else:
                bucket["terminated"] += 1
                bucket["abnormal"] += 1
                total_terminated += 1

        days_list: List[Dict[str, Any]] = []
        active_dates: Set[str] = set()
        max_daily_runs = 0
        for day_num in range(1, num_days + 1):
            day_key = f"{year:04d}-{mon:02d}-{day_num:02d}"
            bucket = buckets[day_key]
            bucket["unique_processes"] = len(day_processes[day_key])
            bucket["total_duration_seconds"] = round(float(bucket["total_duration_seconds"]), 1)
            if bucket["total"] > 0:
                active_dates.add(day_key)
                if bucket["total"] > max_daily_runs:
                    max_daily_runs = int(bucket["total"])
            days_list.append(bucket)

        total_runs = len(records)
        total_abnormal = total_failed + total_stuck + total_terminated
        finalized_runs = total_completed + total_abnormal
        success_rate: Optional[float] = (
            round((total_completed / finalized_runs) * 100.0, 1)
            if finalized_runs > 0
            else None
        )
        active_days = len(active_dates)
        avg_daily_duration = round(total_duration / active_days, 1) if active_days > 0 else 0.0
        longest_streak, current_streak = _compute_streaks(active_dates, year, mon, today_str)

        available_months = self.list_available_months()
        current_month_str = ref_today.strftime("%Y-%m")
        if current_month_str not in available_months:
            available_months = sorted({*available_months, current_month_str}, reverse=True)

        return {
            "success": True,
            "month": target_month,
            "today": today_str,
            "available_months": available_months,
            "summary": {
                "total_runs": total_runs,
                "active_days": active_days,
                "completed": total_completed,
                "failed": total_failed,
                "stuck": total_stuck,
                "terminated": total_terminated,
                "running": total_running,
                "abnormal": total_abnormal,
                "success_rate": success_rate,
                "total_duration_seconds": round(total_duration, 1),
                "avg_daily_duration_seconds": avg_daily_duration,
                "max_daily_runs": max_daily_runs,
                "longest_streak_days": longest_streak,
                "current_streak_days": current_streak,
            },
            "days": days_list,
        }

    def build_sync_manifest(self, active_run_ids: Optional[Set[str]] = None) -> Dict[str, Any]:
        """构建按月历史同步清单（含确定性内容 ETag，供移动端增量同步）"""
        active_set = active_run_ids or set()
        manifest_months: List[Dict[str, Any]] = []
        for month in self.list_available_months():
            raw_records = self.load_month_records(month)
            canonical_entries: List[List[Any]] = []
            abnormal_count = 0
            latest_start_time = ""
            for rec in raw_records:
                run_id = str(rec.get("run_id") or "")
                eff_status = normalize_effective_status(rec, active_set)
                start_time = str(rec.get("start_time") or "")
                end_time = str(rec.get("end_time") or "")
                dur_raw = rec.get("duration_seconds", 0.0)
                try:
                    duration_seconds = round(float(dur_raw if dur_raw is not None else 0.0), 3)
                except (TypeError, ValueError):
                    duration_seconds = 0.0
                exit_code = rec.get("exit_code")
                game_id = str(rec.get("game_id") or "")
                tool_id = str(rec.get("tool_id") or "")
                canonical_entries.append([
                    run_id,
                    eff_status,
                    start_time,
                    end_time,
                    duration_seconds,
                    exit_code,
                    game_id,
                    tool_id,
                ])
                if eff_status in ABNORMAL_STATUSES:
                    abnormal_count += 1
                if start_time > latest_start_time:
                    latest_start_time = start_time

            canonical_entries.sort(
                key=lambda entry: json.dumps(entry, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
            )
            canonical_payload = json.dumps(
                {
                    "schema_version": 1,
                    "month": month,
                    "records": canonical_entries,
                },
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            )
            etag = "sha256:" + hashlib.sha256(canonical_payload.encode("utf-8")).hexdigest()
            manifest_months.append({
                "month": month,
                "record_count": len(raw_records),
                "abnormal_count": abnormal_count,
                "latest_start_time": latest_start_time,
                "etag": etag,
            })

        return {
            "schema_version": 1,
            "generated_at": datetime.now().isoformat(timespec="seconds"),
            "months": manifest_months,
        }

    def list_available_years(self) -> List[int]:
        """列出所有已有分片的自然年（倒序）"""
        years = {int(m[:4]) for m in self.list_available_months() if len(m) >= 4}
        return sorted(years, reverse=True)

    def build_year_calendar_stats(
        self,
        year: Optional[int] = None,
        game_id: Optional[str] = None,
        tool_id: Optional[str] = None,
        status: Optional[str] = None,
        process_lookup: Optional[ProcessLookup] = None,
        active_run_ids: Optional[Set[str]] = None,
        today: Optional[date] = None,
    ) -> Dict[str, Any]:
        """构建指定自然年的日历统计视图数据（年度 KPI + 全年每日聚合数组 + 可用年份）"""
        ref_today = today or datetime.now().date()
        today_str = ref_today.strftime("%Y-%m-%d")
        target_year = ref_today.year if year is None else year
        if target_year < 2000 or target_year > 2100:
            raise ValueError(f"无效的年份: {target_year}，范围应为 2000-2100")

        start_d = date(target_year, 1, 1)
        end_d = date(target_year, 12, 31)

        buckets: Dict[str, Dict[str, Any]] = {}
        day_processes: Dict[str, Set[str]] = {}
        cur = start_d
        while cur <= end_d:
            day_key = cur.strftime("%Y-%m-%d")
            buckets[day_key] = {
                "date": day_key,
                "total": 0,
                "completed": 0,
                "failed": 0,
                "stuck": 0,
                "terminated": 0,
                "running": 0,
                "abnormal": 0,
                "total_duration_seconds": 0.0,
                "unique_processes": 0,
            }
            day_processes[day_key] = set()
            cur += timedelta(days=1)

        year_prefix = f"{target_year:04d}-"
        existing_months = [m for m in self.list_available_months() if m.startswith(year_prefix)]
        all_records: List[Dict[str, Any]] = []
        for m in existing_months:
            all_records.extend(
                self.query_records(
                    month=m,
                    game_id=game_id,
                    tool_id=tool_id,
                    status=status,
                    limit=MONTH_SHARD_MAX_RECORDS,
                    process_lookup=process_lookup,
                    active_run_ids=active_run_ids,
                )
            )

        total_completed = 0
        total_failed = 0
        total_stuck = 0
        total_terminated = 0
        total_running = 0
        total_duration = 0.0

        for rec in all_records:
            day_key = extract_date(rec)
            if not day_key or day_key not in buckets:
                continue
            bucket = buckets[day_key]
            eff_status = str(rec.get("effective_status") or "terminated")
            dur_raw = rec.get("duration_seconds", 0.0)
            try:
                dur = max(0.0, float(dur_raw or 0.0))
            except (TypeError, ValueError):
                dur = 0.0

            bucket["total"] += 1
            bucket["total_duration_seconds"] += dur
            total_duration += dur

            proc_key = str(rec.get("tool_id") or rec.get("tool_name") or "")
            if proc_key:
                day_processes[day_key].add(proc_key)

            if eff_status == "completed":
                bucket["completed"] += 1
                total_completed += 1
            elif eff_status == "failed":
                bucket["failed"] += 1
                bucket["abnormal"] += 1
                total_failed += 1
            elif eff_status == "stuck":
                bucket["stuck"] += 1
                bucket["abnormal"] += 1
                total_stuck += 1
            elif eff_status == "running":
                bucket["running"] += 1
                total_running += 1
            else:
                bucket["terminated"] += 1
                bucket["abnormal"] += 1
                total_terminated += 1

        days_list: List[Dict[str, Any]] = []
        active_dates: Set[str] = set()
        max_daily_runs = 0
        cur = start_d
        while cur <= end_d:
            day_key = cur.strftime("%Y-%m-%d")
            bucket = buckets[day_key]
            bucket["unique_processes"] = len(day_processes[day_key])
            bucket["total_duration_seconds"] = round(float(bucket["total_duration_seconds"]), 1)
            if bucket["total"] > 0:
                active_dates.add(day_key)
                if bucket["total"] > max_daily_runs:
                    max_daily_runs = int(bucket["total"])
            days_list.append(bucket)
            cur += timedelta(days=1)

        total_runs = len(all_records)
        total_abnormal = total_failed + total_stuck + total_terminated
        finalized_runs = total_completed + total_abnormal
        success_rate: Optional[float] = (
            round((total_completed / finalized_runs) * 100.0, 1)
            if finalized_runs > 0
            else None
        )
        active_days = len(active_dates)
        avg_daily_duration = round(total_duration / active_days, 1) if active_days > 0 else 0.0
        longest_streak, current_streak = _compute_year_streaks(active_dates, target_year, today_str)

        available_years = self.list_available_years()
        if ref_today.year not in available_years:
            available_years = sorted({*available_years, ref_today.year}, reverse=True)

        return {
            "success": True,
            "year": target_year,
            "today": today_str,
            "available_years": available_years,
            "summary": {
                "total_runs": total_runs,
                "active_days": active_days,
                "completed": total_completed,
                "failed": total_failed,
                "stuck": total_stuck,
                "terminated": total_terminated,
                "running": total_running,
                "abnormal": total_abnormal,
                "success_rate": success_rate,
                "total_duration_seconds": round(total_duration, 1),
                "avg_daily_duration_seconds": avg_daily_duration,
                "max_daily_runs": max_daily_runs,
                "longest_streak_days": longest_streak,
                "current_streak_days": current_streak,
            },
            "days": days_list,
        }
