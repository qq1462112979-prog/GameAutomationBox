# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 脚本适配器数据契约模型 (Adapter Specification Schema)
Single Source of Truth: 定义适配器 YAML 规范的 7 大核心契约维度。
"""

import re
from typing import Any, Dict, List

from pydantic import BaseModel, Field, field_validator


class AdapterDetectionSpec(BaseModel):
    """目标[1] 识别与绑定规则"""
    signature_files: List[str] = Field(default_factory=list, description="目录特征文件或子目录相对路径")
    cli_candidates: List[str] = Field(default_factory=list, description="CLI 可执行入口候选列表")
    gui_candidates: List[str] = Field(default_factory=list, description="GUI 可执行入口候选列表")
    script_extensions: List[str] = Field(
        default_factory=lambda: [".exe", ".py", ".bat", ".cmd", ".ahk"],
        description="允许通用发现的可执行脚本后缀",
    )
    require_admin_hint: bool = Field(default=False, description="建议是否以管理员权限运行")


class AdapterCliFlagSpec(BaseModel):
    """单个白盒命令行参数声明"""
    flag: str
    alias: str = ""
    takes_value: bool = False
    value_hint: str = ""
    label: str = ""
    description: str = ""
    recommended: bool = False
    default: Any = False


class AdapterCliPresetSpec(BaseModel):
    """常用启动参数预设组"""
    name: str
    args: str
    desc: str = ""


class AdapterCliSpec(BaseModel):
    """目标[2] 启动契约与参数白盒化规则"""
    default_args: str = ""
    gui_default_args: str = ""
    supports_help_probe: bool = True
    help_flags: List[str] = Field(default_factory=lambda: ["--help", "-h"])
    presets: List[AdapterCliPresetSpec] = Field(default_factory=list)
    flags: List[AdapterCliFlagSpec] = Field(default_factory=list)


class AdapterWatchdogDefaults(BaseModel):
    """适配器建议的看门狗默认参数"""
    max_duration_minutes: int = 45
    log_idle_minutes: int = 10
    min_runtime_seconds: int = 5
    on_stuck_policy: str = "terminate_and_next"
    max_retries: int = 1


class AdapterObservationSpec(BaseModel):
    """目标[3] 状态感知、日志观测与看门狗语义规则"""
    default_external_log_path: str = Field(default="", description="默认外部日志路径 (选填，留空则完全走标准控制台管道)")
    candidate_log_paths: List[str] = Field(default_factory=list, description="备选日志路径或通配符")
    log_encoding: str = Field(default="auto", description="日志读取编码: auto / utf-8 / gbk")
    complete_keywords: List[str] = Field(default_factory=list, description="标识任务正常完成的高亮日志关键词")
    blocked_keywords: List[str] = Field(default_factory=list, description="标识阻塞或致命错误需提示的关键词")
    noise_keywords: List[str] = Field(default_factory=list, description="外部日志降噪过滤关键词")
    success_exit_codes: List[int] = Field(default_factory=lambda: [0], description="适配器声明视为正常的退出码列表")
    default_watchdog: AdapterWatchdogDefaults = Field(default_factory=AdapterWatchdogDefaults)


class AdapterConfigFileSpec(BaseModel):
    """目标[4] 通用配置文件槽位定义 (供后续针对特定脚本扩展)"""
    key: str
    label: str = ""
    path: str
    format: str = "json"  # json / yaml / ini / text


class AdapterTaskSequenceSpec(BaseModel):
    """目标[4] 声明式任务序列与多实例映射契约（支持 ZZZAuto / MaaFgo 等异构配置）"""
    key: str = "default"
    label: str = "任务序列"
    instance_mode: str = "single"        # single | index_file | embedded_list
    format: str = "yaml"                 # yaml | json | ini
    index_path: str = ""                 # index_file 模式的索引文件路径
    instances_path: str = ""             # 实例数组字段路径 (点分)
    instance_id_field: str = "id"
    instance_label_field: str = "name"
    instance_active_field: str = ""
    active_instance_id_path: str = ""
    fallback_active_id_path: str = ""
    instance_dir_format: str = "{id}"
    cli_instance_flag: str = ""
    path_template: str = ""              # 目标配置文件路径模板 (支持 {instance_id}/{instance_dir}/{instance_label})
    storage_mode: str = "object_list"    # object_list | split_order_and_enabled
    items_path: str = "tasks"
    id_field: str = "id"
    name_field: str = ""
    label_field: str = ""
    enabled_field: str = "enabled"
    extra_enabled_map_field: str = ""
    controller_field: str = ""
    meta_field: str = ""
    meta_format: str = "auto"            # auto | flat_kv | mxu_options
    order_path: str = ""
    enabled_list_path: str = ""
    label_map: Dict[str, str] = Field(default_factory=dict)
    label_sources: List[Dict[str, str]] = Field(default_factory=list)


class AdapterConfigSchemaSpec(BaseModel):
    """目标[4] 通用配置映射契约"""
    supports_schema_edit: bool = False
    config_files: List[AdapterConfigFileSpec] = Field(default_factory=list)
    task_sequences: List[AdapterTaskSequenceSpec] = Field(default_factory=list)


class AdapterVersionSpec(BaseModel):
    """目标[5] 版本与更新探测契约"""
    probe_order: List[str] = Field(default_factory=lambda: ["git_tag", "file_field", "cli_version", "git_head"])
    version_files: List[str] = Field(default_factory=lambda: ["version.txt", "package.json"])
    version_field: str = "version"
    cli_version_flag: str = "--version"
    update_method: str = "github_release"  # github_release / git_pull / builtin
    github_repo: str = ""
    branch: str = "main"
    # 上游 Release 资产筛选与首次安装契约（同时服务首次安装与日常更新，仅支持 .zip）
    installable: bool = Field(default=False, description="是否允许在 GAB 内从上游 Release 直接拉取 .zip 安装")
    default_install_folder: str = Field(default="", description="默认在 tools/ 下创建的便携安装目录名")
    asset_include_patterns: List[str] = Field(
        default_factory=list,
        description="按优先级匹配的 .zip 资产 glob 白名单（如 ['*win*x86_64*.zip']）",
    )
    asset_exclude_patterns: List[str] = Field(
        default_factory=list,
        description="需要排除的资产 glob 规则（如 ['*arm64*', '*debug*']）",
    )
    strip_top_dir: str = Field(
        default="auto",
        description="解压时顶层单一目录剥离策略: auto | always | never",
    )
    install_notes: str = Field(default="", description="安装前/安装后向用户展示的引导说明")

    @field_validator("strip_top_dir", mode="before")
    @classmethod
    def _normalize_strip_top_dir(cls, v: Any) -> str:
        norm = str(v or "auto").strip().lower()
        return norm if norm in ("auto", "always", "never") else "auto"


class AdapterRuntimeSpec(BaseModel):
    """关联进程与运行环境提示"""
    execution_mode: str = Field(
        default="cli",
        description="任务执行模式: auto (自动判定) | cli (命令行参数驱动) | config_driven (配置文件驱动) | gui_observe (纯 GUI 启动与进程/日志观测)",
    )
    associated_processes: List[str] = Field(default_factory=list, description="该工具运行期间关联的所有进程可执行文件名列表 (如 tool_launcher.exe, game.exe)")
    process_hints: List[str] = Field(default_factory=list, description="当该工具以通用解释器 (python/pythonw) 运行时，cmdline 中出现的特征模块或关键字")
    env: Dict[str, str] = Field(default_factory=dict, description="启动时附加的环境变量（支持 {root_dir} 占位符）")
    requires_game_env: bool = Field(default=True, description="运行该工具时是否联动所属游戏/模拟器的前置启动、存活监控与后置关闭策略")
    takeover_mode: str = Field(default="auto", description="前端接管模式: auto | webui | native_window | none")
    window_title_hints: List[str] = Field(default_factory=list, description="原生 GUI 窗口接管时的窗口标题关键词候选（辅助多窗口匹配）")


class AdapterWebServiceSpec(BaseModel):
    """目标[6] Web 服务与网络端口守护契约 (防重复启动与端口递增漂移)"""
    enabled: bool = False
    default_port: int = 0
    launch_mode: str = Field(default="gui", description="Web 服务拉起模式: gui (无参/gui_args 拉起宿主 GUI) | cli (使用 cli_exec_path + cli_args 拉起独立服务)")
    single_instance: bool = Field(default=True, description="是否启用单实例防冲突策略：True=启动前回收 reclaim_ports 防止端口漂移；False=允许同工具多开并按进程树 PID 绑定端口")
    port_config_path: str = Field(default="", description="可选：从工具配置文件读取实际 Web 端口的相对路径")
    port_config_field: str = Field(default="", description="可选：配置文件中端口字段的点分路径，如 settings.webServerPort")
    enabled_config_field: str = Field(default="", description="可选：配置文件中 Web 服务开关字段的点分路径，如 settings.webServerEnabled")
    reclaim_ports: List[int] = Field(default_factory=list, description="启动前强制排他性检查并释放的端口列表 (防止多开冲突与端口递增漂移)")
    detect_ports: List[int] = Field(default_factory=list, description="启动后探测其实际监听端口的候选范围")
    auto_sync_url: bool = True
    default_web_url_template: str = Field(default="", description="默认 WebUI 地址模板，如 http://127.0.0.1:{port}")


SAFE_ADAPTER_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")


def is_valid_adapter_id(adapter_id: str) -> bool:
    """校验 adapter_id 是否符合安全命名契约"""
    return bool(SAFE_ADAPTER_ID_RE.match((adapter_id or "").strip()))


class AdapterSpec(BaseModel):
    """统一脚本适配器规格模型 (Single Source of Truth)"""
    adapter_id: str
    name: str
    version: str = "1.0.0"

    @field_validator("adapter_id", mode="before")
    @classmethod
    def _validate_adapter_id(cls, v: Any) -> str:
        cleaned = str(v or "").strip()
        if not is_valid_adapter_id(cleaned):
            raise ValueError("adapter_id 仅允许字母、数字、下划线或连字符，且必须以字母或数字开头")
        return cleaned
    author: str = "GAB"
    description: str = ""
    min_gab_version: str = Field(default="", description="该适配器要求 GAB 主程序的最低版本号（留空表示不限制）")
    tags: List[str] = Field(default_factory=list, description="游戏或工具分类标签，用于在线目录筛选")
    detection: AdapterDetectionSpec = Field(default_factory=AdapterDetectionSpec)
    cli_parameters: AdapterCliSpec = Field(default_factory=AdapterCliSpec)
    observation: AdapterObservationSpec = Field(default_factory=AdapterObservationSpec)
    config_schema: AdapterConfigSchemaSpec = Field(default_factory=AdapterConfigSchemaSpec)
    versioning: AdapterVersionSpec = Field(default_factory=AdapterVersionSpec)
    runtime: AdapterRuntimeSpec = Field(default_factory=AdapterRuntimeSpec)
    web_service: AdapterWebServiceSpec = Field(default_factory=AdapterWebServiceSpec)

