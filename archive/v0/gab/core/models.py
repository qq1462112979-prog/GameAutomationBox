# -*- coding: utf-8 -*-
"""
核心数据模型定义 (Pydantic Models)
涵盖：第三方脚本工具配置、任务序列、定时调度、卡死检测策略、运行日志与异常报告
"""

from enum import Enum
from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field
import time
import uuid


class ToolType(str, Enum):
    MAAFGO = "maafgo"               # MaaFgo (FGO 自动化助手: MXU / MaaPiCli + 编队编辑器)
    ZZZAUTO = "zzzauto"             # 绝区零自动化 (ZenlessZoneZero-OneDragon 一条龙 / zzzAuto)
    MAA_GENERIC = "maa_generic"     # 通用 MaaFramework 二游项目 (M9A, MAA, MaaGf2, MaaStarRail 等)
    CUSTOM = "custom"               # 其他自定义脚本 (.py / .exe / .bat / .ahk)


class OnStuckPolicy(str, Enum):
    TERMINATE_AND_NEXT = "terminate_and_next"   # 终止当前卡死任务，清理残留进程并继续序列中的下一个任务
    RETRY_TASK = "retry_task"                   # 终止并重试当前任务（达到最大重试次数后跳至下一任务）
    IGNORE = "ignore"                           # 仅生成异常报告，忽略异常不强行终止
    ABORT_QUEUE = "abort_queue"                 # 终止当前任务并中止整个任务队列


class UpdateMethod(str, Enum):
    BUILTIN = "builtin"             # 调用第三方工具自带的更新程序或命令参数
    GIT_PULL = "git_pull"           # 通过 Git 仓库拉取更新 (适合 OneDragon / 源码版脚本)
    GITHUB_RELEASE = "github_release"  # 检测 GitHub Releases 最新版本


class ProcessControlPolicy(str, Enum):
    """游戏与模拟器进程管控策略预设"""
    STANDARD = "standard"         # 标准日常: 启动拉起模拟器/游戏 -> 自动化执行 -> 完成后关闭模拟器与游戏释放内存
    PIPELINE = "pipeline"         # 流水线串联: 启动拉起模拟器/游戏 -> 自动化执行 -> 仅关游戏/保持模拟器待命
    KEEP_ALIVE = "keep_alive"     # 前台常驻保活: 不自动开关模拟器与游戏，保持前台运行调试
    NIGHT_IDLE = "night_idle"     # 夜间无人值守: 自动化执行 -> 完成后全关进程 -> 系统关机/休眠
    CUSTOM = "custom"             # 自定义管控细节


class GameEntry(BaseModel):
    """游戏一级条目 (支持脚本分级归集与游戏进程管控)"""
    id: str = Field(default_factory=lambda: "game_" + str(uuid.uuid4())[:8])
    name: str = Field(..., description="游戏显示名称，如 命运-冠位指定 (FGO)")
    platform: str = Field(default="emulator", description="运行平台: emulator(安卓模拟器) / pc(PC桌面客户端)")
    icon_key: str = Field(default="fgo", description="游戏图标键值: fgo | zzz | generic")
    emulator_dir: str = Field(default=r"J:\leidian\LDPlayer14", description="关联模拟器路径 (若使用模拟器)")
    emulator_index: int = Field(default=0, description="模拟器多开索引")
    game_process_names: List[str] = Field(default_factory=list, description="游戏进程名列表，如 ['ZenlessZoneZero.exe']")
    process_policy: ProcessControlPolicy = ProcessControlPolicy.STANDARD
    policy_custom_config: Dict[str, Any] = Field(default_factory=dict, description="自定义启动与终止触发条件配置")
    sort_order: int = Field(default=0)
    enabled: bool = True


class WatchdogConfig(BaseModel):
    """卡死与闪退检测配置"""
    enabled: bool = True
    max_duration_minutes: int = Field(default=45, description="单次任务最大允许运行时长(分钟)，超时判定为卡死")
    log_idle_minutes: int = Field(default=10, description="日志/终端输出无更新的最大静默时长(分钟)，超时判定为画面/逻辑卡死")
    min_runtime_seconds: int = Field(default=5, description="最小正常运行时长(秒)，若启动后瞬间退出且无成功标志则怀疑闪退")
    on_stuck_policy: OnStuckPolicy = OnStuckPolicy.TERMINATE_AND_NEXT
    max_retries: int = Field(default=1, description="当策略为重试时的最大重试次数")
    kill_game_on_stuck: bool = Field(default=True, description="卡死/闪退终止时是否一并清理关联的游戏或模拟器残余进程")
    game_process_names: List[str] = Field(default_factory=list, description="关联的游戏进程名列表，如 ['ZenlessZoneZero.exe']")


class UpdateConfig(BaseModel):
    """自动更新配置"""
    auto_check: bool = True
    auto_apply: bool = False
    method: UpdateMethod = UpdateMethod.GITHUB_RELEASE
    github_repo: str = Field(default="", description="GitHub 仓库路径，例如 xlxyvergil/MaaFgo 或 OneDragon-Anything/ZenlessZoneZero-OneDragon")
    builtin_updater_cmd: str = Field(default="", description="第三方工具内置更新器可执行文件或命令")
    branch: str = Field(default="main", description="Git 分支名称")
    current_version: str = Field(default="未知", description="当前本地版本")
    latest_version: str = Field(default="未知", description="远端最新版本")
    last_check_time: Optional[str] = None


class ToolConfig(BaseModel):
    """单个第三方自动化工具配置 (二级条目，挂载于 GameEntry)"""
    id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    game_id: str = Field(default="", description="所属游戏条目 ID")
    name: str = Field(..., description="工具显示名称，如 MaaFgo / 绝区零一条龙")
    game_name: str = Field(default="", description="对应游戏名称")
    tool_type: ToolType = ToolType.CUSTOM
    root_dir: str = Field(default="", description="工具根目录绝对路径")
    
    # 执行命令配置
    cli_exec_path: str = Field(default="", description="自动化无头/任务执行程序路径 (如 MaaPiCli.exe 或 OneDragon-RuntimeLauncher.exe)")
    cli_args: str = Field(default="", description="自动化执行启动参数 (如 -d 或 -o -c)")
    gui_exec_path: str = Field(default="", description="图形界面程序路径 (如 MXU.exe / MFAAvalonia.exe / OneDragon-Launcher.exe)")
    gui_args: str = Field(default="", description="图形界面启动参数")
    
    # Web 界面接入与日志文件路径
    web_ui_url: str = Field(default="", description="若工具带有本地 Web 前端 (如 MaaFgo 编队编辑器)，可配置其 URL 直接内嵌到 GAB")
    web_ui_start_cmd: str = Field(default="", description="启动本地 Web 前端的脚本路径 (如 编队与战斗编辑器.cmd)")
    external_log_path: str = Field(default="", description="第三方工具自身的日志文件路径 (相对于 root_dir 或绝对路径，如 debug/maa.log)")
    
    # 模拟器联动控制与进程管控预设
    emulator_dir: str = Field(default="", description="关联模拟器目录，如 J:\\leidian\\LDPlayer14")
    emulator_index: int = Field(default=0, description="模拟器多开索引号，默认 0")
    auto_start_emulator: bool = Field(default=False, description="任务启动前若模拟器未运行，是否自动启动并等待 ADB 就绪")
    close_emulator_after: bool = Field(default=False, description="任务完成后是否自动关闭模拟器释放内存")
    process_policy: str = Field(default="standard", description="进程管控策略预设 (standard/pipeline/keep_alive/night_idle/custom)")

    # 监控与更新配置
    watchdog: WatchdogConfig = Field(default_factory=WatchdogConfig)
    update: UpdateConfig = Field(default_factory=UpdateConfig)
    
    # 附加元数据
    enabled: bool = True
    require_admin: bool = False
    notes: str = ""
    last_run_time: Optional[str] = None
    last_status: str = "idle"  # idle, running, success, error, stuck


class SequenceStep(BaseModel):
    """序列化执行的单个步骤"""
    step_id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    tool_id: str = Field(..., description="关联的 ToolConfig ID")
    enabled: bool = True
    override_args: str = Field(default="", description="可选：覆盖工具默认的启动参数")
    use_gui_mode: bool = Field(default=False, description="是否使用 GUI 程序配合自启动参数运行")
    wait_after_seconds: int = Field(default=10, description="该任务完成后等待多少秒再启动下一个任务")


class TaskQueueConfig(BaseModel):
    """任务集中执行序列 (如：日常清理一条龙队列)"""
    id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    name: str = Field(default="每日二游日常清理序列")
    steps: List[SequenceStep] = Field(default_factory=list)
    post_action: str = Field(default="none", description="队列全部完成后的操作: none, close_tools, sleep_pc")


class ScheduleItem(BaseModel):
    """定时与周期执行规则"""
    id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    name: str = Field(default="每日定时清理")
    enabled: bool = False
    target_type: str = Field(default="queue", description="执行目标类型: 'queue' (任务序列) 或 'tool' (单个工具)")
    target_id: str = Field(default="", description="队列 ID 或工具 ID")
    schedule_mode: str = Field(default="daily", description="'daily' (每日固定时间) 或 'interval' (每隔 N 分钟循环)")
    daily_time: str = Field(default="04:30", description="HH:MM 格式的每日触发时间")
    interval_minutes: int = Field(default=240, description="循环间隔分钟数")
    weekdays: List[int] = Field(default_factory=lambda: [0, 1, 2, 3, 4, 5, 6], description="0=周一 ... 6=周日")
    last_triggered_date: Optional[str] = None
    last_triggered_ts: float = 0.0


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


class TaskRunRecord(BaseModel):
    """单次任务运行历史记录"""
    run_id: str = Field(default_factory=lambda: str(uuid.uuid4())[:8])
    tool_id: str
    tool_name: str
    start_time: str
    end_time: Optional[str] = None
    duration_seconds: float = 0.0
    status: str = "running"  # running, completed, failed, stuck, terminated
    exit_code: Optional[int] = None
    command_line: str = ""
    log_file: str = ""
    anomaly_id: Optional[str] = None


class GlobalPresetSettings(BaseModel):
    """全局基本预设与界面自定义设置 (效仿 MaaFgo MXU 与 ZZZAuto 设置模块)"""
    # 1. 前端界面自定义
    window_width: int = 1920
    window_height: int = 1080
    ui_density: str = "standard"             # "standard" | "compact"
    terminal_font_size: int = 13             # 12 | 13 | 14
    max_log_lines: int = 1500
    confirm_before_delete: bool = True
    auto_scroll_terminal: bool = True

    # 2. 模拟器与 MaaFgo / ZZZAuto 全局默认预设
    default_emulator_dir: str = r"J:\leidian\LDPlayer14"
    default_emulator_index: int = 0
    default_fgo_server: str = "B服"
    default_maafgo_preset: str = "default"   # default | daily_event | battle_only | story | daily_training | current
    mxu_web_port: int = 12701
    mxu_pre_connect_delay_sec: int = 2
    mxu_disable_update_popup: bool = True
    mxu_enable_global_hotkeys: bool = True

    # 3. 全局自动化开关
    check_updates_on_startup: bool = False
    auto_clear_logs_on_run: bool = False
    queue_default_post_action: str = "none"  # none | close_emulators | sleep_pc


class GABSystemConfig(BaseModel):
    """GAB 全局系统配置"""
    host: str = "127.0.0.1"
    port: int = 8765
    open_app_window: bool = True
    check_updates_on_startup: bool = False
    settings: GlobalPresetSettings = Field(default_factory=GlobalPresetSettings)
    games: List[GameEntry] = Field(default_factory=list)
    tools: List[ToolConfig] = Field(default_factory=list)
    queues: List[TaskQueueConfig] = Field(default_factory=list)
    schedules: List[ScheduleItem] = Field(default_factory=list)

