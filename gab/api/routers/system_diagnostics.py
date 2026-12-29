# -*- coding: utf-8 -*-
"""进程监控查杀、本地文件对话框、全局日志清理与历史日志审计路由"""

import asyncio
import os
from typing import Any, Dict, List, Optional, Set, Tuple

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field

from gab.core.config import config_manager
from gab.services.process_monitor import process_monitor_service
from gab.services.remote_access import require_local_request
from gab.services.runner import runner_service

router = APIRouter()

DEFAULT_HISTORY_LOG_TAIL_BYTES = 256 * 1024
MAX_HISTORY_LOG_TAIL_BYTES = 2 * 1024 * 1024
MAX_HISTORY_LOG_FULL_BYTES = 8 * 1024 * 1024
MAX_HISTORY_LOG_TAIL_LINES = 50000


class DialogPickRequest(BaseModel):
    mode: str = "folder"
    initial_dir: str = ""
    title: str = ""
    filetypes: Optional[List[List[str]]] = None


class DialogPickResponse(BaseModel):
    success: bool
    path: str = ""
    error: Optional[str] = None


class ProcessSummaryModel(BaseModel):
    total_running: int = 0
    total_memory_mb: float = 0.0


class GameProcessesDataModel(BaseModel):
    summary: ProcessSummaryModel = Field(default_factory=ProcessSummaryModel)
    emulators: List[Dict[str, Any]] = Field(default_factory=list)
    games: List[Dict[str, Any]] = Field(default_factory=list)
    tools: List[Dict[str, Any]] = Field(default_factory=list)
    others: List[Dict[str, Any]] = Field(default_factory=list)
    tool_presence: Dict[str, Any] = Field(default_factory=dict)


class GameProcessesResponse(BaseModel):
    success: bool = True
    data: GameProcessesDataModel
    cached: bool = False
    stale: bool = False
    refreshing: bool = False
    updated_at: float = 0.0


class KillProcessRequest(BaseModel):
    pid: Optional[int] = None
    process_name: Optional[str] = None
    name: Optional[str] = None
    adb_address: Optional[str] = None
    android_package: Optional[str] = None
    emu_dir: Optional[str] = ""


class KillProcessResponse(BaseModel):
    success: bool
    message: Optional[str] = None
    error: Optional[str] = None


class KillAllGamesRequest(BaseModel):
    additional_names: Optional[List[str]] = None


class KillAllGamesResponse(BaseModel):
    success: bool
    killed_count: int = 0
    killed_processes: List[str] = Field(default_factory=list)
    message: str = ""


class SimpleSuccessResponse(BaseModel):
    success: bool = True


class HistoryLogResponse(BaseModel):
    success: bool
    run_id: str
    tool_name: str = ""
    start_time: str = ""
    status: str = ""
    duration_seconds: float = 0.0
    command_line: str = ""
    log_path: str = ""
    path: str = ""
    content: str = ""
    truncated: bool = False
    total_bytes: int = 0
    returned_bytes: int = 0
    error: Optional[str] = None


class OpenHistoryLogResponse(BaseModel):
    success: bool
    message: Optional[str] = None
    error: Optional[str] = None


def _read_bounded_tail_utf8(
    log_path: str,
    max_bytes: int,
    tail_lines: Optional[int] = None,
) -> Tuple[str, bool, int, int]:
    """从文件尾部安全按 UTF-8 字符边界读取有界日志，避免大日志文件撑爆内存"""
    total_bytes = os.path.getsize(log_path)
    capped_bytes = max(1, max_bytes)
    truncated = total_bytes > capped_bytes

    with open(log_path, "rb") as f:
        if truncated:
            offset = total_bytes - capped_bytes
            f.seek(offset)
            raw = f.read(capped_bytes)
            # 跳过落入多字节 UTF-8 字符中间的续字节 (10xxxxxx)，保证解码边界干净
            skip = 0
            raw_len = len(raw)
            while skip < raw_len and (raw[skip] & 0xC0) == 0x80:
                skip += 1
            if skip > 0:
                raw = raw[skip:]
        else:
            raw = f.read()

    returned_bytes = len(raw)
    content = raw.decode("utf-8", errors="replace")

    if tail_lines is not None and tail_lines > 0:
        line_limit = min(tail_lines, MAX_HISTORY_LOG_TAIL_LINES)
        lines = content.splitlines(keepends=True)
        if len(lines) > line_limit:
            content = "".join(lines[-line_limit:])
            truncated = True
            returned_bytes = len(content.encode("utf-8"))

    return content, truncated, total_bytes, returned_bytes


@router.post("/api/dialog/pick", dependencies=[Depends(require_local_request)], response_model=DialogPickResponse)
async def open_native_file_dialog(req: DialogPickRequest):
    """调用 Windows 原生文件夹/文件选择对话框（异步线程池执行，避免阻塞事件循环）"""
    def _open_tk() -> Dict[str, Any]:
        try:
            import tkinter as tk
            from tkinter import filedialog

            root = tk.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            init_d = req.initial_dir if (req.initial_dir and os.path.exists(req.initial_dir)) else ""
            if req.mode == "file":
                dlg_kwargs: Dict[str, Any] = {
                    "title": req.title or "选择脚本或可执行程序",
                    "initialdir": init_d,
                }
                if req.filetypes:
                    dlg_kwargs["filetypes"] = [(ft[0], ft[1]) for ft in req.filetypes if len(ft) >= 2]
                p = filedialog.askopenfilename(**dlg_kwargs)
            else:
                p = filedialog.askdirectory(
                    title=req.title or "选择第三方自动化脚本根目录",
                    initialdir=init_d,
                )
            root.destroy()
            val = os.path.normpath(p) if p else ""
            return {"success": bool(val), "path": val, "error": None}
        except Exception as e:
            return {"success": False, "path": "", "error": str(e)}

    try:
        return await asyncio.wait_for(asyncio.to_thread(_open_tk), timeout=120)
    except asyncio.TimeoutError:
        return {"success": False, "path": "", "error": "文件选择超时"}


@router.get("/api/system/game-processes", response_model=GameProcessesResponse)
async def get_system_game_processes(refresh: bool = False):
    """非阻塞返回最新缓存的模拟器、游戏客户端与自动化脚本进程快照（后台单飞刷新）"""
    data, meta = process_monitor_service.get_cached_snapshot_with_meta(
        configured_tools=config_manager.list_resolved_processes(),
        configured_games=list(config_manager.config.games),
        force_refresh=refresh,
    )
    return {
        "success": True,
        "data": data,
        "cached": bool(meta.get("cached", False)),
        "stale": bool(meta.get("stale", False)),
        "refreshing": bool(meta.get("refreshing", False)),
        "updated_at": float(meta.get("updated_at", 0.0)),
    }


@router.post("/api/system/kill-process", response_model=KillProcessResponse)
def kill_single_process(req: KillProcessRequest):
    """强行终止指定的进程 (PID、进程名或 ADB 模拟器内包名)"""
    res = process_monitor_service.kill_process(
        pid=req.pid,
        process_name=req.process_name or req.name,
        adb_address=req.adb_address,
        android_package=req.android_package,
        emu_dir=req.emu_dir or "",
    )
    runner_service.emit_system_log(f"用户在监控面板终止进程: {res.get('message') or res.get('error')}")
    return res


@router.post("/api/system/kill-all-games", response_model=KillAllGamesResponse)
def kill_all_game_processes(req: Optional[KillAllGamesRequest] = Body(default=None)):
    """一键清理并强行终止所有相关的游戏客户端与模拟器残余进程"""
    additional_names = req.additional_names if req else None
    res = process_monitor_service.kill_all_game_and_emulator_processes(additional_names)
    runner_service.emit_system_log(f"用户执行了一键清理游戏/模拟器进程: {res.get('message')}")
    return res


@router.post("/api/logs/clear", response_model=SimpleSuccessResponse)
def clear_global_logs():
    runner_service.clear_global_logs()
    return {"success": True}


@router.post("/api/anomalies/clear", response_model=SimpleSuccessResponse)
def clear_anomaly_reports():
    config_manager.clear_anomalies()
    return {"success": True}


class HistoryCalendarDayModel(BaseModel):
    date: str
    total: int = 0
    completed: int = 0
    failed: int = 0
    stuck: int = 0
    terminated: int = 0
    running: int = 0
    abnormal: int = 0
    total_duration_seconds: float = 0.0
    unique_processes: int = 0


class HistoryCalendarSummaryModel(BaseModel):
    total_runs: int = 0
    active_days: int = 0
    completed: int = 0
    failed: int = 0
    stuck: int = 0
    terminated: int = 0
    running: int = 0
    abnormal: int = 0
    success_rate: Optional[float] = None
    total_duration_seconds: float = 0.0
    avg_daily_duration_seconds: float = 0.0
    max_daily_runs: int = 0
    longest_streak_days: int = 0
    current_streak_days: int = 0


class HistoryCalendarResponse(BaseModel):
    success: bool = True
    month: str
    today: str
    available_months: List[str] = Field(default_factory=list)
    summary: HistoryCalendarSummaryModel
    days: List[HistoryCalendarDayModel] = Field(default_factory=list)


class HistoryCalendarYearResponse(BaseModel):
    success: bool = True
    year: int
    today: str
    available_years: List[int] = Field(default_factory=list)
    summary: HistoryCalendarSummaryModel
    days: List[HistoryCalendarDayModel] = Field(default_factory=list)


class HistoryQueryResponse(BaseModel):
    success: bool = True
    date: Optional[str] = None
    month: Optional[str] = None
    total: int = 0
    records: List[Dict[str, Any]] = Field(default_factory=list)


class HistorySyncManifestMonth(BaseModel):
    month: str
    record_count: int = 0
    abnormal_count: int = 0
    latest_start_time: str = ""
    etag: str = ""


class HistorySyncManifestResponse(BaseModel):
    success: bool = True
    schema_version: int = 1
    generated_at: str
    months: List[HistorySyncManifestMonth] = Field(default_factory=list)


def _get_active_run_ids() -> Set[str]:
    """获取当前 runner 真实活跃执行中的 run_id 集合"""
    active_ids: Set[str] = set()
    active_contexts = getattr(runner_service, "active_contexts", None)
    if isinstance(active_contexts, dict):
        for ctx in list(active_contexts.values()):
            run_rec = getattr(ctx, "run_record", None)
            rid = getattr(run_rec, "run_id", None)
            if isinstance(rid, str) and rid:
                active_ids.add(rid)
    return active_ids


@router.get("/api/history/calendar", response_model=HistoryCalendarResponse)
def get_history_calendar(
    month: Optional[str] = None,
    game_id: Optional[str] = None,
    tool_id: Optional[str] = None,
    status: Optional[str] = None,
):
    """获取指定自然月（默认本月）的运行历史日历聚合统计"""
    try:
        return config_manager.get_history_calendar(
            month=month,
            game_id=(game_id or None),
            tool_id=(tool_id or None),
            status=(status or None),
            active_run_ids=_get_active_run_ids(),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/api/history/calendar/year", response_model=HistoryCalendarYearResponse)
def get_history_calendar_year(
    year: Optional[int] = None,
    game_id: Optional[str] = None,
    tool_id: Optional[str] = None,
    status: Optional[str] = None,
):
    """获取指定自然年（默认本年）的运行历史年度聚合统计"""
    try:
        return config_manager.get_history_calendar_year(
            year=year,
            game_id=(game_id or None),
            tool_id=(tool_id or None),
            status=(status or None),
            active_run_ids=_get_active_run_ids(),
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/api/history/sync-manifest", response_model=HistorySyncManifestResponse)
def get_history_sync_manifest():
    """获取按月运行历史同步清单与确定性 ETag，供移动端做增量同步"""
    manifest = config_manager._history_store.build_sync_manifest(
        active_run_ids=_get_active_run_ids(),
    )
    return {
        "success": True,
        "schema_version": manifest.get("schema_version", 1),
        "generated_at": manifest.get("generated_at", ""),
        "months": manifest.get("months", []),
    }


@router.get("/api/history", response_model=HistoryQueryResponse)
def query_history_records(
    date: Optional[str] = None,
    month: Optional[str] = None,
    game_id: Optional[str] = None,
    tool_id: Optional[str] = None,
    status: Optional[str] = None,
    limit: int = 100,
):
    """按单日或月份筛选运行历史记录明细"""
    try:
        records = config_manager.query_history_records(
            date_str=(date or None),
            month=(month or None),
            game_id=(game_id or None),
            tool_id=(tool_id or None),
            status=(status or None),
            limit=limit,
            active_run_ids=_get_active_run_ids(),
        )
        return {
            "success": True,
            "date": date or None,
            "month": month or None,
            "total": len(records),
            "records": records,
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/api/history/{run_id}/log", response_model=HistoryLogResponse)
def get_history_task_log(
    run_id: str,
    tail_bytes: int = DEFAULT_HISTORY_LOG_TAIL_BYTES,
    tail_lines: Optional[int] = None,
    full: bool = False,
):
    """获取指定运行记录留档的有界终端监控日志（默认读取尾部 256KB，按 UTF-8 字符边界安全截断）"""
    target = config_manager.find_history_record(run_id)
    if not target:
        raise HTTPException(status_code=404, detail="未找到指定的历史运行记录")

    log_path = str(target.get("log_file") or "")
    if not log_path or not os.path.exists(log_path):
        return {
            "success": False,
            "run_id": run_id,
            "tool_name": target.get("tool_name", ""),
            "start_time": target.get("start_time", ""),
            "status": target.get("status", ""),
            "duration_seconds": target.get("duration_seconds", 0),
            "command_line": target.get("command_line", ""),
            "log_path": log_path,
            "path": log_path,
            "content": f"[系统提示] 本次运行记录 ({run_id}) 未找到物理日志文件或已被清理。\n任务: {target.get('tool_name')} | 状态: {target.get('status')} | 耗时: {target.get('duration_seconds')}s\n命令行: {target.get('command_line')}",
            "truncated": False,
            "total_bytes": 0,
            "returned_bytes": 0,
        }

    effective_max_bytes = (
        MAX_HISTORY_LOG_FULL_BYTES
        if full
        else max(1, min(tail_bytes, MAX_HISTORY_LOG_TAIL_BYTES))
    )
    try:
        content, truncated, total_bytes, returned_bytes = _read_bounded_tail_utf8(
            log_path,
            max_bytes=effective_max_bytes,
            tail_lines=tail_lines,
        )
        return {
            "success": True,
            "run_id": run_id,
            "tool_name": target.get("tool_name", ""),
            "start_time": target.get("start_time", ""),
            "status": target.get("status", ""),
            "duration_seconds": target.get("duration_seconds", 0),
            "command_line": target.get("command_line", ""),
            "log_path": log_path,
            "path": log_path,
            "content": content,
            "truncated": truncated,
            "total_bytes": total_bytes,
            "returned_bytes": returned_bytes,
        }
    except Exception as e:
        return {
            "success": False,
            "run_id": run_id,
            "tool_name": target.get("tool_name", ""),
            "start_time": target.get("start_time", ""),
            "status": target.get("status", ""),
            "duration_seconds": target.get("duration_seconds", 0),
            "command_line": target.get("command_line", ""),
            "log_path": log_path,
            "path": log_path,
            "content": "",
            "truncated": False,
            "total_bytes": 0,
            "returned_bytes": 0,
            "error": f"读取日志文件失败: {e}",
        }


@router.post("/api/history/{run_id}/open-file", dependencies=[Depends(require_local_request)], response_model=OpenHistoryLogResponse)
def open_history_log_in_editor(run_id: str):
    """在 Windows 系统默认文本编辑器中直接打开该运行记录的留档日志文件"""
    target = config_manager.find_history_record(run_id)
    if not target:
        raise HTTPException(status_code=404, detail="未找到历史记录")

    log_path = target.get("log_file", "")
    if not log_path or not os.path.exists(log_path):
        raise HTTPException(status_code=404, detail="本地日志文件不存在或已被删除")

    try:
        if os.name == "nt":
            os.startfile(log_path)
            return {"success": True, "message": f"已在系统文本编辑器中打开日志: {os.path.basename(log_path)}"}
        return {"success": False, "error": "非 Windows 系统"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"打开文件失败: {e}")
