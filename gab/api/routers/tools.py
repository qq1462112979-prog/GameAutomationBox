# -*- coding: utf-8 -*-
"""工具本体 (ToolEntry) 路由：本地发现、探测、图标、更新与工具本体级操作"""

import os
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from gab.adapters.tool_inspector import ToolInspector
from gab.core.config import config_manager
from gab.core.models import ProcessConfig, ResolvedProcess, ToolEntry
from gab.core.win_utils import get_local_tools_dir
from gab.services.icon_extractor import (
    build_icon_cache_headers,
    extract_tool_icon_png,
    load_cached_package_icon,
)
from gab.services.remote_access import require_local_request
from gab.services.runner import runner_service
from gab.services.tool_discovery import (
    get_local_tools_discovery_summary,
    import_discovered_tools,
    inspect_local_tool_candidate,
    scan_local_tools_directory,
)
from gab.services.tool_installer import tool_installer_service
from gab.services.tool_manager import tool_manager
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


class LocalDiscoveryInspectCandidateRequest(BaseModel):
    folder_name: str
    adapter_id: Optional[str] = None


class LocalDiscoveryImportItem(BaseModel):
    folder_name: str
    name: str = ""
    game_id: str = ""
    adapter_id: str = ""
    create_default_process: Optional[bool] = None


class LocalDiscoveryImportRequest(BaseModel):
    items: List[LocalDiscoveryImportItem] = Field(default_factory=list)
    create_default_process: bool = False


class OpenLocalToolsDirResponse(BaseModel):
    success: bool
    tools_dir: str


class ToolSaveResponse(BaseModel):
    success: bool
    tool: Dict[str, Any]


class ToolInstallStartRequest(BaseModel):
    adapter_id: str
    game_id: str = ""
    tool_name: str = ""
    install_mode: str = "portable"  # portable | custom
    folder_name: str = ""
    custom_dir: str = ""
    asset_name: str = ""
    create_default_process: bool = True


@router.get("/api/tools/install/preview")
def preview_upstream_tool_install(adapter_id: str, refresh: bool = False):
    """按需预览适配器对应的上游最新 Release 及推荐 Windows .zip 资产"""
    res = tool_installer_service.preview_install(adapter_id, force_refresh=refresh)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "获取上游 Release 预览失败"))
    return res


@router.get("/api/tools/install-tasks")
def list_active_tool_install_tasks():
    """列出当前活跃的上游工具安装任务快照"""
    return {"success": True, "tasks": tool_installer_service.list_active_install_tasks()}


@router.post("/api/tools/install", dependencies=[Depends(require_local_request)])
def start_upstream_tool_install(req: ToolInstallStartRequest):
    """从上游 GitHub Release 拉取 .zip 资产并事务化安装至 tools/ 或自定义路径"""
    res = tool_installer_service.start_install(
        adapter_id=req.adapter_id,
        game_id=req.game_id,
        tool_name=req.tool_name,
        install_mode=req.install_mode,
        folder_name=req.folder_name,
        custom_dir=req.custom_dir,
        asset_name=req.asset_name,
        create_default_process=req.create_default_process,
    )
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "启动工具安装失败"))
    return res


@router.get("/api/tools/install/{install_id}")
def get_upstream_tool_install_status(install_id: str):
    """查询指定上游工具安装任务的实时进度"""
    return tool_installer_service.get_install_status(install_id)


@router.post("/api/tools/install/{install_id}/cancel", dependencies=[Depends(require_local_request)])
def cancel_upstream_tool_install(install_id: str):
    """中止指定上游工具安装任务并清理临时文件"""
    res = tool_installer_service.cancel_install(install_id)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "取消安装失败"))
    return res


@router.get("/api/tools/local-discovery")
def list_local_discovery_tools():
    return scan_local_tools_directory()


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
    items_payload: List[Dict[str, Any]] = []
    for item in req.items:
        data = item.model_dump()
        if data.get("create_default_process") is None:
            data["create_default_process"] = req.create_default_process
        items_payload.append(data)
    return import_discovered_tools(items_payload, create_default_process=req.create_default_process)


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


@router.get("/api/tools")
def list_tools(game_id: Optional[str] = None):
    summaries = tool_manager.list_tools_with_summary(game_id=game_id)
    return {"success": True, "tools": summaries, "count": len(summaries)}


@router.post("/api/tools", response_model=ToolSaveResponse)
def save_tool_entry(tool: ToolEntry):
    if not (tool.name or "").strip():
        raise HTTPException(status_code=400, detail="工具名称不能为空")
    if tool.game_id and config_manager.get_game(tool.game_id) is None:
        raise HTTPException(status_code=400, detail="所属游戏条目不存在")
    summary = tool_manager.save_tool(tool)
    return {"success": True, "tool": summary}


@router.delete("/api/tools/{tool_id}")
def remove_tool_entry(tool_id: str):
    res = tool_manager.delete_tool(tool_id, is_process_running=runner_service.is_tool_running)
    if not res.get("success"):
        raise HTTPException(
            status_code=int(res.get("status_code") or 400),
            detail=str(res.get("error") or "删除工具本体失败"),
        )
    return res


@router.get("/api/tools/{tool_id}/icon")
def get_tool_executable_icon(tool_id: str, size: int = 48, v: str = ""):
    tool: Optional[ToolEntry] = config_manager.get_tool(tool_id)
    if tool is None:
        proc = config_manager.get_process(tool_id)
        if proc is not None:
            tool = config_manager.get_tool(proc.tool_id)
    if tool is None:
        raise HTTPException(status_code=404, detail="未找到指定的工具本体配置")

    parent_game = config_manager.get_game(tool.game_id) if tool.game_id else None
    fallback_game_path = parent_game.game_exec_path if parent_game else None

    png_bytes = extract_tool_icon_png(tool, size=size, fallback_game_path=fallback_game_path)
    if not png_bytes and parent_game and getattr(parent_game, "android_package", ""):
        png_bytes = load_cached_package_icon(parent_game.android_package, size=size)
    if not png_bytes:
        raise HTTPException(status_code=404, detail="未能提取到该工具执行程序的图标")

    return Response(
        content=png_bytes,
        media_type="image/png",
        headers=build_icon_cache_headers(v, max_age_seconds=120),
    )


@router.post("/api/tools/check-updates")
def check_all_tools_update():
    return updater_service.check_all_tools_update(source_label="手动全量检测")


@router.get("/api/tools/update-tasks")
def list_active_tool_update_tasks():
    return {
        "success": True,
        "tasks": updater_service.list_active_update_tasks(),
    }


@router.post("/api/tools/{tool_id}/check-update")
def check_tool_update(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if tool is None:
        proc = config_manager.get_process(tool_id)
        if proc is not None:
            tool = config_manager.get_tool(proc.tool_id)
    if tool is None:
        raise HTTPException(status_code=404, detail="未找到工具本体")
    return updater_service.check_tool_update(tool)


@router.post("/api/tools/{tool_id}/update")
def execute_tool_update(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if tool is None:
        proc = config_manager.get_process(tool_id)
        if proc is not None:
            tool = config_manager.get_tool(proc.tool_id)
    if tool is None:
        raise HTTPException(status_code=404, detail="未找到工具本体")
    return updater_service.execute_tool_update(tool)


@router.post("/api/tools/{tool_id}/execute-update")
def execute_tool_update_compat(tool_id: str):
    return execute_tool_update(tool_id)


@router.post("/api/tools/{tool_id}/update/cancel")
def cancel_tool_update(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if tool is None:
        proc = config_manager.get_process(tool_id)
        if proc is not None:
            tool = config_manager.get_tool(proc.tool_id)
    if tool is None:
        raise HTTPException(status_code=404, detail="未找到工具本体")
    return updater_service.cancel_tool_update(tool.id)


@router.get("/api/tools/{tool_id}/update-status")
def get_tool_update_status(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if tool is None:
        proc = config_manager.get_process(tool_id)
        if proc is not None:
            tool = config_manager.get_tool(proc.tool_id)
    if tool is None:
        raise HTTPException(status_code=404, detail="未找到工具本体")
    return updater_service.get_tool_update_progress(tool.id)


@router.get("/api/tools/{tool_id}/update-progress")
def get_tool_update_progress_compat(tool_id: str):
    return get_tool_update_status(tool_id)


def _resolve_tool_for_tool_action(tool_id: str) -> ResolvedProcess:
    tool = config_manager.get_tool(tool_id)
    if tool is None:
        proc = config_manager.get_process(tool_id)
        if proc is not None:
            tool = config_manager.get_tool(proc.tool_id)
    if tool is None:
        raise HTTPException(status_code=404, detail="未找到指定的工具本体配置")

    procs = config_manager.list_processes(tool_id=tool.id)
    for proc in procs:
        if runner_service.is_tool_running(proc.id):
            resolved = config_manager.get_resolved_process(proc.id)
            if resolved is not None:
                return resolved
    if procs:
        resolved = config_manager.get_resolved_process(procs[0].id)
        if resolved is not None:
            return resolved

    parent_game = config_manager.get_game(tool.game_id) if tool.game_id else None
    synthetic = ProcessConfig(id=tool.id, tool_id=tool.id, name=tool.name)
    return ResolvedProcess.from_entities(synthetic, tool, parent_game)


@router.post("/api/tools/{tool_id}/launch-gui")
def launch_tool_gui(tool_id: str, background: bool = False):
    resolved = _resolve_tool_for_tool_action(tool_id)
    res = runner_service.launch_tool_client(resolved, background=background)
    if not res.get("success"):
        raise HTTPException(
            status_code=int(res.get("status_code") or 400),
            detail=res.get("error") or "启动客户端失败",
        )
    return res


@router.post("/api/tools/{tool_id}/web-takeover")
def takeover_tool_web_service(tool_id: str, auto_start: bool = True):
    resolved = _resolve_tool_for_tool_action(tool_id)
    return runner_service.takeover_web_service(resolved, auto_start=auto_start)


@router.post("/api/tools/{tool_id}/stop-web-service")
def stop_tool_web_service(tool_id: str):
    resolved = _resolve_tool_for_tool_action(tool_id)
    return runner_service.stop_web_service(resolved)
