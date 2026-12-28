# -*- coding: utf-8 -*-
"""流程预设 (ProcessConfig) 路由：流程 CRUD、配置沙盒/快照、运行控制与触发接管"""

from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Body, HTTPException
from pydantic import BaseModel, Field

from gab.adapters.config_engine import read_config_file_by_path, read_config_file_slot
from gab.adapters.registry import adapter_registry
from gab.adapters.tool_inspector import ToolInspector
from gab.core.config import config_manager
from gab.core.models import (
    OnStuckPolicy,
    ProcessConfig,
    ResolvedProcess,
    WatchdogConfig,
)
from gab.services.config_snapshot import config_snapshot_service
from gab.services.process_monitor import process_monitor_service
from gab.services.runner import runner_service
from gab.services.tool_manager import tool_manager

router = APIRouter()


class RunProcessRequest(BaseModel):
    override_args: str = ""
    use_gui: bool = False
    config_override: Optional[Dict[str, Any]] = None
    force_override_args: bool = False


class ProcessPresetSequenceRequest(BaseModel):
    config_override_enabled: bool = True
    instance_id: str = ""
    sequence_key: str = ""
    tasks: List[Dict[str, Any]] = Field(default_factory=list)
    cli_args: Optional[str] = None
    gui_args: Optional[str] = None


class BlackboxProfileCaptureRequest(BaseModel):
    rel_paths: List[str] = Field(default_factory=list)
    auxiliary: bool = False


class StdinRequest(BaseModel):
    text: str


class ConfigSnapshotRestoreRequest(BaseModel):
    snapshot_id: str = ""


def _get_process_or_404(process_id: str) -> ProcessConfig:
    proc = config_manager.get_process(process_id)
    if proc is None:
        raise HTTPException(status_code=404, detail="未找到指定的流程预设")
    return proc


def _get_resolved_or_404(process_id: str) -> ResolvedProcess:
    resolved = config_manager.get_resolved_process(process_id)
    if resolved is None:
        raise HTTPException(status_code=404, detail="未找到指定的流程预设或所属工具本体")
    return resolved


def _process_dict(proc: ProcessConfig) -> Dict[str, Any]:
    data = proc.model_dump()
    resolved = config_manager.get_resolved_process(proc.id)
    data["effective_execution_mode"] = (
        adapter_registry.resolve_tool_execution_mode(resolved) if resolved is not None else ""
    )
    return data


def _ensure_process_disk_writable(resolved: ResolvedProcess, action_desc: str) -> None:
    """校验当前流程及其同根目录流程当前未在运行，避免配置写入/还原物理配置冲突"""
    if runner_service.is_tool_running(resolved.id):
        raise HTTPException(status_code=400, detail=f"流程 [{resolved.name}] 正在运行中，请先停止后再{action_desc}")
    conflict = runner_service.find_root_conflict(resolved)
    if conflict:
        raise HTTPException(
            status_code=400,
            detail=f"同工具目录的流程 [{conflict['tool_name']}] 正在运行中，请先停止后再{action_desc}",
        )


@router.get("/api/processes")
def list_processes(tool_id: Optional[str] = None, game_id: Optional[str] = None):
    processes = config_manager.list_processes(tool_id=tool_id, game_id=game_id)
    items = [_process_dict(p) for p in processes]
    return {"success": True, "processes": items, "count": len(items)}


@router.post("/api/processes")
def save_process_config(proc: ProcessConfig):
    if not (proc.name or "").strip():
        raise HTTPException(status_code=400, detail="流程名称不能为空")
    tool = config_manager.get_tool(proc.tool_id)
    if tool is None:
        raise HTTPException(status_code=400, detail="所属工具本体不存在")
    existing = config_manager.get_process(proc.id)
    if existing is None and proc.watchdog == WatchdogConfig():
        adapter = adapter_registry.get_adapter(tool.adapter_id)
        dw = getattr(getattr(adapter.spec, "observation", None), "default_watchdog", None)
        if dw is not None:
            try:
                pol = OnStuckPolicy(str(dw.on_stuck_policy).strip().lower())
            except ValueError:
                pol = proc.watchdog.on_stuck_policy
            proc.watchdog = proc.watchdog.model_copy(
                update={
                    "max_duration_minutes": dw.max_duration_minutes,
                    "log_idle_minutes": dw.log_idle_minutes,
                    "on_stuck_policy": pol,
                    "max_retries": dw.max_retries,
                }
            )
    config_manager.save_process(proc)
    return {"success": True, "process": _process_dict(proc)}


@router.get("/api/processes/{process_id}")
def get_process_config(process_id: str):
    proc = _get_process_or_404(process_id)
    return {"success": True, "process": _process_dict(proc)}


@router.delete("/api/processes/{process_id}")
def remove_process_config(process_id: str):
    res = tool_manager.delete_process(process_id, is_process_running=runner_service.is_tool_running)
    if not res.get("success"):
        raise HTTPException(
            status_code=int(res.get("status_code") or 400),
            detail=str(res.get("error") or "删除流程预设失败"),
        )
    return res


# ---------------------------------------------------------------------------
# 配置预设 / 黑盒模板 / 配置快照
# ---------------------------------------------------------------------------
def _get_config_preset_payload(proc: ProcessConfig) -> Dict[str, Any]:
    return {
        "config_override_enabled": proc.config_override_enabled,
        "config_override_mode": proc.config_override_mode,
        "config_sequence_key": proc.config_sequence_key,
        "config_instance_id": proc.config_instance_id,
        "task_overrides": list(proc.task_overrides or []),
        "blackbox_profile_files": list(proc.blackbox_profile_files or []),
        "cli_args": proc.cli_args,
        "gui_args": proc.gui_args,
    }


@router.get("/api/processes/{process_id}/config-preset")
def get_process_config_preset(process_id: str):
    proc = _get_process_or_404(process_id)
    return {
        "success": True,
        "process": _process_dict(proc),
        "config_preset": _get_config_preset_payload(proc),
    }


@router.post("/api/processes/{process_id}/config-preset")
def save_process_config_preset(process_id: str, req: ProcessPresetSequenceRequest):
    """保存或清除流程预设的任务序列沙盒（仅写入 GAB 配置，不动工具磁盘源文件）"""
    proc = _get_process_or_404(process_id)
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
    else:
        patch_kwargs = {
            "config_override_enabled": False,
            "config_override_mode": "sequence",
            "config_instance_id": "",
            "config_sequence_key": "",
            "task_overrides": [],
        }
    updated = config_manager.patch_process_fields(proc.id, **patch_kwargs)
    if updated is None:
        raise HTTPException(status_code=404, detail="未找到指定的流程预设")
    return {
        "success": True,
        "process": _process_dict(updated),
        "config_preset": _get_config_preset_payload(updated),
    }


@router.post("/api/processes/{process_id}/preset-sequence")
def save_process_preset_sequence_compat(process_id: str, req: ProcessPresetSequenceRequest):
    return save_process_config_preset(process_id, req)


@router.post("/api/processes/{process_id}/blackbox-profile/capture")
def capture_process_blackbox_profile(process_id: str, req: BlackboxProfileCaptureRequest):
    """只读捕获工具当前磁盘配置文件为流程黑盒模板（运行前快照替换，结束后无损还原）"""
    resolved = _get_resolved_or_404(process_id)
    adapter = adapter_registry.get_adapter(resolved.adapter_id)
    cap = config_snapshot_service.capture_blackbox_profile(
        adapter.spec,
        resolved.root_dir,
        rel_paths=req.rel_paths,
    )
    if not cap.get("success"):
        raise HTTPException(status_code=400, detail=cap.get("error", "捕获黑盒配置模板失败"))

    captured_files = cap["files"]
    patch_kwargs: Dict[str, Any] = {
        "config_override_enabled": True,
        "blackbox_profile_files": captured_files,
    }
    if not req.auxiliary:
        patch_kwargs["config_override_mode"] = "blackbox"
    updated = config_manager.patch_process_fields(process_id, **patch_kwargs)
    if updated is None:
        raise HTTPException(status_code=404, detail="未找到指定的流程预设")
    blackbox_status = config_snapshot_service.inspect_blackbox_profile_status(
        resolved.root_dir,
        updated.blackbox_profile_files,
    )
    return {"success": True, "process": _process_dict(updated), "blackbox_status": blackbox_status}


@router.post("/api/processes/{process_id}/blackbox-profile")
def capture_process_blackbox_profile_compat(process_id: str, req: BlackboxProfileCaptureRequest):
    return capture_process_blackbox_profile(process_id, req)


@router.delete("/api/processes/{process_id}/blackbox-profile")
def clear_process_blackbox_profile(process_id: str):
    """清除流程的黑盒配置模板（不动工具磁盘源文件）"""
    proc = _get_process_or_404(process_id)
    patch_kwargs: Dict[str, Any] = {"blackbox_profile_files": []}
    if proc.config_override_mode == "blackbox":
        patch_kwargs["config_override_enabled"] = False
        patch_kwargs["config_override_mode"] = "sequence"
    updated = config_manager.patch_process_fields(process_id, **patch_kwargs)
    if updated is None:
        raise HTTPException(status_code=404, detail="未找到指定的流程预设")
    return {"success": True, "process": _process_dict(updated), "blackbox_status": []}


@router.get("/api/processes/{process_id}/config-schema")
def probe_process_config_schema(process_id: str, instance_id: str = "", sequence_key: str = ""):
    resolved = _get_resolved_or_404(process_id)
    data = ToolInspector.read_tool_config(resolved, instance_id=instance_id, sequence_key=sequence_key)
    active_pids = process_monitor_service.find_tool_process_pids(
        configured_tools=config_manager.list_resolved_processes(),
        target_tool_id=resolved.id,
        running_tools_summary=runner_service.get_running_tools_summary(),
    )
    data["active_pids"] = active_pids
    data["process_active"] = bool(active_pids)
    data["blackbox_status"] = config_snapshot_service.inspect_blackbox_profile_status(
        resolved.root_dir,
        resolved.blackbox_profile_files,
    )
    return {"success": True, "data": data}


@router.get("/api/processes/{process_id}/config-file")
def read_process_config_file_slot(process_id: str, key: str = "", path: str = ""):
    resolved = _get_resolved_or_404(process_id)
    adapter = adapter_registry.get_adapter(resolved.adapter_id)
    clean_path = (path or "").strip()
    clean_key = (key or "").strip()
    if clean_path:
        res = read_config_file_by_path(adapter.spec, resolved.root_dir, clean_path)
    elif clean_key:
        res = read_config_file_slot(adapter.spec, resolved.root_dir, clean_key)
    else:
        raise HTTPException(status_code=400, detail="缺少要读取的配置文件 key 或 path")
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "读取配置文件失败"))
    return res


@router.get("/api/processes/{process_id}/config-snapshot")
def get_process_config_snapshot(process_id: str):
    _get_process_or_404(process_id)
    return {"success": True, "snapshots": config_snapshot_service.list_snapshots(process_id)}


@router.get("/api/processes/{process_id}/config-snapshots")
def list_process_config_snapshots_compat(process_id: str):
    return get_process_config_snapshot(process_id)


def _restore_process_config_snapshot(process_id: str, snapshot_id: str):
    if not (snapshot_id or "").strip():
        raise HTTPException(status_code=400, detail="缺少要还原的快照 ID")
    resolved = _get_resolved_or_404(process_id)
    _ensure_process_disk_writable(resolved, "还原快照")
    res = config_snapshot_service.restore_snapshot(
        snapshot_id,
        delete_after=False,
        expected_tool_id=process_id,
    )
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "还原配置快照失败"))
    return res


@router.post("/api/processes/{process_id}/config-snapshot/restore")
def restore_process_config_snapshot(
    process_id: str,
    req: Optional[ConfigSnapshotRestoreRequest] = Body(default=None),
    snapshot_id: str = "",
):
    sid = (snapshot_id or "").strip() or (req.snapshot_id.strip() if req is not None else "")
    return _restore_process_config_snapshot(process_id, sid)


@router.post("/api/processes/{process_id}/config-snapshot/{snapshot_id}/restore")
def restore_process_config_snapshot_by_path(process_id: str, snapshot_id: str):
    return _restore_process_config_snapshot(process_id, snapshot_id)


@router.post("/api/processes/{process_id}/config-snapshots/{snapshot_id}/restore")
def restore_process_config_snapshot_compat(process_id: str, snapshot_id: str):
    return _restore_process_config_snapshot(process_id, snapshot_id)


# ---------------------------------------------------------------------------
# 运行与接管
# ---------------------------------------------------------------------------
@router.post("/api/processes/{process_id}/run")
def run_process(process_id: str, req: RunProcessRequest):
    resolved = _get_resolved_or_404(process_id)
    return runner_service.start_tool_async(
        resolved,
        req.override_args,
        req.use_gui,
        config_override=req.config_override,
        force_override_args=req.force_override_args,
    )


@router.post("/api/processes/{process_id}/launch-gui")
def launch_process_gui(process_id: str, background: bool = False):
    resolved = _get_resolved_or_404(process_id)
    res = runner_service.launch_tool_client(resolved, background=background)
    if not res.get("success"):
        raise HTTPException(status_code=int(res.get("status_code") or 400), detail=res.get("error") or "启动客户端失败")
    return res


@router.post("/api/processes/{process_id}/web-takeover")
def takeover_process_web_service(process_id: str, auto_start: bool = True):
    resolved = _get_resolved_or_404(process_id)
    return runner_service.takeover_web_service(resolved, auto_start=auto_start)


@router.post("/api/processes/{process_id}/stop-web-service")
def stop_process_web_service(process_id: str):
    resolved = _get_resolved_or_404(process_id)
    return runner_service.stop_web_service(resolved)


@router.post("/api/processes/{process_id}/window-takeover")
def takeover_process_native_window(process_id: str, action: str = "focus", auto_start: bool = True):
    resolved = _get_resolved_or_404(process_id)
    res = runner_service.takeover_tool_window(resolved, action=action, auto_start=auto_start)
    if not res.get("success") and res.get("status_code"):
        raise HTTPException(status_code=int(res["status_code"]), detail=res.get("error") or "原生窗口接管失败")
    return res


@router.post("/api/processes/{process_id}/stop")
def stop_process(process_id: str, kill_game: bool = True):
    return runner_service.stop_tool(process_id, reason="用户在控制面板点击停止", kill_game=kill_game)


@router.post("/api/processes/{process_id}/stdin")
def send_process_stdin(process_id: str, req: StdinRequest):
    return runner_service.send_stdin(process_id, req.text)
