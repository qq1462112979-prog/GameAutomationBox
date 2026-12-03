# -*- coding: utf-8 -*-
"""
全局配置与历史记录持久化管理器 (Config & Persistence Manager)
"""

import json
import hashlib
import os
import tempfile
import time
from pathlib import Path
from typing import Any, List, Optional
import threading

from gab.core.win_utils import get_app_base_dir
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
LOGS_DIR = DATA_DIR / "logs"
REPORTS_DIR = DATA_DIR / "reports"
CONFIG_FILE = DATA_DIR / "gab_config.json"
HISTORY_FILE = DATA_DIR / "run_history.json"
ANOMALIES_FILE = DATA_DIR / "anomalies.json"


def _write_text_atomic(path: Path, text: str) -> None:
    """原子写入文本文件：先落同目录临时文件并 fsync，再通过 os.replace 替换目标"""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, path)
    except Exception:
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except Exception:
            pass
        raise


class ConfigManager:
    """线程安全的配置与运行历史存储管理器"""

    def __init__(self):
        self._lock = threading.RLock()
        DATA_DIR.mkdir(parents=True, exist_ok=True)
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
                        sort_order=len(games_map) + 1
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
            _write_text_atomic(
                CONFIG_FILE,
                json.dumps(self.config.model_dump(), ensure_ascii=False, indent=2),
            )

    def get_games(self) -> List[GameEntry]:
        with self._lock:
            return list(self.config.games)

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

    def delete_game(self, game_id: str, delete_inner_tools: bool = True) -> bool:
        with self._lock:
            before = len(self.config.games)
            self.config.games = [g for g in self.config.games if g.id != game_id]
            if len(self.config.games) < before:
                if delete_inner_tools:
                    # 连同级联删除该游戏名下的所有脚本及序列步骤
                    removed_tool_ids = {t.id for t in self.config.tools if t.game_id == game_id}
                    self.config.tools = [t for t in self.config.tools if t.game_id != game_id]
                    for q in self.config.queues:
                        q.steps = [s for s in q.steps if s.tool_id not in removed_tool_ids]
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

    def delete_tool(self, tool_id: str) -> bool:
        with self._lock:
            before = len(self.config.tools)
            self.config.tools = [t for t in self.config.tools if t.id != tool_id]
            if len(self.config.tools) < before:
                for q in self.config.queues:
                    q.steps = [s for s in q.steps if s.tool_id != tool_id]
                self.save()
                return True
            return False

    def upsert_queue(self, queue: TaskQueueConfig):
        with self._lock:
            for idx, existing in enumerate(self.config.queues):
                if existing.id == queue.id:
                    self.config.queues[idx] = queue
                    self.save()
                    return
            self.config.queues.append(queue)
            self.save()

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
            _write_text_atomic(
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
            _write_text_atomic(
                ANOMALIES_FILE,
                json.dumps(items[:200], ensure_ascii=False, indent=2),
            )
            md_path = REPORTS_DIR / f"anomaly_{report.id}_{report.tool_id}.md"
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
                md_path.write_text(md_content, encoding="utf-8")
            except Exception:
                pass

    def clear_anomalies(self):
        with self._lock:
            _write_text_atomic(ANOMALIES_FILE, "[]")


config_manager = ConfigManager()
