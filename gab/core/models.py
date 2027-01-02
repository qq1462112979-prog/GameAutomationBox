# -*- coding: utf-8 -*-
"""
核心数据模型定义 (Pydantic Models)
涵盖：第三方脚本工具配置、任务序列、定时调度、卡死检测策略、运行日志与异常报告
"""

from enum import Enum
from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field, field_validator, model_validator
import re
import secrets
import uuid


class OnStuckPolicy(str, Enum):
    TERMINATE_AND_NEXT = "terminate_and_next"   # 终止当前任务，清理后继续序列中的下一个任务
    IGNORE = "ignore"                           # 仅生成异常报告，忽略异常不强行终止
    ABORT_QUEUE = "abort_queue"                 # 终止当前任务并中止整个任务队列


class OnRetryGameAction(str, Enum):
    """重试期间对关联游戏/模拟器的处置方式"""
    KEEP_GAME = "keep_game"         # 维持游戏运行，仅重启脚本
    RESTART_GAME = "restart_game"   # 清理并重启游戏后，再重启脚本


class UpdateMethod(str, Enum):
    BUILTIN = "builtin"             # 调用第三方工具自带的更新程序或命令参数
    GIT_PULL = "git_pull"           # 通过 Git 仓库拉取更新 (适合 Git 源码版脚本)
    GITHUB_RELEASE = "github_release"  # 检测 GitHub Releases 最新版本


class ProcessControlPolicy(str, Enum):
    """游戏与模拟器进程管控策略预设"""
    STANDARD = "standard"         # 标准日常: 启动拉起模拟器/游戏 -> 自动化执行 -> 完成后关闭模拟器与游戏释放内存
    PIPELINE = "pipeline"         # 流水线串联: 启动拉起模拟器/游戏 -> 自动化执行 -> 仅关游戏/保持模拟器待命
    KEEP_ALIVE = "keep_alive"     # 前台常驻保活: 不自动开关模拟器与游戏，保持前台运行调试
    CUSTOM = "custom"             # 自定义管控细节


ProcessPolicyType = ProcessControlPolicy
ProcessPolicyCustomConfig = Dict[str, Any]


_LEGACY_CUSTOM_SUCCESS_MAP = {"close_emulator": "close_all", "close_game": "close_game_only"}
_LEGACY_CUSTOM_FAIL_MAP = {"terminate_all": "kill_all"}
_LEGACY_QUEUE_POST_ACTION_MAP = {"close_tools": "close_games", "sleep_pc": "system_sleep"}


class WindowControlConfig(BaseModel):
    """游戏/模拟器自启动参数与桌面窗口控制预设"""
    apply_scope: str = Field(
        default="automation_only",
        description="窗口控制开关: off(关闭) | automation_only(仅脚本任务自动拉起时生效；手动启动单个游戏永不生效，历史值 always 自动收敛为 automation_only)",
    )
    engine_hint: str = Field(
        default="auto",
        description="PC 游戏引擎指纹: auto(自动识别) | unity | unreal | custom",
    )
    launch_args_mode: str = Field(
        default="preset",
        description="PC 启动参数模式: preset(按预设生成) | custom(仅自定义参数) | none(不注入参数)",
    )
    window_mode: str = Field(
        default="keep",
        description="目标窗口模式: keep(不干预) | borderless(无边框窗口) | windowed(窗口化) | fullscreen(全屏)",
    )
    target_width: int = Field(default=0, ge=0, le=7680, description="目标画面客户区宽度 (0=不限制)")
    target_height: int = Field(default=0, ge=0, le=4320, description="目标画面客户区高度 (0=不限制)")
    target_monitor: int = Field(default=0, ge=0, le=16, description="目标显示器序号 (0=跟随系统默认，1..N=指定显示器)")
    custom_launch_args: str = Field(default="", description="自定义追加或覆写 CLI 启动参数")
    win32_enforce: bool = Field(
        default=False,
        description="启动后是否启用 Win32 句柄强制校准窗口尺寸与无边框样式",
    )
    post_launch_state: str = Field(
        default="normal",
        description="游戏启动后窗口状态: normal(保持正常) | focus(保持焦点) | no_activate(不抢焦点) | minimize(最小化游戏)",
    )
    pos_x: Optional[int] = Field(default=None, description="可选：Win32 校准目标左上角 X 坐标")
    pos_y: Optional[int] = Field(default=None, description="可选：Win32 校准目标左上角 Y 坐标")
    emu_sync_resolution: bool = Field(
        default=False,
        description="模拟器冷启动前是否通过控制台 CLI 同步安卓内部分辨率与 DPI",
    )
    emu_android_width: int = Field(default=0, ge=0, le=7680, description="模拟器安卓内部分辨率宽度 (0=不修改)")
    emu_android_height: int = Field(default=0, ge=0, le=4320, description="模拟器安卓内部分辨率高度 (0=不修改)")
    emu_android_dpi: int = Field(default=0, ge=0, le=960, description="模拟器安卓 DPI (0=按分辨率自动匹配或保持原值)")
    emu_lock_window: str = Field(
        default="keep",
        description="模拟器锁定窗口大小策略: keep(不干预) | lock(锁定大小) | unlock(允许缩放)",
    )

    @field_validator("apply_scope", mode="before")
    @classmethod
    def _normalize_apply_scope(cls, v: Any) -> str:
        norm = str(v or "automation_only").strip().lower()
        return "off" if norm == "off" else "automation_only"

    @field_validator("engine_hint", mode="before")
    @classmethod
    def _normalize_engine_hint(cls, v: Any) -> str:
        norm = str(v or "auto").strip().lower()
        return norm if norm in ("auto", "unity", "unreal", "custom") else "auto"

    @field_validator("launch_args_mode", mode="before")
    @classmethod
    def _normalize_launch_args_mode(cls, v: Any) -> str:
        norm = str(v or "preset").strip().lower()
        return norm if norm in ("preset", "custom", "none") else "preset"

    @field_validator("window_mode", mode="before")
    @classmethod
    def _normalize_window_mode(cls, v: Any) -> str:
        norm = str(v or "keep").strip().lower()
        return norm if norm in ("keep", "borderless", "windowed", "fullscreen") else "keep"

    @field_validator("post_launch_state", mode="before")
    @classmethod
    def _normalize_post_launch_state(cls, v: Any) -> str:
        norm = str(v or "normal").strip().lower()
        return norm if norm in ("normal", "focus", "no_activate", "minimize") else "normal"

    @field_validator("emu_lock_window", mode="before")
    @classmethod
    def _normalize_emu_lock_window(cls, v: Any) -> str:
        norm = str(v or "keep").strip().lower()
        return norm if norm in ("keep", "lock", "unlock") else "keep"


GameWindowControlConfig = WindowControlConfig


class GameEntry(BaseModel):
    """游戏一级条目 (支持脚本分级归集与游戏进程管控)"""
    id: str = Field(default_factory=lambda: "game_" + str(uuid.uuid4())[:8])
    name: str = Field(..., description="游戏显示名称，如 命运-冠位指定 (FGO)")
    platform: str = Field(default="emulator", description="运行平台: emulator(安卓模拟器) / pc(PC桌面客户端)")
    icon_key: str = Field(default="generic", description="备用预设图标键值: fgo | zzz | generic")
    game_exec_path: str = Field(default="", description="游戏客户端或启动器可执行文件路径 (.exe / .lnk / .ico)，用于直读游戏图标")
    emulator_dir: str = Field(default="", description="关联模拟器路径 (若使用模拟器)")
    emulator_index: int = Field(default=0, description="模拟器多开索引")
    android_package: str = Field(default="", description="模拟器内游戏 Android 包名 (如 com.bilibili.fatego)，用于 ADB 精准监控与单关游戏")
    adb_address: str = Field(default="", description="自定义 ADB 连接地址 (如 127.0.0.1:5555，留空则由模拟器驱动自动推导)")
    game_process_names: List[str] = Field(default_factory=list, description="游戏进程名列表，如 ['ZenlessZoneZero.exe']")
    process_policy: ProcessControlPolicy = ProcessControlPolicy.STANDARD
    policy_custom_config: Dict[str, Any] = Field(default_factory=dict, description="自定义启动与终止触发条件配置")
    window_control: WindowControlConfig = Field(default_factory=WindowControlConfig, description="游戏自启动参数与窗口控制预设")
    enabled: bool = True

    @field_validator("process_policy", mode="before")
    @classmethod
    def _migrate_legacy_process_policy(cls, v: Any) -> str:
        raw = str(v.value if isinstance(v, Enum) else (v or "standard")).strip().lower()
        return raw if raw in ("standard", "pipeline", "keep_alive", "custom") else "standard"

    @field_validator("policy_custom_config", mode="before")
    @classmethod
    def _migrate_legacy_custom_config(cls, v: Any) -> Dict[str, Any]:
        if not isinstance(v, dict):
            return {}
        cleaned = dict(v)
        if "post_action_success" in cleaned and "post_on_success" not in cleaned:
            cleaned["post_on_success"] = cleaned.pop("post_action_success")
        else:
            cleaned.pop("post_action_success", None)
        if "post_action_failure" in cleaned and "post_on_failure" not in cleaned:
            cleaned["post_on_failure"] = cleaned.pop("post_action_failure")
        else:
            cleaned.pop("post_action_failure", None)
        if "post_on_success" in cleaned:
            s_val = str(cleaned["post_on_success"] or "").strip()
            cleaned["post_on_success"] = _LEGACY_CUSTOM_SUCCESS_MAP.get(s_val, s_val)
        if "post_on_failure" in cleaned:
            f_val = str(cleaned["post_on_failure"] or "").strip()
            cleaned["post_on_failure"] = _LEGACY_CUSTOM_FAIL_MAP.get(f_val, f_val)
        return cleaned


class WatchdogConfig(BaseModel):
    """脚本运行看门狗配置 (专精于脚本监控、心跳兜底、游戏存活联锁与自愈重试)"""
    enabled: bool = True
    max_duration_minutes: int = Field(default=45, description="单次任务最大允许运行时长(分钟)，超时判定为卡死")
    log_idle_minutes: int = Field(default=10, description="日志/终端输出无更新的最大静默时长(分钟)，超时判定为画面/逻辑卡死")
    min_runtime_seconds: int = Field(default=5, description="最小正常运行时长(秒，0=关闭)，若启动后瞬间退出且无成功标志则怀疑闪退")
    on_stuck_policy: OnStuckPolicy = OnStuckPolicy.TERMINATE_AND_NEXT
    max_retries: int = Field(default=1, description="异常/卡死后自动重试次数 (0=不重试)")
    on_retry_game_action: OnRetryGameAction = Field(default=OnRetryGameAction.KEEP_GAME, description="重试期间对游戏/模拟器的处置方式")
    monitor_game_process: bool = Field(default=True, description="运行期结合脚本心跳联动探测所属游戏/模拟器进程存活性")
    enable_log_events: bool = Field(default=True, description="启用日志完成信号识别与事后异常自检")
    block_action_mode: str = Field(
        default="soft_alert",
        description="阻塞关键词处置模式: soft_alert(仅事后提示,不抢杀) | idle_confirm(命中且停滞12秒后提前介入)"
    )
    game_restart_grace_seconds: int = Field(default=90, description="脚本仍在输出日志时，允许游戏重启/切换的最大宽限秒数")
    game_crash_confirm_seconds: int = Field(default=15, description="游戏消失且脚本同步停滞时判定崩溃的确认秒数")
    resident_mode: bool = Field(default=False, description="常驻/等待确认型脚本：命中完成后若未自退则主动收尾或解绑")
    treat_game_exit_as_done: bool = Field(default=False, description="黑盒兜底：游戏正常退出且脚本静默即视为完成")
    done_grace_seconds: int = Field(default=12, description="命中完成信号后等待脚本自行退出的宽限秒数")
    success_exit_codes: List[int] = Field(default_factory=lambda: [0], description="视为成功或已妥善收尾的退出码列表")
    log_complete_keywords: List[str] = Field(default_factory=list, description="自定义任务完成日志关键词")
    log_blocked_keywords: List[str] = Field(default_factory=list, description="自定义事后自检/阻塞关键词")
    # 向下兼容历史数据字段 (仅用于单入口加载迁移，业务层严禁读取，持久化时彻底剔除)
    kill_game_on_stuck: bool = Field(default=False, exclude=True, description="[已废弃-仅迁移] 由所属 GameEntry 统一管控")
    game_process_names: List[str] = Field(default_factory=list, exclude=True, description="[已废弃-仅迁移] 由所属 GameEntry 统一管控")

    @model_validator(mode="before")
    @classmethod
    def _migrate_legacy_watchdog_fields(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        cleaned = dict(data)
        raw_policy = str(cleaned.get("on_stuck_policy") or "").strip().lower()
        if raw_policy == "retry_task":
            cleaned["on_stuck_policy"] = OnStuckPolicy.TERMINATE_AND_NEXT.value
            try:
                cur_retries = int(cleaned.get("max_retries", 0) or 0)
            except (TypeError, ValueError):
                cur_retries = 0
            if cur_retries < 1:
                cleaned["max_retries"] = 1
        return cleaned


class UpdateConfig(BaseModel):
    """自动更新配置"""
    method: UpdateMethod = UpdateMethod.GITHUB_RELEASE
    github_repo: str = Field(default="", description="GitHub 仓库路径，格式为 owner/repo")
    builtin_updater_cmd: str = Field(default="", description="第三方工具内置更新器可执行文件或命令")
    branch: str = Field(default="main", description="Git 分支名称")
    current_version: str = Field(default="未知", description="当前本地版本")
    latest_version: str = Field(default="未知", description="远端最新版本")
    last_check_time: Optional[str] = None


class ToolEntry(BaseModel):
    """工具本体 (一级独立实体，不承载具体运行流程预设)"""
    id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    game_id: str = Field(default="", description="所属游戏条目 ID")
    name: str = Field(..., description="工具显示名称")
    adapter_id: str = Field(default="generic", description="绑定的脚本适配器 ID")
    root_dir: str = Field(default="", description="工具根目录绝对路径")
    cli_exec_path: str = Field(default="", description="自动化无头/任务执行程序路径")
    gui_exec_path: str = Field(default="", description="图形界面程序路径")
    web_ui_url: str = Field(default="", description="本地 Web 前端 URL")
    require_admin: bool = False
    update: UpdateConfig = Field(default_factory=UpdateConfig)
    notes: str = ""

    @model_validator(mode="before")
    @classmethod
    def _migrate_legacy_tool_type(cls, data: Any) -> Any:
        if isinstance(data, dict):
            cleaned = dict(data)
            cleaned.pop("tool_type", None)
            if not cleaned.get("adapter_id"):
                cleaned["adapter_id"] = "generic"
            return cleaned
        return data

    # 旧版流程卡字段只读兼容属性（不持久化、不参与模型字段）
    @property
    def emulator_dir(self) -> str:
        return ""

    @property
    def emulator_index(self) -> int:
        return 0

    @property
    def auto_start_emulator(self) -> bool:
        return False

    @property
    def close_emulator_after(self) -> bool:
        return False

    @property
    def process_policy(self) -> str:
        return "standard"


class ProcessConfig(BaseModel):
    """流程预设 (独立一等公民，仅保存运行流程字段，不承载工具本体属性)"""
    id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    tool_id: str = Field(default="", description="所属工具本体 ToolEntry ID")
    name: str = Field(..., description="流程显示名称")
    enabled: bool = True
    execution_mode_override: str = Field(
        default="",
        description="可选：流程执行模式覆盖（为空则跟随适配器契约，支持 cli / config_driven / gui_observe）",
    )
    cli_args: str = ""
    gui_args: str = ""
    external_log_path: str = ""
    emulator_index_override: Optional[int] = None
    process_policy_override: Optional[ProcessPolicyType] = None
    policy_custom_config_override: Optional[ProcessPolicyCustomConfig] = None
    window_control_override: Optional[WindowControlConfig] = None

    # 非破坏性配置沙盒：运行前快照 -> 临时覆写 -> 结束后自动还原
    config_override_enabled: bool = False
    config_override_mode: str = "sequence"
    config_sequence_key: str = ""
    config_instance_id: str = ""
    task_overrides: List[Dict[str, Any]] = Field(default_factory=list)
    blackbox_profile_files: List[Dict[str, Any]] = Field(default_factory=list)

    # 监控与运行态
    watchdog: WatchdogConfig = Field(default_factory=WatchdogConfig)
    notes: str = ""
    last_run_time: Optional[str] = None
    last_status: str = "idle"

    @field_validator("execution_mode_override", mode="before")
    @classmethod
    def _normalize_execution_mode_override(cls, v: Any) -> str:
        norm = str(v or "").strip().lower()
        return norm if norm in ("cli", "config_driven", "gui_observe") else ""

    @field_validator("config_override_mode", mode="before")
    @classmethod
    def _normalize_config_override_mode(cls, v: Any) -> str:
        norm = str(v or "").strip().lower()
        return norm if norm in ("sequence", "blackbox") else "sequence"

    @field_validator("process_policy_override", mode="before")
    @classmethod
    def _normalize_process_policy_override(cls, v: Any) -> Optional[str]:
        if v is None:
            return None
        raw = v.value if isinstance(v, Enum) else v
        norm = str(raw or "").strip().lower()
        if not norm:
            return None
        return norm if norm in ("standard", "pipeline", "keep_alive", "custom") else None


class ResolvedProcess(ProcessConfig):
    """运行时解析视图：流程预设 + 所属工具本体字段（不作为磁盘持久化模型）"""
    tool_id: str = Field(default="", description="所属工具本体 ToolEntry ID")
    tool_name: str = Field(default="", description="所属工具显示名称")
    game_id: str = Field(default="", description="所属游戏条目 ID")
    adapter_id: str = Field(default="generic", description="绑定的脚本适配器 ID")
    root_dir: str = Field(default="", description="工具根目录绝对路径")
    cli_exec_path: str = Field(default="", description="自动化无头/任务执行程序路径")
    gui_exec_path: str = Field(default="", description="图形界面程序路径")
    web_ui_url: str = Field(default="", description="本地 Web 前端 URL")
    require_admin: bool = False
    update: UpdateConfig = Field(default_factory=UpdateConfig)
    game_name: str = Field(default="", description="所属游戏名称 (底层兼容派生字段)")

    @classmethod
    def from_entities(
        cls,
        process: ProcessConfig,
        tool: ToolEntry,
        game: Optional[GameEntry] = None,
    ) -> "ResolvedProcess":
        data = process.model_dump()
        data.update({
            "tool_id": tool.id or process.tool_id,
            "tool_name": tool.name,
            "game_id": tool.game_id,
            "adapter_id": tool.adapter_id or "generic",
            "root_dir": tool.root_dir,
            "cli_exec_path": tool.cli_exec_path,
            "gui_exec_path": tool.gui_exec_path,
            "web_ui_url": tool.web_ui_url,
            "require_admin": tool.require_admin,
            "update": tool.update.model_copy(deep=True),
            "game_name": game.name if game is not None else "",
        })
        return cls(**data)


class ToolConfig(ResolvedProcess, ToolEntry):
    """历史兼容与运行时解析视图（仅用于运行/兼容旧测试；严禁用于磁盘持久化）"""





class SequenceStep(BaseModel):
    """序列化执行的单个步骤 (仅引用流程卡，运行参数完全以 ToolConfig 为唯一事实源)"""
    step_id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    tool_id: str = Field(..., description="关联的 ToolConfig ID")
    wait_after_seconds: int = Field(default=0, ge=0, description="该任务完成后等待多少秒再启动下一个任务")


class TaskQueueConfig(BaseModel):
    """任务集中执行序列 (如：日常清理一条龙队列)"""
    id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    name: str = Field(default="每日二游日常清理序列")
    steps: List[SequenceStep] = Field(default_factory=list)
    post_action: str = Field(default="none", description="队列完成后的终局动作: none | close_games | close_gab_window | exit_gab | system_sleep | system_shutdown")
    action_condition: str = Field(default="on_success", description="队列终局动作触发条件: always | on_success | on_failure")

    @field_validator("post_action", mode="before")
    @classmethod
    def _migrate_legacy_post_action(cls, v: Any) -> str:
        raw = str(v or "none").strip()
        return _LEGACY_QUEUE_POST_ACTION_MAP.get(raw, raw) or "none"


class ScheduleItem(BaseModel):
    """定时与周期执行规则"""
    id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    name: str = Field(default="每日定时清理")
    enabled: bool = False
    target_type: str = Field(default="queue", description="执行目标类型: 'queue' (任务序列) 或 'tool' (单个工具)")
    target_id: str = Field(default="", description="队列 ID 或工具 ID")
    schedule_mode: str = Field(
        default="daily",
        description="循环周期模式: 'daily' (每日) | 'weekly' (每周指定日) | 'interval' (间隔循环) | 'monthly' (每月固定日) | 'once' (仅执行一次)",
    )
    daily_time: str = Field(default="04:30", description="HH:MM 格式的固定触发时间 (daily/weekly/monthly 通用)")
    interval_minutes: int = Field(default=240, description="间隔循环分钟数")
    interval_window_enabled: bool = Field(default=False, description="间隔循环是否限定每日生效时段")
    interval_window_start: str = Field(default="08:00", description="间隔循环每日生效起始时间 (HH:MM)")
    interval_window_end: str = Field(default="23:00", description="间隔循环每日生效结束时间 (HH:MM)")
    weekdays: List[int] = Field(default_factory=lambda: [0, 1, 2, 3, 4, 5, 6], description="0=周一 ... 6=周日")
    month_days: List[int] = Field(default_factory=lambda: [1], description="每月触发日期列表 (1..31)")
    monthly_last_day: bool = Field(default=False, description="每月最后一天是否触发")
    once_datetime: str = Field(default="", description="单次执行目标日期时间 (YYYY-MM-DD HH:MM)")
    last_triggered_date: Optional[str] = None
    last_triggered_ts: float = 0.0

    # 终止行为预设与特定触发条件
    post_action: str = Field(
        default="none",
        description="任务执行结束后的预设终止行为: 'none' (保持运行) | 'close_games' (关闭关联游戏与模拟器) | 'close_gab_window' (关闭GAB桌面窗口) | 'exit_gab' (退出GAB全部服务) | 'system_sleep' (电脑休眠) | 'system_shutdown' (电脑关机)"
    )
    action_condition: str = Field(
        default="always",
        description="终止行为的执行触发条件: 'always' (不论成功失败均执行) | 'on_success' (仅当全部成功完成时) | 'on_failure' (仅当任务异常或失败时)"
    )

    @field_validator("schedule_mode", mode="before")
    @classmethod
    def _normalize_schedule_mode(cls, v: Any) -> str:
        norm = str(v or "daily").strip().lower()
        return norm if norm in ("daily", "weekly", "interval", "monthly", "once") else "daily"

    @field_validator("interval_minutes", mode="before")
    @classmethod
    def _validate_interval_minutes(cls, v: Any) -> int:
        try:
            return max(1, int(v))
        except Exception:
            return 240

    @field_validator("weekdays", mode="before")
    @classmethod
    def _validate_weekdays(cls, v: Any) -> List[int]:
        if not isinstance(v, list):
            return [0, 1, 2, 3, 4, 5, 6]
        cleaned = sorted({int(x) for x in v if isinstance(x, (int, str)) and str(x).lstrip("-").isdigit() and 0 <= int(x) <= 6})
        return cleaned

    @field_validator("month_days", mode="before")
    @classmethod
    def _validate_month_days(cls, v: Any) -> List[int]:
        if not isinstance(v, list):
            return [1]
        cleaned = sorted({int(x) for x in v if isinstance(x, (int, str)) and str(x).lstrip("-").isdigit() and 1 <= int(x) <= 31})
        return cleaned

    @field_validator("post_action", mode="before")
    @classmethod
    def _migrate_legacy_post_action(cls, v: Any) -> str:
        raw = str(v or "none").strip()
        return _LEGACY_QUEUE_POST_ACTION_MAP.get(raw, raw) or "none"

    @field_validator("id", mode="before")
    @classmethod
    def _validate_schedule_id(cls, v: Any) -> str:
        cleaned = str(v or "").strip()
        if not cleaned:
            return str(uuid.uuid4())[:8]
        if not re.match(r"^[A-Za-z0-9_-]{1,64}$", cleaned):
            raise ValueError("定时计划 id 仅允许字母、数字、下划线或连字符")
        return cleaned

    @field_validator("daily_time", mode="before")
    @classmethod
    def _validate_daily_time(cls, v: Any) -> str:
        cleaned = str(v or "04:30").strip()
        if not re.match(r"^(?:[01]\d|2[0-3]):[0-5]\d$", cleaned):
            raise ValueError("daily_time 必须为 HH:MM (00:00~23:59) 格式")
        return cleaned

    @field_validator("interval_window_start", "interval_window_end", mode="before")
    @classmethod
    def _validate_window_hhmm(cls, v: Any) -> str:
        cleaned = str(v or "08:00").strip()
        if not re.match(r"^(?:[01]\d|2[0-3]):[0-5]\d$", cleaned):
            raise ValueError("时间窗口必须为 HH:MM (00:00~23:59) 格式")
        return cleaned

    @field_validator("once_datetime", mode="before")
    @classmethod
    def _validate_once_datetime(cls, v: Any) -> str:
        cleaned = str(v or "").strip()
        if not cleaned:
            return ""
        normalized = cleaned.replace("T", " ")
        m = re.match(r"^(\d{4}-\d{2}-\d{2})\s+((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?$", normalized)
        if not m:
            raise ValueError("once_datetime 必须为 YYYY-MM-DD HH:MM 格式")
        return f"{m.group(1)} {m.group(2)}"

    # Windows 系统底层任务计划程序托管 (支持离线唤醒与电脑免常驻拉起)
    sync_to_windows: bool = Field(
        default=False,
        description="是否注册托管至 Windows 任务计划程序 (即使彻底退出 GAB 进程也能由系统准时唤醒执行)"
    )
    wake_to_run: bool = Field(
        default=True,
        description="是否允许 Windows 在睡眠或休眠状态下自动唤醒计算机以执行计划"
    )


class AnomalyReport(BaseModel):
    """卡死或闪退异常报告"""
    id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    timestamp: str
    tool_id: str
    tool_name: str
    anomaly_type: str = Field(..., description="timeout_stuck | log_idle_stuck | crash_exit | start_failed")
    summary: str
    runtime_seconds: float
    exit_code: Optional[int] = None
    policy_taken: str
    tail_logs: List[str] = Field(default_factory=list)
    resolved: bool = False

    @field_validator("id", "tool_id", mode="before")
    @classmethod
    def _sanitize_filename_component(cls, v: Any) -> str:
        cleaned = re.sub(r"[^A-Za-z0-9_-]", "_", str(v or "").strip())
        return cleaned or "unknown"


class TaskRunRecord(BaseModel):
    """单次任务运行历史记录"""
    run_id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    tool_id: str
    tool_name: str
    game_id: Optional[str] = None
    game_name: Optional[str] = None
    managed_tool_id: Optional[str] = None
    start_time: str
    end_time: Optional[str] = None
    duration_seconds: float = 0.0
    status: str = "running"  # running, completed, failed, stuck, terminated
    exit_code: Optional[int] = None
    command_line: str = ""
    log_file: str = ""
    anomaly_id: Optional[str] = None


class GlobalPresetSettings(BaseModel):
    """全局基本预设与界面自定义设置"""
    # 1. 前端界面自定义
    ui_density: str = "standard"             # "standard" | "compact"
    terminal_font_size: int = 13             # 12 | 13 | 14
    max_log_lines: int = 1500
    confirm_before_delete: bool = True
    auto_scroll_terminal: bool = True

    # 2. 模拟器默认预设
    default_emulator_dir: str = ""

    # 3. 全局自动化开关
    check_updates_on_startup: bool = False
    auto_clear_logs_on_run: bool = False
    auto_minimize_on_run: bool = True

    # 4. 更新与网络代理
    github_proxy_prefix: str = Field(
        default="https://ghfast.top/",
        description="GitHub Release 下载加速镜像前缀，留空则直连，常用如 https://ghfast.top/ 或 https://ghproxy.net/"
    )
    http_proxy: str = Field(
        default="",
        description="自定义 HTTP/SOCKS5 代理地址，例如 http://127.0.0.1:7890，留空则自动跟随系统环境代理"
    )
    adapter_catalog_url: str = Field(
        default="",
        description="自定义适配器在线目录索引 index.json URL，留空则使用官方默认仓库"
    )
    github_token: str = Field(
        default="",
        description="可选只读 GitHub 访问令牌（提升公开 API 限额至 5000 次/小时，接口返回时脱敏）"
    )
    clear_github_token: bool = Field(
        default=False,
        exclude=True,
        description="仅用于显式清空已保存的 github_token，不落盘"
    )

    # 5. 系统托盘与后台保活
    close_to_tray_behavior: str = Field(
        default="minimize_to_tray",
        description="点击窗口关闭按钮时的默认行为: minimize_to_tray | ask | exit",
    )
    start_minimized_to_tray: bool = Field(
        default=False,
        description="手动启动 GAB 时直接静默驻留系统托盘，不自动弹出主窗口",
    )
    silent_schedule_wakeup: bool = Field(
        default=True,
        description="Windows 计划任务定时唤醒时附加 --no-browser，仅在托盘静默执行不弹出主窗口",
    )
    tray_notifications_enabled: bool = Field(
        default=True,
        description="启用系统托盘气泡通知（收起提示、异常拦截、队列完成、关机倒计时）",
    )
    auto_start_on_boot: bool = Field(
        default=False,
        description="登录 Windows 时自动静默启动 GAB 并驻留系统托盘（通过系统计划任务托管）",
    )

    @field_validator("close_to_tray_behavior", mode="before")
    @classmethod
    def _normalize_close_to_tray_behavior(cls, v: Any) -> str:
        norm = str(v or "").strip().lower()
        return norm if norm in ("minimize_to_tray", "ask", "exit") else "minimize_to_tray"


class CustomRemoteEndpoint(BaseModel):
    """用户自定义远程访问端点（支持多条命名地址，如 Tailscale 域名 / FRP / 反代）"""
    id: str = Field(default_factory=lambda: f"custom_{secrets.token_hex(4)}")
    label: str = Field(default="自定义远程地址", description="端点名称/备注")
    url: str = Field(default="", description="完整访问地址 (http:// 或 https://)")


class RemoteAccessConfig(BaseModel):
    """安卓端与远程访问接入配置"""
    enabled: bool = Field(default=False, description="是否开启局域网/远程访问 (开启后监听 0.0.0.0 或指定网卡 IP)")
    listen_host: str = Field(default="", description="指定远程监听网卡 IP（留空表示 0.0.0.0 监听全部网卡）")
    require_pin: bool = Field(default=True, description="非本机回环请求是否要求口令认证")
    pin_code: str = Field(default="", description="远程访问口令 (4~32位，本地管理员可见)")
    auth_secret: str = Field(default_factory=lambda: secrets.token_hex(32), description="会话签名密钥")
    server_id: str = Field(default_factory=lambda: secrets.token_hex(16), description="稳定实例指纹 (供多机远控客户端识别)")
    server_name: str = Field(default="", description="主机别名 (留空时默认使用本机计算机名)")
    custom_remote_url: str = Field(default="", description="主自定义远程访问地址 (兼容字段，与 custom_remote_urls 首项同步)")
    custom_remote_urls: List[CustomRemoteEndpoint] = Field(
        default_factory=list,
        description="命名自定义远程访问地址列表 (如 Tailscale/ZeroTier/FRP/反代)",
    )
    token_ttl_hours: int = Field(default=168, description="移动端登录会话有效期 (小时)")
    allow_mobile_app_cors: bool = Field(
        default=True,
        description="允许 Tauri Mobile / Capacitor 等独立移动端壳 Origin 跨域访问",
    )
    cors_allowed_origins: List[str] = Field(
        default_factory=list,
        description="额外允许跨域访问的 Origin 白名单 (如 https://gab.example.com)",
    )
    daily_report_enabled: bool = Field(
        default=True,
        description="是否启用每日运行日报自动生成与离线通知箱推送",
    )
    daily_report_time: str = Field(
        default="23:30",
        description="每日运行日报自动生成时间 (HH:MM, 00:00~23:59)",
    )

    @field_validator("daily_report_time", mode="before")
    @classmethod
    def _normalize_daily_report_time(cls, v: Any) -> str:
        cleaned = str(v or "").strip()
        if not re.match(r"^(?:[01]\d|2[0-3]):[0-5]\d$", cleaned):
            return "23:30"
        return cleaned

    @model_validator(mode="after")
    def _normalize_remote_fields(self) -> "RemoteAccessConfig":
        self.listen_host = (self.listen_host or "").strip()
        self.server_name = (self.server_name or "").strip()[:64]
        if not (self.server_id or "").strip():
            self.server_id = secrets.token_hex(16)
        if not (self.auth_secret or "").strip():
            self.auth_secret = secrets.token_hex(32)

        # 清洗并兼容迁移单值 custom_remote_url <-> 多值 custom_remote_urls
        cleaned_list: List[CustomRemoteEndpoint] = []
        seen_urls = set()
        for idx, item in enumerate(self.custom_remote_urls or []):
            url = (item.url or "").strip().rstrip("/")
            if not url or url in seen_urls:
                continue
            seen_urls.add(url)
            label = (item.label or "").strip() or f"自定义地址 {idx + 1}"
            ep_id = (item.id or "").strip() or f"custom_{idx + 1}"
            cleaned_list.append(CustomRemoteEndpoint(id=ep_id, label=label, url=url))

        legacy_url = (self.custom_remote_url or "").strip().rstrip("/")
        if legacy_url and not cleaned_list:
            cleaned_list.append(
                CustomRemoteEndpoint(id="custom_primary", label="自定义远程地址", url=legacy_url)
            )
        self.custom_remote_urls = cleaned_list
        self.custom_remote_url = cleaned_list[0].url if cleaned_list else legacy_url

        cleaned_origins: List[str] = []
        for raw_origin in self.cors_allowed_origins or []:
            val = (raw_origin or "").strip().rstrip("/")
            if val and val not in cleaned_origins:
                cleaned_origins.append(val)
        self.cors_allowed_origins = cleaned_origins
        return self


class GABSystemConfig(BaseModel):
    """GAB 全局系统配置 (v2: 游戏 / 工具本体 / 流程预设 三层解耦)"""
    schema_version: int = 2
    host: str = "127.0.0.1"
    port: int = 8765
    remote: RemoteAccessConfig = Field(default_factory=RemoteAccessConfig)
    settings: GlobalPresetSettings = Field(default_factory=GlobalPresetSettings)
    games: List[GameEntry] = Field(default_factory=list)
    tools: List[ToolEntry] = Field(default_factory=list)
    processes: List[ProcessConfig] = Field(default_factory=list)
    queues: List[TaskQueueConfig] = Field(default_factory=list)
    schedules: List[ScheduleItem] = Field(default_factory=list)

    @field_validator("port", mode="before")
    @classmethod
    def _normalize_port(cls, v: Any) -> int:
        try:
            p = int(v)
            if 1024 <= p <= 65535:
                return p
        except (TypeError, ValueError):
            pass
        return 8765

