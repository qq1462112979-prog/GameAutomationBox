# -*- coding: utf-8 -*-
"""第三方脚本工具库管理、图标提取、运行控制、WebUI 接管与更新路由"""

from typing import Any, Dict, Optional

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel

from gab.adapters.registry import adapter_registry
from gab.adapters.tool_inspector import ToolInspector
from gab.core.config import config_manager
from gab.core.models import ToolConfig
from gab.services.icon_extractor import extract_tool_icon_png, load_cached_package_icon
from gab.services.runner import runner_service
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
    dry_run: bool = False


class StdinRequest(BaseModel):
    text: str


@router.get("/api/tools/discover")
def auto_discover_tools_on_drives():
    return {"discovered": ToolInspector.auto_discover_on_drives()}


@router.post("/api/tools/inspect")
def inspect_tool_directory(req: InspectDirRequest):
    return ToolInspector.inspect_directory(req.path, adapter_id=req.adapter_id)


@router.post("/api/tools/inspect-cli")
def inspect_tool_cli_options(req: InspectCliRequest):
    return ToolInspector.inspect_cli_options(
        exec_path=req.exec_path,
        adapter_id=req.adapter_id,
        root_dir=req.root_dir,
        run_probe=req.run_probe,
        execution_mode_override=req.execution_mode_override,
    )


@router.get("/api/tools/{tool_id}/icon")
def get_tool_executable_icon(tool_id: str, size: int = 48):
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
        headers={"Cache-Control": "private, max-age=120"},
    )


@router.get("/api/tools/icon")
def get_tool_icon_by_query(tool_id: str = "", path: str = "", root_dir: str = "", size: int = 48):
    if tool_id:
        return get_tool_executable_icon(tool_id=tool_id, size=size)

    class _DummyTool:
        def __init__(self, p: str, r: str):
            self.gui_exec_path = p
            self.cli_exec_path = p
            self.root_dir = r
            self.name = ""

    png_bytes = extract_tool_icon_png(_DummyTool(path, root_dir), size=size)
    if not png_bytes:
        raise HTTPException(status_code=404, detail="未能提取到目标图标")

    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"Cache-Control": "private, max-age=120"},
    )


@router.post("/api/tools")
def save_tool_config(tool: ToolConfig):
    config_manager.upsert_tool(tool)
    tool_dump = tool.model_dump()
    tool_dump["effective_execution_mode"] = adapter_registry.resolve_tool_execution_mode(tool)
    return {"success": True, "tool": tool_dump}


@router.delete("/api/tools/{tool_id}")
def remove_tool_config(tool_id: str):
    if runner_service.is_tool_running(tool_id):
        raise HTTPException(status_code=400, detail="该工具正在运行中，请先停止后再删除")
    ok = config_manager.delete_tool(tool_id)
    return {"success": ok}


@router.get("/api/tools/{tool_id}/adapter-settings")
def get_tool_adapter_settings(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    return {"success": True, "data": ToolInspector.read_tool_config(tool)}


@router.post("/api/tools/{tool_id}/adapter-settings")
def save_tool_adapter_settings(tool_id: str, payload: Dict[str, Any]):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    return ToolInspector.write_tool_config(tool, payload)


@router.post("/api/tools/{tool_id}/run")
def run_single_tool(tool_id: str, req: RunToolRequest):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定工具")
    return runner_service.start_tool_async(tool, req.override_args, req.use_gui, req.dry_run)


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
