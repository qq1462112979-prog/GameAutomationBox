# -*- coding: utf-8 -*-
"""
全局配置与历史记录持久化管理器 (Config & Persistence Manager)

v2 数据模型：
- tools: ToolEntry 工具本体（一等公民）
- processes: ProcessConfig 流程预设（一等公民）
- 启动加载自动执行无损 v1 -> v2 迁移并保留 v1 备份
"""

import copy
import hashlib
import json
import os
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, Iterable, List, Optional, Set, Tuple
import threading

from gab.core.io_utils import write_text_atomic
from gab.services.history_store import HistoryStore, ProcessLookup
from gab.core.win_utils import get_app_base_dir, get_local_tools_dir, resolve_tool_root_dir
from gab.core.models import (
    GABSystemConfig,
    GameEntry,
    GlobalPresetSettings,
    ProcessControlPolicy,
    ProcessConfig,
    ResolvedProcess,
    ToolEntry,
    UpdateConfig,
    WatchdogConfig,
    TaskQueueConfig,
    ScheduleItem,
    AnomalyReport,
    TaskRunRecord,
)

BASE_DIR = get_app_base_dir()
_ENV_DATA_DIR = os.environ.get("GAB_DATA_DIR", "").strip()
DATA_DIR = Path(_ENV_DATA_DIR).resolve() if _ENV_DATA_DIR else (BASE_DIR / "data")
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
        self._history_store = HistoryStore(
            history_dir_getter=lambda: HISTORY_FILE.parent / "history",
            hot_file_getter=lambda: HISTORY_FILE,
        )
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
            schema_version=2,
            host="127.0.0.1",
            port=8765,
            games=[],
            tools=[],
            processes=[],
            queues=[default_queue],
            schedules=[],
        )

    @staticmethod
    def _normalize_tool_root(root_dir: str) -> str:
        raw = (root_dir or "").strip().strip('"').strip("'")
        if not raw:
            return ""
        try:
            resolved = resolve_tool_root_dir(raw)
            if not resolved:
                return ""
            return os.path.normcase(os.path.normpath(os.path.abspath(resolved))).rstrip("\\/")
        except Exception:
            return os.path.normcase(raw).rstrip("\\/")

    @staticmethod
    def _safe_int(value: Any, default: int = 0) -> int:
        try:
            return int(value)
        except (TypeError, ValueError):
            return default

    @classmethod
    def _migrate_v1_raw_to_v2(cls, raw: Dict[str, Any]) -> GABSystemConfig:
        """v1 (tools 内混合工具本体与流程预设) -> v2 无损迁移"""
        old_games_raw = raw.get("games") if isinstance(raw.get("games"), list) else []
        games: List[GameEntry] = []
        for item in old_games_raw:
            if isinstance(item, GameEntry):
                games.append(item.model_copy(deep=True))
            elif isinstance(item, dict):
                games.append(GameEntry(**item))

        old_tools_raw = raw.get("tools") if isinstance(raw.get("tools"), list) else []
        old_tools: List[Dict[str, Any]] = []
        for item in old_tools_raw:
            if isinstance(item, ToolEntry):
                old_tools.append(item.model_dump())
            elif isinstance(item, dict):
                old_tools.append(copy.deepcopy(item))

        # 1) 既有游戏归属迁移（无 games 按 game_name 新建；清理旧模拟器/策略遗留字段）
        if not games and old_tools:
            games_map: Dict[str, GameEntry] = {}
            for t in old_tools:
                gname = str(t.get("game_name") or "").strip() or "未归类游戏"
                if gname not in games_map:
                    gid = f"game_{hashlib.md5(gname.encode('utf-8')).hexdigest()[:8]}"
                    emu_dir = str(t.get("emulator_dir") or "")
                    wd_raw = t.get("watchdog") if isinstance(t.get("watchdog"), dict) else {}
                    wd_gpn = list(wd_raw.get("game_process_names") or []) if isinstance(wd_raw, dict) else []
                    games_map[gname] = GameEntry(
                        id=gid,
                        name=gname,
                        platform=("emulator" if emu_dir else "pc"),
                        icon_key="generic",
                        emulator_dir=emu_dir,
                        emulator_index=cls._safe_int(t.get("emulator_index"), 0),
                        game_process_names=wd_gpn,
                        process_policy=ProcessControlPolicy.STANDARD,
                    )
                t["game_id"] = games_map[gname].id
            games = list(games_map.values())

        valid_games = {g.id: g for g in games}
        migrated_old_tools: List[Dict[str, Any]] = []
        for t in old_tools:
            t.pop("tool_type", None)
            gid = str(t.get("game_id") or "").strip()
            gname = str(t.get("game_name") or "").strip()
            if not gid or gid not in valid_games:
                matched = next((g for g in games if g.name == gname), None)
                if matched is not None:
                    gid = matched.id
                elif games:
                    gid = games[0].id
                    gname = games[0].name
                    t["game_name"] = gname
                else:
                    gid = ""
                t["game_id"] = gid
            bound_game = valid_games.get(gid)
            if bound_game is not None:
                emu_dir = str(t.get("emulator_dir") or "")
                if not bound_game.emulator_dir and emu_dir:
                    bound_game.emulator_dir = emu_dir
                    bound_game.emulator_index = cls._safe_int(t.get("emulator_index"), 0)
                wd_raw = t.get("watchdog") if isinstance(t.get("watchdog"), dict) else {}
                wd_gpn = list(wd_raw.get("game_process_names") or []) if isinstance(wd_raw, dict) else []
                if not bound_game.game_process_names and wd_gpn:
                    bound_game.game_process_names = wd_gpn

            # 清洗历史死字段与看门狗遗留字段
            for legacy_key in (
                "emulator_dir",
                "emulator_index",
                "emulator_index_override_legacy",
                "auto_start_emulator",
                "close_emulator_after",
                "process_policy",
                "game_name",
            ):
                t.pop(legacy_key, None)
            if isinstance(t.get("watchdog"), dict):
                wd_clean = dict(t["watchdog"])
                wd_clean.pop("kill_game_on_stuck", None)
                wd_clean.pop("game_process_names", None)
                t["watchdog"] = wd_clean
            migrated_old_tools.append(t)

        # 2) 按 (game_id, 规范化 root_dir / standalone:old_id) 分组生成 ToolEntry
        groups: Dict[Tuple[str, str], List[Dict[str, Any]]] = {}
        for t in migrated_old_tools:
            gid = str(t.get("game_id") or "")
            old_id = str(t.get("id") or "").strip()
            root_key = cls._normalize_tool_root(str(t.get("root_dir") or ""))
            group_key = root_key or f"standalone:{old_id}"
            groups.setdefault((gid, group_key), []).append(t)

        used_tool_ids: Set[str] = set()
        tools_v2: List[ToolEntry] = []
        processes_v2: List[ProcessConfig] = []

        for (gid, _group_key), group in groups.items():
            first = group[0]
            root_dir = ""
            for item in group:
                candidate_root = str(item.get("root_dir") or "").strip()
                if candidate_root:
                    root_dir = candidate_root
                    break
            root_basename = os.path.basename(root_dir.rstrip("\\/")) if root_dir else ""
            first_name = str(first.get("name") or "").strip()
            if len(group) > 1:
                tool_name = root_basename or first_name or "未命名工具"
            else:
                tool_name = first_name or root_basename or "未命名工具"

            new_tool_id = str(uuid.uuid4())[:8]
            while new_tool_id in used_tool_ids:
                new_tool_id = str(uuid.uuid4())[:8]
            used_tool_ids.add(new_tool_id)

            update_raw = first.get("update") if isinstance(first.get("update"), dict) else {}
            try:
                update_cfg = UpdateConfig(**update_raw)
            except Exception:
                update_cfg = UpdateConfig()

            tool_entry = ToolEntry(
                id=new_tool_id,
                game_id=gid,
                name=tool_name,
                adapter_id=str(first.get("adapter_id") or "generic"),
                root_dir=root_dir,
                cli_exec_path=str(first.get("cli_exec_path") or ""),
                gui_exec_path=str(first.get("gui_exec_path") or ""),
                web_ui_url=str(first.get("web_ui_url") or ""),
                require_admin=bool(first.get("require_admin", False)),
                update=update_cfg,
                notes="",
            )
            tools_v2.append(tool_entry)

            for item in group:
                proc_kwargs: Dict[str, Any] = {
                    "tool_id": tool_entry.id,
                    "name": str(item.get("name") or item.get("id") or "未命名流程"),
                    "enabled": bool(item.get("enabled", True)),
                    "execution_mode_override": str(item.get("execution_mode_override") or ""),
                    "cli_args": str(item.get("cli_args") or ""),
                    "gui_args": str(item.get("gui_args") or ""),
                    "external_log_path": str(item.get("external_log_path") or ""),
                    "emulator_index_override": item.get("emulator_index_override"),
                    "process_policy_override": item.get("process_policy_override"),
                    "policy_custom_config_override": item.get("policy_custom_config_override"),
                    "window_control_override": item.get("window_control_override"),
                    "config_override_enabled": bool(item.get("config_override_enabled", False)),
                    "config_override_mode": str(item.get("config_override_mode") or "sequence"),
                    "config_sequence_key": str(item.get("config_sequence_key") or ""),
                    "config_instance_id": str(item.get("config_instance_id") or ""),
                    "task_overrides": list(item.get("task_overrides") or []),
                    "blackbox_profile_files": list(item.get("blackbox_profile_files") or []),
                    "notes": str(item.get("notes") or ""),
                    "last_run_time": item.get("last_run_time"),
                    "last_status": str(item.get("last_status") or "idle"),
                }
                old_id = str(item.get("id") or "").strip()
                if old_id:
                    proc_kwargs["id"] = old_id
                wd_raw = item.get("watchdog") if isinstance(item.get("watchdog"), dict) else {}
                try:
                    proc_kwargs["watchdog"] = WatchdogConfig(**wd_raw)
                except Exception:
                    proc_kwargs["watchdog"] = WatchdogConfig()
                try:
                    processes_v2.append(ProcessConfig(**proc_kwargs))
                except Exception:
                    # 极端脏数据兜底：保留流程 ID/名称/归属，确保不丢失流程卡
                    proc_kwargs["window_control_override"] = None
                    proc_kwargs["policy_custom_config_override"] = None
                    proc_kwargs["process_policy_override"] = None
                    proc_kwargs["execution_mode_override"] = ""
                    proc_kwargs["watchdog"] = WatchdogConfig()
                    processes_v2.append(ProcessConfig(**proc_kwargs))

        queues_v2: List[TaskQueueConfig] = []
        for q in raw.get("queues") or []:
            try:
                queues_v2.append(q if isinstance(q, TaskQueueConfig) else TaskQueueConfig(**q))
            except Exception:
                continue
        schedules_v2: List[ScheduleItem] = []
        for s in raw.get("schedules") or []:
            try:
                schedules_v2.append(s if isinstance(s, ScheduleItem) else ScheduleItem(**s))
            except Exception:
                continue

        remote_raw = raw.get("remote") if isinstance(raw.get("remote"), dict) else {}
        settings_raw = raw.get("settings") if isinstance(raw.get("settings"), dict) else {}
        try:
            return GABSystemConfig(
                schema_version=2,
                host=str(raw.get("host") or "127.0.0.1"),
                port=cls._safe_int(raw.get("port"), 8765),
                remote=remote_raw,
                settings=settings_raw,
                games=games,
                tools=tools_v2,
                processes=processes_v2,
                queues=queues_v2,
                schedules=schedules_v2,
            )
        except Exception:
            return GABSystemConfig(
                schema_version=2,
                host=str(raw.get("host") or "127.0.0.1"),
                port=cls._safe_int(raw.get("port"), 8765),
                games=games,
                tools=tools_v2,
                processes=processes_v2,
                queues=queues_v2,
                schedules=schedules_v2,
            )

    def _load_or_create_default(self) -> GABSystemConfig:
        with self._lock:
            if CONFIG_FILE.exists():
                try:
                    raw = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
                    is_v1 = isinstance(raw, dict) and raw.get("schema_version", 1) < 2 and "processes" not in raw
                    if is_v1:
                        backup_path = CONFIG_FILE.with_name(CONFIG_FILE.name + ".v1.bak")
                        if CONFIG_FILE.exists() and not backup_path.exists():
                            shutil.copy2(CONFIG_FILE, backup_path)
                        cfg = self._migrate_v1_raw_to_v2(raw)
                        self.save(cfg)
                        return cfg
                    cfg = GABSystemConfig(**raw)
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

    # ------------------------------------------------------------------
    # 游戏条目 CRUD
    # ------------------------------------------------------------------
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
                    self.save()
                    return
            self.config.games.append(game)
            self.save()

    # ------------------------------------------------------------------
    # 队列 / 定时引用级联清理
    # ------------------------------------------------------------------
    def _cascade_cleanup_process_refs_locked(self, removed_process_ids: Set[str]) -> Tuple[int, int]:
        """在持锁状态下级联清理队列步骤与单流程定时计划对已删除流程的引用"""
        if not removed_process_ids:
            return 0, 0
        removed_queue_steps = 0
        for q in self.config.queues:
            before_steps = len(q.steps)
            q.steps = [s for s in q.steps if s.tool_id not in removed_process_ids]
            removed_queue_steps += before_steps - len(q.steps)
        before_scheds = len(self.config.schedules)
        self.config.schedules = [
            s
            for s in self.config.schedules
            if not (s.target_type == "tool" and s.target_id in removed_process_ids)
        ]
        removed_schedules = before_scheds - len(self.config.schedules)
        return removed_queue_steps, removed_schedules

    def delete_game(self, game_id: str, delete_tools: bool = False) -> bool:
        with self._lock:
            before = len(self.config.games)
            self.config.games = [g for g in self.config.games if g.id != game_id]
            if len(self.config.games) >= before:
                return False
            if delete_tools:
                removed_tool_ids = {t.id for t in self.config.tools if t.game_id == game_id}
                removed_process_ids = {
                    p.id for p in self.config.processes if p.tool_id in removed_tool_ids
                }
                self.config.tools = [t for t in self.config.tools if t.game_id != game_id]
                self.config.processes = [
                    p for p in self.config.processes if p.tool_id not in removed_tool_ids
                ]
                self._cascade_cleanup_process_refs_locked(removed_process_ids)
            else:
                for t in self.config.tools:
                    if t.game_id == game_id:
                        t.game_id = ""
            self.save()
            return True

    # ------------------------------------------------------------------
    # ToolEntry 工具本体 CRUD
    # ------------------------------------------------------------------
    def list_tools(self, game_id: Optional[str] = None) -> List[ToolEntry]:
        with self._lock:
            return [
                t for t in self.config.tools
                if game_id is None or t.game_id == game_id
            ]

    def get_tool(self, tool_id: str) -> Optional[ToolEntry]:
        with self._lock:
            for t in self.config.tools:
                if t.id == tool_id:
                    return t
            return None

    def save_tool(self, tool: ToolEntry):
        with self._lock:
            for idx, existing in enumerate(self.config.tools):
                if existing.id == tool.id:
                    self.config.tools[idx] = tool
                    self.save()
                    return
            self.config.tools.append(tool)
            self.save()

    def patch_tool_fields(self, tool_id: str, **fields: Any) -> Optional[ToolEntry]:
        with self._lock:
            for idx, existing in enumerate(self.config.tools):
                if existing.id == tool_id:
                    updated = existing.model_copy(update=fields)
                    self.config.tools[idx] = updated
                    self.save()
                    return updated
            return None

    def delete_tool_cascade(self, tool_id: str) -> Dict[str, Any]:
        with self._lock:
            return self._delete_tools_cascade_locked({tool_id})

    def delete_tool(self, tool_id: str) -> bool:
        stats = self.delete_tool_cascade(tool_id)
        return bool(stats.get("deleted_tool_ids"))

    def _delete_tools_cascade_locked(self, target_ids: Set[str]) -> Dict[str, Any]:
        deleted_tool_ids = [t.id for t in self.config.tools if t.id in target_ids]
        if not deleted_tool_ids:
            return {
                "deleted_tool_ids": [],
                "deleted_count": 0,
                "deleted_process_ids": [],
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }
        removed_set = set(deleted_tool_ids)
        deleted_process_ids = [
            p.id for p in self.config.processes if p.tool_id in removed_set
        ]
        self.config.tools = [t for t in self.config.tools if t.id not in removed_set]
        self.config.processes = [
            p for p in self.config.processes if p.tool_id not in removed_set
        ]
        removed_queue_steps, removed_schedules = self._cascade_cleanup_process_refs_locked(
            set(deleted_process_ids)
        )
        self.save()
        return {
            "deleted_tool_ids": deleted_tool_ids,
            "deleted_count": len(deleted_tool_ids),
            "deleted_process_ids": deleted_process_ids,
            "removed_queue_steps": removed_queue_steps,
            "removed_schedules": removed_schedules,
        }

    def delete_tools(self, tool_ids: Iterable[str]) -> Dict[str, Any]:
        target_ids = {tid for tid in tool_ids if tid}
        if not target_ids:
            return {
                "deleted_tool_ids": [],
                "deleted_count": 0,
                "deleted_process_ids": [],
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }
        with self._lock:
            return self._delete_tools_cascade_locked(target_ids)

    # ------------------------------------------------------------------
    # ProcessConfig 流程预设 CRUD
    # ------------------------------------------------------------------
    def list_processes(
        self,
        tool_id: Optional[str] = None,
        game_id: Optional[str] = None,
    ) -> List[ProcessConfig]:
        with self._lock:
            if game_id is None:
                return [
                    p for p in self.config.processes
                    if tool_id is None or p.tool_id == tool_id
                ]
            tool_ids_in_game = {t.id for t in self.config.tools if t.game_id == game_id}
            return [
                p for p in self.config.processes
                if (tool_id is None or p.tool_id == tool_id) and p.tool_id in tool_ids_in_game
            ]

    def get_process(self, process_id: str) -> Optional[ProcessConfig]:
        with self._lock:
            for p in self.config.processes:
                if p.id == process_id:
                    return p
            return None

    def save_process(self, proc: ProcessConfig):
        with self._lock:
            for idx, existing in enumerate(self.config.processes):
                if existing.id == proc.id:
                    self.config.processes[idx] = proc
                    self.save()
                    return
            self.config.processes.append(proc)
            self.save()

    def patch_process_fields(self, process_id: str, **fields: Any) -> Optional[ProcessConfig]:
        with self._lock:
            for idx, existing in enumerate(self.config.processes):
                if existing.id == process_id:
                    updated = existing.model_copy(update=fields)
                    self.config.processes[idx] = updated
                    self.save()
                    return updated
            return None

    def delete_process_with_stats(self, process_id: str) -> Dict[str, Any]:
        with self._lock:
            target = next((p for p in self.config.processes if p.id == process_id), None)
            if target is None:
                return {
                    "deleted_process_ids": [],
                    "removed_queue_steps": 0,
                    "removed_schedules": 0,
                }
            self.config.processes = [
                p for p in self.config.processes if p.id != process_id
            ]
            removed_queue_steps, removed_schedules = self._cascade_cleanup_process_refs_locked({process_id})
            self.save()
            return {
                "deleted_process_ids": [process_id],
                "removed_queue_steps": removed_queue_steps,
                "removed_schedules": removed_schedules,
            }

    def delete_process(self, process_id: str) -> bool:
        stats = self.delete_process_with_stats(process_id)
        return bool(stats.get("deleted_process_ids"))

    def update_process_status(
        self,
        process_id: str,
        status: str,
        last_run_time: Optional[str] = None,
    ) -> Optional[ProcessConfig]:
        with self._lock:
            for idx, existing in enumerate(self.config.processes):
                if existing.id == process_id:
                    update_fields: Dict[str, Any] = {"last_status": status}
                    if last_run_time is not None:
                        update_fields["last_run_time"] = last_run_time
                    updated = existing.model_copy(update=update_fields)
                    self.config.processes[idx] = updated
                    self.save()
                    return updated
            return None

    # ------------------------------------------------------------------
    # Runtime 解析视图
    # ------------------------------------------------------------------
    def get_resolved_process(self, process_id: str) -> Optional[ResolvedProcess]:
        with self._lock:
            proc = next((p for p in self.config.processes if p.id == process_id), None)
            if proc is None:
                return None
            tool = next((t for t in self.config.tools if t.id == proc.tool_id), None)
            if tool is None:
                return None
            game = next((g for g in self.config.games if g.id == tool.game_id), None)
            return ResolvedProcess.from_entities(proc, tool, game)

    def list_resolved_processes(
        self,
        game_id: Optional[str] = None,
        tool_id: Optional[str] = None,
    ) -> List[ResolvedProcess]:
        with self._lock:
            tools_map = {t.id: t for t in self.config.tools}
            games_map = {g.id: g for g in self.config.games}
            resolved: List[ResolvedProcess] = []
            for proc in self.config.processes:
                if tool_id is not None and proc.tool_id != tool_id:
                    continue
                tool = tools_map.get(proc.tool_id)
                if tool is None:
                    continue
                if game_id is not None and tool.game_id != game_id:
                    continue
                game = games_map.get(tool.game_id)
                resolved.append(ResolvedProcess.from_entities(proc, tool, game))
            return resolved

    # ------------------------------------------------------------------
    # 队列 / 定时 / 设置 / 历史 / 异常
    # ------------------------------------------------------------------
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
            record_dict = record.model_dump()
            items = self.load_history(limit=200)
            updated = False
            for i, item in enumerate(items):
                if item.get("run_id") == record.run_id:
                    items[i] = record_dict
                    updated = True
                    break
            if not updated:
                items.insert(0, record_dict)
            write_text_atomic(
                HISTORY_FILE,
                json.dumps(items[:200], ensure_ascii=False, indent=2),
            )
            self._history_store.upsert_record(record_dict)

    def _build_process_attribution_lookup(self) -> ProcessLookup:
        """构建 process_id -> (game_id, game_name, managed_tool_id) 映射供历史聚合回补"""
        with self._lock:
            games_by_id = {g.id: g.name for g in self.config.games}
            tools_by_id = {t.id: t for t in self.config.tools}
            lookup: ProcessLookup = {}
            for proc in self.config.processes:
                parent_tool = tools_by_id.get(proc.tool_id)
                game_id = parent_tool.game_id if parent_tool else ""
                game_name = games_by_id.get(game_id, "") if game_id else ""
                managed_tool_id = parent_tool.id if parent_tool else proc.tool_id
                lookup[proc.id] = (game_id, game_name, managed_tool_id)
            return lookup

    def find_history_record(self, run_id: str) -> Optional[dict]:
        """先查热列表（兼容现有单测 mock），未命中再跨按月归档分片检索"""
        hot_items = self.load_history(limit=200)
        for item in hot_items:
            if item.get("run_id") == run_id:
                return item
        return self._history_store.find_by_run_id(run_id)

    def get_history_calendar(
        self,
        month: Optional[str] = None,
        game_id: Optional[str] = None,
        tool_id: Optional[str] = None,
        status: Optional[str] = None,
        active_run_ids: Optional[Set[str]] = None,
    ) -> dict:
        lookup = self._build_process_attribution_lookup()
        return self._history_store.build_calendar_stats(
            month=month,
            game_id=game_id,
            tool_id=tool_id,
            status=status,
            process_lookup=lookup,
            active_run_ids=active_run_ids,
        )

    def get_history_calendar_year(
        self,
        year: Optional[int] = None,
        game_id: Optional[str] = None,
        tool_id: Optional[str] = None,
        status: Optional[str] = None,
        active_run_ids: Optional[Set[str]] = None,
    ) -> dict:
        lookup = self._build_process_attribution_lookup()
        return self._history_store.build_year_calendar_stats(
            year=year,
            game_id=game_id,
            tool_id=tool_id,
            status=status,
            process_lookup=lookup,
            active_run_ids=active_run_ids,
        )

    def query_history_records(
        self,
        date_str: Optional[str] = None,
        month: Optional[str] = None,
        game_id: Optional[str] = None,
        tool_id: Optional[str] = None,
        status: Optional[str] = None,
        limit: int = 100,
        active_run_ids: Optional[Set[str]] = None,
    ) -> List[dict]:
        lookup = self._build_process_attribution_lookup()
        return self._history_store.query_records(
            date_str=date_str,
            month=month,
            game_id=game_id,
            tool_id=tool_id,
            status=status,
            limit=limit,
            process_lookup=lookup,
            active_run_ids=active_run_ids,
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

    if TYPE_CHECKING:
        # 仅保留旧测试的静态类型兼容声明（运行期不提供旧接口）
        def upsert_tool(self, tool: Any) -> None: ...
        def _ensure_games_migration(self, cfg: GABSystemConfig) -> bool: ...
        @staticmethod
        def _scrub_legacy_tool_fields(tool: Any) -> bool: ...


config_manager = ConfigManager()
