# -*- coding: utf-8 -*-
"""第三方脚本工具库管理、图标提取、运行控制、WebUI 接管与更新路由"""

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from gab.adapters.config_engine import (
    apply_task_sequence_update,
    read_config_file_slot,
    resolve_touched_files_for_sequence,
    write_config_file_slot,
)
from gab.adapters.registry import adapter_registry
from gab.adapters.tool_inspector import ToolInspector
from gab.core.config import config_manager
from gab.core.models import ToolConfig
from gab.services.config_snapshot import config_snapshot_service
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
    config_override: Optional[Dict[str, Any]] = None
    force_override_args: bool = False


class ToolPresetSequenceRequest(BaseModel):
    config_override_enabled: bool = True
    instance_id: str = ""
    sequence_key: str = ""
    tasks: List[Dict[str, Any]] = Field(default_factory=list)


class TaskSequenceWriteRequest(BaseModel):
    instance_id: str = ""
    sequence_key: str = ""
    tasks: List[Dict[str, Any]] = Field(default_factory=list)
    set_active: bool = False
    create_backup: bool = True


class ConfigFileWriteRequest(BaseModel):
    key: str
    content: Any = None
    raw_text: Optional[str] = None
    create_backup: bool = True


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
def get_tool_adapter_settings(tool_id: str, instance_id: str = "", sequence_key: str = ""):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    return {
        "success": True,
        "data": ToolInspector.read_tool_config(tool, instance_id=instance_id, sequence_key=sequence_key),
    }


@router.post("/api/tools/{tool_id}/adapter-settings")
def save_tool_adapter_settings(tool_id: str, payload: Dict[str, Any]):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    return ToolInspector.write_tool_config(tool, payload)


@router.get("/api/tools/{tool_id}/config-schema")
def probe_tool_config_schema(tool_id: str, instance_id: str = "", sequence_key: str = ""):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    return {
        "success": True,
        "data": ToolInspector.read_tool_config(tool, instance_id=instance_id, sequence_key=sequence_key),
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


@router.post("/api/tools/{tool_id}/preset-sequence")
def save_tool_preset_sequence(tool_id: str, req: ToolPresetSequenceRequest):
    """保存或清除脚本卡片的非破坏性任务序列预设（仅写入 GAB 配置，不动工具磁盘源文件）"""
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    if req.config_override_enabled:
        updated = config_manager.patch_tool_fields(
            tool_id,
            config_override_enabled=True,
            config_instance_id=str(req.instance_id or "").strip(),
            config_sequence_key=str(req.sequence_key or "").strip(),
            task_overrides=list(req.tasks or []),
        )
    else:
        updated = config_manager.patch_tool_fields(
            tool_id,
            config_override_enabled=False,
            config_instance_id="",
            config_sequence_key="",
            task_overrides=[],
        )
    if not updated:
        raise HTTPException(status_code=404, detail="未找到该工具")
    tool_dump = updated.model_dump()
    tool_dump["effective_execution_mode"] = adapter_registry.resolve_tool_execution_mode(updated)
    return {"success": True, "tool": tool_dump}


@router.post("/api/tools/{tool_id}/task-sequence")
def save_tool_task_sequence(tool_id: str, req: TaskSequenceWriteRequest):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    _ensure_tool_disk_writable(tool, "修改其本地任务序列")

    adapter = adapter_registry.get_adapter(tool.adapter_id)
    if not adapter.spec.config_schema.supports_schema_edit:
        raise HTTPException(status_code=400, detail=f"适配器 [{adapter.name}] 未开启结构化配置写入")

    backup_id = ""
    if req.create_backup and tool.root_dir:
        touched = resolve_touched_files_for_sequence(
            adapter.spec,
            tool.root_dir,
            instance_id=req.instance_id,
            sequence_key=req.sequence_key,
            set_active=req.set_active,
        )
        if touched:
            snap = config_snapshot_service.create_snapshot(
                tool_id=tool.id,
                root_dir=tool.root_dir,
                rel_paths=touched,
                kind="manual_backup",
                note=f"任务序列写回前备份 (实例: {req.instance_id or '默认'})",
            )
            if snap.get("success"):
                backup_id = snap.get("snapshot_id", "")

    res = apply_task_sequence_update(
        adapter.spec,
        tool.root_dir,
        tasks_payload=req.tasks,
        instance_id=req.instance_id,
        sequence_key=req.sequence_key,
        set_active=req.set_active,
    )
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "写回任务序列失败"))
    if backup_id:
        res["backup_snapshot_id"] = backup_id
    return res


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


@router.post("/api/tools/{tool_id}/config-file")
def write_tool_config_file_slot(tool_id: str, req: ConfigFileWriteRequest):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    _ensure_tool_disk_writable(tool, "修改配置文件")
    adapter = adapter_registry.get_adapter(tool.adapter_id)

    cf = next((c for c in (adapter.spec.config_schema.config_files or []) if c.key == req.key), None)
    backup_id = ""
    if req.create_backup and cf and tool.root_dir:
        snap = config_snapshot_service.create_snapshot(
            tool_id=tool.id,
            root_dir=tool.root_dir,
            rel_paths=[cf.path],
            kind="manual_backup",
            note=f"编辑配置文件 [{cf.label or cf.key}] 前备份",
        )
        if snap.get("success"):
            backup_id = snap.get("snapshot_id", "")

    res = write_config_file_slot(
        adapter.spec,
        tool.root_dir,
        key=req.key,
        content=req.content,
        raw_text=req.raw_text,
    )
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "写回配置文件失败"))
    if backup_id:
        res["backup_snapshot_id"] = backup_id
    return res


@router.get("/api/tools/{tool_id}/config-snapshots")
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
    res = config_snapshot_service.restore_snapshot(snapshot_id, delete_after=False)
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
        req.dry_run,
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
