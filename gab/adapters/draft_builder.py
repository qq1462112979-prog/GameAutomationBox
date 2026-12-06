# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 本地目录探测驱动的适配器 YAML 草稿生成器

职责：
1. 复用 ToolInspector.inspect_directory()（PE 头判定、execution_mode 推导、--help 参数抽取、版本探测）
   以及只读本地文件/Git 线索，为适配器编写者生成可直接进入编辑器人工校对的预填 YAML 草稿；
2. 不直接向 data/adapters/ 落盘，确保半成品草稿不污染正式适配器列表。
"""

import os
import re
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import yaml

from gab.adapters.base import BaseAdapter, YamlDeclarativeAdapter
from gab.adapters.schema import SAFE_ADAPTER_ID_RE as _SAFE_ADAPTER_ID_RE
from gab.adapters.schema import AdapterSpec
from gab.core.win_utils import (
    NO_WINDOW_FLAGS,
    decode_console_bytes,
    is_gui_executable,
    resolve_tool_executable_path,
    resolve_tool_root_dir,
)

_GITHUB_REPO_RE = re.compile(r"github\.com[:/]([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?/?$", re.IGNORECASE)
_GENERIC_PY_ENTRY_NAMES = frozenset({"main.py", "run.py", "app.py", "start.py", "cli.py"})
_IGNORED_CONFIG_NAMES = frozenset({
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "jsconfig.json",
    "pyproject.toml",
    "poetry.lock",
    "pipfile.lock",
})
_IGNORED_EXE_TOKENS = ("unins", "setup", "update", "updater", "installer", "crashhandler", "vc_redist")
_MAX_DRAFT_FLAGS = 25


def normalize_adapter_id(raw_id: str) -> str:
    """将用户输入规范化为合法 adapter_id"""
    clean_id = (raw_id or "").strip().lower()
    return "".join(ch if (ch.isalnum() or ch in ("_", "-")) else "_" for ch in clean_id).strip("_-")


def _to_rel_posix(path: str, root_dir: str) -> str:
    if not path:
        return ""
    try:
        rel = os.path.relpath(path, root_dir).replace("\\", "/")
    except ValueError:
        return os.path.basename(path)
    if rel.startswith(".."):
        return os.path.basename(path)
    return rel[2:] if rel.startswith("./") else rel


def _probe_git_remote_repo(root_dir: str) -> Tuple[str, str]:
    """只读探测本地 Git 仓库的 GitHub owner/repo 与当前分支"""
    if not os.path.exists(os.path.join(root_dir, ".git")):
        return "", ""
    github_repo = ""
    branch = ""
    try:
        out_url = subprocess.check_output(
            ["git", "config", "--get", "remote.origin.url"],
            cwd=root_dir,
            stderr=subprocess.DEVNULL,
            timeout=3,
            creationflags=NO_WINDOW_FLAGS,
        )
        remote_url = decode_console_bytes(out_url).strip()
        m_repo = _GITHUB_REPO_RE.search(remote_url)
        if m_repo:
            github_repo = m_repo.group(1)
    except Exception:
        pass

    try:
        out_branch = subprocess.check_output(
            ["git", "rev-parse", "--abbrev-ref", "HEAD"],
            cwd=root_dir,
            stderr=subprocess.DEVNULL,
            timeout=3,
            creationflags=NO_WINDOW_FLAGS,
        )
        raw_branch = decode_console_bytes(out_branch).strip()
        if raw_branch and raw_branch != "HEAD":
            branch = raw_branch
    except Exception:
        pass

    return github_repo, branch


def _scan_directory_clues(root_dir: str) -> Dict[str, Any]:
    """只读扫描目录中的可执行入口、PE 属性、候选配置文件与版本文件线索"""
    cli_candidates: List[str] = []
    gui_candidates: List[str] = []
    associated_processes: List[str] = []
    candidate_configs: List[str] = []
    found_version_files: List[str] = []

    try:
        top_names = sorted(os.listdir(root_dir))
    except Exception:
        top_names = []

    def _add_unique(target: List[str], val: str) -> None:
        if val and val not in target:
            target.append(val)

    for fname in top_names:
        fpath = os.path.join(root_dir, fname)
        if not os.path.isfile(fpath):
            continue
        low = fname.lower()
        ext = os.path.splitext(low)[1]

        if low in ("version.txt", "package.json", "pyproject.toml", "version"):
            _add_unique(found_version_files, fname)

        if ext == ".exe":
            if any(tok in low for tok in _IGNORED_EXE_TOKENS):
                continue
            _add_unique(associated_processes, fname)
            if is_gui_executable(fpath):
                _add_unique(gui_candidates, fname)
            else:
                _add_unique(cli_candidates, fname)
        elif ext in (".py", ".bat", ".cmd", ".ahk"):
            if low in _GENERIC_PY_ENTRY_NAMES or ext in (".bat", ".cmd"):
                _add_unique(cli_candidates, fname)

        if ext in (".json", ".yml", ".yaml", ".ini", ".toml") and low not in _IGNORED_CONFIG_NAMES:
            _add_unique(candidate_configs, fname)

    config_sub = os.path.join(root_dir, "config")
    if os.path.isdir(config_sub):
        try:
            for fname in sorted(os.listdir(config_sub)):
                fpath = os.path.join(config_sub, fname)
                if not os.path.isfile(fpath):
                    continue
                low = fname.lower()
                ext = os.path.splitext(low)[1]
                if ext in (".json", ".yml", ".yaml", ".ini", ".toml") and low not in _IGNORED_CONFIG_NAMES:
                    _add_unique(candidate_configs, f"config/{fname}")
        except Exception:
            pass

    github_repo, branch = _probe_git_remote_repo(root_dir)
    return {
        "cli_candidates": cli_candidates[:6],
        "gui_candidates": gui_candidates[:6],
        "associated_processes": associated_processes[:8],
        "candidate_configs": candidate_configs[:8],
        "found_version_files": found_version_files,
        "has_git": os.path.exists(os.path.join(root_dir, ".git")),
        "github_repo": github_repo,
        "branch": branch,
    }


def _convert_cli_options_to_flags(cli_options: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """将 ToolInspector --help 抽取结果转换为 AdapterCliFlagSpec 兼容字典列表"""
    flags: List[Dict[str, Any]] = []
    seen_flags = set()
    for opt in cli_options or []:
        if opt.get("kind") != "option":
            continue
        long_tok = str(opt.get("long") or "").strip()
        short_tok = str(opt.get("short") or "").strip()
        raw_flag = str(opt.get("flag") or "").strip()
        primary = long_tok or short_tok or raw_flag
        if not primary:
            continue
        if primary in ("--help", "-h", "--version", "-V") or short_tok in ("-h", "-V"):
            continue
        if primary in seen_flags:
            continue
        seen_flags.add(primary)

        alias = short_tok if (short_tok and short_tok != primary) else ""
        label = primary.lstrip("-").replace("-", " ").replace("_", " ").strip() or primary
        flags.append({
            "flag": primary,
            "alias": alias,
            "takes_value": bool(opt.get("takes_value")),
            "value_hint": str(opt.get("value_hint") or "").strip(),
            "label": label[:40],
            "description": str(opt.get("desc") or "").strip()[:160],
            "recommended": False,
            "default": False,
        })
        if len(flags) >= _MAX_DRAFT_FLAGS:
            break
    return flags


def _load_template_dict(template_path: Optional[Path], adapter_id: str, name: str, description: str) -> Dict[str, Any]:
    if template_path and template_path.exists():
        try:
            loaded = yaml.safe_load(template_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                loaded["adapter_id"] = adapter_id
                loaded["name"] = name
                loaded["description"] = description or str(loaded.get("description") or "")
                return loaded
        except Exception:
            pass
    return AdapterSpec(
        adapter_id=adapter_id,
        name=name,
        description=description or "标准声明式脚本适配器草稿",
    ).model_dump()


def _render_draft_yaml(
    spec_dict: Dict[str, Any],
    *,
    probed_dir: str = "",
    probe_summary: Optional[Dict[str, Any]] = None,
) -> str:
    dumped = yaml.safe_dump(spec_dict, allow_unicode=True, sort_keys=False, default_flow_style=False)
    if not probed_dir:
        header = (
            "# ==============================================================================\n"
            f"# GAB 适配器草稿: {spec_dict.get('name')} ({spec_dict.get('adapter_id')})\n"
            "# 基于标准模板生成，尚未保存入库；请按实际工具补全后点击「保存 YAML 规则」。\n"
            "# ==============================================================================\n"
        )
        return header + dumped

    summary = probe_summary or {}
    cand_cfgs = ", ".join(summary.get("candidate_configs") or []) or "未自动发现（请按需补充）"
    cli_msg = summary.get("cli_probe_message") or summary.get("cli_probe_status") or "未运行"
    header = (
        "# ==============================================================================\n"
        f"# GAB 适配器草稿（参考本地目录自动预填）: {spec_dict.get('name')} ({spec_dict.get('adapter_id')})\n"
        f"# 参考目录: {probed_dir}\n"
        f"# 推导执行模式: {summary.get('execution_mode', 'cli')} | 版本线索: {summary.get('current_version') or '未知'} | CLI 探测: {cli_msg}\n"
        f"# 候选配置文件参考: {cand_cfgs}\n"
        "#\n"
        "# [保存前人工核对清单]\n"
        "# 1. detection.signature_files : 请保留/补充该工具最具辨识度的核心文件，避免误匹配其他目录\n"
        "# 2. cli_parameters            : 核对 default_args、常用 presets 及未在 --help 中列出的隐式开关\n"
        "# 3. observation               : 补充 complete_keywords / blocked_keywords 与日志路径\n"
        "# 4. web_service               : 若工具自带 WebUI，补充 enabled / default_port / reclaim_ports\n"
        "# ==============================================================================\n"
    )
    return header + dumped


def build_adapter_draft(
    *,
    adapter_id: str,
    name: str = "",
    description: str = "",
    root_dir: str = "",
    existing_adapters: Optional[Dict[str, BaseAdapter]] = None,
    template_path: Optional[Path] = None,
) -> Dict[str, Any]:
    """
    生成适配器预填草稿（纯内存构建，不写入磁盘）：
    - 未传 root_dir 时：基于 template_adapter.yml 生成标准草稿；
    - 传入 root_dir 时：调用 ToolInspector.inspect_directory(root_dir, adapter_id='generic')
      并结合本地只读目录/Git 线索自动拼装预填 YAML。
    """
    clean_id = normalize_adapter_id(adapter_id)
    if not clean_id or not _SAFE_ADAPTER_ID_RE.match(clean_id):
        return {"success": False, "error": "适配器 ID 不能为空且必须以字母或数字开头（仅允许字母/数字/下划线/连字符）"}
    if clean_id == "generic":
        return {"success": False, "error": "generic 为系统保留 ID"}
    if existing_adapters and clean_id in existing_adapters:
        return {"success": False, "error": f"适配器 ID [{clean_id}] 已存在，请更换其他 ID"}

    raw_dir = (root_dir or "").strip().strip('"').strip("'")
    norm_dir = ""
    if raw_dir:
        norm_dir = resolve_tool_root_dir(raw_dir)
        if os.path.isfile(norm_dir):
            norm_dir = os.path.dirname(norm_dir)
        if not os.path.isdir(norm_dir):
            return {"success": False, "error": f"参考本地目录不存在: {norm_dir}"}

    clean_name = (name or "").strip() or (os.path.basename(norm_dir) if norm_dir else clean_id)
    clean_desc = (description or "").strip()

    if not norm_dir:
        draft_dict = _load_template_dict(template_path, clean_id, clean_name, clean_desc)
        spec = AdapterSpec(**draft_dict)
        normalized_dict = spec.model_dump()
        raw_yaml = _render_draft_yaml(normalized_dict)
        draft_adapter = YamlDeclarativeAdapter(spec=spec, raw_yaml=raw_yaml, file_path="(draft)")
        return {
            "success": True,
            "is_draft": True,
            "adapter_id": spec.adapter_id,
            "raw_yaml": raw_yaml,
            "adapter": draft_adapter.get_detail(),
            "probe_summary": {
                "probed": False,
                "root_dir": "",
                "manual_todo": [
                    "detection.signature_files（核心特征文件）",
                    "cli_parameters（默认参数与隐式开关）",
                    "observation（完成/阻塞关键词与日志路径）",
                    "web_service（本地 WebUI 端口契约）",
                ],
            },
        }

    from gab.adapters.tool_inspector import ToolInspector

    inspect_res = ToolInspector.inspect_directory(norm_dir, adapter_id="generic")
    if not inspect_res.get("valid"):
        return {"success": False, "error": inspect_res.get("error", "本地目录探测失败")}

    clues = _scan_directory_clues(norm_dir)
    cli_abs = resolve_tool_executable_path(str(inspect_res.get("cli_exec_path") or ""), norm_dir)
    gui_abs = resolve_tool_executable_path(str(inspect_res.get("gui_exec_path") or ""), norm_dir)
    cli_rel = _to_rel_posix(cli_abs, norm_dir)
    gui_rel = _to_rel_posix(gui_abs, norm_dir)

    cli_cands: List[str] = []
    gui_cands: List[str] = []
    if cli_rel:
        if cli_abs.lower().endswith(".exe") and os.path.isfile(cli_abs) and is_gui_executable(cli_abs):
            gui_cands.append(cli_rel)
        else:
            cli_cands.append(cli_rel)
    if gui_rel:
        if gui_abs.lower().endswith(".exe") and os.path.isfile(gui_abs) and is_gui_executable(gui_abs):
            if gui_rel not in gui_cands:
                gui_cands.append(gui_rel)
        elif gui_rel not in cli_cands:
            cli_cands.append(gui_rel)

    for c in clues["cli_candidates"]:
        if c not in cli_cands:
            cli_cands.append(c)
    for g in clues["gui_candidates"]:
        if g not in gui_cands:
            gui_cands.append(g)

    sig_files: List[str] = []
    primary_sig = cli_cands[0] if cli_cands else (gui_cands[0] if gui_cands else "")
    if primary_sig:
        sig_files.append(primary_sig)
    if clues["candidate_configs"]:
        sig_files.append(clues["candidate_configs"][0])

    exec_mode = str(inspect_res.get("execution_mode") or "cli")
    primary_abs = cli_abs or gui_abs
    primary_is_gui = bool(
        primary_abs and primary_abs.lower().endswith(".exe") and os.path.isfile(primary_abs) and is_gui_executable(primary_abs)
    )
    supports_help_probe = (exec_mode != "gui_observe") and (not primary_is_gui)

    extracted_flags = _convert_cli_options_to_flags(inspect_res.get("cli_options") or [])
    ext_log = str(inspect_res.get("external_log_path") or "").strip()
    candidate_logs = [ext_log] if ext_log else ["logs/*.log"]

    version_files = clues["found_version_files"] or ["version.txt", "package.json"]
    github_repo = clues["github_repo"]
    branch = clues["branch"] or "main"
    update_method = "github_release" if (github_repo or not clues["has_git"]) else "git_pull"

    desc_text = clean_desc or f"基于本地目录 ({os.path.basename(norm_dir)}) 探测预填的适配器草稿（请核对后保存）"

    draft_spec_dict: Dict[str, Any] = {
        "adapter_id": clean_id,
        "name": clean_name,
        "version": "1.0.0",
        "author": "User",
        "description": desc_text,
        "detection": {
            "signature_files": sig_files,
            "cli_candidates": cli_cands,
            "gui_candidates": gui_cands,
            "script_extensions": [".exe", ".py", ".bat", ".cmd", ".ahk"],
            "require_admin_hint": False,
        },
        "cli_parameters": {
            "default_args": "",
            "gui_default_args": "",
            "supports_help_probe": supports_help_probe,
            "help_flags": ["--help", "-h"],
            "presets": [],
            "flags": extracted_flags,
        },
        "observation": {
            "default_external_log_path": "",
            "candidate_log_paths": candidate_logs,
            "log_encoding": "auto",
            "complete_keywords": [],
            "blocked_keywords": [],
            "noise_keywords": [],
            "success_exit_codes": [0],
            "default_watchdog": {
                "max_duration_minutes": 45,
                "log_idle_minutes": 10,
                "min_runtime_seconds": 5,
                "on_stuck_policy": "terminate_and_next",
                "max_retries": 1,
            },
        },
        "config_schema": {
            "supports_schema_edit": False,
            "config_files": [],
            "task_sequences": [],
        },
        "versioning": {
            "probe_order": ["git_tag", "file_field", "cli_version", "git_head"],
            "version_files": version_files,
            "version_field": "version",
            "cli_version_flag": "--version",
            "update_method": update_method,
            "github_repo": github_repo,
            "branch": branch,
        },
        "runtime": {
            "execution_mode": exec_mode,
            "associated_processes": clues["associated_processes"],
            "process_hints": [],
            "env": {},
            "requires_game_env": True,
            "takeover_mode": str(inspect_res.get("takeover_mode") or "auto"),
            "window_title_hints": [],
        },
        "web_service": {
            "enabled": False,
            "default_port": 0,
            "launch_mode": "gui",
            "single_instance": True,
            "port_config_path": "",
            "port_config_field": "",
            "enabled_config_field": "",
            "reclaim_ports": [],
            "detect_ports": [],
            "auto_sync_url": True,
            "default_web_url_template": "http://127.0.0.1:{port}",
        },
    }

    spec = AdapterSpec(**draft_spec_dict)
    normalized_dict = spec.model_dump()
    probe_summary = {
        "probed": True,
        "root_dir": norm_dir,
        "execution_mode": exec_mode,
        "current_version": str(inspect_res.get("current_version") or "未知"),
        "cli_probe_status": str(inspect_res.get("cli_probe_status") or "not_run"),
        "cli_probe_message": str(inspect_res.get("cli_probe_message") or ""),
        "detected_features": list(inspect_res.get("detected_features") or []),
        "candidate_configs": clues["candidate_configs"],
        "github_repo": github_repo,
        "flags_count": len(extracted_flags),
        "supports_help_probe": supports_help_probe,
        "manual_todo": [
            "detection.signature_files（核心特征文件）",
            "cli_parameters（default_args 与隐式开关）",
            "observation（完成/阻塞关键词与日志规则）",
            "web_service（若自带 WebUI 需补充端口契约）",
        ],
    }
    raw_yaml = _render_draft_yaml(normalized_dict, probed_dir=norm_dir, probe_summary=probe_summary)
    draft_adapter = YamlDeclarativeAdapter(spec=spec, raw_yaml=raw_yaml, file_path="(draft)")

    return {
        "success": True,
        "is_draft": True,
        "adapter_id": spec.adapter_id,
        "raw_yaml": raw_yaml,
        "adapter": draft_adapter.get_detail(),
        "probe_summary": probe_summary,
    }

