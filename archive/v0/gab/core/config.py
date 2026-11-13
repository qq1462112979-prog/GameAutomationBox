# -*- coding: utf-8 -*-
"""
全局配置与历史记录持久化管理器 (Config & Persistence Manager)
默认自动检测并预绑定用户本机的 MaaFgo (J:\\leidian\\MaaFgo) 与 ZZZAuto (Z:\\zzzauto) 路径与参数
"""

import os
import json
from pathlib import Path
from typing import List, Optional
import threading

from gab.core.models import (
    GABSystemConfig,
    GameEntry,
    ProcessControlPolicy,
    ToolConfig,
    ToolType,
    WatchdogConfig,
    UpdateConfig,
    UpdateMethod,
    OnStuckPolicy,
    TaskQueueConfig,
    SequenceStep,
    ScheduleItem,
    AnomalyReport,
    TaskRunRecord,
)

BASE_DIR = Path(__file__).resolve().parent.parent.parent
DATA_DIR = BASE_DIR / "data"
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
        LOGS_DIR.mkdir(parents=True, exist_ok=True)
        REPORTS_DIR.mkdir(parents=True, exist_ok=True)
        self.config: GABSystemConfig = self._load_or_create_default()

    def _create_default_config(self) -> GABSystemConfig:
        """
        构建针对用户本机 MaaFgo (J:\\leidian\\MaaFgo) 与 ZZZAuto (Z:\\zzzauto) 深度优化的初始配置
        """
        maafgo_dir = r"J:\leidian\MaaFgo" if os.path.exists(r"J:\leidian\MaaFgo") else ""
        maafgo_exe = os.path.join(maafgo_dir, "MaaFgo.exe") if maafgo_dir else ""
        maafgo_editor_cmd = os.path.join(maafgo_dir, "打开编队编辑器.cmd") if maafgo_dir else ""
        ldplayer_dir = r"J:\leidian\LDPlayer14" if os.path.exists(r"J:\leidian\LDPlayer14") else ""

        zzz_dir = r"Z:\zzzauto" if os.path.exists(r"Z:\zzzauto") else ""
        zzz_exe = os.path.join(zzz_dir, "OneDragon-Launcher.exe") if zzz_dir else ""

        maafgo_tool = ToolConfig(
            id="tool_maafgo",
            name="MaaFgo (FGO 自动化助手)",
            game_name="命运-冠位指定 (FGO)",
            tool_type=ToolType.MAAFGO,
            root_dir=maafgo_dir,
            cli_exec_path=maafgo_exe,
            cli_args='--autostart -i "默认设置" --quit-after-run',
            gui_exec_path=maafgo_exe,
            gui_args="",
            web_ui_url="http://127.0.0.1:18765",
            web_ui_start_cmd=maafgo_editor_cmd,
            external_log_path="debug/maa.log",
            emulator_dir=ldplayer_dir,
            emulator_index=0,
            auto_start_emulator=bool(ldplayer_dir),
            close_emulator_after=bool(ldplayer_dir),
            watchdog=WatchdogConfig(
                enabled=True,
                max_duration_minutes=45,
                log_idle_minutes=8,
                min_runtime_seconds=5,
                on_stuck_policy=OnStuckPolicy.TERMINATE_AND_NEXT,
                max_retries=1,
                kill_game_on_stuck=False,
                game_process_names=["Ld9BoxHeadless.exe", "dnplayer.exe"]
            ),
            update=UpdateConfig(
                auto_check=True,
                auto_apply=False,
                method=UpdateMethod.GITHUB_RELEASE,
                github_repo="xlxyvergil/MaaFgo",
                current_version="v2.0.22" if maafgo_dir else "待导入目录检测"
            ),
            notes="直接对接 tasks/preset/default.json 预设序列与 config/mxu-MaaFgo.json 实例任务序列；支持 --autostart 自动运行并在结束后退出。"
        )

        zzz_tool = ToolConfig(
            id="tool_zzzauto",
            name="ZZZAuto (绝区零一条龙)",
            game_name="绝区零 (Zenless Zone Zero)",
            tool_type=ToolType.ZZZAUTO,
            root_dir=zzz_dir,
            cli_exec_path=zzz_exe,
            cli_args="-o -c",
            gui_exec_path=zzz_exe,
            gui_args="",
            web_ui_url="",
            external_log_path=".log/app.log",
            require_admin=True,
            watchdog=WatchdogConfig(
                enabled=True,
                max_duration_minutes=40,
                log_idle_minutes=10,
                min_runtime_seconds=5,
                on_stuck_policy=OnStuckPolicy.TERMINATE_AND_NEXT,
                max_retries=1,
                kill_game_on_stuck=True,
                game_process_names=["ZenlessZoneZero.exe"]
            ),
            update=UpdateConfig(
                auto_check=True,
                auto_apply=False,
                method=UpdateMethod.GITHUB_RELEASE,
                github_repo="OneDragon-Anything/ZenlessZoneZero-OneDragon",
                current_version="v2.6.1" if zzz_dir else "待导入目录检测"
            ),
            notes="直接对接 config/01/one_dragon_app.yml 一条龙任务序列与 OneDragon-Launcher.exe (-o 自动一条龙, -c 完成后关闭游戏)。"
        )

        default_queue = TaskQueueConfig(
            id="queue_daily_main",
            name="日常集中执行序列 (Pipeline)",
            steps=[
                SequenceStep(
                    step_id="step_1_fgo",
                    tool_id="tool_maafgo",
                    enabled=True,
                    override_args='--autostart -i "默认设置" --quit-after-run',
                    use_gui_mode=False,
                    wait_after_seconds=10
                ),
                SequenceStep(
                    step_id="step_2_zzz",
                    tool_id="tool_zzzauto",
                    enabled=True,
                    override_args="-o -c",
                    use_gui_mode=False,
                    wait_after_seconds=5
                ),
            ],
            post_action="none"
        )

        default_schedule = ScheduleItem(
            id="sched_daily_morning",
            name="每日定时自动清体力 (序列执行)",
            enabled=False,
            target_type="queue",
            target_id="queue_daily_main",
            schedule_mode="daily",
            daily_time="04:30",
            interval_minutes=240,
            weekdays=[0, 1, 2, 3, 4, 5, 6]
        )

        default_fgo_game = GameEntry(
            id="game_fgo",
            name="命运-冠位指定 (FGO)",
            platform="emulator",
            icon_key="fgo",
            emulator_dir=ldplayer_dir,
            emulator_index=0,
            game_process_names=["Ld9BoxHeadless.exe", "LdVBoxHeadless.exe", "dnplayer.exe"],
            process_policy=ProcessControlPolicy.STANDARD,
            sort_order=1
        )

        default_zzz_game = GameEntry(
            id="game_zzz",
            name="绝区零 (Zenless Zone Zero)",
            platform="pc",
            icon_key="zzz",
            emulator_dir="",
            emulator_index=0,
            game_process_names=["ZenlessZoneZero.exe"],
            process_policy=ProcessControlPolicy.STANDARD,
            sort_order=2
        )

        maafgo_tool.game_id = default_fgo_game.id
        zzz_tool.game_id = default_zzz_game.id

        return GABSystemConfig(
            host="127.0.0.1",
            port=8765,
            open_app_window=True,
            check_updates_on_startup=False,
            games=[default_fgo_game, default_zzz_game],
            tools=[maafgo_tool, zzz_tool],
            queues=[default_queue],
            schedules=[default_schedule]
        )

    def _ensure_games_migration(self, cfg: GABSystemConfig) -> bool:
        """若尚未创建游戏条目，根据现有 tools 智能构建游戏一级条目"""
        dirty = False
        if not cfg.games:
            games_map = {}
            for t in cfg.tools:
                gname = (t.game_name or "").strip()
                if not gname:
                    gname = "其他二游"
                if gname not in games_map:
                    is_fgo = "fgo" in gname.lower() or "冠位" in gname
                    is_zzz = "绝区零" in gname or "zzz" in gname.lower()
                    gid = "game_fgo" if is_fgo else ("game_zzz" if is_zzz else f"game_{abs(hash(gname)) % 100000}")
                    icon_k = "fgo" if is_fgo else ("zzz" if is_zzz else "generic")
                    plat = "emulator" if (is_fgo or t.emulator_dir) else "pc"
                    pnames = ["dnplayer.exe", "LdVBoxHeadless.exe"] if is_fgo else (["ZenlessZoneZero.exe"] if is_zzz else [])
                    game_entry = GameEntry(
                        id=gid,
                        name=gname,
                        platform=plat,
                        icon_key=icon_k,
                        emulator_dir=t.emulator_dir or (r"J:\leidian\LDPlayer14" if is_fgo else ""),
                        emulator_index=t.emulator_index,
                        game_process_names=pnames,
                        process_policy=ProcessControlPolicy.STANDARD,
                        sort_order=len(games_map) + 1
                    )
                    games_map[gname] = game_entry
                t.game_id = games_map[gname].id
            cfg.games = list(games_map.values())
            dirty = True
        else:
            # 确保每个 tool 的 game_id 有效
            valid_gids = {g.id: g for g in cfg.games}
            for t in cfg.tools:
                if not t.game_id or t.game_id not in valid_gids:
                    # 尝试按名称匹配已有游戏
                    matched = next((g for g in cfg.games if g.name == t.game_name), None)
                    if matched:
                        t.game_id = matched.id
                        dirty = True
                    elif cfg.games:
                        t.game_id = cfg.games[0].id
                        t.game_name = cfg.games[0].name
                        dirty = True
        return dirty

    def _load_or_create_default(self) -> GABSystemConfig:
        with self._lock:
            if CONFIG_FILE.exists():
                try:
                    raw = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
                    cfg = GABSystemConfig(**raw)
                    dirty = self._ensure_games_migration(cfg)
                    for t in cfg.tools:
                        if t.id == "tool_maafgo" and not t.root_dir and os.path.exists(r"J:\leidian\MaaFgo"):
                            t.root_dir = r"J:\leidian\MaaFgo"
                            t.cli_exec_path = r"J:\leidian\MaaFgo\MaaFgo.exe"
                            t.gui_exec_path = r"J:\leidian\MaaFgo\MaaFgo.exe"
                            t.cli_args = '--autostart -i "默认设置" --quit-after-run'
                            t.web_ui_url = "http://127.0.0.1:18765"
                            t.web_ui_start_cmd = r"J:\leidian\MaaFgo\打开编队编辑器.cmd"
                            t.update.current_version = "v2.0.22"
                            dirty = True
                        elif t.id == "tool_zzzauto" and not t.root_dir and os.path.exists(r"Z:\zzzauto"):
                            t.root_dir = r"Z:\zzzauto"
                            t.cli_exec_path = r"Z:\zzzauto\OneDragon-Launcher.exe"
                            t.gui_exec_path = r"Z:\zzzauto\OneDragon-Launcher.exe"
                            t.cli_args = "-o -c"
                            dirty = True
                    if dirty:
                        self.save(cfg)
                    return cfg
                except Exception as e:
                    print(f"[GAB] 配置文件读取异常，将使用默认配置: {e}")
            cfg = self._create_default_config()
            self.save(cfg)
            return cfg

    def save(self, cfg: Optional[GABSystemConfig] = None):
        with self._lock:
            if cfg is not None:
                self.config = cfg
            CONFIG_FILE.write_text(
                json.dumps(self.config.model_dump(), ensure_ascii=False, indent=2),
                encoding="utf-8"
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
            HISTORY_FILE.write_text(
                json.dumps(items[:200], ensure_ascii=False, indent=2),
                encoding="utf-8"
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
            ANOMALIES_FILE.write_text(
                json.dumps(items[:200], ensure_ascii=False, indent=2),
                encoding="utf-8"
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
            ANOMALIES_FILE.write_text("[]", encoding="utf-8")


config_manager = ConfigManager()
