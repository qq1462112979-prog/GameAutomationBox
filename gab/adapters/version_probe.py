# -*- coding: utf-8 -*-
"""
通用脚本本地版本探测引擎 (Adapter Version Probe Helpers)
支持按 probe_order 依次尝试 Git Tag、版本文件字段 (TOML/JSON/YAML/Py/文本)、CLI --version 与 Git HEAD。
"""

import json
import os
import re
import subprocess
from typing import Any, Callable, List, Optional

import yaml

from gab.adapters.schema import AdapterVersionSpec
from gab.core.win_utils import (
    NO_WINDOW_FLAGS,
    decode_console_bytes,
    is_gui_executable,
    resolve_tool_executable_path,
    resolve_tool_python,
    resolve_tool_root_dir,
    run_safe_cli_probe,
)


def probe_git_tag(root_dir: str) -> str:
    """探测本地 Git 仓库最近的 Tag（如 v2.6.1 或 v2.6.1-9-gc2e3865b）"""
    resolved_root = resolve_tool_root_dir(root_dir)
    if not resolved_root or not os.path.exists(os.path.join(resolved_root, ".git")):
        return ""
    try:
        out = subprocess.check_output(
            ["git", "describe", "--tags"],
            cwd=resolved_root,
            stderr=subprocess.DEVNULL,
            timeout=3,
            creationflags=NO_WINDOW_FLAGS,
        )
        return decode_console_bytes(out).strip()
    except Exception:
        return ""


def probe_git_head(root_dir: str) -> str:
    """探测本地 Git 仓库当前 HEAD 短提交号"""
    resolved_root = resolve_tool_root_dir(root_dir)
    if not resolved_root or not os.path.exists(os.path.join(resolved_root, ".git")):
        return ""
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=resolved_root,
            stderr=subprocess.STDOUT,
            timeout=3,
            creationflags=NO_WINDOW_FLAGS,
        )
        sha = decode_console_bytes(out).strip()
        return f"git@{sha}" if sha else ""
    except Exception:
        return ""


def lookup_version_field(data: Any, field: str, allow_toml_project: bool = False) -> str:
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


def probe_version_files(root_dir: str, files: List[str], field: str) -> str:
    """扫描版本配置文件提取版本号"""
    from gab.adapters.config_engine import resolve_safe_tool_path

    for rel in files:
        try:
            fpath = resolve_safe_tool_path(root_dir, rel)
        except ValueError:
            continue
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
                    val = lookup_version_field(data, field, allow_toml_project=True)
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
                    val = lookup_version_field(json.load(f), field)
                    if val:
                        return val
                elif ext in (".yml", ".yaml"):
                    val = lookup_version_field(yaml.safe_load(f), field)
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


def probe_cli_version(
    exec_path: str,
    flag: str,
    root_dir: str = "",
    run_fn: Callable[..., Any] = subprocess.run,
    is_gui_fn: Callable[[str], bool] = is_gui_executable,
) -> str:
    """在 PE 头非纯 GUI 时执行 CLI 版本参数探测"""
    resolved_root = resolve_tool_root_dir(root_dir)
    resolved_exec = resolve_tool_executable_path(exec_path, resolved_root) if exec_path else ""
    if not resolved_exec or not os.path.isfile(resolved_exec):
        return ""

    ext = os.path.splitext(resolved_exec)[1].lower()
    if ext in (".bat", ".cmd", ".ahk", ".lnk"):
        return ""
    cwd = resolved_root if (resolved_root and os.path.exists(resolved_root)) else os.path.dirname(resolved_exec)
    cmd = (
        [resolve_tool_python(resolved_root, prefer_windowless=False), resolved_exec, flag]
        if ext == ".py"
        else [resolved_exec, flag]
    )
    _, out = run_safe_cli_probe(
        cmd,
        cwd=cwd,
        timeout=4,
        check_target=resolved_exec,
        run_fn=run_fn,
        is_gui_fn=is_gui_fn,
    )
    if out:
        m = re.search(r"v?(\d+\.\d+(?:\.\d+)?)", out)
        if m:
            return "v" + m.group(1)
    return ""


def probe_tool_version(
    ver_spec: AdapterVersionSpec,
    root_dir: str = "",
    exec_path: str = "",
    cli_probe_fn: Optional[Callable[[str, str, str], str]] = None,
) -> str:
    """按 probe_order 依次尝试：Git Tag -> 版本文件字段 -> CLI --version -> Git Commit"""
    resolved_root = resolve_tool_root_dir(root_dir)
    has_explicit_git_tag = "git_tag" in ver_spec.probe_order
    for strategy in ver_spec.probe_order:
        if strategy == "git_tag" and resolved_root:
            v = probe_git_tag(resolved_root)
            if v:
                return v
        elif strategy == "git_head" and resolved_root:
            if not has_explicit_git_tag and ver_spec.update_method != "git_pull":
                v = probe_git_tag(resolved_root)
                if v:
                    return v
            v = probe_git_head(resolved_root)
            if v:
                return v
        elif strategy == "file_field" and resolved_root:
            v = probe_version_files(resolved_root, ver_spec.version_files, ver_spec.version_field)
            if v:
                return v
        elif strategy == "cli_version" and exec_path:
            v = (cli_probe_fn or probe_cli_version)(exec_path, ver_spec.cli_version_flag, resolved_root)
            if v:
                return v
    return ""
