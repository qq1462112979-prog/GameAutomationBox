# -*- coding: utf-8 -*-
"""
全局配置与历史记录持久化管理器 (Config & Persistence Manager)
"""

import json
import hashlib
import os
import re
import time
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple
import threading

from gab.core.io_utils import write_text_atomic
from gab.core.win_utils import get_app_base_dir, get_local_tools_dir
from gab.core.models import (
    GABSystemConfig,
    GameEntry,
    GlobalPresetSettings,
    ProcessControlPolicy,
    ToolConfig,
    TaskQueueConfig,
    ScheduleItem,
    AnomalyReport,
    TaskRunRecord,
)

BASE_DIR = get_app_base_dir()
DATA_DIR = BASE_DIR / "data"
TOOLS_DIR = get_local_tools_dir()
LOGS_DIR = DATA_DIR / "logs"
REPORTS_DIR = DATA_DIR / "reports"
CONFIG_FILE = DATA_DIR / "gab_config.json"
HISTORY_FILE = DATA_DIR / "run_history.json"
ANOMALIES_FILE = DATA_DIR / "anomalies.json"


class ConfigManager:
    """线程安全的配置与运行历史存储管理器"""

    def __init__(self):
        self._lock = threading.RLock()
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        get_local_tools_dir().mkdir(parents=True, exist_ok=True)
        LOGS_DIR.mkdir(parents=True, exist_ok=True)
        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        self.config: GABSystemConfig = self._load_or_create_default()

    def _create_default_config(self) -> GABSystemConfig:
        """构建干净通用的默认系统配置"""
        default_queue = TaskQueueConfig(
            id="queue_daily_main",
            name="日常集中执行序列 (Pipeline)",
            steps=[],
            post_action="none",
        )
        return GABSystemConfig(
            host="127.0.0.1",
            port=8765,
            games=[],
            tools=[],
            queues=[default_queue],
            schedules=[],
        )

    @staticmethod
    def _scrub_legacy_tool_fields(tool: ToolConfig) -> bool:
        """清洗已迁移的 ToolConfig/WatchdogConfig 历史字段，防止僵尸字段在运行期复活"""
        dirty = False
        if tool.emulator_dir:
            tool.emulator_dir = ""
            dirty = True
        if tool.emulator_index:
            tool.emulator_index = 0
            dirty = True
        if tool.auto_start_emulator:
            tool.auto_start_emulator = False
            dirty = True
        if tool.close_emulator_after:
            tool.close_emulator_after = False
            dirty = True
        if tool.process_policy != "standard":
            tool.process_policy = "standard"
            dirty = True
        if tool.watchdog.kill_game_on_stuck:
            tool.watchdog.kill_game_on_stuck = False
            dirty = True
        if tool.watchdog.game_process_names:
            tool.watchdog.game_process_names = []
            dirty = True
        return dirty

    def _ensure_games_migration(self, cfg: GABSystemConfig) -> bool:
        """单入口历史配置迁移：归并 ToolConfig 遗留游戏/模拟器字段至 GameEntry 并清洗归零"""
        dirty = False
        if not cfg.games and cfg.tools:
            games_map = {}
            for t in cfg.tools:
                gname = (t.game_name or "").strip() or "未归类游戏"
                if gname not in games_map:
                    gid = f"game_{hashlib.md5(gname.encode('utf-8')).hexdigest()[:8]}"
                    plat = "emulator" if t.emulator_dir else "pc"
                    game_entry = GameEntry(
                        id=gid,
                        name=gname,
                        platform=plat,
                        icon_key="generic",
                        emulator_dir=t.emulator_dir or "",
                        emulator_index=t.emulator_index,
                        game_process_names=list(t.watchdog.game_process_names or []),
                        process_policy=ProcessControlPolicy.STANDARD,
                    )
                    games_map[gname] = game_entry
                t.game_id = games_map[gname].id
                if self._scrub_legacy_tool_fields(t):
                    dirty = True
            cfg.games = list(games_map.values())
            dirty = True
        else:
            valid_gids = {g.id: g for g in cfg.games}
            for t in cfg.tools:
                if not t.game_id or t.game_id not in valid_gids:
                    matched = next((g for g in cfg.games if g.name == t.game_name), None)
                    if matched:
                        t.game_id = matched.id
                        dirty = True
                    elif cfg.games:
                        t.game_id = cfg.games[0].id
                        t.game_name = cfg.games[0].name
                        dirty = True
                bound_game = valid_gids.get(t.game_id)
                if bound_game is not None:
                    if not bound_game.emulator_dir and t.emulator_dir:
                        bound_game.emulator_dir = t.emulator_dir
                        bound_game.emulator_index = t.emulator_index
                        dirty = True
                    if not bound_game.game_process_names and t.watchdog.game_process_names:
                        bound_game.game_process_names = list(t.watchdog.game_process_names)
                        dirty = True
                    if self._scrub_legacy_tool_fields(t):
                        dirty = True
        return dirty

    def _load_or_create_default(self) -> GABSystemConfig:
        with self._lock:
            if CONFIG_FILE.exists():
                try:
                    raw = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
                    cfg = GABSystemConfig(**raw)
                    dirty = self._ensure_games_migration(cfg)
                    if dirty:
                        self.save(cfg)
                    return cfg
                except Exception as e:
                    backup_path = CONFIG_FILE.with_name(f"gab_config.corrupt.{int(time.time())}.json")
                    try:
                        os.replace(CONFIG_FILE, backup_path)
                        print(f"[GAB] 配置文件读取异常，已备份损坏文件至 {backup_path.name}: {e}")
                    except Exception:
                        print(f"[GAB] 配置文件读取异常，将使用默认配置: {e}")
            cfg = self._create_default_config()
            self.save(cfg)
            return cfg

    def save(self, cfg: Optional[GABSystemConfig] = None):
        with self._lock:
            if cfg is not None:
                self.config = cfg
            write_text_atomic(
                CONFIG_FILE,
                json.dumps(self.config.model_dump(), ensure_ascii=False, indent=2),
            )

    def get_game(self, game_id: str) -> Optional[GameEntry]:
        with self._lock:
            for g in self.config.games:
                if g.id == game_id:
                    return g
            return None

    def upsert_game(self, game: GameEntry):
        with self._lock:
            for idx, existing in enumerate(self.config.games):
                if existing.id == game.id:
                    self.config.games[idx] = game
                    # 同步修改名下 tools 的 game_name
                    for t in self.config.tools:
                        if t.game_id == game.id:
                            t.game_name = game.name
                    self.save()
                    return
            self.config.games.append(game)
            self.save()

    def _cascade_cleanup_tool_refs_locked(self, removed_tool_ids: Set[str]) -> Tuple[int, int]:
        """在持锁状态下级联清理队列步骤与单工具定时计划对已删除工具的引用"""
        if not removed_tool_ids:
            return 0, 0
        removed_queue_steps = 0
        for q in self.config.queues:
            before_steps = len(q.steps)
            q.steps = [s for s in q.steps if s.tool_id not in removed_tool_ids]
            removed_queue_steps += before_steps - len(q.steps)
        before_scheds = len(self.config.schedules)
        self.config.schedules = [
            s
            for s in self.config.schedules
            if not (s.target_type == "tool" and s.target_id in removed_tool_ids)
        ]
        removed_schedules = before_scheds - len(self.config.schedules)
        return removed_queue_steps, removed_schedules

    def delete_game(self, game_id: str, delete_inner_tools: bool = True) -> bool:
        with self._lock:
            before = len(self.config.games)
            self.config.games = [g for g in self.config.games if g.id != game_id]
            if len(self.config.games) < before:
                if delete_inner_tools:
                    # 连同级联删除该游戏名下的所有脚本、序列步骤与单工具定时计划
                    removed_tool_ids = {t.id for t in self.config.tools if t.game_id == game_id}
                    self.config.tools = [t for t in self.config.tools if t.game_id != game_id]
                    self._cascade_cleanup_tool_refs_locked(removed_tool_ids)
                else:
                    # 仅解绑
                    for t in self.config.tools:
                        if t.game_id == game_id:
                            t.game_id = ""
                self.save()
                return True
            return False

    def get_tool(self, tool_id: str) -> Optional[ToolConfig]:
        with self._lock:
            for t in self.config.tools:
                if t.id == tool_id:
                    return t
            return None

    def upsert_tool(self, tool: ToolConfig):
        with self._lock:
            for idx, existing in enumerate(self.config.tools):
                if existing.id == tool.id:
                    self.config.tools[idx] = tool
                    self.save()
                    return
            self.config.tools.append(tool)
            self.save()

    def patch_tool_fields(self, tool_id: str, **fields: Any) -> Optional[ToolConfig]:
        """线程安全的字段级原子局部更新，避免后台异步任务使用旧快照覆盖用户并发修改的配置"""
        with self._lock:
            for idx, existing in enumerate(self.config.tools):
                if existing.id == tool_id:
                    updated = existing.model_copy(update=fields)
                    self.config.tools[idx] = updated
                    self.save()
                    return updated
            return None

    def delete_tools(self, tool_ids: Iterable[str]) -> Dict[str, Any]:
        """原子批量删除多个工具配置并级联清理队列步骤与单工具定时计划"""
        target_ids = {tid for tid in tool_ids if tid}
        if not target_ids:
            return {
                "deleted_tool_ids": [],
                "deleted_count": 0,
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }
        with self._lock:
            deleted_tool_ids = [t.id for t in self.config.tools if t.id in target_ids]
            if not deleted_tool_ids:
                return {
                    "deleted_tool_ids": [],
                    "deleted_count": 0,
                    "removed_queue_steps": 0,
                    "removed_schedules": 0,
                }
            removed_set = set(deleted_tool_ids)
            self.config.tools = [t for t in self.config.tools if t.id not in removed_set]
            removed_queue_steps, removed_schedules = self._cascade_cleanup_tool_refs_locked(removed_set)
            self.save()
            return {
                "deleted_tool_ids": deleted_tool_ids,
                "deleted_count": len(deleted_tool_ids),
                "removed_queue_steps": removed_queue_steps,
                "removed_schedules": removed_schedules,
            }

    def delete_tool(self, tool_id: str) -> bool:
        result = self.delete_tools([tool_id])
        return result["deleted_count"] > 0

    def get_queue(self, queue_id: str) -> Optional[TaskQueueConfig]:
        with self._lock:
            return next((q for q in self.config.queues if q.id == queue_id), None)

    def upsert_queue(self, queue: TaskQueueConfig):
        with self._lock:
            for idx, existing in enumerate(self.config.queues):
                if existing.id == queue.id:
                    self.config.queues[idx] = queue
                    self.save()
                    return
            self.config.queues.append(queue)
            self.save()

    def delete_queue(self, queue_id: str) -> bool:
        with self._lock:
            if len(self.config.queues) <= 1:
                return False
            before = len(self.config.queues)
            self.config.queues = [q for q in self.config.queues if q.id != queue_id]
            if len(self.config.queues) == before:
                return False
            self.save()
            return True

    def get_schedule(self, sched_id: str) -> Optional[ScheduleItem]:
        with self._lock:
            return next((s for s in self.config.schedules if s.id == sched_id), None)

    _SCHEDULE_TRIGGER_FIELDS = (
        "enabled",
        "target_type",
        "target_id",
        "schedule_mode",
        "daily_time",
        "interval_minutes",
        "interval_window_enabled",
        "interval_window_start",
        "interval_window_end",
        "weekdays",
        "month_days",
        "monthly_last_day",
        "once_datetime",
    )

    def upsert_schedule(self, item: ScheduleItem) -> ScheduleItem:
        with self._lock:
            for idx, existing in enumerate(self.config.schedules):
                if existing.id == item.id:
                    trigger_changed = any(
                        getattr(existing, f) != getattr(item, f) for f in self._SCHEDULE_TRIGGER_FIELDS
                    )
                    item = item.model_copy(
                        update={
                            "last_triggered_date": None if trigger_changed else existing.last_triggered_date,
                            "last_triggered_ts": 0.0 if trigger_changed else existing.last_triggered_ts,
                        }
                    )
                    self.config.schedules[idx] = item
                    self.save()
                    return item
            self.config.schedules.append(item)
            self.save()
            return item

    def delete_schedule(self, sched_id: str) -> bool:
        with self._lock:
            before = len(self.config.schedules)
            self.config.schedules = [s for s in self.config.schedules if s.id != sched_id]
            if len(self.config.schedules) < before:
                self.save()
                return True
            return False

    def set_schedule_windows_sync(self, sched_id: str, enabled: bool) -> Optional[ScheduleItem]:
        with self._lock:
            target = next((s for s in self.config.schedules if s.id == sched_id), None)
            if not target:
                return None
            target.sync_to_windows = enabled
            self.save()
            return target

    def update_settings(self, settings: GlobalPresetSettings):
        with self._lock:
            self.config.settings = settings
            self.save()

    def load_history(self, limit: int = 50) -> List[dict]:
        with self._lock:
            if not HISTORY_FILE.exists():
                return []
            try:
                items = json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
                return items[:limit]
            except Exception:
                return []

    def add_history_record(self, record: TaskRunRecord):
        with self._lock:
            items = self.load_history(limit=200)
            updated = False
            for i, item in enumerate(items):
                if item.get("run_id") == record.run_id:
                    items[i] = record.model_dump()
                    updated = True
                    break
            if not updated:
                items.insert(0, record.model_dump())
            write_text_atomic(
                HISTORY_FILE,
                json.dumps(items[:200], ensure_ascii=False, indent=2),
            )

    def load_anomalies(self, limit: int = 50) -> List[dict]:
        with self._lock:
            if not ANOMALIES_FILE.exists():
                return []
            try:
                items = json.loads(ANOMALIES_FILE.read_text(encoding="utf-8"))
                return items[:limit]
            except Exception:
                return []

    def save_anomaly(self, report: AnomalyReport):
        with self._lock:
            items = self.load_anomalies(limit=200)
            items.insert(0, report.model_dump())
            write_text_atomic(
                ANOMALIES_FILE,
                json.dumps(items[:200], ensure_ascii=False, indent=2),
            )
            safe_id = re.sub(r"[^A-Za-z0-9_-]", "_", (report.id or "").strip()) or "unknown"
            safe_tool_id = re.sub(r"[^A-Za-z0-9_-]", "_", (report.tool_id or "").strip()) or "unknown"
            anomalies_dir = REPORTS_DIR.resolve()
            md_path = (anomalies_dir / f"anomaly_{safe_id}_{safe_tool_id}.md").resolve()
            if md_path.parent != anomalies_dir:
                raise ValueError("异常报告目标路径越界")
            tail_text = "\n".join(report.tail_logs[-40:])
            md_content = (
                f"# 异常诊断报告 ({report.tool_name})\n\n"
                f"- **报告 ID**: `{report.id}`\n"
                f"- **发生时间**: {report.timestamp}\n"
                f"- **异常类型**: `{report.anomaly_type}`\n"
                f"- **持续时长**: {report.runtime_seconds:.1f} 秒\n"
                f"- **进程退出码**: `{report.exit_code}`\n"
                f"- **自动处置策略**: `{report.policy_taken}`\n"
                f"- **诊断摘要**: {report.summary}\n\n"
                f"## 异常发生前最后日志片段\n\n"
                f"```text\n{tail_text}\n```\n"
            )
            try:
                write_text_atomic(md_path, md_content)
            except Exception:
                pass

    def clear_anomalies(self):
        with self._lock:
            write_text_atomic(ANOMALIES_FILE, "[]")


config_manager = ConfigManager()
