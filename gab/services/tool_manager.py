# -*- coding: utf-8 -*-
"""
轻量二级工具中间管理层 (Lightweight Tools Manager)

核心职责：
1. 按规范化后的物理 root_dir 将多张流程卡 (ToolConfig/Process) 聚合为逻辑工具单元 (Tool Unit)；
2. 同目录兄弟流程卡共享字段 (路径/适配器/更新源/版本巡检结果) 原子同步；
3. 提供托管工具单元的列表、保存与更新状态同步能力，不引入额外配置存储层。
"""

from __future__ import annotations

import os
from typing import Any, Callable, Dict, List, Optional, Set, Tuple, Union

from gab.core.config import config_manager
from gab.core.models import ToolConfig, UpdateConfig
from gab.core.win_utils import (
    get_app_base_dir,
    is_path_inside_local_tools,
    normalize_tool_portable_paths,
    resolve_tool_root_dir,
)

SHARED_TOOL_FIELDS: Tuple[str, ...] = (
    "adapter_id",
    "root_dir",
    "cli_exec_path",
    "gui_exec_path",
    "web_ui_url",
    "require_admin",
)

_UPDATE_SYNC_FIELDS: Tuple[str, ...] = (
    "method",
    "github_repo",
    "builtin_updater_cmd",
    "branch",
    "current_version",
    "latest_version",
    "last_check_time",
)


def normalize_tool_root(root_dir: str) -> str:
    """规范化并解析工具根目录为同目录归并键（Windows 下大小写不敏感）"""
    raw = (root_dir or "").strip().strip('"').strip("'")
    if not raw:
        return ""
    try:
        resolved = resolve_tool_root_dir(raw)
        if not resolved:
            return ""
        return os.path.normcase(os.path.normpath(os.path.abspath(resolved))).rstrip("\\/")
    except Exception:
        return os.path.normcase(raw).rstrip("\\/")


def get_tool_group_key(tool: ToolConfig) -> str:
    """获取流程卡所属逻辑工具分组键：非空 root_dir 归一化键，空目录回退为独立键"""
    normalized = normalize_tool_root(getattr(tool, "root_dir", "") or "")
    if normalized:
        return normalized
    tool_id = (getattr(tool, "id", "") or "").strip()
    return f"standalone:{tool_id}"


def is_under_local_tools_dir(root_dir: str) -> bool:
    """判断工具根目录是否位于 <GAB_ROOT>/tools/ 托管目录之下"""
    raw = (root_dir or "").strip()
    if not raw:
        return False
    try:
        resolved = resolve_tool_root_dir(raw)
        if not resolved:
            return False
        tools_root = os.path.abspath(str(get_app_base_dir() / "tools"))
        candidate = os.path.abspath(resolved)
        tools_key = os.path.normcase(tools_root)
        candidate_key = os.path.normcase(candidate)
        try:
            common = os.path.commonpath([tools_key, candidate_key])
        except ValueError:
            return False
        if common == tools_key and candidate_key != tools_key:
            return True
        return is_path_inside_local_tools(raw)
    except Exception:
        return False


class ToolManager:
    """轻量托管工具单元聚合与兄弟流程卡同步服务"""

    @staticmethod
    def normalize_tool_root(root_dir: str) -> str:
        return normalize_tool_root(root_dir)

    @staticmethod
    def get_tool_group_key(tool: ToolConfig) -> str:
        return get_tool_group_key(tool)

    @staticmethod
    def is_under_local_tools_dir(root_dir: str) -> bool:
        return is_under_local_tools_dir(root_dir)

    @staticmethod
    def _root_keys(tool: ToolConfig, old_root_dir: Optional[str] = None) -> Set[str]:
        keys: Set[str] = set()
        for raw in (getattr(tool, "root_dir", "") or "", old_root_dir or ""):
            norm = normalize_tool_root(raw)
            if norm:
                keys.add(norm)
        return keys

    @staticmethod
    def _build_tool_unit(tools: List[ToolConfig], group_key: str) -> Dict[str, Any]:
        rep = tools[0]

        def _first_non_empty(attr: str) -> str:
            for item in tools:
                value = (getattr(item, attr, "") or "").strip()
                if value:
                    return value
            return ""

        root_dir = _first_non_empty("root_dir")
        processes: List[Dict[str, Any]] = []
        for item in tools:
            has_policy_override = (
                getattr(item, "process_policy_override", None) is not None
                or getattr(item, "policy_custom_config_override", None) is not None
            )
            processes.append({
                "id": item.id,
                "name": item.name,
                "enabled": item.enabled,
                "execution_mode_override": getattr(item, "execution_mode_override", "") or "",
                "last_status": getattr(item, "last_status", "idle") or "idle",
                "last_run_time": getattr(item, "last_run_time", None),
                "has_policy_override": has_policy_override,
                "has_window_override": getattr(item, "window_control_override", None) is not None,
            })

        return {
            "group_key": group_key,
            "game_id": rep.game_id,
            "display_name": rep.name,
            "adapter_id": _first_non_empty("adapter_id") or "generic",
            "root_dir": root_dir,
            "is_in_tools_dir": is_under_local_tools_dir(root_dir),
            "cli_exec_path": _first_non_empty("cli_exec_path"),
            "gui_exec_path": _first_non_empty("gui_exec_path"),
            "web_ui_url": _first_non_empty("web_ui_url"),
            "require_admin": any(getattr(item, "require_admin", False) for item in tools),
            "update": rep.update.model_dump(),
            "representative_tool_id": rep.id,
            "process_ids": [item.id for item in tools],
            "process_count": len(tools),
            "processes": processes,
        }

    def list_managed_tools(self, game_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """列出托管工具单元：按 (game_id, 规范化 root_dir/独立键) 聚合流程卡"""
        with config_manager._lock:
            tools = [
                t for t in config_manager.config.tools
                if game_id is None or t.game_id == game_id
            ]
        groups: Dict[Tuple[str, str], List[ToolConfig]] = {}
        for tool in tools:
            key = (tool.game_id or "", get_tool_group_key(tool))
            groups.setdefault(key, []).append(tool)
        return [
            self._build_tool_unit(group, group_key)
            for (_gid, group_key), group in groups.items()
        ]

    @staticmethod
    def list_sibling_tool_ids(tool: ToolConfig, old_root_dir: Optional[str] = None) -> List[str]:
        """返回与指定流程卡同源（同 ID 或共享非空规范化 root_dir）的配置卡 ID 列表"""
        keys = ToolManager._root_keys(tool, old_root_dir)
        source_id = getattr(tool, "id", "") or ""
        result: List[str] = []
        for item in config_manager.config.tools:
            matched = (bool(source_id) and item.id == source_id) or (
                bool(keys) and normalize_tool_root(item.root_dir) in keys
            )
            if matched and item.id not in result:
                result.append(item.id)
        return result

    def sync_sibling_update_state(self, source_tool: ToolConfig, update_cfg: UpdateConfig) -> List[str]:
        """将更新状态同步落盘至所有同 root_dir 兄弟流程卡及源流程卡自身"""
        copied = update_cfg.model_copy(deep=True)
        source_id = getattr(source_tool, "id", "") or ""
        root_key = normalize_tool_root(getattr(source_tool, "root_dir", "") or "")
        synced: List[str] = []
        changed_existing = False

        with config_manager._lock:
            for item in config_manager.config.tools:
                matched = (bool(source_id) and item.id == source_id) or (
                    bool(root_key) and normalize_tool_root(item.root_dir) == root_key
                )
                if not matched:
                    continue
                item.update = copied.model_copy(deep=True)
                if item.id not in synced:
                    synced.append(item.id)
                changed_existing = True
            if changed_existing:
                config_manager.save()

        source_tool.update = copied.model_copy(deep=True)
        if source_id and source_id not in synced:
            config_manager.patch_tool_fields(source_id, update=copied.model_copy(deep=True))
            synced.append(source_id)
        return synced

    def sync_sibling_shared_fields(
        self,
        source_tool: ToolConfig,
        old_root_dir: Optional[str] = None,
        sync_update_source: bool = True,
    ) -> List[str]:
        """将所有同 root_dir（或迁移前 old_root_dir）兄弟流程卡的共享字段与更新源原子同步"""
        keys = self._root_keys(source_tool, old_root_dir)
        source_id = getattr(source_tool, "id", "") or ""
        synced: List[str] = []

        with config_manager._lock:
            targets: List[ToolConfig] = []
            for item in config_manager.config.tools:
                matched = (bool(source_id) and item.id == source_id) or (
                    bool(keys) and normalize_tool_root(item.root_dir) in keys
                )
                if matched:
                    targets.append(item)

            for item in targets:
                for field in SHARED_TOOL_FIELDS:
                    setattr(item, field, getattr(source_tool, field))
                if sync_update_source:
                    for update_field in _UPDATE_SYNC_FIELDS:
                        setattr(item.update, update_field, getattr(source_tool.update, update_field))
                if item.id not in synced:
                    synced.append(item.id)

            if targets:
                config_manager.save()
        return synced

    def save_managed_tool(
        self,
        representative_tool_id: str = "",
        root_dir: Optional[str] = None,
        adapter_id: Optional[str] = None,
        cli_exec_path: Optional[str] = None,
        gui_exec_path: Optional[str] = None,
        web_ui_url: Optional[str] = None,
        require_admin: Optional[bool] = None,
        update: Optional[Union[UpdateConfig, Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """按代表性流程卡（或 root_dir）原子更新所有挂接流程卡的共享字段与更新配置"""
        rep_id = (representative_tool_id or "").strip()
        lookup_root_key = normalize_tool_root(root_dir or "")
        update_cfg: Optional[UpdateConfig] = None
        if isinstance(update, UpdateConfig):
            update_cfg = update
        elif isinstance(update, dict):
            update_cfg = UpdateConfig(**update)

        with config_manager._lock:
            rep: Optional[ToolConfig] = None
            if rep_id:
                for item in config_manager.config.tools:
                    if item.id == rep_id:
                        rep = item
                        break
            if rep is None and lookup_root_key:
                for item in config_manager.config.tools:
                    if normalize_tool_root(item.root_dir) == lookup_root_key:
                        rep = item
                        break
            if rep is None:
                return {
                    "synced_tool_ids": [],
                    "root_dir": lookup_root_key,
                    "tool_unit": None,
                }

            old_keys = self._root_keys(rep)
            if adapter_id is not None:
                rep.adapter_id = (adapter_id or "").strip() or "generic"
            if root_dir is not None and root_dir.strip():
                rep.root_dir = root_dir.strip()
            if cli_exec_path is not None:
                rep.cli_exec_path = cli_exec_path
            if gui_exec_path is not None:
                rep.gui_exec_path = gui_exec_path
            if web_ui_url is not None:
                rep.web_ui_url = web_ui_url
            if require_admin is not None:
                rep.require_admin = require_admin
            if update_cfg is not None:
                rep.update = update_cfg.model_copy(deep=True)
            try:
                normalize_tool_portable_paths(rep)
            except Exception:
                pass

            keys = set(old_keys)
            new_key = normalize_tool_root(rep.root_dir)
            if new_key:
                keys.add(new_key)

            target_ids: List[str] = []
            for item in config_manager.config.tools:
                matched = item.id == rep.id or (
                    bool(keys) and normalize_tool_root(item.root_dir) in keys
                )
                if not matched:
                    continue
                if item is not rep:
                    for field in SHARED_TOOL_FIELDS:
                        setattr(item, field, getattr(rep, field))
                    if update_cfg is not None:
                        item.update = rep.update.model_copy(deep=True)
                if item.id not in target_ids:
                    target_ids.append(item.id)

            if rep.id not in target_ids:
                target_ids.insert(0, rep.id)
            config_manager.save()
            rep_root_dir = rep.root_dir
            rep_id_final = rep.id
            units = self.list_managed_tools()

        tool_unit: Optional[Dict[str, Any]] = None
        for unit in units:
            if unit.get("representative_tool_id") == rep_id_final or rep_id_final in unit.get("process_ids", []):
                tool_unit = unit
                break
        return {
            "synced_tool_ids": target_ids,
            "root_dir": rep_root_dir,
            "tool_unit": tool_unit,
        }

    def delete_managed_tool(
        self,
        representative_tool_id: str,
        is_tool_running: Optional[Callable[[str], bool]] = None,
    ) -> Dict[str, Any]:
        """原子删除代表性流程卡所属托管工具单元的全部兄弟流程卡（含运行态冲突保护与级联清理）"""
        rep_id = (representative_tool_id or "").strip()
        if not rep_id:
            return {
                "success": False,
                "status_code": 404,
                "error": "未找到指定的托管工具组",
                "deleted_tool_ids": [],
                "deleted_count": 0,
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }

        with config_manager._lock:
            rep = next((item for item in config_manager.config.tools if item.id == rep_id), None)
            if rep is None:
                return {
                    "success": False,
                    "status_code": 404,
                    "error": "未找到指定的托管工具组",
                    "deleted_tool_ids": [],
                    "deleted_count": 0,
                    "removed_queue_steps": 0,
                    "removed_schedules": 0,
                }
            target_key = (rep.game_id or "", get_tool_group_key(rep))
            siblings = [
                item
                for item in config_manager.config.tools
                if (item.game_id or "", get_tool_group_key(item)) == target_key
            ]

        check_running = is_tool_running
        if check_running is None:
            from gab.services.runner import runner_service

            check_running = runner_service.is_tool_running

        running_siblings = [item for item in siblings if check_running(item.id)]
        if running_siblings:
            running_names = "、".join(item.name or item.id for item in running_siblings)
            return {
                "success": False,
                "status_code": 409,
                "error": f"无法删除托管工具组：关联流程 [{running_names}] 正在运行中，请先停止后再删除",
                "running_tool_ids": [item.id for item in running_siblings],
                "deleted_tool_ids": [],
                "deleted_count": 0,
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }

        stats = config_manager.delete_tools([item.id for item in siblings])
        if stats["deleted_count"] == 0:
            return {
                "success": False,
                "status_code": 404,
                "error": "未找到指定的托管工具组",
                "deleted_tool_ids": [],
                "deleted_count": 0,
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }
        return {
            "success": True,
            "deleted_tool_ids": stats["deleted_tool_ids"],
            "deleted_count": stats["deleted_count"],
            "removed_queue_steps": stats["removed_queue_steps"],
            "removed_schedules": stats["removed_schedules"],
        }


tool_manager = ToolManager()

list_managed_tools = tool_manager.list_managed_tools
sync_sibling_update_state = tool_manager.sync_sibling_update_state
sync_sibling_shared_fields = tool_manager.sync_sibling_shared_fields
save_managed_tool = tool_manager.save_managed_tool
delete_managed_tool = tool_manager.delete_managed_tool
