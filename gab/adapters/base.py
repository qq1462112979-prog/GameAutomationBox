# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 统一脚本适配器核心契约与基类 (Adapter Base & Contract)

设计三层架构：
1. 适配目标 (Goals): 识别与绑定、启动契约与参数白盒化、状态感知与日志规范化、配置映射、版本探测
2. 适配框架 (Framework): 基于单一事实源 AdapterSpec 声明 + BaseAdapter 标准运行时接口
3. 基础实现 (Implementation): GenericScriptAdapter (零黑箱通用基准适配器) 与 YamlDeclarativeAdapter (YAML 声明式扩展适配器)
"""

import glob
import json
import os
import re
import subprocess
from abc import ABC
from typing import Any, Dict, List, Optional, Tuple

import yaml
from pydantic import BaseModel, Field

from gab.core.win_utils import (
    GENERIC_SHELL_EXES,
    NO_WINDOW_FLAGS,
    decode_console_bytes,
    is_gui_executable,
    resolve_tool_executable_path,
    resolve_tool_python,
)


# -------------------------------------------------------------------------
# 1. 标准适配器数据契约 (Adapter Specification Schema)
# -------------------------------------------------------------------------
class AdapterDetectionSpec(BaseModel):
    """目标[1] 识别与绑定规则"""
    signature_files: List[str] = Field(default_factory=list, description="目录特征文件或子目录相对路径")
    cli_candidates: List[str] = Field(default_factory=list, description="CLI 可执行入口候选列表")
    gui_candidates: List[str] = Field(default_factory=list, description="GUI 可执行入口候选列表")
    script_extensions: List[str] = Field(
        default_factory=lambda: [".exe", ".py", ".bat", ".cmd", ".ahk"],
        description="允许通用发现的可执行脚本后缀"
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


class AdapterSpec(BaseModel):
    """统一脚本适配器规格模型 (Single Source of Truth)"""
    adapter_id: str
    name: str
    version: str = "1.0.0"
    author: str = "GAB"
    description: str = ""
    detection: AdapterDetectionSpec = Field(default_factory=AdapterDetectionSpec)
    cli_parameters: AdapterCliSpec = Field(default_factory=AdapterCliSpec)
    observation: AdapterObservationSpec = Field(default_factory=AdapterObservationSpec)
    config_schema: AdapterConfigSchemaSpec = Field(default_factory=AdapterConfigSchemaSpec)
    versioning: AdapterVersionSpec = Field(default_factory=AdapterVersionSpec)
    runtime: AdapterRuntimeSpec = Field(default_factory=AdapterRuntimeSpec)
    web_service: AdapterWebServiceSpec = Field(default_factory=AdapterWebServiceSpec)


# -------------------------------------------------------------------------
# 2. 通用 CLI --help 解析器与版本/日志辅助工具
# -------------------------------------------------------------------------
_ANSI_ESCAPE_RE = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]")
_RICH_BOX_HEADER_RE = re.compile(r"^\s*[╭┌][─━\-]+\s*([^─━│╮┐]+?)\s*[─━\-]+[╮┐]\s*$")
_BOX_BORDER_LINE_RE = re.compile(r"^\s*[╭╰├└┌┐┘┤─━|+\\-]{3,}\s*$")
_PLAIN_SECTION_HEADER_RE = re.compile(
    r"^\s*([A-Za-z][A-Za-z0-9 _/\-]{1,40}|[\u4e00-\u9fff]{2,12})\s*:\s*$"
)
_UPPER_SECTION_HEADER_RE = re.compile(r"^\s*([A-Z][A-Z0-9 _/\-]{2,32})\s*$")
_FLAG_TOKEN_RE = re.compile(
    r"^(--(?:\[no-\])?[a-zA-Z0-9][a-zA-Z0-9_.\-]*|-[a-zA-Z][a-zA-Z0-9_.\-]+|-[a-zA-Z0-9?])"
)
_GO_TYPE_WORDS = frozenset({"int", "int64", "int32", "uint", "uint64", "uint32", "string", "bool", "float64", "float32", "duration"})
_NON_COMMAND_TOKENS = frozenset({"usage", "options", "flags", "arguments", "commands", "subcommands", "note", "notes", "example", "examples"})


def _clean_help_line(raw_line: str) -> Tuple[str, Optional[str]]:
    """剥离 ANSI 控制符与 Rich/ASCII 边框，同时识别框线标题"""
    line = _ANSI_ESCAPE_RE.sub("", raw_line or "").rstrip()
    m_box_hdr = _RICH_BOX_HEADER_RE.match(line)
    if m_box_hdr:
        return "", m_box_hdr.group(1).strip()
    if _BOX_BORDER_LINE_RE.match(line):
        return "", None
    if line.lstrip().startswith("│") and line.rstrip().endswith("│"):
        inner = line.strip()[1:-1]
        return inner.rstrip(), None
    return line, None


def _detect_help_section(line: str, box_title: Optional[str] = None) -> Optional[str]:
    """识别 --help 输出中的分区类型: commands | positional | options | ignore"""
    title = box_title or ""
    if not title:
        m_plain = _PLAIN_SECTION_HEADER_RE.match(line)
        if m_plain:
            title = m_plain.group(1).strip()
        else:
            m_upper = _UPPER_SECTION_HEADER_RE.match(line)
            if m_upper:
                title = m_upper.group(1).strip()
    if not title:
        return None

    low = re.sub(r"\s+", " ", title.strip().lower())
    if re.match(r"^(?:(?:available|sub)\s*)?(?:commands?|subcommands?)$|^子命令$|^可用命令$", low):
        return "commands"
    if re.match(r"^positional\s+arguments?$", low):
        return "positional"
    if re.match(r"^(?:optional\s+)?(?:options?|flags?|arguments?)$|^(?:可选|命令行)?(?:选项|参数)$", low):
        return "options"
    if re.match(r"^(?:usage|examples?|environment(?:\s+variables?)?|notes?)$|^用法$|^示例$", low):
        return "ignore"
    return None


def _consume_cli_value_hint(rest: str) -> Tuple[str, str]:
    """从参数后剩余文本中提取值占位符 (如 =PORT / <FILE> / [N] / {a,b} / INTEGER)"""
    if not rest:
        return "", ""
    m_eq = re.match(r"^=(<[^>]+>|\[[^\]]+\]|\{[^}]+\}|[^\s,|/]+)(.*)$", rest)
    if m_eq:
        return m_eq.group(1).strip(), m_eq.group(2)

    m_opt_eq = re.match(r"^(\[=[^\]]+\])(.*)$", rest)
    if m_opt_eq:
        return m_opt_eq.group(1).strip(), m_opt_eq.group(2)

    ws_m = re.match(r"^(\s+)(.*)$", rest)
    if not ws_m:
        return "", rest
    ws, tail = ws_m.group(1), ws_m.group(2)

    m_br = re.match(r"^(<[^>]+>|\{[^}]+\})(.*)$", tail)
    if m_br and (len(ws) == 1 or re.match(r"^(?:\s*$|[,|/]\s*-|\s{2,})", m_br.group(2))):
        return m_br.group(1).strip(), m_br.group(2)

    m_sq = re.match(r"^(\[[^\]]+\])(.*)$", tail)
    if m_sq:
        bracket_val = m_sq.group(1)
        if ":" not in bracket_val and bracket_val.lower() not in ("[required]", "[optional]"):
            if len(ws) == 1 or re.match(r"^(?:\s*$|[,|/]\s*-|\s{2,})", m_sq.group(2)):
                return bracket_val.strip(), m_sq.group(2)

    m_word = re.match(r"^([A-Za-z][A-Za-z0-9_.\-]{0,30})(?=$|[\s,|/])(.*)$", tail)
    if m_word:
        cand, after = m_word.group(1), m_word.group(2)
        is_all_caps = cand.isupper() and any(ch.isalpha() for ch in cand)
        is_go_type = cand.lower() in _GO_TYPE_WORDS
        if len(ws) == 1 and (is_all_caps or is_go_type):
            if not after.strip() or re.match(r"^(?:\s*[,|/]\s*-|\s{2,})", after):
                return cand, after
        elif len(ws) >= 2 and is_all_caps and len(cand) >= 2:
            if not after.strip() or re.match(r"^\s{2,}", after):
                return cand, after

    return "", rest


def _parse_option_line(line: str) -> Optional[Dict[str, Any]]:
    """解析单行 CLI Flag 定义，兼容短参/长参互换、=赋值、枚举、Click/Typer/Clap/Go 风格"""
    stripped = line.lstrip()
    if not stripped or not stripped.startswith("-"):
        return None
    if stripped.startswith("-- ") or stripped == "--" or stripped.startswith("- "):
        return None

    m_first = _FLAG_TOKEN_RE.match(stripped)
    if not m_first:
        return None

    tokens: List[Tuple[str, str]] = []
    rest = stripped
    while True:
        m_tok = _FLAG_TOKEN_RE.match(rest)
        if not m_tok:
            break
        raw_flag = m_tok.group(1)
        rest = rest[m_tok.end():]
        hint, rest = _consume_cli_value_hint(rest)
        tokens.append((raw_flag, hint))

        # 判断紧随其后是否为别名分隔符 (, / | 或双空格接另一短/长参数)
        m_sep = re.match(r"^(\s*(?:,|/|\|)\s*)(?=-)", rest)
        if m_sep:
            rest = rest[m_sep.end():]
            continue
        m_space_sep = re.match(r"^(\s{1,4})(?=--?[a-zA-Z0-9])", rest)
        if m_space_sep and not hint:
            rest = rest[m_space_sep.end():]
            continue
        break

    if not tokens:
        return None

    # 单横杠多字符参数 (如 Go -port int) 若既无 hint、无别名且无 >=2 空格描述，则视为非合法参数行
    if len(tokens) == 1 and tokens[0][0].startswith("-") and not tokens[0][0].startswith("--") and len(tokens[0][0]) > 2:
        if not tokens[0][1] and rest and not re.match(r"^\s{2,}|\t", rest):
            return None

    short_flag = ""
    long_flag = ""
    value_hint = ""
    display_parts: List[str] = []
    for raw_f, h in tokens:
        clean_f = raw_f.replace("[no-]", "") if raw_f.startswith("--[no-]") else raw_f
        if raw_f.startswith("--"):
            if not long_flag:
                long_flag = clean_f
        else:
            if not short_flag:
                short_flag = clean_f
        if h and not value_hint:
            value_hint = h
        display_parts.append(f"{raw_f} {h}".strip() if h else raw_f)

    flag_to_use = short_flag or long_flag
    if not flag_to_use:
        return None

    return {
        "kind": "option",
        "short": short_flag,
        "long": long_flag,
        "flag": flag_to_use,
        "takes_value": bool(value_hint),
        "value_hint": value_hint,
        "display": ", ".join(display_parts),
        "desc": rest.strip(),
        "recommended": False,
        "source": "help_probe",
    }


def _parse_subcommand_line(line: str) -> Optional[Dict[str, Any]]:
    """解析 Commands / Subcommands 分区下的子命令条目"""
    stripped = line.lstrip()
    if not stripped or stripped.startswith("-"):
        return None
    indent = len(line) - len(stripped)
    if indent == 0 or indent > 12:
        return None

    m = re.match(
        r"^([a-zA-Z0-9][a-zA-Z0-9_.:/\-]*(?:,\s*[a-zA-Z0-9_.\-]+)?)(?:\s+(?:\[[^\]]+\]|<[^>]+>))?(?:\s{2,}|\t+)(.+)$",
        stripped,
    )
    if not m:
        return None

    raw_names = m.group(1).strip()
    desc = m.group(2).strip()
    primary = raw_names.split(",")[0].strip()
    if not primary or primary.lower() in _NON_COMMAND_TOKENS:
        return None

    return {
        "kind": "subcommand",
        "short": "",
        "long": "",
        "flag": primary,
        "takes_value": False,
        "value_hint": "",
        "display": raw_names,
        "desc": desc or "CLI 子命令",
        "recommended": False,
        "source": "help_probe",
    }


def parse_cli_help_text(help_text: str) -> List[Dict[str, Any]]:
    """通用命令行 --help 文本解析器，兼容 argparse、Click/Typer、Clap/Cobra/Go 及子命令提取"""
    results: List[Dict[str, Any]] = []
    if not help_text:
        return results

    raw_lines = help_text.strip().splitlines()
    cleaned_lines: List[Tuple[str, Optional[str]]] = [_clean_help_line(ln) for ln in raw_lines]

    current_section: Optional[str] = None
    in_subparser_enum = False
    pending_enum_cmds: List[str] = []
    seen_commands = set()

    i = 0
    while i < len(cleaned_lines):
        line, box_title = cleaned_lines[i]
        detected_sec = _detect_help_section(line, box_title=box_title)
        if detected_sec is not None:
            if pending_enum_cmds:
                for cmd_name in pending_enum_cmds:
                    if cmd_name not in seen_commands:
                        seen_commands.add(cmd_name)
                        results.append({
                            "kind": "subcommand",
                            "short": "",
                            "long": "",
                            "flag": cmd_name,
                            "takes_value": False,
                            "value_hint": "",
                            "display": cmd_name,
                            "desc": "CLI 子命令",
                            "recommended": False,
                            "source": "help_probe",
                        })
                pending_enum_cmds = []
            current_section = detected_sec
            in_subparser_enum = False
            i += 1
            continue

        if not line.strip():
            i += 1
            continue

        if current_section in ("commands", "positional"):
            m_enum = re.match(
                r"^\s*\{([a-zA-Z0-9_.\-]+(?:\s*,\s*[a-zA-Z0-9_.\-]+)+)\}(?:\s+(.*))?$",
                line,
            )
            if m_enum:
                in_subparser_enum = True
                pending_enum_cmds = [c.strip() for c in m_enum.group(1).split(",") if c.strip()]
                i += 1
                continue

        if current_section == "commands" or (current_section == "positional" and in_subparser_enum):
            sub_item = _parse_subcommand_line(line)
            if sub_item:
                cmd_key = sub_item["flag"]
                if cmd_key in pending_enum_cmds:
                    pending_enum_cmds.remove(cmd_key)
                if cmd_key not in seen_commands:
                    seen_commands.add(cmd_key)
                    results.append(sub_item)
                i += 1
                continue

        if current_section != "ignore":
            opt_item = _parse_option_line(line)
            if opt_item:
                desc = opt_item["desc"]
                if not desc:
                    desc_lines: List[str] = []
                    while i + 1 < len(cleaned_lines):
                        next_l, next_box = cleaned_lines[i + 1]
                        if _detect_help_section(next_l, box_title=next_box) is not None:
                            break
                        if not next_l.strip():
                            if desc_lines:
                                break
                            i += 1
                            continue
                        if _parse_option_line(next_l):
                            break
                        if current_section == "commands" and _parse_subcommand_line(next_l):
                            break
                        desc_lines.append(next_l.strip())
                        i += 1
                    desc = " ".join(desc_lines)
                else:
                    while i + 1 < len(cleaned_lines):
                        next_l, next_box = cleaned_lines[i + 1]
                        if _detect_help_section(next_l, box_title=next_box) is not None:
                            break
                        if (
                            next_l.strip()
                            and not _parse_option_line(next_l)
                            and len(next_l) - len(next_l.lstrip()) >= 6
                        ):
                            desc += " " + next_l.strip()
                            i += 1
                        else:
                            break

                opt_item["desc"] = desc or "命令行参数"
                results.append(opt_item)

        i += 1

    if pending_enum_cmds:
        for cmd_name in pending_enum_cmds:
            if cmd_name not in seen_commands:
                seen_commands.add(cmd_name)
                results.append({
                    "kind": "subcommand",
                    "short": "",
                    "long": "",
                    "flag": cmd_name,
                    "takes_value": False,
                    "value_hint": "",
                    "display": cmd_name,
                    "desc": "CLI 子命令",
                    "recommended": False,
                    "source": "help_probe",
                })

    return results


# -------------------------------------------------------------------------
# 3. 适配器抽象基类 (BaseAdapter)
# -------------------------------------------------------------------------
class BaseAdapter(ABC):
    """所有脚本适配器必须实现的统一运行时接口"""

    is_builtin: bool = False

    def __init__(self, spec: AdapterSpec, raw_yaml: str = "", file_path: str = ""):
        self.spec = spec
        self.raw_yaml = raw_yaml
        self.file_path = file_path

    @property
    def adapter_id(self) -> str:
        return self.spec.adapter_id

    @property
    def name(self) -> str:
        return self.spec.name

    def get_summary(self) -> Dict[str, Any]:
        return {
            "adapter_id": self.spec.adapter_id,
            "name": self.spec.name,
            "version": self.spec.version,
            "author": self.spec.author,
            "description": self.spec.description,
            "has_cli_flags": len(self.spec.cli_parameters.flags) > 0,
            "supports_help_probe": bool(self.spec.cli_parameters.supports_help_probe),
            "supports_schema_edit": self.spec.config_schema.supports_schema_edit,
            "has_task_sequence": len(self.spec.config_schema.task_sequences) > 0,
            "execution_mode": self.get_execution_mode(),
            "takeover_mode": self.get_takeover_mode(),
            "web_enabled": bool(self.spec.web_service and self.spec.web_service.enabled),
            "web_launch_mode": self.get_web_launch_mode(),
            "web_single_instance": self.is_web_single_instance(),
            "is_builtin": self.is_builtin,
        }

    def get_detail(self) -> Dict[str, Any]:
        data = self.spec.model_dump()
        data["is_builtin"] = self.is_builtin
        data["_raw_yaml"] = self.raw_yaml
        data["_file_path"] = self.file_path
        return data

    def get_reclaim_ports(self) -> List[int]:
        """获取适配器声明的需在启动前强制清理释放的端口列表"""
        if self.spec.web_service and self.spec.web_service.reclaim_ports:
            return list(self.spec.web_service.reclaim_ports)
        return []

    def get_detect_ports(self) -> List[int]:
        """获取适配器声明的实际监听端口探测候选列表"""
        if self.spec.web_service and self.spec.web_service.detect_ports:
            return list(self.spec.web_service.detect_ports)
        return []

    def get_web_launch_mode(self) -> str:
        """获取 Web 服务拉起模式: cli | gui"""
        mode = (self.spec.web_service.launch_mode if self.spec.web_service else "gui") or "gui"
        return "cli" if mode.strip().lower() == "cli" else "gui"

    def is_web_single_instance(self) -> bool:
        """获取是否启用 Web 服务单实例端口防冲突回收"""
        if self.spec.web_service:
            return bool(self.spec.web_service.single_instance)
        return True

    def get_window_title_hints(self) -> List[str]:
        """获取原生 GUI 窗口接管时的窗口标题关键词列表"""
        if self.spec.runtime and self.spec.runtime.window_title_hints:
            return [str(h).strip() for h in self.spec.runtime.window_title_hints if str(h).strip()]
        return []

    def get_takeover_mode(self, tool: Optional[Any] = None) -> str:
        """解析适配器/工具的前端接管模式: webui | native_window | none | auto"""
        raw = (self.spec.runtime.takeover_mode if self.spec.runtime else "auto") or "auto"
        norm = raw.strip().lower()
        if norm in ("webui", "native_window", "none"):
            return norm

        if tool is not None:
            web_url = (
                getattr(tool, "web_ui_url", "")
                if hasattr(tool, "web_ui_url")
                else (tool.get("web_ui_url", "") if isinstance(tool, dict) else "")
            ) or ""
            if (self.spec.web_service and self.spec.web_service.enabled) or web_url.strip():
                return "webui"
            gui_exec = (
                getattr(tool, "gui_exec_path", "")
                if hasattr(tool, "gui_exec_path")
                else (tool.get("gui_exec_path", "") if isinstance(tool, dict) else "")
            ) or ""
            cli_exec = (
                getattr(tool, "cli_exec_path", "")
                if hasattr(tool, "cli_exec_path")
                else (tool.get("cli_exec_path", "") if isinstance(tool, dict) else "")
            ) or ""
            if (self.spec.detection and self.spec.detection.gui_candidates) or gui_exec.strip() or cli_exec.strip():
                return "native_window"
            return "none"

        if self.spec.web_service and self.spec.web_service.enabled:
            return "webui"
        if self.spec.detection and self.spec.detection.gui_candidates:
            return "native_window"
        return "auto"

    @staticmethod
    def _tool_field(tool: Optional[Any], attr: str, default: Any = "") -> Any:
        if tool is None:
            return default
        if hasattr(tool, attr):
            return getattr(tool, attr, default)
        if isinstance(tool, dict):
            return tool.get(attr, default)
        return default

    def get_execution_mode(self, tool: Optional[Any] = None) -> str:
        """解析适配器/工具的有效执行模式: cli | config_driven | gui_observe | auto"""
        if tool is not None:
            override = str(self._tool_field(tool, "execution_mode_override", "") or "").strip().lower()
            if override in ("cli", "config_driven", "gui_observe"):
                return override

        raw = (self.spec.runtime.execution_mode if self.spec.runtime else "cli") or "cli"
        norm = raw.strip().lower()
        if norm in ("cli", "config_driven", "gui_observe"):
            return norm

        if tool is None:
            return "auto" if norm == "auto" else "cli"

        cli_args = str(self._tool_field(tool, "cli_args", "") or "").strip()
        cli_exec = str(self._tool_field(tool, "cli_exec_path", "") or "").strip()
        gui_exec = str(self._tool_field(tool, "gui_exec_path", "") or "").strip()
        root_dir = str(self._tool_field(tool, "root_dir", "") or "").strip()

        if cli_args or self.spec.cli_parameters.default_args.strip() or len(self.spec.cli_parameters.flags) > 0:
            return "cli"
        if not cli_exec and gui_exec:
            return "gui_observe"

        resolved_exec = resolve_tool_executable_path(cli_exec or gui_exec, root_dir, prefer_windowless=False)
        if resolved_exec and os.path.isfile(resolved_exec) and is_gui_executable(resolved_exec):
            return "gui_observe"
        return "cli"

    def allows_help_probe(
        self,
        exec_path: str = "",
        root_dir: str = "",
        tool: Optional[Any] = None,
    ) -> Tuple[bool, str, str]:
        """判断当前上下文是否允许安全执行后台 --help 探测"""
        if not self.spec.cli_parameters.supports_help_probe:
            return False, "disabled_by_adapter", "适配器已禁用后台 --help 探测 (supports_help_probe: false)"

        resolved_exec = resolve_tool_executable_path(exec_path, root_dir, prefer_windowless=False) if exec_path else ""
        if resolved_exec and os.path.isfile(resolved_exec):
            if is_gui_executable(resolved_exec):
                return (
                    False,
                    "skipped_gui_binary",
                    "PE 头校验检测到纯 GUI 程序 (Subsystem=GUI)，已安全拦截后台 --help 探测",
                )
            ext = os.path.splitext(resolved_exec)[1].lower()
            if ext in (".bat", ".cmd", ".ahk", ".lnk"):
                return False, "unsupported_ext", f"脚本格式 ({ext}) 不支持安全 --help 探测"

        exec_mode = self.get_execution_mode(tool)
        if exec_mode == "gui_observe":
            return False, "skipped_gui_mode", "适配器为纯 GUI 观测模式 (gui_observe)，已跳过 --help 探测"
        return True, "ok", ""

    def requires_game_env(self) -> bool:
        """运行该工具时是否联动所属游戏/模拟器的前置启动与后置清理"""
        return bool(self.spec.runtime.requires_game_env) if self.spec.runtime else True

    @staticmethod
    def _read_dotted_field(data: Any, dotted_key: str) -> Any:
        """按点分路径安全读取嵌套字典字段"""
        cur = data
        for part in (dotted_key or "").split("."):
            if not part or not isinstance(cur, dict) or part not in cur:
                return None
            cur = cur[part]
        return cur

    def resolve_web_service_endpoint(self, root_dir: str = "") -> Tuple[str, Optional[int]]:
        """结合适配器契约与目标工具配置文件解析本机 WebUI 地址与端口"""
        ws = self.spec.web_service
        if not ws or not ws.enabled:
            return "", None

        port: Optional[int] = ws.default_port if 1 <= int(ws.default_port or 0) <= 65535 else None
        if ws.port_config_path and root_dir:
            cfg_path = os.path.normpath(os.path.join(root_dir, ws.port_config_path))
            if os.path.isfile(cfg_path):
                try:
                    with open(cfg_path, "r", encoding="utf-8-sig") as f:
                        cfg_data = yaml.safe_load(f) if cfg_path.lower().endswith((".yml", ".yaml")) else json.load(f)
                    if ws.enabled_config_field:
                        enabled_val = self._read_dotted_field(cfg_data, ws.enabled_config_field)
                        if enabled_val is False:
                            return "", None
                    if ws.port_config_field:
                        raw_port = self._read_dotted_field(cfg_data, ws.port_config_field)
                        if isinstance(raw_port, (int, str)) and not isinstance(raw_port, bool):
                            parsed = int(str(raw_port).strip())
                            if 1 <= parsed <= 65535:
                                port = parsed
                except Exception:
                    pass

        if not port:
            return "", None
        tmpl = ws.default_web_url_template or "http://127.0.0.1:{port}"
        return tmpl.replace("{port}", str(port)), port

    # --- 目标 1：目录识别与绑定 ---
    def match_directory(self, root_dir: str) -> Dict[str, Any]:
        """检验本地目录是否符合本适配器特征并返回可解释的诊断结果"""
        if not root_dir or not os.path.exists(root_dir):
            return {
                "matched": False,
                "score": 0,
                "matched_signatures": [],
                "found_cli_executables": [],
                "found_gui_executables": [],
                "diagnostics": f"目录不存在: {root_dir}",
            }

        det = self.spec.detection
        matched_sigs: List[str] = []
        for sig in det.signature_files:
            if os.path.exists(os.path.join(root_dir, sig)):
                matched_sigs.append(sig)

        def _resolve_candidates(patterns: List[str]) -> List[str]:
            found: List[str] = []
            for pat in patterns:
                raw_p = os.path.join(root_dir, pat)
                if "*" in pat or "?" in pat:
                    matched_files = sorted(
                        [os.path.normpath(p) for p in glob.glob(raw_p) if os.path.isfile(p)],
                        reverse=True,
                    )
                    for mp in matched_files:
                        if mp not in found:
                            found.append(mp)
                elif os.path.exists(raw_p):
                    np = os.path.normpath(raw_p)
                    if np not in found:
                        found.append(np)
            return found

        cli_matches = _resolve_candidates(det.cli_candidates)
        gui_matches = _resolve_candidates(det.gui_candidates)

        sig_count = len(det.signature_files)
        score = len(matched_sigs) * 10 + len(cli_matches) * 3 + len(gui_matches)
        matched = (len(matched_sigs) > 0) or (sig_count == 0 and (len(cli_matches) > 0 or len(gui_matches) > 0))

        diag = (
            f"命中 {len(matched_sigs)}/{sig_count} 项特征，发现 {len(cli_matches)} 个 CLI 入口与 {len(gui_matches)} 个 GUI 入口。"
            if matched
            else "未发现匹配的特征文件或候选入口。"
        )
        return {
            "matched": matched,
            "score": score,
            "matched_signatures": matched_sigs,
            "total_signatures": det.signature_files,
            "found_cli_executables": cli_matches,
            "found_gui_executables": gui_matches,
            "diagnostics": diag,
        }

    def inspect_directory(self, root_dir: str) -> Dict[str, Any]:
        """探测给定目录并返回标准化工具配置建议"""
        norm_dir = os.path.abspath(root_dir.strip('"').strip("'"))
        if os.path.isfile(norm_dir):
            norm_dir = os.path.dirname(norm_dir)
        if not os.path.exists(norm_dir):
            return {"valid": False, "error": f"目录不存在: {norm_dir}"}

        match_res = self.match_directory(norm_dir)
        cli_exec = match_res["found_cli_executables"][0] if match_res["found_cli_executables"] else ""
        gui_exec = match_res["found_gui_executables"][0] if match_res["found_gui_executables"] else ""

        # 若适配器声明未命中任何 CLI/GUI 入口，回退到通用入口发现
        if not cli_exec and not gui_exec:
            cli_exec, gui_exec = self._discover_generic_entries(norm_dir)
        elif not gui_exec:
            gui_exec = cli_exec

        exec_mode = self.get_execution_mode({
            "root_dir": norm_dir,
            "cli_exec_path": cli_exec,
            "gui_exec_path": gui_exec,
            "cli_args": self.spec.cli_parameters.default_args,
        })

        ext_log = self._discover_default_external_log(norm_dir)
        ver = self.probe_version(norm_dir, cli_exec or gui_exec)
        cli_meta = self.inspect_cli_options(cli_exec or gui_exec, norm_dir, run_probe=True)

        features: List[str] = []
        if match_res["matched_signatures"]:
            features.append(f"命中特征: {', '.join(match_res['matched_signatures'])}")
        features.append(f"执行模式: {exec_mode}")
        if cli_exec:
            features.append(f"CLI 入口: {os.path.basename(cli_exec)}")
        if gui_exec and gui_exec != cli_exec:
            features.append(f"GUI 入口: {os.path.basename(gui_exec)}")
        if ext_log:
            features.append(f"检测到外部日志: {ext_log}")

        web_url, resolved_port = self.resolve_web_service_endpoint(norm_dir)
        if web_url:
            features.append(f"Web 服务 ({web_url})")
        elif self.spec.web_service and self.spec.web_service.enabled:
            features.append("Web 服务 (配置中未启用)")

        return {
            "valid": True,
            "adapter_id": self.adapter_id,
            "adapter_name": self.name,
            "execution_mode": exec_mode,
            "root_dir": norm_dir,
            "name": os.path.basename(norm_dir),
            "cli_exec_path": cli_exec,
            "cli_args": self.spec.cli_parameters.default_args,
            "gui_exec_path": gui_exec,
            "gui_args": self.spec.cli_parameters.gui_default_args,
            "web_ui_url": web_url,
            "takeover_mode": self.get_takeover_mode({
                "web_ui_url": web_url,
                "gui_exec_path": gui_exec,
                "cli_exec_path": cli_exec,
            }),
            "external_log_path": ext_log,
            "github_repo": self.spec.versioning.github_repo,
            "update_method": self.spec.versioning.update_method,
            "current_version": ver or "未知",
            "require_admin": self.spec.detection.require_admin_hint,
            "detected_features": features,
            "cli_presets": cli_meta.get("presets", []),
            "cli_options": cli_meta.get("options", []),
            "cli_subcommands": cli_meta.get("subcommands", []),
            "cli_probe_status": cli_meta.get("probe_status", "not_run"),
            "cli_probe_message": cli_meta.get("probe_message", ""),
        }

    def _discover_generic_entries(self, root_dir: str) -> Tuple[str, str]:
        """通用入口程序扫描（优先级：常见入口脚本 -> 可执行程序 -> 批处理）"""
        try:
            items = os.listdir(root_dir)
        except Exception:
            return "", ""

        lower_map = {f.lower(): f for f in items if os.path.isfile(os.path.join(root_dir, f))}
        preferred_names = [
            "main.py", "run.py", "app.py", "start.py",
            "start.bat", "run.bat", "start.cmd", "run.cmd",
        ]
        for pname in preferred_names:
            if pname in lower_map:
                p = os.path.join(root_dir, lower_map[pname])
                return p, p

        exes = [
            f for f in items
            if f.lower().endswith(".exe")
            and "unins" not in f.lower()
            and "setup" not in f.lower()
            and os.path.isfile(os.path.join(root_dir, f))
        ]
        if exes:
            p = os.path.join(root_dir, exes[0])
            return p, p

        for ext in (".py", ".bat", ".cmd", ".ahk"):
            cands = [f for f in items if f.lower().endswith(ext) and os.path.isfile(os.path.join(root_dir, f))]
            if cands:
                p = os.path.join(root_dir, cands[0])
                return p, p

        return "", ""

    def _discover_default_external_log(self, root_dir: str) -> str:
        """探测外部日志路径（若未存在则返回适配器默认项或空字符串，留空走标准控制台管道）"""
        obs = self.spec.observation
        if obs.default_external_log_path:
            p = os.path.join(root_dir, obs.default_external_log_path)
            if os.path.exists(p):
                return obs.default_external_log_path
        for cand in obs.candidate_log_paths:
            if "*" in cand:
                matches = glob.glob(os.path.join(root_dir, cand))
                if matches:
                    return cand
            elif os.path.exists(os.path.join(root_dir, cand)):
                return cand
        return obs.default_external_log_path or ""

    # --- 目标 2：启动契约与 CLI 参数白盒化 ---
    def inspect_cli_options(
        self,
        exec_path: str = "",
        root_dir: str = "",
        run_probe: bool = False,
        execution_mode_override: str = "",
    ) -> Dict[str, Any]:
        """合并适配器声明参数与真实程序 --help 实时探测参数（仅在 run_probe 为 True 时启动命令行探测进程）"""
        exec_path = (exec_path or "").strip().strip('"').strip("'")
        root_dir = (root_dir or "").strip().strip('"').strip("'")

        if not exec_path and root_dir and os.path.exists(root_dir):
            for cand in self.spec.detection.cli_candidates:
                p = os.path.join(root_dir, cand)
                if os.path.exists(p):
                    exec_path = p
                    break
            if not exec_path:
                exec_path, _ = self._discover_generic_entries(root_dir)

        resolved_exec = resolve_tool_executable_path(exec_path, root_dir, prefer_windowless=False) if exec_path else ""
        tool_hint = {
            "root_dir": root_dir,
            "cli_exec_path": resolved_exec or exec_path,
            "cli_args": self.spec.cli_parameters.default_args,
            "execution_mode_override": (execution_mode_override or "").strip().lower(),
        }
        exec_mode = self.get_execution_mode(tool_hint)
        allowed, probe_status, probe_message = self.allows_help_probe(resolved_exec or exec_path, root_dir, tool_hint)

        raw_help = ""
        dynamic_options: List[Dict[str, Any]] = []

        if not run_probe:
            if allowed:
                probe_status = "not_run"
                probe_message = ""
        elif not allowed:
            pass
        elif not resolved_exec or not os.path.isfile(resolved_exec):
            probe_status = "missing_executable"
            probe_message = "未找到可执行文件，无法执行 --help 探测"
        else:
            raw_help = self._run_help_probe(resolved_exec, root_dir)
            if raw_help:
                dynamic_options = parse_cli_help_text(raw_help)
                probe_status = "ok"
                probe_message = f"已从 --help 提取 {len(dynamic_options)} 项参数/子命令"
            else:
                probe_status = "empty"
                probe_message = "程序未返回 --help 输出或探测超时"

        declared_options: List[Dict[str, Any]] = []
        for fl in self.spec.cli_parameters.flags:
            disp = f"{fl.flag}, {fl.alias}".strip(", ") if fl.alias else fl.flag
            if fl.takes_value and fl.value_hint:
                disp = f"{disp} {fl.value_hint}"
            declared_options.append({
                "kind": "option",
                "flag": fl.flag,
                "short": fl.flag if fl.flag.startswith("-") and not fl.flag.startswith("--") else "",
                "long": fl.alias or (fl.flag if fl.flag.startswith("--") else ""),
                "takes_value": bool(fl.takes_value),
                "value_hint": fl.value_hint or "",
                "display": disp,
                "desc": fl.description or fl.label or "适配器声明参数",
                "recommended": fl.recommended,
                "source": "adapter",
            })

        merged: List[Dict[str, Any]] = []
        seen_keys = set()
        for opt in declared_options + dynamic_options:
            tokens = [t for t in (opt.get("flag"), opt.get("short"), opt.get("long")) if t]
            if not tokens:
                continue
            kind = opt.get("kind") or "option"
            if any((kind, tok) in seen_keys for tok in tokens):
                continue
            for tok in tokens:
                seen_keys.add((kind, tok))
            merged.append(opt)

        presets = [p.model_dump() for p in self.spec.cli_parameters.presets]
        subcommands = [o for o in merged if o.get("kind") == "subcommand"]
        return {
            "success": True,
            "adapter_id": self.adapter_id,
            "adapter_name": self.name,
            "execution_mode": exec_mode,
            "supports_help_probe": bool(self.spec.cli_parameters.supports_help_probe),
            "probe_status": probe_status,
            "probe_message": probe_message,
            "exec_path": resolved_exec or exec_path,
            "presets": presets,
            "options": merged,
            "subcommands": subcommands,
            "raw_help": raw_help,
        }

    def _run_help_probe(self, exec_path: str, root_dir: str = "") -> str:
        """支持命令行帮助的可执行程序探测（仅在显式触发探测且 PE 头校验非纯 GUI 时调用，超时 4 秒）"""
        resolved_exec = resolve_tool_executable_path(exec_path, root_dir, prefer_windowless=False) if exec_path else ""
        if not resolved_exec or not os.path.isfile(resolved_exec):
            return ""

        # PE 头安全拦截：严禁在后台对纯 GUI 可执行文件拉起 --help 探测
        if is_gui_executable(resolved_exec):
            return ""

        ext = os.path.splitext(resolved_exec)[1].lower()
        if ext in (".bat", ".cmd", ".ahk", ".lnk"):
            return ""

        cwd = root_dir if (root_dir and os.path.exists(root_dir)) else os.path.dirname(resolved_exec)
        for hflag in self.spec.cli_parameters.help_flags:
            try:
                if ext == ".py":
                    cmd = [resolve_tool_python(root_dir, prefer_windowless=False), resolved_exec, hflag]
                else:
                    cmd = [resolved_exec, hflag]
                res = subprocess.run(
                    cmd,
                    cwd=cwd,
                    capture_output=True,
                    timeout=4,
                    creationflags=NO_WINDOW_FLAGS,
                )
                out = decode_console_bytes(res.stdout or res.stderr or b"").strip()
                if out:
                    return out
            except Exception:
                continue
        return ""

    # --- 目标 3：状态感知与外部日志定位 ---
    def resolve_log_targets(self, tool: Any) -> List[str]:
        """
        解析本次运行需要增量追踪的外部日志文件路径。
        若工具与适配器均未配置外部日志，直接返回空列表（100% 走标准控制台管道，绝不报错）。
        """
        root_dir = getattr(tool, "root_dir", "") or ""
        configured = (getattr(tool, "external_log_path", "") or "").strip()
        targets: List[str] = []

        candidates: List[str] = []
        if configured:
            candidates.append(configured)
        elif self.spec.observation.default_external_log_path:
            candidates.append(self.spec.observation.default_external_log_path)

        for pattern in candidates:
            resolved_pattern = pattern if os.path.isabs(pattern) else (os.path.join(root_dir, pattern) if root_dir else "")
            if not resolved_pattern:
                continue
            if "*" in resolved_pattern or "?" in resolved_pattern:
                matched = sorted(
                    [p for p in glob.glob(resolved_pattern) if os.path.isfile(p)],
                    key=lambda x: os.path.getmtime(x),
                    reverse=True,
                )
                if matched:
                    targets.append(matched[0])
            elif os.path.isfile(resolved_pattern) and resolved_pattern not in targets:
                targets.append(resolved_pattern)

        return targets

    def get_log_contract(self) -> Dict[str, Any]:
        obs = self.spec.observation
        return {
            "complete_keywords": list(obs.complete_keywords),
            "blocked_keywords": list(obs.blocked_keywords),
            "noise_keywords": list(obs.noise_keywords),
            "success_exit_codes": list(obs.success_exit_codes or [0]),
        }

    def build_runtime_env(self, root_dir: str = "", base_env: Optional[Dict[str, str]] = None) -> Dict[str, str]:
        """构造适配器声明的运行时环境变量（支持 {root_dir} 占位符与 Python 源码路径自动挂载）"""
        env = dict(base_env) if base_env is not None else os.environ.copy()
        norm_root = os.path.normpath(root_dir) if root_dir else ""
        for k, v in (self.spec.runtime.env or {}).items():
            if not k:
                continue
            val = str(v or "")
            if "{root_dir}" in val:
                val = os.path.normpath(val.replace("{root_dir}", norm_root)) if norm_root else val.replace("{root_dir}", "")
            env[k] = val

        # 通用 Python 模块支持：若目录下存在 src/ 目录，自动将其挂载入 PYTHONPATH 确保模块导入解析
        if norm_root and os.path.isdir(norm_root):
            src_dir = os.path.join(norm_root, "src")
            extra = [src_dir, norm_root] if os.path.isdir(src_dir) else [norm_root]
            cur_pypath = env.get("PYTHONPATH", "")
            for pth in extra:
                if pth.lower() not in cur_pypath.lower():
                    cur_pypath = f"{pth};{cur_pypath}" if cur_pypath else pth
            env["PYTHONPATH"] = cur_pypath

        return env

    def get_associated_processes(self, tool: Optional[Any] = None) -> List[str]:
        """获取适配器声明的关联进程名列表，并合并工具显式指定的执行文件名"""
        procs: List[str] = list(self.spec.runtime.associated_processes or [])
        if tool:
            for attr in ("cli_exec_path", "gui_exec_path"):
                p = getattr(tool, attr, "") if hasattr(tool, attr) else (tool.get(attr, "") if isinstance(tool, dict) else "")
                if p:
                    b = os.path.basename(p)
                    if b and b.lower().endswith(".exe") and b not in procs:
                        procs.append(b)
        return procs

    def get_process_hints(self, tool: Optional[Any] = None) -> List[str]:
        """获取适配器声明的进程命令行关键词提示 (用于识别 python/pythonw 等通用解释器托管的子进程)"""
        hints = set(self.spec.runtime.process_hints or [])
        if tool:
            cli_args = getattr(tool, "cli_args", "") if hasattr(tool, "cli_args") else (tool.get("cli_args", "") if isinstance(tool, dict) else "")
            for tok in (cli_args or "").split():
                clean = tok.strip("\"'").lower()
                if len(clean) >= 4 and not clean.startswith("-"):
                    hints.add(clean)
        return list(hints)

    def extract_process_signature(self, tool: Any) -> Dict[str, Any]:
        """提取该工具面向全局系统进程扫描器的完整指纹特征 (Single Source of Truth)"""
        t_id = getattr(tool, "id", "") if hasattr(tool, "id") else (tool.get("id", "") if isinstance(tool, dict) else "")
        t_name = getattr(tool, "name", "脚本") if hasattr(tool, "name") else (tool.get("name", "脚本") if isinstance(tool, dict) else "脚本")
        adapter_id = getattr(tool, "adapter_id", "generic") if hasattr(tool, "adapter_id") else (tool.get("adapter_id", "generic") if isinstance(tool, dict) else "generic")
        root_dir = getattr(tool, "root_dir", "") if hasattr(tool, "root_dir") else (tool.get("root_dir", "") if isinstance(tool, dict) else "")
        root_norm = os.path.normcase(os.path.abspath(root_dir)) if root_dir else ""
        root_posix = root_norm.replace("\\", "/") if root_norm else ""

        entry_paths_norm: List[str] = []
        entry_rel_posix: List[str] = []
        primary_exe_names: List[str] = []

        for attr in ("cli_exec_path", "gui_exec_path"):
            raw = getattr(tool, attr, "") if hasattr(tool, attr) else (tool.get(attr, "") if isinstance(tool, dict) else "")
            raw = (raw or "").strip()
            if not raw:
                continue
            resolved = raw if os.path.isabs(raw) else (os.path.join(root_dir, raw) if root_dir else raw)
            resolved_posix = os.path.normcase(os.path.abspath(resolved)).replace("\\", "/")
            if resolved_posix not in entry_paths_norm:
                entry_paths_norm.append(resolved_posix)

            rel_posix = raw.replace("\\", "/").lstrip("./").lower()
            if root_dir and os.path.isabs(raw):
                try:
                    rel_posix = os.path.relpath(raw, root_dir).replace("\\", "/").lstrip("./").lower()
                except ValueError:
                    pass
            if rel_posix and not rel_posix.startswith("..") and rel_posix not in entry_rel_posix:
                entry_rel_posix.append(rel_posix)

            bname = os.path.basename(raw).lower()
            if bname and bname.endswith(".exe") and bname not in GENERIC_SHELL_EXES and bname not in primary_exe_names:
                primary_exe_names.append(bname)

        web_ports: List[int] = []
        configured_web_port: Optional[int] = None
        raw_web_url = getattr(tool, "web_ui_url", "") if hasattr(tool, "web_ui_url") else (tool.get("web_ui_url", "") if isinstance(tool, dict) else "")
        if raw_web_url:
            m = re.search(r":(\d+)", str(raw_web_url))
            if m:
                try:
                    p = int(m.group(1))
                    if 1 <= p <= 65535:
                        configured_web_port = p
                        if p not in web_ports:
                            web_ports.append(p)
                except ValueError:
                    pass
        raw_cli_args = getattr(tool, "cli_args", "") if hasattr(tool, "cli_args") else (tool.get("cli_args", "") if isinstance(tool, dict) else "")
        if raw_cli_args:
            m_cli = re.search(r"(?:--port|-p)(?:=|\s+)(\d+)", str(raw_cli_args))
            if m_cli:
                try:
                    cp = int(m_cli.group(1))
                    if 1 <= cp <= 65535:
                        configured_web_port = configured_web_port or cp
                        if cp not in web_ports:
                            web_ports.append(cp)
                except ValueError:
                    pass
        for dp in self.get_detect_ports():
            if dp > 0 and dp not in web_ports:
                web_ports.append(dp)
        if self.spec.web_service and self.spec.web_service.default_port > 0:
            dp = int(self.spec.web_service.default_port)
            if dp not in web_ports:
                web_ports.append(dp)

        return {
            "tool_id": t_id,
            "tool_name": t_name,
            "adapter_id": adapter_id,
            "root_norm": root_norm,
            "root_posix": root_posix,
            "hints": self.get_process_hints(tool),
            "entry_paths_norm": entry_paths_norm,
            "entry_rel_posix": entry_rel_posix,
            "primary_exe_names": primary_exe_names,
            "configured_web_port": configured_web_port,
            "web_ports": web_ports,
            "web_enabled": bool(self.spec.web_service and self.spec.web_service.enabled) or bool(web_ports),
            "web_launch_mode": self.get_web_launch_mode(),
            "execution_mode": self.get_execution_mode(tool),
            "takeover_mode": self.get_takeover_mode(tool),
            "associated_processes": [p.lower() for p in self.get_associated_processes(tool)],
        }

    # --- 目标 4：通用配置映射契约 ---
    def read_config(
        self,
        tool: Any,
        instance_id: str = "",
        sequence_key: str = "",
    ) -> Dict[str, Any]:
        """读取适配器关联配置契约、文件槽位体检结果与标准化任务序列"""
        from gab.adapters.config_engine import probe_config_files, probe_task_sequence

        root_dir = str(self._tool_field(tool, "root_dir", "") or "").strip()
        config_files_status = probe_config_files(self.spec, root_dir) if root_dir else [
            cf.model_dump() for cf in self.spec.config_schema.config_files
        ]
        task_seq = (
            probe_task_sequence(self.spec, root_dir, instance_id=instance_id, sequence_key=sequence_key)
            if self.spec.config_schema.task_sequences
            else {"supported": False, "found": False, "instances": [], "tasks": []}
        )
        return {
            "adapter_id": self.adapter_id,
            "adapter_name": self.name,
            "adapter_version": self.spec.version,
            "schema_supported": self.spec.config_schema.supports_schema_edit,
            "has_task_sequence": len(self.spec.config_schema.task_sequences) > 0,
            "description": self.spec.description,
            "config_files": config_files_status,
            "task_sequence": task_seq,
            "observation": self.spec.observation.model_dump(),
            "cli_parameters": self.spec.cli_parameters.model_dump(),
        }

    def write_config(self, tool: Any, payload: Dict[str, Any]) -> Dict[str, Any]:
        """通用配置写回入口（支持任务序列写回与声明式配置文件槽位写回）"""
        if not self.spec.config_schema.supports_schema_edit:
            return {
                "success": False,
                "error": f"适配器 [{self.name}] 当前未启用结构化配置文件写入能力",
            }
        from gab.adapters.config_engine import apply_task_sequence_update, write_config_file_slot

        root_dir = str(self._tool_field(tool, "root_dir", "") or "").strip()
        if isinstance(payload, dict) and "tasks" in payload:
            return apply_task_sequence_update(
                self.spec,
                root_dir,
                tasks_payload=list(payload.get("tasks") or []),
                instance_id=str(payload.get("instance_id") or ""),
                sequence_key=str(payload.get("sequence_key") or ""),
                set_active=bool(payload.get("set_active", False)),
            )
        if isinstance(payload, dict) and payload.get("key"):
            return write_config_file_slot(
                self.spec,
                root_dir,
                key=str(payload["key"]),
                content=payload.get("content"),
                raw_text=payload.get("raw_text"),
            )
        return {"success": False, "error": "无效的配置写入载荷，请提供 tasks 或 key 字段"}

    # --- 目标 5：通用本地版本探测 ---
    def probe_version(self, root_dir: str = "", exec_path: str = "") -> str:
        """按 probe_order 依次尝试：Git Tag -> 版本文件字段 -> CLI --version -> Git Commit"""
        ver_spec = self.spec.versioning
        has_explicit_git_tag = "git_tag" in ver_spec.probe_order
        for strategy in ver_spec.probe_order:
            if strategy == "git_tag" and root_dir:
                v = self._probe_git_tag(root_dir)
                if v:
                    return v
            elif strategy == "git_head" and root_dir:
                if not has_explicit_git_tag and ver_spec.update_method != "git_pull":
                    v = self._probe_git_tag(root_dir)
                    if v:
                        return v
                v = self._probe_git_head(root_dir)
                if v:
                    return v
            elif strategy == "file_field" and root_dir:
                v = self._probe_version_files(root_dir, ver_spec.version_files, ver_spec.version_field)
                if v:
                    return v
            elif strategy == "cli_version" and exec_path:
                v = self._probe_cli_version(exec_path, ver_spec.cli_version_flag, root_dir)
                if v:
                    return v
        return ""

    @staticmethod
    def _probe_git_tag(root_dir: str) -> str:
        """探测本地 Git 仓库最近的 Tag（如 v2.6.1 或 v2.6.1-9-gc2e3865b）"""
        git_dir = os.path.join(root_dir, ".git")
        if not os.path.exists(git_dir):
            return ""
        try:
            out = subprocess.check_output(
                ["git", "describe", "--tags"],
                cwd=root_dir,
                stderr=subprocess.DEVNULL,
                timeout=3,
                creationflags=NO_WINDOW_FLAGS,
            )
            tag_ver = decode_console_bytes(out).strip()
            if tag_ver:
                return tag_ver
        except Exception:
            pass
        return ""

    @staticmethod
    def _probe_git_head(root_dir: str) -> str:
        git_dir = os.path.join(root_dir, ".git")
        if not os.path.exists(git_dir):
            return ""
        try:
            out = subprocess.check_output(
                ["git", "rev-parse", "--short", "HEAD"],
                cwd=root_dir,
                stderr=subprocess.STDOUT,
                timeout=3,
                creationflags=NO_WINDOW_FLAGS,
            )
            sha = decode_console_bytes(out).strip()
            if sha:
                return f"git@{sha}"
        except Exception:
            pass
        return ""

    @staticmethod
    def _lookup_version_field(data: Any, field: str, allow_toml_project: bool = False) -> str:
        """从嵌套字典中提取版本字段（支持点分路径与 pyproject.toml 常见结构）"""
        if not isinstance(data, dict):
            return ""
        if field in data and data[field] not in (None, ""):
            return str(data[field]).strip()
        if "." in field:
            cur: Any = data
            for part in field.split("."):
                if isinstance(cur, dict) and part in cur:
                    cur = cur[part]
                else:
                    cur = None
                    break
            if cur not in (None, ""):
                return str(cur).strip()
        if allow_toml_project and field == "version":
            for path in (("project", "version"), ("tool", "poetry", "version")):
                cur = data
                for part in path:
                    cur = cur.get(part) if isinstance(cur, dict) else None
                if cur not in (None, ""):
                    return str(cur).strip()
        return ""

    @classmethod
    def _probe_version_files(cls, root_dir: str, files: List[str], field: str) -> str:
        for rel in files:
            fpath = os.path.join(root_dir, rel)
            if not os.path.isfile(fpath):
                continue
            try:
                ext = os.path.splitext(fpath)[1].lower()
                if ext == ".toml":
                    with open(fpath, "rb") as fb:
                        raw_bytes = fb.read()
                    try:
                        import tomllib  # Python 3.11+
                        data = tomllib.loads(raw_bytes.decode("utf-8", errors="ignore"))
                        val = cls._lookup_version_field(data, field, allow_toml_project=True)
                        if val:
                            return val
                    except ImportError:
                        text = raw_bytes.decode("utf-8", errors="ignore")
                        m = re.search(rf'^\s*{re.escape(field)}\s*=\s*["\']([^"\']+)["\']', text, re.MULTILINE)
                        if m:
                            return m.group(1).strip()
                    continue

                with open(fpath, "r", encoding="utf-8", errors="ignore") as f:
                    if ext == ".json":
                        val = cls._lookup_version_field(json.load(f), field)
                        if val:
                            return val
                    elif ext in (".yml", ".yaml"):
                        val = cls._lookup_version_field(yaml.safe_load(f), field)
                        if val:
                            return val
                    elif ext == ".py":
                        content = f.read()
                        m = re.search(
                            rf'^\s*(?:{re.escape(field)}|__version__|VERSION)\s*=\s*["\']([^"\']+)["\']',
                            content,
                            re.MULTILINE,
                        )
                        if m:
                            return m.group(1).strip()
                    else:
                        for line in f:
                            cleaned = line.strip()
                            if not cleaned or cleaned.startswith("#") or (cleaned.startswith("[") and cleaned.endswith("]")):
                                continue
                            return cleaned[:40]
            except Exception:
                continue
        return ""

    @staticmethod
    def _probe_cli_version(exec_path: str, flag: str, root_dir: str = "") -> str:
        if not exec_path or not os.path.isfile(exec_path):
            return ""

        from gab.core.win_utils import is_gui_executable
        if is_gui_executable(exec_path):
            return ""

        ext = os.path.splitext(exec_path)[1].lower()
        if ext in (".bat", ".cmd", ".ahk", ".lnk"):
            return ""
        try:
            cwd = root_dir if (root_dir and os.path.exists(root_dir)) else os.path.dirname(exec_path)
            if ext == ".py":
                from gab.core.win_utils import resolve_python_executable
                cmd = [resolve_python_executable(prefer_windowless=False), exec_path, flag]
            else:
                cmd = [exec_path, flag]
            res = subprocess.run(cmd, cwd=cwd, capture_output=True, timeout=4, creationflags=NO_WINDOW_FLAGS)
            out = decode_console_bytes(res.stdout or res.stderr or b"").strip()
            m = re.search(r"v?(\d+\.\d+(?:\.\d+)?)", out)
            if m:
                return "v" + m.group(1)
        except Exception:
            pass
        return ""


# -------------------------------------------------------------------------
# 4. 内置通用基础适配器 & YAML 声明式扩展适配器
# -------------------------------------------------------------------------
GENERIC_BUILTIN_YAML = """# ==============================================================================
# GAB 内置通用标准脚本适配器 (Built-in Generic Script Adapter)
# 零黑箱、全通用基准实现，适用于任意 .exe / .py / .bat / .cmd / .ahk 脚本
# ==============================================================================
adapter_id: "generic"
name: "通用标准脚本适配器"
version: "1.0.0"
author: "GAB Core"
description: "零黑箱通用基准适配器：通过标准进程管道、--help 参数探测、可选外部日志及 Git/版本文件探测适配任意脚本。"

detection:
  signature_files: []
  cli_candidates: []
  gui_candidates: []
  script_extensions:
    - ".exe"
    - ".py"
    - ".bat"
    - ".cmd"
    - ".ahk"
  require_admin_hint: false

cli_parameters:
  default_args: ""
  supports_help_probe: true
  help_flags:
    - "--help"
    - "-h"
  presets: []
  flags: []

observation:
  default_external_log_path: ""
  candidate_log_paths:
    - "logs/*.log"
    - "*.log"
  log_encoding: "auto"
  complete_keywords: []
  blocked_keywords: []
  noise_keywords: []
  default_watchdog:
    max_duration_minutes: 45
    log_idle_minutes: 10
    min_runtime_seconds: 5
    on_stuck_policy: "terminate_and_next"
    max_retries: 1

config_schema:
  supports_schema_edit: false
  config_files: []

versioning:
  probe_order:
    - "git_tag"
    - "file_field"
    - "cli_version"
    - "git_head"
  version_files:
    - "version.txt"
    - "package.json"
  version_field: "version"
  cli_version_flag: "--version"
  update_method: "github_release"
  github_repo: ""
  branch: "main"

runtime:
  execution_mode: "auto"
  associated_processes: []
"""


class GenericScriptAdapter(BaseAdapter):
    """内置通用基准适配器 (零硬编码、零特定脚本黑箱)"""

    is_builtin = True

    def __init__(self):
        spec = AdapterSpec(**yaml.safe_load(GENERIC_BUILTIN_YAML))
        super().__init__(spec=spec, raw_yaml=GENERIC_BUILTIN_YAML, file_path="(builtin)")

    def match_directory(self, root_dir: str) -> Dict[str, Any]:
        if not root_dir or not os.path.exists(root_dir):
            return {
                "matched": False,
                "score": 0,
                "matched_signatures": [],
                "total_signatures": [],
                "found_cli_executables": [],
                "found_gui_executables": [],
                "diagnostics": f"目录不存在: {root_dir}",
            }
        cli_p, gui_p = self._discover_generic_entries(root_dir)
        matched = bool(cli_p or gui_p)
        return {
            "matched": matched,
            "score": 1 if matched else 0,
            "matched_signatures": [],
            "total_signatures": [],
            "found_cli_executables": [cli_p] if cli_p else [],
            "found_gui_executables": [gui_p] if gui_p else [],
            "diagnostics": f"通用扫描发现可执行入口: {os.path.basename(cli_p)}" if matched else "未在该目录发现常见可执行入口 (.exe / .py / .bat / .cmd / .ahk)。",
        }


class YamlDeclarativeAdapter(BaseAdapter):
    """基于 YAML 规范文件实例化的数据驱动适配器"""

    is_builtin = False

    def __init__(self, spec: AdapterSpec, raw_yaml: str, file_path: str):
        super().__init__(spec=spec, raw_yaml=raw_yaml, file_path=file_path)

