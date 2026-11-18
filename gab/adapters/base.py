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

from gab.core.win_utils import GENERIC_SHELL_EXES, NO_WINDOW_FLAGS, decode_console_bytes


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


class AdapterConfigSchemaSpec(BaseModel):
    """目标[4] 通用配置映射契约"""
    supports_schema_edit: bool = False
    config_files: List[AdapterConfigFileSpec] = Field(default_factory=list)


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
def parse_cli_help_text(help_text: str) -> List[Dict[str, Any]]:
    """通用命令行 --help 文本解析器，兼容 argparse、CLI11、GNU 等常见格式"""
    results: List[Dict[str, Any]] = []
    if not help_text:
        return results

    lines = help_text.strip().splitlines()
    i = 0
    while i < len(lines):
        line = lines[i]
        m = re.match(
            r'^\s*(-[a-zA-Z0-9](?:\s+<[^>]+>|\s+\[[^\]]+\]|\s+[A-Za-z0-9_]+)?)?(?:,\s*)?(--[a-zA-Z0-9_\-]+(?:\s+<[^>]+>|\s+\[[^\]]+\]|\s+[A-Za-z0-9_]+)?)?(.*)$',
            line
        )
        if m and (m.group(1) or m.group(2)):
            short_part = (m.group(1) or "").strip()
            long_part = (m.group(2) or "").strip()
            desc = (m.group(3) or "").strip()

            if not desc:
                desc_lines = []
                while i + 1 < len(lines):
                    next_l = lines[i + 1]
                    if not next_l.strip():
                        if desc_lines:
                            break
                        i += 1
                        continue
                    if re.match(r'^\s*-[a-zA-Z0-9-]', next_l):
                        break
                    desc_lines.append(next_l.strip())
                    i += 1
                desc = " ".join(desc_lines)
            else:
                while i + 1 < len(lines):
                    next_l = lines[i + 1]
                    if next_l.strip() and not re.match(r'^\s*-[a-zA-Z0-9-]', next_l) and len(next_l) - len(next_l.lstrip()) >= 6:
                        desc += " " + next_l.strip()
                        i += 1
                    else:
                        break

            s_flag = short_part.split()[0] if short_part else ""
            l_flag = long_part.split()[0] if long_part else ""
            flag_to_use = s_flag or l_flag
            display_title = (short_part + (", " if short_part and long_part else "") + long_part).strip()

            if flag_to_use:
                results.append({
                    "short": s_flag,
                    "long": l_flag,
                    "flag": flag_to_use,
                    "display": display_title,
                    "desc": desc or "命令行参数",
                    "recommended": False,
                })
        i += 1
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
            "supports_schema_edit": self.spec.config_schema.supports_schema_edit,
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
        gui_exec = match_res["found_gui_executables"][0] if match_res["found_gui_executables"] else cli_exec

        # 若适配器声明未命中具体候选文件，回退到通用入口发现
        if not cli_exec:
            cli_exec, gui_exec = self._discover_generic_entries(norm_dir)

        ext_log = self._discover_default_external_log(norm_dir)
        ver = self.probe_version(norm_dir, cli_exec or gui_exec)
        cli_meta = self.inspect_cli_options(cli_exec or gui_exec, norm_dir, run_probe=True)

        features: List[str] = []
        if match_res["matched_signatures"]:
            features.append(f"命中特征: {', '.join(match_res['matched_signatures'])}")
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
    def inspect_cli_options(self, exec_path: str = "", root_dir: str = "", run_probe: bool = False) -> Dict[str, Any]:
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

        raw_help = ""
        dynamic_options: List[Dict[str, Any]] = []

        if run_probe and self.spec.cli_parameters.supports_help_probe and exec_path and os.path.isfile(exec_path):
            raw_help = self._run_help_probe(exec_path, root_dir)
            if raw_help:
                dynamic_options = parse_cli_help_text(raw_help)

        declared_options: List[Dict[str, Any]] = []
        for fl in self.spec.cli_parameters.flags:
            disp = f"{fl.flag}, {fl.alias}".strip(", ") if fl.alias else fl.flag
            if fl.takes_value and fl.value_hint:
                disp = f"{disp} {fl.value_hint}"
            declared_options.append({
                "flag": fl.flag,
                "short": fl.flag if fl.flag.startswith("-") and not fl.flag.startswith("--") else "",
                "long": fl.alias or (fl.flag if fl.flag.startswith("--") else ""),
                "display": disp,
                "desc": fl.description or fl.label or "适配器声明参数",
                "recommended": fl.recommended,
            })

        merged: List[Dict[str, Any]] = []
        seen = set()
        for opt in declared_options + dynamic_options:
            key = opt.get("flag") or opt.get("short") or opt.get("long")
            if key and key not in seen:
                seen.add(key)
                merged.append(opt)

        presets = [p.model_dump() for p in self.spec.cli_parameters.presets]
        return {
            "success": True,
            "adapter_id": self.adapter_id,
            "adapter_name": self.name,
            "exec_path": exec_path,
            "presets": presets,
            "options": merged,
            "raw_help": raw_help,
        }

    def _run_help_probe(self, exec_path: str, root_dir: str = "") -> str:
        """支持命令行帮助的可执行程序探测（仅在显式触发探测时调用，超时 4 秒）"""
        if not exec_path or not os.path.isfile(exec_path):
            return ""

        ext = os.path.splitext(exec_path)[1].lower()
        if ext in (".bat", ".cmd", ".ahk", ".lnk"):
            return ""

        cwd = root_dir if (root_dir and os.path.exists(root_dir)) else os.path.dirname(exec_path)
        for hflag in self.spec.cli_parameters.help_flags:
            try:
                if ext == ".py":
                    from gab.core.win_utils import resolve_python_executable
                    cmd = [resolve_python_executable(prefer_windowless=False), exec_path, hflag]
                else:
                    cmd = [exec_path, hflag]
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
            "takeover_mode": self.get_takeover_mode(tool),
            "associated_processes": [p.lower() for p in self.get_associated_processes(tool)],
        }

    # --- 目标 4：通用配置映射契约 ---
    def read_config(self, tool: Any) -> Dict[str, Any]:
        """读取适配器关联配置或返回标准契约摘要"""
        return {
            "adapter_id": self.adapter_id,
            "adapter_name": self.name,
            "adapter_version": self.spec.version,
            "schema_supported": self.spec.config_schema.supports_schema_edit,
            "description": self.spec.description,
            "config_files": [cf.model_dump() for cf in self.spec.config_schema.config_files],
            "observation": self.spec.observation.model_dump(),
            "cli_parameters": self.spec.cli_parameters.model_dump(),
        }

    def write_config(self, tool: Any, payload: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "success": False,
            "error": f"适配器 [{self.name}] 当前未启用结构化配置文件写入能力",
        }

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

