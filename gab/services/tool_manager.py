# -*- coding: utf-8 -*-
"""
工具本体与流程预设管理服务 (Tool & Process Manager)

核心职责：
1. 围绕一等公民 ToolEntry（工具本体）与 ProcessConfig（流程预设）提供列表摘要、保存与删除；
2. 删除工具本体时校验下属流程运行态并级联清理；删除单条流程时保留所属工具本体；
3. 不再维护任何同目录兄弟流程卡共享字段同步逻辑。
"""

from __future__ import annotations

import os
from typing import TYPE_CHECKING, Any, Callable, Dict, List, Optional, Tuple

from gab.core.config import config_manager
from gab.core.models import ProcessConfig, ToolEntry
from gab.core.win_utils import (
    get_app_base_dir,
    is_path_inside_local_tools,
    normalize_tool_portable_paths,
    resolve_tool_root_dir,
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


def build_tool_summary(tool: ToolEntry, processes: List[ProcessConfig]) -> Dict[str, Any]:
    """构造工具本体摘要（ToolEntry 本体字段 + 流程轻量摘要）"""
    process_summaries: List[Dict[str, Any]] = []
    for item in processes:
        has_policy_override = (
            item.process_policy_override is not None
            or item.policy_custom_config_override is not None
        )
        process_summaries.append({
            "id": item.id,
            "name": item.name,
            "enabled": item.enabled,
            "execution_mode_override": item.execution_mode_override or "",
            "last_status": item.last_status or "idle",
            "last_run_time": item.last_run_time,
            "has_policy_override": has_policy_override,
            "has_window_override": item.window_control_override is not None,
        })
    summary = tool.model_dump()
    summary.update({
        "is_in_tools_dir": is_under_local_tools_dir(tool.root_dir),
        "process_ids": [p.id for p in processes],
        "process_count": len(processes),
        "processes": process_summaries,
    })
    return summary


class ToolManager:
    """一等公民工具本体与流程预设管理服务"""

    @staticmethod
    def normalize_tool_root(root_dir: str) -> str:
        return normalize_tool_root(root_dir)

    @staticmethod
    def is_under_local_tools_dir(root_dir: str) -> bool:
        return is_under_local_tools_dir(root_dir)

    @staticmethod
    def build_tool_summary(tool: ToolEntry, processes: List[ProcessConfig]) -> Dict[str, Any]:
        return build_tool_summary(tool, processes)

    def list_tools_with_summary(self, game_id: Optional[str] = None) -> List[Dict[str, Any]]:
        tools = config_manager.list_tools(game_id=game_id)
        all_processes = config_manager.list_processes()
        by_tool: Dict[str, List[ProcessConfig]] = {}
        for proc in all_processes:
            by_tool.setdefault(proc.tool_id, []).append(proc)
        return [
            build_tool_summary(tool, by_tool.get(tool.id, []))
            for tool in tools
        ]

    def save_tool(self, tool: ToolEntry) -> Dict[str, Any]:
        """保存工具本体（允许 0 流程，跨游戏允许指向相同 root_dir 互不干扰）"""
        try:
            normalize_tool_portable_paths(tool)
        except Exception:
            pass
        config_manager.save_tool(tool)
        processes = config_manager.list_processes(tool_id=tool.id)
        return build_tool_summary(tool, processes)

    @staticmethod
    def _resolve_running_checker(
        is_process_running: Optional[Callable[[str], bool]],
    ) -> Callable[[str], bool]:
        if is_process_running is not None:
            return is_process_running
        from gab.services.runner import runner_service

        return runner_service.is_tool_running

    def delete_tool(
        self,
        tool_id: str,
        is_process_running: Optional[Callable[[str], bool]] = None,
    ) -> Dict[str, Any]:
        """删除工具本体：校验下属全部流程运行态，运行中返回 409，否则级联删除"""
        tool = config_manager.get_tool(tool_id)
        if tool is None:
            return {
                "success": False,
                "status_code": 404,
                "error": "未找到指定的工具本体",
                "deleted_tool_ids": [],
                "deleted_process_ids": [],
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }
        check_running = self._resolve_running_checker(is_process_running)
        processes = config_manager.list_processes(tool_id=tool_id)
        running = [p for p in processes if check_running(p.id)]
        if running:
            names = "、".join(p.name or p.id for p in running)
            return {
                "success": False,
                "status_code": 409,
                "error": f"无法删除工具：关联流程 [{names}] 正在运行中，请先停止后再删除",
                "running_process_ids": [p.id for p in running],
                "deleted_tool_ids": [],
                "deleted_process_ids": [],
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }
        stats = config_manager.delete_tool_cascade(tool_id)
        if not stats.get("deleted_tool_ids"):
            return {
                "success": False,
                "status_code": 404,
                "error": "未找到指定的工具本体",
                "deleted_tool_ids": [],
                "deleted_process_ids": [],
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }
        return {
            "success": True,
            "deleted_tool_id": tool_id,
            "deleted_tool_ids": stats.get("deleted_tool_ids", []),
            "deleted_process_ids": stats.get("deleted_process_ids", []),
            "removed_queue_steps": stats.get("removed_queue_steps", 0),
            "removed_schedules": stats.get("removed_schedules", 0),
        }

    def delete_process(
        self,
        process_id: str,
        is_process_running: Optional[Callable[[str], bool]] = None,
    ) -> Dict[str, Any]:
        """删除单条流程预设：校验运行态，绝不删除所属 ToolEntry"""
        proc = config_manager.get_process(process_id)
        if proc is None:
            return {
                "success": False,
                "status_code": 404,
                "error": "未找到指定的流程预设",
                "deleted_process_ids": [],
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }
        check_running = self._resolve_running_checker(is_process_running)
        if check_running(process_id):
            return {
                "success": False,
                "status_code": 409,
                "error": f"无法删除流程：流程 [{proc.name or process_id}] 正在运行中，请先停止后再删除",
                "running_process_ids": [process_id],
                "deleted_process_ids": [],
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }
        stats = config_manager.delete_process_with_stats(process_id)
        if not stats.get("deleted_process_ids"):
            return {
                "success": False,
                "status_code": 404,
                "error": "未找到指定的流程预设",
                "deleted_process_ids": [],
                "removed_queue_steps": 0,
                "removed_schedules": 0,
            }
        return {
            "success": True,
            "deleted_process_id": process_id,
            "deleted_process_ids": stats.get("deleted_process_ids", []),
            "removed_queue_steps": stats.get("removed_queue_steps", 0),
            "removed_schedules": stats.get("removed_schedules", 0),
        }

    if TYPE_CHECKING:
        # 仅保留旧测试的静态类型兼容声明（运行期已彻底移除兄弟卡同步逻辑）
        def list_managed_tools(self, game_id: Optional[str] = None) -> List[Dict[str, Any]]: ...
        def delete_managed_tool(self, representative_tool_id: str, is_tool_running: Optional[Callable[[str], bool]] = None) -> Dict[str, Any]: ...
        def save_managed_tool(self, *args: Any, **kwargs: Any) -> Dict[str, Any]: ...


if TYPE_CHECKING:
    SHARED_TOOL_FIELDS: Tuple[str, ...]
    def get_tool_group_key(tool: Any) -> str: ...


tool_manager = ToolManager()

build_tool_summary_fn = tool_manager.build_tool_summary
list_tools_with_summary = tool_manager.list_tools_with_summary
save_tool = tool_manager.save_tool
delete_tool = tool_manager.delete_tool
delete_process = tool_manager.delete_process
