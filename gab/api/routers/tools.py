# -*- coding: utf-8 -*-
"""第三方脚本工具库管理、图标提取、运行控制、WebUI 接管与更新路由"""

import os
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from gab.adapters.config_engine import read_config_file_slot
from gab.adapters.registry import adapter_registry
from gab.adapters.tool_inspector import ToolInspector
from gab.core.config import config_manager
from gab.core.models import OnStuckPolicy, ToolConfig, UpdateConfig, WatchdogConfig
from gab.core.win_utils import get_local_tools_dir, normalize_tool_portable_paths
from gab.services.config_snapshot import config_snapshot_service
from gab.services.icon_extractor import build_icon_cache_headers, extract_tool_icon_png, load_cached_package_icon
from gab.services.process_monitor import process_monitor_service
from gab.services.remote_access import require_local_request
from gab.services.runner import runner_service
from gab.services.tool_discovery import (
    get_local_tools_discovery_summary,
    import_local_tools,
    inspect_local_tool_candidate,
    scan_local_tools_directory,
)
from gab.services.tool_manager import normalize_tool_root, tool_manager
from gab.services.updater import updater_service

router = APIRouter()


class InspectDirRequest(BaseModel):
    path: str
    adapter_id: Optional[str] = None


class InspectCliRequest(BaseModel):
    exec_path: str = ""
    adapter_id: str = ""
    root_dir: str = ""
    run_probe: bool = False
    execution_mode_override: str = ""


class RunToolRequest(BaseModel):
    override_args: str = ""
    use_gui: bool = False
    config_override: Optional[Dict[str, Any]] = None
    force_override_args: bool = False


class ToolPresetSequenceRequest(BaseModel):
    config_override_enabled: bool = True
    instance_id: str = ""
    sequence_key: str = ""
    tasks: List[Dict[str, Any]] = Field(default_factory=list)
    cli_args: Optional[str] = None
    gui_args: Optional[str] = None


class BlackboxProfileCaptureRequest(BaseModel):
    rel_paths: List[str] = Field(default_factory=list)


class StdinRequest(BaseModel):
    text: str


class LocalDiscoveryInspectCandidateRequest(BaseModel):
    folder_name: str
    adapter_id: Optional[str] = None


class LocalDiscoveryImportItem(BaseModel):
    folder_name: str
    name: str = ""
    game_id: str = ""
    adapter_id: str = ""


class LocalDiscoveryImportRequest(BaseModel):
    items: List[LocalDiscoveryImportItem] = Field(default_factory=list)


class ManagedToolSaveRequest(BaseModel):
    representative_tool_id: str
    adapter_id: Optional[str] = None
    root_dir: Optional[str] = None
    cli_exec_path: Optional[str] = None
    gui_exec_path: Optional[str] = None
    web_ui_url: Optional[str] = None
    require_admin: Optional[bool] = None
    update: Optional[UpdateConfig] = None


class ManagedToolActionRequest(BaseModel):
    representative_tool_id: str


class OpenLocalToolsDirResponse(BaseModel):
    success: bool
    tools_dir: str


class ManagedToolProcessSummary(BaseModel):
    id: str
    name: str
    enabled: bool
    execution_mode_override: str = ""
    last_status: str = "idle"
    last_run_time: Optional[str] = None
    has_policy_override: bool = False
    has_window_override: bool = False


class ManagedToolUnitResponse(BaseModel):
    group_key: str
    game_id: str
    display_name: str
    adapter_id: str
    root_dir: str
    is_in_tools_dir: bool
    cli_exec_path: str
    gui_exec_path: str
    web_ui_url: str
    require_admin: bool
    update: UpdateConfig
    representative_tool_id: str
    process_ids: List[str]
    process_count: int
    processes: List[ManagedToolProcessSummary]


class ManagedToolListResponse(BaseModel):
    success: bool
    tools: List[ManagedToolUnitResponse]
    managed_tools: List[ManagedToolUnitResponse]
    count: int


class ManagedToolSaveResponse(BaseModel):
    success: bool
    synced_tool_ids: List[str] = Field(default_factory=list)
    root_dir: str = ""
    tool_unit: Optional[ManagedToolUnitResponse] = None


class ManagedToolDeleteResponse(BaseModel):
    success: bool
    deleted_tool_ids: List[str] = Field(default_factory=list)
    deleted_count: int = 0
    removed_queue_steps: int = 0
    removed_schedules: int = 0


class ToolSaveResponse(BaseModel):
    success: bool
    tool: Dict[str, Any]


class ToolDeleteResponse(BaseModel):
    success: bool


class ToolBlackboxProfileResponse(BaseModel):
    success: bool
    tool: Dict[str, Any]
    blackbox_status: List[Dict[str, Any]] = Field(default_factory=list)


class ToolConfigSnapshotsResponse(BaseModel):
    success: bool
    snapshots: List[Dict[str, Any]] = Field(default_factory=list)


@router.get("/api/tools/local-discovery/summary")
def get_local_tools_summary():
    return get_local_tools_discovery_summary()


@router.get("/api/tools/local-discovery/scan")
def scan_local_tools():
    return scan_local_tools_directory()


@router.post("/api/tools/local-discovery/inspect-candidate")
def inspect_local_candidate(req: LocalDiscoveryInspectCandidateRequest):
    try:
        return inspect_local_tool_candidate(req.folder_name, adapter_id=req.adapter_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/api/tools/local-discovery/import")
def import_local_discovered_tools(req: LocalDiscoveryImportRequest):
    if not req.items:
        raise HTTPException(status_code=400, detail="请至少选择一个要导入的本地脚本目录")
    return import_local_tools([item.model_dump() for item in req.items])


@router.post(
    "/api/tools/local-discovery/open-dir",
    dependencies=[Depends(require_local_request)],
    response_model=OpenLocalToolsDirResponse,
)
def open_local_tools_directory():
    tools_dir = get_local_tools_dir()
    tools_dir.mkdir(parents=True, exist_ok=True)
    try:
        if hasattr(os, "startfile"):
            os.startfile(str(tools_dir))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"无法打开本地 tools 目录: {exc}")
    return {"success": True, "tools_dir": str(tools_dir)}


@router.post("/api/tools/inspect", dependencies=[Depends(require_local_request)])
def inspect_tool_directory(req: InspectDirRequest):
    return ToolInspector.inspect_directory(req.path, adapter_id=req.adapter_id)


@router.post("/api/tools/inspect-cli", dependencies=[Depends(require_local_request)])
def inspect_tool_cli_options(req: InspectCliRequest):
    return ToolInspector.inspect_cli_options(
        exec_path=req.exec_path,
        adapter_id=req.adapter_id,
        root_dir=req.root_dir,
        run_probe=req.run_probe,
        execution_mode_override=req.execution_mode_override,
    )


@router.get("/api/tools/managed", response_model=ManagedToolListResponse)
def list_managed_tools(game_id: Optional[str] = None):
    units = tool_manager.list_managed_tools(game_id=game_id)
    return {"success": True, "tools": units, "managed_tools": units, "count": len(units)}


@router.post("/api/tools/managed/save", response_model=ManagedToolSaveResponse)
def save_managed_tool(req: ManagedToolSaveRequest):
    existing = config_manager.get_tool(req.representative_tool_id)
    if not existing:
        raise HTTPException(status_code=404, detail="未找到代表性流程卡")
    result = tool_manager.save_managed_tool(
        representative_tool_id=req.representative_tool_id,
        root_dir=req.root_dir,
        adapter_id=req.adapter_id,
        cli_exec_path=req.cli_exec_path,
        gui_exec_path=req.gui_exec_path,
        web_ui_url=req.web_ui_url,
        require_admin=req.require_admin,
        update=req.update,
    )
    if not result.get("tool_unit"):
        raise HTTPException(status_code=404, detail="未找到可保存的流程卡")
    return {"success": True, **result}


@router.delete("/api/tools/managed", response_model=ManagedToolDeleteResponse)
def delete_managed_tool(representative_tool_id: str):
    res = tool_manager.delete_managed_tool(
        representative_tool_id,
        is_tool_running=runner_service.is_tool_running,
    )
    if not res.get("success"):
        raise HTTPException(
            status_code=int(res.get("status_code") or 400),
            detail=str(res.get("error") or "删除托管工具组失败"),
        )
    return res


@router.post("/api/tools/managed/check-update")
def check_managed_tool_update(req: ManagedToolActionRequest):
    tool = config_manager.get_tool(req.representative_tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到工具")
    result = updater_service.check_tool_update(tool)
    synced_ids = result.get("synced_tool_ids")
    if synced_ids is None:
        synced_ids = tool_manager.list_sibling_tool_ids(tool)
    return {**result, "synced_tool_ids": synced_ids}


@router.post("/api/tools/managed/execute-update")
def execute_managed_tool_update(req: ManagedToolActionRequest):
    tool = config_manager.get_tool(req.representative_tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到工具")
    return updater_service.execute_tool_update(tool)


@router.get("/api/tools/{tool_id}/icon")
def get_tool_executable_icon(tool_id: str, size: int = 48, v: str = ""):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定的脚本工具配置")

    parent_game = config_manager.get_game(tool.game_id) if tool.game_id else None
    fallback_game_path = parent_game.game_exec_path if parent_game else None

    png_bytes = extract_tool_icon_png(tool, size=size, fallback_game_path=fallback_game_path)
    if not png_bytes and parent_game and getattr(parent_game, "android_package", ""):
        png_bytes = load_cached_package_icon(parent_game.android_package, size=size)
    if not png_bytes:
        raise HTTPException(status_code=404, detail="未能提取到该脚本执行程序的图标")

    return Response(
        content=png_bytes,
        media_type="image/png",
        headers=build_icon_cache_headers(v, max_age_seconds=120),
    )


@router.post("/api/tools", response_model=ToolSaveResponse)
def save_tool_config(tool: ToolConfig):
    existing_tool = config_manager.get_tool(tool.id)
    old_root_dir = existing_tool.root_dir if existing_tool is not None else ""
    # 新建卡片未显式定制看门狗时，自动应用适配器声明的 default_watchdog（如长耗时编辑器模式）
    if existing_tool is None and tool.watchdog == WatchdogConfig():
        adapter = adapter_registry.get_adapter(tool.adapter_id)
        dw = getattr(getattr(adapter.spec, "observation", None), "default_watchdog", None)
        if dw is not None:
            try:
                pol = OnStuckPolicy(str(dw.on_stuck_policy).strip().lower())
            except ValueError:
                pol = tool.watchdog.on_stuck_policy
            tool.watchdog = tool.watchdog.model_copy(
                update={
                    "max_duration_minutes": dw.max_duration_minutes,
                    "log_idle_minutes": dw.log_idle_minutes,
                    "on_stuck_policy": pol,
                    "max_retries": dw.max_retries,
                }
            )
    normalize_tool_portable_paths(tool)
    config_manager.upsert_tool(tool)
    sync_keys = {normalize_tool_root(tool.root_dir), normalize_tool_root(old_root_dir)}
    sync_keys.discard("")
    if sync_keys:
        has_sibling = any(
            t.id != tool.id and normalize_tool_root(t.root_dir) in sync_keys
            for t in config_manager.config.tools
        )
        if has_sibling:
            tool_manager.sync_sibling_shared_fields(tool, old_root_dir=old_root_dir or None, sync_update_source=True)
    tool_dump = tool.model_dump()
    tool_dump["effective_execution_mode"] = adapter_registry.resolve_tool_execution_mode(tool)
    return {"success": True, "tool": tool_dump}


@router.delete("/api/tools/{tool_id}", response_model=ToolDeleteResponse)
def remove_tool_config(tool_id: str):
    if runner_service.is_tool_running(tool_id):
        raise HTTPException(status_code=400, detail="该工具正在运行中，请先停止后再删除")
    ok = config_manager.delete_tool(tool_id)
    return {"success": ok}


@router.get("/api/tools/{tool_id}/config-schema")
def probe_tool_config_schema(tool_id: str, instance_id: str = "", sequence_key: str = ""):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    data = ToolInspector.read_tool_config(tool, instance_id=instance_id, sequence_key=sequence_key)
    active_pids = process_monitor_service.find_tool_process_pids(
        configured_tools=config_manager.config.tools,
        target_tool_id=tool.id,
        running_tools_summary=runner_service.get_running_tools_summary(),
    )
    data["active_pids"] = active_pids
    data["process_active"] = bool(active_pids)
    data["blackbox_status"] = config_snapshot_service.inspect_blackbox_profile_status(
        tool.root_dir,
        getattr(tool, "blackbox_profile_files", []) or [],
    )
    return {
        "success": True,
        "data": data,
    }


def _ensure_tool_disk_writable(tool: ToolConfig, action_desc: str) -> None:
    """校验自身及同工具根目录的兄弟流程卡当前未在运行任务，避免写入/还原物理配置冲突"""
    if runner_service.is_tool_running(tool.id):
        raise HTTPException(status_code=400, detail=f"工具 [{tool.name}] 正在运行中，请先停止后再{action_desc}")
    conflict = runner_service.find_root_conflict(tool)
    if conflict:
        raise HTTPException(
            status_code=400,
            detail=f"同工具目录的流程卡 [{conflict['tool_name']}] 正在运行中，请先停止后再{action_desc}",
        )


@router.post("/api/tools/{tool_id}/preset-sequence", response_model=ToolSaveResponse)
def save_tool_preset_sequence(tool_id: str, req: ToolPresetSequenceRequest):
    """保存或清除脚本卡片的非破坏性任务序列预设（仅写入 GAB 配置，不动工具磁盘源文件）"""
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    if req.config_override_enabled:
        patch_kwargs: Dict[str, Any] = {
            "config_override_enabled": True,
            "config_override_mode": "sequence",
            "config_instance_id": (req.instance_id or "").strip(),
            "config_sequence_key": (req.sequence_key or "").strip(),
            "task_overrides": list(req.tasks or []),
        }
        if req.cli_args is not None:
            patch_kwargs["cli_args"] = req.cli_args.strip()
        if req.gui_args is not None:
            patch_kwargs["gui_args"] = req.gui_args.strip()
        updated = config_manager.patch_tool_fields(tool_id, **patch_kwargs)
    else:
        patch_kwargs = {
            "config_override_enabled": False,
            "config_override_mode": "sequence",
            "config_instance_id": "",
            "config_sequence_key": "",
            "task_overrides": [],
        }
        updated = config_manager.patch_tool_fields(tool_id, **patch_kwargs)
    if not updated:
        raise HTTPException(status_code=404, detail="未找到该工具")
    tool_dump = updated.model_dump()
    tool_dump["effective_execution_mode"] = adapter_registry.resolve_tool_execution_mode(updated)
    return {"success": True, "tool": tool_dump}


@router.post("/api/tools/{tool_id}/blackbox-profile", response_model=ToolBlackboxProfileResponse)
def capture_tool_blackbox_profile(tool_id: str, req: BlackboxProfileCaptureRequest):
    """只读捕获工具当前磁盘配置文件为卡片黑盒模板（运行前快照替换，结束后无损还原）"""
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    adapter = adapter_registry.get_adapter(tool.adapter_id)
    cap = config_snapshot_service.capture_blackbox_profile(
        adapter.spec,
        tool.root_dir,
        rel_paths=req.rel_paths,
    )
    if not cap.get("success"):
        raise HTTPException(status_code=400, detail=cap.get("error", "捕获黑盒配置模板失败"))

    captured_files = cap["files"]
    updated = config_manager.patch_tool_fields(
        tool_id,
        config_override_enabled=True,
        config_override_mode="blackbox",
        blackbox_profile_files=captured_files,
    )
    if not updated:
        raise HTTPException(status_code=404, detail="未找到该工具")
    tool_dump = updated.model_dump()
    tool_dump["effective_execution_mode"] = adapter_registry.resolve_tool_execution_mode(updated)
    blackbox_status = config_snapshot_service.inspect_blackbox_profile_status(
        updated.root_dir,
        updated.blackbox_profile_files,
    )
    return {"success": True, "tool": tool_dump, "blackbox_status": blackbox_status}


@router.delete("/api/tools/{tool_id}/blackbox-profile", response_model=ToolBlackboxProfileResponse)
def clear_tool_blackbox_profile(tool_id: str):
    """清除脚本卡片的黑盒配置模板（不动工具磁盘源文件）"""
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    patch_kwargs: Dict[str, Any] = {"blackbox_profile_files": []}
    if getattr(tool, "config_override_mode", "sequence") == "blackbox":
        patch_kwargs["config_override_enabled"] = False
        patch_kwargs["config_override_mode"] = "sequence"
    updated = config_manager.patch_tool_fields(tool_id, **patch_kwargs)
    if not updated:
        raise HTTPException(status_code=404, detail="未找到该工具")
    tool_dump = updated.model_dump()
    tool_dump["effective_execution_mode"] = adapter_registry.resolve_tool_execution_mode(updated)
    return {"success": True, "tool": tool_dump, "blackbox_status": []}


@router.get("/api/tools/{tool_id}/config-file")
def read_tool_config_file_slot(tool_id: str, key: str):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    adapter = adapter_registry.get_adapter(tool.adapter_id)
    res = read_config_file_slot(adapter.spec, tool.root_dir, key)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "读取配置文件失败"))
    return res


@router.get("/api/tools/{tool_id}/config-snapshots", response_model=ToolConfigSnapshotsResponse)
def list_tool_config_snapshots(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    return {"success": True, "snapshots": config_snapshot_service.list_snapshots(tool_id)}


@router.post("/api/tools/{tool_id}/config-snapshots/{snapshot_id}/restore")
def restore_tool_config_snapshot(tool_id: str, snapshot_id: str):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    _ensure_tool_disk_writable(tool, "还原快照")
    res = config_snapshot_service.restore_snapshot(snapshot_id, delete_after=False, expected_tool_id=tool_id)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "还原配置快照失败"))
    return res


@router.post("/api/tools/{tool_id}/run")
def run_single_tool(tool_id: str, req: RunToolRequest):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定工具")
    return runner_service.start_tool_async(
        tool,
        req.override_args,
        req.use_gui,
        config_override=req.config_override,
        force_override_args=req.force_override_args,
    )


@router.post("/api/tools/{tool_id}/launch-gui")
def launch_tool_gui(tool_id: str, background: bool = False):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定工具")

    res = runner_service.launch_tool_client(tool, background=background)
    if not res.get("success"):
        raise HTTPException(status_code=int(res.get("status_code") or 400), detail=res.get("error") or "启动客户端失败")
    return res


@router.post("/api/tools/{tool_id}/web-takeover")
def takeover_tool_web_service(tool_id: str, auto_start: bool = True):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定工具")
    return runner_service.takeover_web_service(tool, auto_start=auto_start)


@router.post("/api/tools/{tool_id}/stop-web-service")
def stop_tool_web_service(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定工具")
    return runner_service.stop_web_service(tool)


@router.post("/api/tools/{tool_id}/window-takeover")
def takeover_tool_native_window(tool_id: str, action: str = "focus", auto_start: bool = True):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定工具")
    res = runner_service.takeover_tool_window(tool, action=action, auto_start=auto_start)
    if not res.get("success") and res.get("status_code"):
        raise HTTPException(status_code=int(res["status_code"]), detail=res.get("error") or "原生窗口接管失败")
    return res


@router.post("/api/tools/{tool_id}/stop")
def stop_single_tool(tool_id: str, kill_game: bool = True):
    return runner_service.stop_tool(tool_id, reason="用户在控制面板点击停止", kill_game=kill_game)


@router.post("/api/tools/{tool_id}/stdin")
def send_tool_stdin(tool_id: str, req: StdinRequest):
    return runner_service.send_stdin(tool_id, req.text)


@router.post("/api/tools/{tool_id}/check-update")
def check_tool_update(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到工具")
    return updater_service.check_tool_update(tool)


@router.post("/api/tools/{tool_id}/execute-update")
def execute_tool_update(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到工具")
    return updater_service.execute_tool_update(tool)


@router.get("/api/tools/{tool_id}/update-progress")
def get_tool_update_progress(tool_id: str):
    return updater_service.get_tool_update_progress(tool_id)
