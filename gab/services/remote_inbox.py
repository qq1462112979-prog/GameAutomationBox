# -*- coding: utf-8 -*-
"""
远程离线通知箱与每日运行日报服务 (Remote Offline Inbox & Daily Run Report Engine)
负责：
1. 持久化维护面向 Android 远程客户端的离线事件箱（按严格单调 seq 增量同步）
2. 聚合单日运行历史并生成中文日报（支持幂等去重与强制刷新）
3. 后台守护线程按配置时间自动生成每日运行日报
"""

from __future__ import annotations

import copy
import json
import re
import threading
import uuid
from datetime import date as date_cls
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Set

from gab.core.config import DATA_DIR, config_manager
from gab.core.io_utils import write_text_atomic

_DATE_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$")
_VALID_KINDS = frozenset({"daily_report", "run_failed", "watchdog_anomaly", "queue_completed"})
_VALID_SEVERITIES = frozenset({"info", "success", "warning", "error"})
_UNASSIGNED_GAME_ID = "__unassigned__"
_DAILY_REPORT_QUERY_LIMIT = 5000


def _default_inbox_file() -> Path:
    return DATA_DIR / "history" / "remote_inbox.json"


def _validate_date_string(raw: str) -> str:
    cleaned = (raw or "").strip()
    if not _DATE_RE.match(cleaned):
        raise ValueError(f"无效的日期格式: {raw}，应为 YYYY-MM-DD")
    try:
        date_cls.fromisoformat(cleaned)
    except ValueError as exc:
        raise ValueError(f"无效的日期: {raw}，应为有效的 YYYY-MM-DD 日期") from exc
    return cleaned


def _format_duration(seconds: float) -> str:
    total = max(0, round(seconds))
    if total >= 3600:
        hours = total // 3600
        minutes = (total % 3600) // 60
        return f"{hours}小时{minutes}分"
    if total >= 60:
        minutes = total // 60
        secs = total % 60
        return f"{minutes}分{secs}秒"
    return f"{total}秒"


class RemoteInboxService:
    """线程安全的远程离线通知箱与日报生成服务"""

    def __init__(
        self,
        storage_path: Optional[Path] = None,
        max_items: int = 500,
        poll_interval_sec: float = 30.0,
    ) -> None:
        self._lock = threading.RLock()
        self._custom_path: Optional[Path] = storage_path
        self._max_items = max(1, max_items)
        self._poll_interval_sec = max(1.0, float(poll_interval_sec))
        self._loaded = False
        self._items: List[Dict[str, Any]] = []
        self._next_seq = 1
        self._last_auto_report_date = ""
        self._broadcast_callback: Optional[Callable[[str, Any], None]] = None
        self._active_run_ids_provider: Optional[Callable[[], Set[str]]] = None
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def _get_path(self) -> Path:
        return self._custom_path if self._custom_path is not None else _default_inbox_file()

    def set_storage_path(self, storage_path: Optional[Path]) -> None:
        """测试隔离辅助：切换存储文件并重置内存状态"""
        with self._lock:
            self._custom_path = storage_path
            self._loaded = False
            self._items = []
            self._next_seq = 1
            self._last_auto_report_date = ""

    def set_broadcast_callback(self, callback: Optional[Callable[[str, Any], None]]) -> None:
        with self._lock:
            self._broadcast_callback = callback

    def set_active_run_ids_provider(self, provider: Optional[Callable[[], Set[str]]]) -> None:
        with self._lock:
            self._active_run_ids_provider = provider

    def _ensure_loaded_locked(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        path = self._get_path()
        if not path.is_file():
            return
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return
        if not isinstance(raw, dict):
            return

        raw_items = raw.get("items")
        loaded_items: List[Dict[str, Any]] = []
        if isinstance(raw_items, list):
            for item in raw_items:
                if not isinstance(item, dict):
                    continue
                try:
                    seq = int(item.get("seq") or 0)
                except (TypeError, ValueError):
                    continue
                if seq <= 0:
                    continue
                normalized = copy.deepcopy(item)
                normalized["seq"] = seq
                normalized["id"] = str(item.get("id") or "")
                normalized["kind"] = str(item.get("kind") or "daily_report")
                normalized["severity"] = str(item.get("severity") or "info")
                normalized["title"] = str(item.get("title") or "")
                normalized["summary"] = str(item.get("summary") or "")
                normalized["created_at"] = str(item.get("created_at") or "")
                normalized["date"] = str(item.get("date") or "")
                dedupe = item.get("dedupe_key")
                normalized["dedupe_key"] = str(dedupe) if dedupe else None
                payload = item.get("payload")
                normalized["payload"] = dict(payload) if isinstance(payload, dict) else {}
                loaded_items.append(normalized)

        loaded_items.sort(key=lambda x: int(x.get("seq") or 0))
        if len(loaded_items) > self._max_items:
            loaded_items = loaded_items[-self._max_items:]
        self._items = loaded_items

        max_seq = max([int(x.get("seq") or 0) for x in loaded_items] or [0])
        try:
            stored_next = int(raw.get("next_seq") or 0)
        except (TypeError, ValueError):
            stored_next = 0
        self._next_seq = max(1, stored_next, max_seq + 1)
        self._last_auto_report_date = str(raw.get("last_auto_report_date") or "").strip()

    def _save_locked(self) -> None:
        path = self._get_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "schema_version": 1,
            "next_seq": self._next_seq,
            "last_auto_report_date": self._last_auto_report_date,
            "items": self._items,
        }
        write_text_atomic(path, json.dumps(payload, ensure_ascii=False, indent=2))

    def append_event(
        self,
        kind: str,
        severity: str = "info",
        title: str = "",
        summary: str = "",
        *,
        item_id: Optional[str] = None,
        date: Optional[str] = None,
        dedupe_key: Optional[str] = None,
        payload: Optional[Dict[str, Any]] = None,
        replace_existing: bool = False,
        created_at: Optional[str] = None,
    ) -> Dict[str, Any]:
        """追加离线事件；支持 dedupe_key 幂等去重与 replace_existing 刷新 seq 供增量同步。"""
        kind_clean = (kind or "").strip().lower()
        if kind_clean not in _VALID_KINDS:
            kind_clean = "daily_report"
        severity_clean = (severity or "").strip().lower()
        if severity_clean not in _VALID_SEVERITIES:
            severity_clean = "info"
        dedupe_clean = (dedupe_key or "").strip() or None
        resolved_id = (item_id or "").strip()

        broadcast_cb: Optional[Callable[[str, Any], None]] = None
        with self._lock:
            self._ensure_loaded_locked()

            if not replace_existing:
                if dedupe_clean:
                    for existing in self._items:
                        if existing.get("dedupe_key") == dedupe_clean:
                            return copy.deepcopy(existing)
                if resolved_id:
                    for existing in self._items:
                        if existing.get("id") == resolved_id:
                            return copy.deepcopy(existing)
            else:
                if resolved_id or dedupe_clean:
                    kept: List[Dict[str, Any]] = []
                    for existing in self._items:
                        same_id = bool(resolved_id) and existing.get("id") == resolved_id
                        same_dedupe = bool(dedupe_clean) and existing.get("dedupe_key") == dedupe_clean
                        if same_id or same_dedupe:
                            continue
                        kept.append(existing)
                    self._items = kept

            if not resolved_id:
                resolved_id = f"{kind_clean}:{uuid.uuid4().hex[:12]}"

            now_dt = datetime.now()
            created_iso = (created_at or "").strip() or now_dt.isoformat(timespec="seconds")
            date_clean = (date or "").strip() or created_iso[:10] or now_dt.strftime("%Y-%m-%d")

            item: Dict[str, Any] = {
                "seq": self._next_seq,
                "id": resolved_id,
                "kind": kind_clean,
                "severity": severity_clean,
                "title": title or "",
                "summary": summary or "",
                "created_at": created_iso,
                "date": date_clean,
                "dedupe_key": dedupe_clean,
                "payload": copy.deepcopy(payload) if isinstance(payload, dict) else {},
            }
            self._next_seq += 1
            self._items.append(item)
            if len(self._items) > self._max_items:
                self._items = self._items[-self._max_items:]
            self._save_locked()
            result = copy.deepcopy(item)
            broadcast_cb = self._broadcast_callback

        if broadcast_cb is not None:
            try:
                broadcast_cb("remote_inbox_updated", {"latest_seq": result["seq"], "item": result})
            except Exception:
                pass
        return result

    def list_items(
        self,
        since_seq: int = 0,
        limit: int = 50,
        kind: Optional[str] = None,
    ) -> Dict[str, Any]:
        """增量查询离线事件；since_seq<=0 时返回最新 limit 条尾页，since_seq>0 时按游标返回头页。"""
        safe_limit = max(1, min(limit, 200))
        since = max(0, since_seq)
        kind_clean = (kind or "").strip().lower()

        with self._lock:
            self._ensure_loaded_locked()
            matched = [
                item
                for item in self._items
                if int(item.get("seq") or 0) > since
                and (not kind_clean or str(item.get("kind") or "") == kind_clean)
            ]
            matched.sort(key=lambda x: int(x.get("seq") or 0))
            total = len(matched)
            if since <= 0 and total > safe_limit:
                selected = matched[-safe_limit:]
                has_more = False
            elif since > 0 and total > safe_limit:
                selected = matched[:safe_limit]
                has_more = True
            else:
                selected = matched
                has_more = False
            latest_seq = max(0, self._next_seq - 1)
            return {
                "latest_seq": latest_seq,
                "has_more": has_more,
                "items": copy.deepcopy(selected),
            }

    @staticmethod
    def _load_config_for_report() -> Any:
        loader = getattr(config_manager, "load_config", None)
        if callable(loader):
            return loader()
        return config_manager.config

    @staticmethod
    def _build_report_lookups(
        cfg: Any,
    ) -> tuple[Dict[str, tuple[str, str, str]], Dict[str, str], Dict[str, str]]:
        games_list = list(getattr(cfg, "games", None) or [])
        tools_list = list(getattr(cfg, "tools", None) or [])
        processes_list = list(getattr(cfg, "processes", None) or [])
        game_lookup: Dict[str, str] = {str(g.id): str(g.name) for g in games_list}
        games_by_id = game_lookup
        tools_by_id = {str(t.id): t for t in tools_list}
        process_lookup: Dict[str, tuple[str, str, str]] = {}
        process_names: Dict[str, str] = {}
        for proc in processes_list:
            proc_id = str(proc.id)
            parent_tool = tools_by_id.get(str(proc.tool_id))
            game_id = str(parent_tool.game_id) if parent_tool is not None else ""
            game_name = games_by_id.get(game_id, "") if game_id else ""
            managed_tool_id = str(parent_tool.id) if parent_tool is not None else str(proc.tool_id)
            process_lookup[proc_id] = (game_id, game_name, managed_tool_id)
            process_names[proc_id] = str(proc.name)
        return process_lookup, process_names, game_lookup

    def generate_daily_report(
        self,
        date_str: Optional[str] = None,
        force: bool = False,
        active_run_ids: Optional[Set[str]] = None,
    ) -> Dict[str, Any]:
        """聚合指定自然日运行历史并写入离线通知箱（同日期幂等，force=True 刷新并推进 seq）。"""
        target_date = _validate_date_string(date_str if date_str else datetime.now().strftime("%Y-%m-%d"))

        if active_run_ids is None and self._active_run_ids_provider is not None:
            try:
                active_run_ids = self._active_run_ids_provider()
            except Exception:
                active_run_ids = set()

        cfg = self._load_config_for_report()
        process_lookup, process_names, game_lookup = self._build_report_lookups(cfg)
        history_store = getattr(config_manager, "history_store", None)
        if history_store is None:
            history_store = config_manager._history_store
        records = history_store.query_records(
            date_str=target_date,
            limit=_DAILY_REPORT_QUERY_LIMIT,
            process_lookup=process_lookup,
            active_run_ids=active_run_ids or set(),
        )

        completed = 0
        failed = 0
        stuck = 0
        terminated = 0
        running = 0
        total_duration = 0.0
        unique_processes: Set[str] = set()
        games_agg: Dict[str, Dict[str, Any]] = {}
        abnormal_candidates: List[Dict[str, Any]] = []

        for rec in records:
            eff_status = str(rec.get("effective_status") or "terminated").strip().lower()
            dur_raw = rec.get("duration_seconds", 0.0)
            try:
                duration = max(0.0, float(dur_raw if dur_raw is not None else 0.0))
            except (TypeError, ValueError):
                duration = 0.0
            total_duration += duration

            proc_key = str(rec.get("tool_id") or rec.get("tool_name") or "")
            if proc_key:
                unique_processes.add(proc_key)

            if eff_status == "completed":
                completed += 1
            elif eff_status == "failed":
                failed += 1
            elif eff_status == "stuck":
                stuck += 1
            elif eff_status == "running":
                running += 1
            else:
                eff_status = "terminated"
                terminated += 1

            game_id = str(rec.get("game_id") or "")
            game_name = str(rec.get("game_name") or "")
            if not game_name and game_id:
                game_name = game_lookup.get(game_id, "")
            if not game_id:
                game_id = _UNASSIGNED_GAME_ID
                game_name = game_name or "未归类游戏"
            game_bucket: Dict[str, Any] = games_agg.get(game_id) or {
                "game_id": game_id,
                "game_name": game_name,
                "total": 0,
                "completed": 0,
                "abnormal": 0,
                "total_duration_seconds": 0.0,
            }
            games_agg[game_id] = game_bucket
            if not game_bucket["game_name"] and game_name:
                game_bucket["game_name"] = game_name
            game_bucket["total"] += 1
            game_bucket["total_duration_seconds"] += duration
            if eff_status == "completed":
                game_bucket["completed"] += 1
            elif eff_status in ("failed", "stuck", "terminated"):
                game_bucket["abnormal"] += 1

            if eff_status in ("failed", "stuck", "terminated"):
                tool_id = str(rec.get("tool_id") or "")
                proc_name = str(rec.get("tool_name") or "") or process_names.get(tool_id, "") or tool_id or "未知流程"
                start_time = str(rec.get("start_time") or "")
                exit_code = rec.get("exit_code")
                err_summary = str(rec.get("error_summary") or rec.get("summary") or "").strip()
                if not err_summary:
                    if eff_status == "failed":
                        err_summary = (
                            f"进程异常退出 (ExitCode={exit_code})"
                            if exit_code is not None
                            else "任务执行失败"
                        )
                    elif eff_status == "stuck":
                        err_summary = "看门狗检测到任务卡死"
                    else:
                        err_summary = "任务被终止或异常中断"
                abnormal_candidates.append({
                    "run_id": str(rec.get("run_id") or ""),
                    "process_name": proc_name,
                    "game_name": game_name,
                    "status": eff_status,
                    "start_time": start_time,
                    "exit_code": exit_code,
                    "error_summary": err_summary,
                })

        abnormal_candidates.sort(
            key=lambda item: (str(item.get("start_time") or ""), str(item.get("run_id") or "")),
            reverse=True,
        )
        abnormal_items = abnormal_candidates[:20]

        total_runs = len(records)
        abnormal = failed + stuck + terminated
        games_list: List[Dict[str, Any]] = []
        for bucket in games_agg.values():
            bucket["total_duration_seconds"] = round(float(bucket["total_duration_seconds"]), 1)
            games_list.append(bucket)
        games_list.sort(key=lambda g: (-int(g["total"]), str(g["game_name"]), str(g["game_id"])))

        if failed + stuck > 0:
            severity = "error"
        elif terminated > 0:
            severity = "warning"
        elif completed > 0:
            severity = "success"
        else:
            severity = "info"

        title = f"{target_date} 运行日报"
        if total_runs == 0:
            summary = "当日无自动化运行记录"
        else:
            summary = (
                f"共执行 {total_runs} 次，成功 {completed} 次，异常 {abnormal} 次，"
                f"总耗时 {_format_duration(total_duration)}"
            )

        report: Dict[str, Any] = {
            "date": target_date,
            "total_runs": total_runs,
            "completed": completed,
            "failed": failed,
            "stuck": stuck,
            "terminated": terminated,
            "running": running,
            "abnormal": abnormal,
            "total_duration_seconds": round(total_duration, 1),
            "unique_processes": len(unique_processes),
            "games": games_list,
            "abnormal_items": abnormal_items,
        }
        report_key = f"daily_report:{target_date}"
        item = self.append_event(
            kind="daily_report",
            severity=severity,
            title=title,
            summary=summary,
            item_id=report_key,
            date=target_date,
            dedupe_key=report_key,
            payload=report,
            replace_existing=force,
        )
        result = copy.deepcopy(item)
        for k, v in report.items():
            if k != "date":
                result.setdefault(k, v)
        return result

    def _maybe_generate_daily_report(self, now: Optional[datetime] = None) -> bool:
        """检查当前时间是否到达每日日报推送点，是则幂等生成当日日报。"""
        ref_now = now or datetime.now()
        rc = config_manager.config.remote
        if not getattr(rc, "daily_report_enabled", True):
            return False
        time_str = (getattr(rc, "daily_report_time", "23:30") or "23:30").strip()
        m = re.match(r"^(\d{2}):(\d{2})$", time_str)
        if not m:
            return False
        target_minutes = int(m.group(1)) * 60 + int(m.group(2))
        if (ref_now.hour * 60 + ref_now.minute) < target_minutes:
            return False
        today = ref_now.strftime("%Y-%m-%d")
        with self._lock:
            self._ensure_loaded_locked()
            if self._last_auto_report_date == today:
                return False
        try:
            self.generate_daily_report(date_str=today, force=False)
        except Exception:
            return False
        with self._lock:
            self._ensure_loaded_locked()
            self._last_auto_report_date = today
            try:
                self._save_locked()
            except Exception:
                pass
        return True

    def _scheduler_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self._maybe_generate_daily_report()
            except Exception:
                pass
            self._stop_event.wait(self._poll_interval_sec)

    def start(self) -> None:
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop_event.clear()
            self._thread = threading.Thread(
                target=self._scheduler_loop,
                name="GAB-RemoteInboxDailyReport",
                daemon=True,
            )
            self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=1.0)


remote_inbox_service = RemoteInboxService()
