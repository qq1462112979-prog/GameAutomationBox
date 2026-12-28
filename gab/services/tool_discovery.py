# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 本地 tools/ 目录扫描与批量纳管服务 (Local Tools Discovery Service)

核心职责：
1. 维护与巡检 <GAB_ROOT>/tools/ 下的一级脚本子目录，提供毫秒级轻量摘要（供启动/刷新提示）；
2. 基于统一适配器框架 ToolInspector 执行全量目录探测，返回便携相对路径与推荐归属游戏；
3. 支持批量确认导入为 ToolConfig 卡片，自动套用适配器默认看门狗并持久化为便携相对路径。
"""

from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

from gab.adapters.registry import adapter_registry
from gab.adapters.tool_inspector import ToolInspector
from gab.core.config import config_manager
from gab.core.models import (
    OnStuckPolicy,
    ProcessConfig,
    ToolEntry,
    UpdateConfig,
    UpdateMethod,
    WatchdogConfig,
)
from gab.core.win_utils import (
    get_local_tools_dir,
    normalize_tool_portable_paths,
    resolve_tool_root_dir,
    to_portable_tool_root_dir,
    to_portable_tool_subpath,
)
from gab.services.tool_manager import normalize_tool_root

_IGNORED_DIR_NAMES = frozenset({"__pycache__", "node_modules", ".git", ".venv", "venv"})
_SLUG_RE = re.compile(r"[^a-z0-9]+")


def _normalize_path_key(raw_path: str) -> str:
    resolved = resolve_tool_root_dir(raw_path)
    if not resolved:
        return ""
    try:
        return os.path.normcase(os.path.realpath(resolved)).rstrip("\\/")
    except Exception:
        return os.path.normcase(os.path.normpath(resolved)).rstrip("\\/")


def _validate_direct_child_folder(folder_name: str) -> Path:
    """严格校验 folder_name 必须是 <GAB_ROOT>/tools/ 下的直接一级子目录，阻断目录穿越"""
    clean = (folder_name or "").strip()
    if (
        not clean
        or clean in (".", "..")
        or clean.startswith(".")
        or "/" in clean
        or "\\" in clean
        or ":" in clean
        or clean.lower() in _IGNORED_DIR_NAMES
    ):
        raise ValueError(f"非法的本地脚本目录名: {folder_name}")

    tools_dir = get_local_tools_dir()
    tools_dir.mkdir(parents=True, exist_ok=True)
    target = tools_dir / clean
    if target.parent.resolve(strict=False) != tools_dir.resolve(strict=False):
        raise ValueError(f"目标路径越界 tools/ 目录: {folder_name}")
    if not target.is_dir():
        raise ValueError(f"本地 tools/ 下不存在子目录: {clean}")
    return target


def _iter_local_tool_subdirs() -> List[Path]:
    tools_dir = get_local_tools_dir()
    tools_dir.mkdir(parents=True, exist_ok=True)
    subdirs: List[Path] = []
    try:
        for entry in tools_dir.iterdir():
            name = entry.name
            if not name or name.startswith(".") or name.lower() in _IGNORED_DIR_NAMES:
                continue
            try:
                if entry.is_dir():
                    subdirs.append(entry)
            except OSError:
                continue
    except OSError:
        return []
    subdirs.sort(key=lambda p: p.name.lower())
    return subdirs


def _build_managed_root_index() -> Dict[Tuple[str, str], List[Dict[str, str]]]:
    index: Dict[Tuple[str, str], List[Dict[str, str]]] = {}
    for tool in config_manager.list_tools():
        root_key = normalize_tool_root(tool.root_dir)
        if not root_key:
            continue
        index.setdefault((tool.game_id or "", root_key), []).append({
            "id": tool.id,
            "name": tool.name,
            "game_id": tool.game_id,
            "adapter_id": tool.adapter_id,
        })
    return index


def _suggest_game_id(folder_name: str, adapter_id: str, adapter_name: str) -> str:
    games = config_manager.config.games
    valid_game_ids = {g.id for g in games}
    if not valid_game_ids:
        return ""

    # 1. 优先复用已有同适配器工具本体（非 generic）的所属游戏
    if adapter_id and adapter_id != "generic":
        for t in config_manager.list_tools():
            if t.adapter_id == adapter_id and t.game_id in valid_game_ids:
                return t.game_id

    # 2. 按目录名或适配器显示名与已有游戏名做通用子串匹配
    haystack = f"{folder_name} {adapter_name}".lower()
    for g in games:
        gname = (g.name or "").strip().lower()
        if len(gname) >= 2 and gname in haystack:
            return g.id

    return ""


def _generate_unique_tool_id(folder_name: str, existing_ids: Set[str]) -> str:
    slug = _SLUG_RE.sub("_", (folder_name or "").lower()).strip("_")
    if not slug:
        digest = hashlib.md5(folder_name.encode("utf-8", errors="ignore")).hexdigest()[:6]
        slug = f"local_{digest}"
    base_id = f"tool_{slug[:36]}"
    if base_id not in existing_ids:
        existing_ids.add(base_id)
        return base_id
    seq = 2
    while f"{base_id}_{seq}" in existing_ids:
        seq += 1
    candidate = f"{base_id}_{seq}"
    existing_ids.add(candidate)
    return candidate


def _build_candidate_payload(
    sub_dir: Path,
    managed_index: Dict[Tuple[str, str], List[Dict[str, str]]],
    adapter_id: Optional[str] = None,
) -> Dict[str, Any]:
    resolved_root = resolve_tool_root_dir(str(sub_dir))
    portable_root = to_portable_tool_root_dir(resolved_root)
    info = ToolInspector.inspect_directory(resolved_root, adapter_id=adapter_id or None)
    aid = str(info.get("adapter_id") or "generic")
    adapter_name = str(info.get("adapter_name") or aid)
    suggested_game_id = _suggest_game_id(sub_dir.name, aid, adapter_name)
    managed_tools = list(
        managed_index.get((suggested_game_id, normalize_tool_root(resolved_root)), [])
    )
    cli_exec = to_portable_tool_subpath(str(info.get("cli_exec_path") or ""), resolved_root)
    gui_exec = to_portable_tool_subpath(str(info.get("gui_exec_path") or ""), resolved_root)
    ext_log = to_portable_tool_subpath(str(info.get("external_log_path") or ""), resolved_root)

    return {
        "folder_name": sub_dir.name,
        "portable_root_dir": portable_root,
        "resolved_root_dir": resolved_root,
        "already_managed": len(managed_tools) > 0,
        "managed_tools": managed_tools,
        "suggested_name": str(info.get("name") or sub_dir.name),
        "suggested_game_id": suggested_game_id,
        "adapter_id": aid,
        "adapter_name": adapter_name,
        "execution_mode": str(info.get("execution_mode") or "cli"),
        "cli_exec_path": cli_exec,
        "cli_args": str(info.get("cli_args") or ""),
        "gui_exec_path": gui_exec,
        "gui_args": str(info.get("gui_args") or ""),
        "external_log_path": ext_log,
        "web_ui_url": str(info.get("web_ui_url") or ""),
        "require_admin": bool(info.get("require_admin", False)),
        "current_version": str(info.get("current_version") or "未知"),
        "github_repo": str(info.get("github_repo") or ""),
        "update_method": str(info.get("update_method") or "none"),
        "detected_features": list(info.get("detected_features") or []),
        "has_detected_entry": bool(cli_exec or gui_exec),
    }


def get_local_tools_discovery_summary() -> Dict[str, Any]:
    """轻量级巡检 <GAB_ROOT>/tools/ 一级子目录，不触发耗时探测，供启动/刷新提示徽标使用"""
    tools_dir = get_local_tools_dir()
    subdirs = _iter_local_tool_subdirs()
    managed_index = _build_managed_root_index()

    unmanaged_folders: List[str] = []
    managed_count = 0
    managed_root_keys = {key[1] for key in managed_index.keys()}
    for sub in subdirs:
        if normalize_tool_root(str(sub)) in managed_root_keys:
            managed_count += 1
        else:
            unmanaged_folders.append(sub.name)

    return {
        "success": True,
        "tools_dir": str(tools_dir),
        "total_count": len(subdirs),
        "managed_count": managed_count,
        "unmanaged_count": len(unmanaged_folders),
        "unmanaged_folders": unmanaged_folders,
    }


def scan_local_tools_directory() -> Dict[str, Any]:
    """全量扫描 <GAB_ROOT>/tools/ 一级子目录并执行适配器探测"""
    tools_dir = get_local_tools_dir()
    subdirs = _iter_local_tool_subdirs()
    managed_index = _build_managed_root_index()

    items: List[Dict[str, Any]] = []
    for sub in subdirs:
        items.append(_build_candidate_payload(sub, managed_index))

    items.sort(key=lambda item: (bool(item.get("already_managed")), str(item.get("folder_name", "")).lower()))
    unmanaged_count = sum(1 for item in items if not item.get("already_managed"))
    managed_count = len(items) - unmanaged_count

    return {
        "success": True,
        "tools_dir": str(tools_dir),
        "total_count": len(items),
        "managed_count": managed_count,
        "unmanaged_count": unmanaged_count,
        "items": items,
    }


def inspect_local_tool_candidate(folder_name: str, adapter_id: Optional[str] = None) -> Dict[str, Any]:
    """按指定适配器重新探测 <GAB_ROOT>/tools/ 下的单个候选子目录"""
    target = _validate_direct_child_folder(folder_name)
    managed_index = _build_managed_root_index()
    clean_aid = (adapter_id or "").strip()
    if clean_aid == "__auto__":
        clean_aid = ""
    item = _build_candidate_payload(target, managed_index, adapter_id=clean_aid or None)
    return {"success": True, "item": item}


def import_discovered_tools(
    items: List[Dict[str, Any]],
    create_default_process: bool = False,
) -> Dict[str, Any]:
    """批量将用户确认的 <GAB_ROOT>/tools/<folder> 子目录导入为工具本体 ToolEntry（可选派生 1 条默认流程）"""
    valid_game_ids = {g.id for g in config_manager.config.games}
    existing_ids: Set[str] = {t.id for t in config_manager.list_tools()}

    imported: List[Dict[str, Any]] = []
    errors: List[Dict[str, str]] = []

    for req in items:
        folder_name = str(req.get("folder_name") or "").strip()
        try:
            target = _validate_direct_child_folder(folder_name)
        except ValueError as exc:
            errors.append({"folder_name": folder_name, "error": str(exc)})
            continue

        raw_aid = str(req.get("adapter_id") or "").strip()
        explicit_aid = None if (not raw_aid or raw_aid == "__auto__") else raw_aid

        resolved_root = resolve_tool_root_dir(str(target))
        info = ToolInspector.inspect_directory(resolved_root, adapter_id=explicit_aid)
        if not info.get("valid"):
            errors.append({"folder_name": folder_name, "error": str(info.get("error") or "目录探测失败")})
            continue

        aid = str(info.get("adapter_id") or explicit_aid or "generic")
        name = str(req.get("name") or "").strip() or str(info.get("name") or target.name)
        game_id = str(req.get("game_id") or "").strip()
        if game_id and game_id not in valid_game_ids:
            game_id = ""

        raw_method = str(info.get("update_method") or "").strip().lower()
        try:
            update_method = UpdateMethod(raw_method)
        except ValueError:
            update_method = UpdateMethod.GITHUB_RELEASE

        update_cfg = UpdateConfig(
            method=update_method,
            github_repo=str(info.get("github_repo") or ""),
            current_version=str(info.get("current_version") or "未知"),
        )

        tool = ToolEntry(
            id=_generate_unique_tool_id(target.name, existing_ids),
            game_id=game_id,
            name=name,
            adapter_id=aid,
            root_dir=str(info.get("root_dir") or resolved_root),
            cli_exec_path=str(info.get("cli_exec_path") or ""),
            gui_exec_path=str(info.get("gui_exec_path") or ""),
            web_ui_url=str(info.get("web_ui_url") or ""),
            require_admin=bool(info.get("require_admin", False)),
            update=update_cfg,
        )
        normalize_tool_portable_paths(tool)
        config_manager.save_tool(tool)

        item_create_process = req.get("create_default_process")
        should_create_process = (
            item_create_process
            if item_create_process is not None
            else create_default_process
        )
        created_process: Optional[ProcessConfig] = None
        if should_create_process:
            watchdog = WatchdogConfig()
            adapter = adapter_registry.get_adapter(aid)
            dw = getattr(getattr(adapter.spec, "observation", None), "default_watchdog", None)
            if dw is not None:
                try:
                    pol = OnStuckPolicy(str(dw.on_stuck_policy).strip().lower())
                except ValueError:
                    pol = watchdog.on_stuck_policy
                watchdog = watchdog.model_copy(
                    update={
                        "max_duration_minutes": dw.max_duration_minutes,
                        "log_idle_minutes": dw.log_idle_minutes,
                        "on_stuck_policy": pol,
                        "max_retries": dw.max_retries,
                    }
                )
            created_process = ProcessConfig(
                tool_id=tool.id,
                name=name,
                cli_args=str(info.get("cli_args") or ""),
                gui_args=str(info.get("gui_args") or ""),
                external_log_path=str(info.get("external_log_path") or ""),
                watchdog=watchdog,
            )
            config_manager.save_process(created_process)

        tool_dump = tool.model_dump()
        tool_dump["effective_execution_mode"] = adapter_registry.resolve_tool_execution_mode(tool)
        if created_process is not None:
            tool_dump["default_process_id"] = created_process.id
            tool_dump["process_count"] = 1
        else:
            tool_dump["process_count"] = 0
        imported.append(tool_dump)

    return {
        "success": len(errors) == 0 or len(imported) > 0,
        "imported": imported,
        "imported_count": len(imported),
        "errors": errors,
        "summary": get_local_tools_discovery_summary(),
    }


def import_local_tools(
    items: List[Dict[str, Any]],
    create_default_process: bool = False,
) -> Dict[str, Any]:
    """历史名称兼容别名"""
    return import_discovered_tools(items, create_default_process=create_default_process)
