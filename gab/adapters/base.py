# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 统一脚本适配器核心基类 (Adapter Base)

职责边界：
- 契约模型定义拆分为 gab.adapters.schema
- CLI --help 文本解析拆分为 gab.adapters.help_parser
- 本地版本探测辅助拆分为 gab.adapters.version_probe
- 内置通用/YAML 适配器实现拆分为 gab.adapters.builtin
本模块保留 BaseAdapter 标准运行时接口并统一向后导出核心符号。
"""

import glob
import json
import os
import re
import subprocess
from abc import ABC
from typing import Any, Dict, List, Optional, Tuple

import yaml

from gab.adapters.help_parser import parse_cli_help_text
from gab.adapters.schema import AdapterSpec
from gab.adapters.version_probe import probe_cli_version, probe_tool_version
from gab.core.win_utils import (
    GENERIC_SHELL_EXES, NO_WINDOW_FLAGS, decode_console_bytes,
    is_gui_executable, is_path_inside_local_tools,
    resolve_tool_executable_path, resolve_tool_python, resolve_tool_root_dir,
    run_safe_cli_probe, to_portable_tool_root_dir, to_portable_tool_subpath,
)


class BaseAdapter(ABC):
    """所有脚本适配器必须实现的统一运行时接口"""

    is_builtin: bool = False
    is_user_override: bool = False
    is_deletable: bool = False
    delete_action: str = "none"
    source_layer: str = "builtin"
    catalog_version: str = ""
    catalog_sha256: str = ""

    def __init__(self, spec: AdapterSpec, raw_yaml: str = "", file_path: str = ""):
        self.spec = spec
        self.raw_yaml = raw_yaml
        self.file_path = file_path
        self.is_builtin: bool = type(self).is_builtin
        self.is_user_override: bool = False
        self.is_deletable: bool = False
        self.delete_action: str = "none"
        self.source_layer: str = "builtin" if self.is_builtin else "local"
        self.catalog_version: str = ""
        self.catalog_sha256: str = ""

    @property
    def adapter_id(self) -> str:
        return self.spec.adapter_id

    @property
    def name(self) -> str:
        return self.spec.name

    @staticmethod
    def _tool_field(tool: Optional[Any], attr: str, default: Any = "") -> Any:
        if tool is None:
            return default
        if hasattr(tool, attr):
            val = getattr(tool, attr, default)
            return default if val is None else val
        if isinstance(tool, dict):
            val = tool.get(attr, default)
            return default if val is None else val
        return default

    def get_summary(self) -> Dict[str, Any]:
        return {
            "adapter_id": self.spec.adapter_id,
            "name": self.spec.name,
            "version": self.spec.version,
            "author": self.spec.author,
            "description": self.spec.description,
            "has_cli_flags": len(self.spec.cli_parameters.flags) > 0,
            "supports_help_probe": self.spec.cli_parameters.supports_help_probe,
            "supports_schema_edit": self.spec.config_schema.supports_schema_edit,
            "has_config_files": len(self.spec.config_schema.config_files) > 0,
            "has_task_sequence": len(self.spec.config_schema.task_sequences) > 0,
            "execution_mode": self.get_execution_mode(),
            "takeover_mode": self.get_takeover_mode(),
            "web_enabled": bool(self.spec.web_service and self.spec.web_service.enabled),
            "web_launch_mode": self.get_web_launch_mode(),
            "web_single_instance": self.is_web_single_instance(),
            "is_builtin": self.is_builtin,
            "is_user_override": self.is_user_override,
            "is_deletable": self.is_deletable,
            "delete_action": self.delete_action,
            "source_layer": self.source_layer,
            "catalog_version": self.catalog_version,
            "min_gab_version": self.spec.min_gab_version,
            "tags": list(self.spec.tags or []),
            "github_repo": self.spec.versioning.github_repo,
            "update_method": self.spec.versioning.update_method,
            "installable": bool(self.spec.versioning.installable and self.spec.versioning.github_repo.strip()),
            "default_install_folder": self.spec.versioning.default_install_folder,
            "install_notes": self.spec.versioning.install_notes,
            "cli_presets": [p.model_dump() for p in self.spec.cli_parameters.presets],
            "cli_options": self._serialize_declared_cli_options(),
        }

    def get_detail(self) -> Dict[str, Any]:
        data = self.spec.model_dump()
        data["is_builtin"] = self.is_builtin
        data["is_user_override"] = self.is_user_override
        data["is_deletable"] = self.is_deletable
        data["delete_action"] = self.delete_action
        data["source_layer"] = self.source_layer
        data["catalog_version"] = self.catalog_version
        data["catalog_sha256"] = self.catalog_sha256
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
            return self.spec.web_service.single_instance
        return True

    def get_window_title_hints(self) -> List[str]:
        """获取原生 GUI 窗口接管时的窗口标题关键词列表"""
        if self.spec.runtime and self.spec.runtime.window_title_hints:
            return [h.strip() for h in self.spec.runtime.window_title_hints if h.strip()]
        return []

    def get_takeover_mode(self, tool: Optional[Any] = None) -> str:
        """解析适配器/工具的前端接管模式: webui | native_window | none | auto"""
        raw = (self.spec.runtime.takeover_mode if self.spec.runtime else "auto") or "auto"
        norm = raw.strip().lower()
        if norm in ("webui", "native_window", "none"):
            return norm

        if tool is not None:
            web_url = str(self._tool_field(tool, "web_ui_url", "") or "").strip()
            if (self.spec.web_service and self.spec.web_service.enabled) or web_url:
                return "webui"
            gui_exec = str(self._tool_field(tool, "gui_exec_path", "") or "").strip()
            cli_exec = str(self._tool_field(tool, "cli_exec_path", "") or "").strip()
            if (self.spec.detection and self.spec.detection.gui_candidates) or gui_exec or cli_exec:
                return "native_window"
            return "none"

        if self.spec.web_service and self.spec.web_service.enabled:
            return "webui"
        if self.spec.detection and self.spec.detection.gui_candidates:
            return "native_window"
        return "auto"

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

        resolved_exec = resolve_tool_executable_path(cli_exec or gui_exec, root_dir)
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

        resolved_exec = resolve_tool_executable_path(exec_path, root_dir) if exec_path else ""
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

        if self.get_execution_mode(tool) == "gui_observe":
            return False, "skipped_gui_mode", "适配器为纯 GUI 观测模式 (gui_observe)，已跳过 --help 探测"
        return True, "ok", ""

    def requires_game_env(self) -> bool:
        """运行该工具时是否联动所属游戏/模拟器的前置启动与后置清理"""
        return self.spec.runtime.requires_game_env if self.spec.runtime else True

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

        port: Optional[int] = ws.default_port if 1 <= (ws.default_port or 0) <= 65535 else None
        if ws.port_config_path and root_dir:
            try:
                from gab.adapters.config_engine import resolve_safe_tool_path
                cfg_path = resolve_safe_tool_path(root_dir, ws.port_config_path)
            except ValueError:
                cfg_path = ""
            if cfg_path and os.path.isfile(cfg_path):
                try:
                    with open(cfg_path, "r", encoding="utf-8-sig") as f:
                        cfg_data = yaml.safe_load(f) if cfg_path.lower().endswith((".yml", ".yaml")) else json.load(f)
                    if ws.enabled_config_field and self._read_dotted_field(cfg_data, ws.enabled_config_field) is False:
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
        resolved_root = resolve_tool_root_dir(root_dir)
        if not resolved_root or not os.path.exists(resolved_root):
            return {
                "matched": False,
                "score": 0,
                "matched_signatures": [],
                "found_cli_executables": [],
                "found_gui_executables": [],
                "diagnostics": f"目录不存在: {root_dir}",
            }
        root_dir = resolved_root

        det = self.spec.detection
        matched_sigs = [sig for sig in det.signature_files if os.path.exists(os.path.join(root_dir, sig))]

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
        norm_dir = resolve_tool_root_dir(root_dir)
        if os.path.isfile(norm_dir):
            norm_dir = os.path.dirname(norm_dir)
        if not norm_dir or not os.path.exists(norm_dir):
            return {"valid": False, "error": f"目录不存在: {norm_dir or root_dir}"}

        match_res = self.match_directory(norm_dir)
        cli_exec = match_res["found_cli_executables"][0] if match_res["found_cli_executables"] else ""
        gui_exec = match_res["found_gui_executables"][0] if match_res["found_gui_executables"] else ""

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

        web_url, _ = self.resolve_web_service_endpoint(norm_dir)
        if web_url:
            features.append(f"Web 服务 ({web_url})")
        elif self.spec.web_service and self.spec.web_service.enabled:
            features.append("Web 服务 (配置中未启用)")

        is_portable = is_path_inside_local_tools(norm_dir)
        out_root_dir = to_portable_tool_root_dir(norm_dir) if is_portable else norm_dir
        out_cli_exec = to_portable_tool_subpath(cli_exec, norm_dir) if (is_portable and cli_exec) else cli_exec
        out_gui_exec = to_portable_tool_subpath(gui_exec, norm_dir) if (is_portable and gui_exec) else gui_exec
        out_ext_log = to_portable_tool_subpath(ext_log, norm_dir) if (is_portable and ext_log) else ext_log

        return {
            "valid": True,
            "adapter_id": self.adapter_id,
            "adapter_name": self.name,
            "execution_mode": exec_mode,
            "root_dir": out_root_dir,
            "resolved_root_dir": norm_dir,
            "is_portable": is_portable,
            "name": os.path.basename(norm_dir),
            "cli_exec_path": out_cli_exec,
            "cli_args": self.spec.cli_parameters.default_args,
            "gui_exec_path": out_gui_exec,
            "gui_args": self.spec.cli_parameters.gui_default_args,
            "web_ui_url": web_url,
            "takeover_mode": self.get_takeover_mode({
                "web_ui_url": web_url,
                "gui_exec_path": gui_exec,
                "cli_exec_path": cli_exec,
            }),
            "external_log_path": out_ext_log,
            "github_repo": self.spec.versioning.github_repo,
            "update_method": self.spec.versioning.update_method,
            "current_version": ver or "未知",
            "require_admin": self.spec.detection.require_admin_hint,
            "default_watchdog": self.spec.observation.default_watchdog.model_dump() if self.spec.observation and self.spec.observation.default_watchdog else None,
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
        for pname in ("main.py", "run.py", "app.py", "start.py", "start.bat", "run.bat", "start.cmd", "run.cmd"):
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
        if obs.default_external_log_path and os.path.exists(os.path.join(root_dir, obs.default_external_log_path)):
            return obs.default_external_log_path
        for cand in obs.candidate_log_paths:
            if "*" in cand:
                if glob.glob(os.path.join(root_dir, cand)):
                    return cand
            elif os.path.exists(os.path.join(root_dir, cand)):
                return cand
        return obs.default_external_log_path or ""

    def _serialize_declared_cli_options(self) -> List[Dict[str, Any]]:
        """序列化适配器静态声明的 CLI 参数（自动去重相同短/长标志并保留完整中文标签与默认值元数据）"""
        declared_options: List[Dict[str, Any]] = []
        for fl in self.spec.cli_parameters.flags:
            flag = (fl.flag or "").strip()
            alias = (fl.alias or "").strip()
            if alias == flag:
                alias = ""
            disp = f"{flag}, {alias}" if (flag and alias) else (flag or alias)
            if fl.takes_value and fl.value_hint:
                disp = f"{disp} {fl.value_hint}".strip()
            short_flag = (
                flag
                if flag.startswith("-") and not flag.startswith("--")
                else (alias if alias.startswith("-") and not alias.startswith("--") else "")
            )
            long_flag = (
                alias
                if alias.startswith("--")
                else (flag if flag.startswith("--") else "")
            )
            declared_options.append({
                "kind": "option",
                "flag": flag or alias,
                "short": short_flag,
                "long": long_flag,
                "takes_value": fl.takes_value,
                "value_hint": fl.value_hint or "",
                "display": disp,
                "label": fl.label or "",
                "desc": fl.description or fl.label or "适配器声明参数",
                "recommended": fl.recommended,
                "default": fl.default,
                "source": "adapter",
            })
        return declared_options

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
        root_dir = resolve_tool_root_dir(root_dir)

        if not exec_path and root_dir and os.path.exists(root_dir):
            for cand in self.spec.detection.cli_candidates:
                p = os.path.join(root_dir, cand)
                if os.path.exists(p):
                    exec_path = p
                    break
            if not exec_path:
                exec_path, _ = self._discover_generic_entries(root_dir)

        resolved_exec = resolve_tool_executable_path(exec_path, root_dir) if exec_path else ""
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
        elif allowed:
            if not resolved_exec or not os.path.isfile(resolved_exec):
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

        declared_options = self._serialize_declared_cli_options()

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
            "supports_help_probe": self.spec.cli_parameters.supports_help_probe,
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
        resolved_exec = resolve_tool_executable_path(exec_path, root_dir) if exec_path else ""
        if not resolved_exec or not os.path.isfile(resolved_exec) or is_gui_executable(resolved_exec):
            return ""

        ext = os.path.splitext(resolved_exec)[1].lower()
        if ext in (".bat", ".cmd", ".ahk", ".lnk"):
            return ""

        resolved_root = resolve_tool_root_dir(root_dir)
        cwd = resolved_root if (resolved_root and os.path.exists(resolved_root)) else os.path.dirname(resolved_exec)
        for hflag in self.spec.cli_parameters.help_flags:
            cmd = (
                [resolve_tool_python(resolved_root, prefer_windowless=False), resolved_exec, hflag]
                if ext == ".py"
                else [resolved_exec, hflag]
            )
            _, out = run_safe_cli_probe(
                cmd,
                cwd=cwd,
                timeout=4,
                check_target=resolved_exec,
                run_fn=subprocess.run,
                is_gui_fn=is_gui_executable,
            )
            if out:
                return out
        return ""

    # --- 目标 3：状态感知与外部日志定位 ---
    def resolve_log_targets(self, tool: Any) -> List[str]:
        """解析需要增量追踪的外部日志文件路径；未配置时返回空列表走控制台管道"""
        root_dir = resolve_tool_root_dir(str(self._tool_field(tool, "root_dir", "") or ""))
        configured = str(self._tool_field(tool, "external_log_path", "") or "").strip()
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
                    key=os.path.getmtime,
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
        norm_root = resolve_tool_root_dir(root_dir) if root_dir else ""
        for k, v in (self.spec.runtime.env or {}).items():
            if not k:
                continue
            val = v or ""
            if "{root_dir}" in val:
                val = os.path.normpath(val.replace("{root_dir}", norm_root)) if norm_root else val.replace("{root_dir}", "")
            env[k] = val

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
                p = str(self._tool_field(tool, attr, "") or "")
                if p:
                    b = os.path.basename(p)
                    if b and b.lower().endswith(".exe") and b not in procs:
                        procs.append(b)
        return procs

    def get_process_hints(self, tool: Optional[Any] = None) -> List[str]:
        """获取适配器声明的进程命令行关键词提示（统一小写，严禁从卡片参数乱切 token）"""
        hints = set()
        for h in (self.spec.runtime.process_hints or []):
            cleaned = (h or "").strip().lower()
            if cleaned:
                hints.add(cleaned)
        return sorted(hints)

    def extract_process_signature(self, tool: Any) -> Dict[str, Any]:
        """提取该工具面向全局系统进程扫描器的完整指纹特征 (Single Source of Truth)"""
        t_id = str(self._tool_field(tool, "id", "") or "")
        t_name = str(self._tool_field(tool, "name", "脚本") or "脚本")
        adapter_id = str(self._tool_field(tool, "adapter_id", "generic") or "generic")
        root_dir = resolve_tool_root_dir(str(self._tool_field(tool, "root_dir", "") or ""))
        root_norm = os.path.normcase(os.path.abspath(root_dir)) if root_dir else ""
        root_posix = root_norm.replace("\\", "/") if root_norm else ""

        entry_paths_norm: List[str] = []
        entry_rel_posix: List[str] = []
        primary_exe_names: List[str] = []

        for attr in ("cli_exec_path", "gui_exec_path"):
            raw = str(self._tool_field(tool, attr, "") or "").strip()
            if not raw:
                continue
            resolved = raw if os.path.isabs(raw) else (os.path.join(root_dir, raw) if root_dir else raw)
            resolved_posix = os.path.normcase(os.path.abspath(resolved)).replace("\\", "/")
            if resolved_posix not in entry_paths_norm:
                entry_paths_norm.append(resolved_posix)

            rel_posix = re.sub(r"^(?:\./)+", "", raw.replace("\\", "/")).lower()
            if root_dir and os.path.isabs(raw):
                try:
                    rel_posix = re.sub(r"^(?:\./)+", "", os.path.relpath(raw, root_dir).replace("\\", "/")).lower()
                except ValueError:
                    pass
            if rel_posix and not rel_posix.startswith("..") and rel_posix not in entry_rel_posix:
                entry_rel_posix.append(rel_posix)

            bname = os.path.basename(raw).lower()
            if bname and bname.endswith(".exe") and bname not in GENERIC_SHELL_EXES and bname not in primary_exe_names:
                primary_exe_names.append(bname)

        web_ports: List[int] = []
        configured_web_port: Optional[int] = None
        raw_web_url = str(self._tool_field(tool, "web_ui_url", "") or "").strip()
        if raw_web_url:
            from urllib.parse import urlsplit
            try:
                parsed_u = urlsplit(raw_web_url if "://" in raw_web_url else f"http://{raw_web_url}")
                if parsed_u.port and 1 <= parsed_u.port <= 65535:
                    configured_web_port = parsed_u.port
                    web_ports.append(parsed_u.port)
            except Exception:
                pass
        raw_cli_args = str(self._tool_field(tool, "cli_args", "") or "")
        if raw_cli_args:
            m_cli = re.search(r"(?:--port|-p)(?:=|\s+)(\d+)", raw_cli_args)
            if m_cli:
                cp = int(m_cli.group(1))
                if 1 <= cp <= 65535:
                    configured_web_port = configured_web_port or cp
                    if cp not in web_ports:
                        web_ports.append(cp)
        for dp in self.get_detect_ports():
            if dp > 0 and dp not in web_ports:
                web_ports.append(dp)
        if self.spec.web_service and self.spec.web_service.default_port > 0:
            dp = self.spec.web_service.default_port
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
    def read_config(self, tool: Any, instance_id: str = "", sequence_key: str = "") -> Dict[str, Any]:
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

    # --- 目标 5：通用本地版本探测 ---
    def probe_version(self, root_dir: str = "", exec_path: str = "") -> str:
        """按 probe_order 依次尝试：Git Tag -> 版本文件字段 -> CLI --version -> Git Commit"""
        return probe_tool_version(
            self.spec.versioning,
            root_dir=root_dir,
            exec_path=exec_path,
            cli_probe_fn=self._probe_cli_version,
        )

    @staticmethod
    def _probe_cli_version(exec_path: str, flag: str, root_dir: str = "") -> str:
        return probe_cli_version(
            exec_path,
            flag,
            root_dir=root_dir,
            run_fn=subprocess.run,
            is_gui_fn=is_gui_executable,
        )


# 向后兼容导入：保留原有从 gab.adapters.base 导入内置实现类的路径
from gab.adapters.builtin import GenericScriptAdapter, YamlDeclarativeAdapter  # noqa: E402, F401
