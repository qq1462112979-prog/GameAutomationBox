# -*- coding: utf-8 -*-
"""进程监控查杀、本地文件对话框、全局日志清理与历史日志审计路由"""

import asyncio
import os
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel

from gab.core.config import config_manager
from gab.services.process_monitor import process_monitor_service
from gab.services.remote_access import require_local_request
from gab.services.runner import runner_service

router = APIRouter()


class DialogPickRequest(BaseModel):
    mode: str = "folder"
    initial_dir: str = ""
    title: str = ""
    filetypes: Optional[List[List[str]]] = None


class KillProcessRequest(BaseModel):
    pid: Optional[int] = None
    process_name: Optional[str] = None
    name: Optional[str] = None
    adb_address: Optional[str] = None
    android_package: Optional[str] = None
    emu_dir: Optional[str] = ""


class KillAllGamesRequest(BaseModel):
    additional_names: Optional[List[str]] = None


@router.post("/api/dialog/pick", dependencies=[Depends(require_local_request)])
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


@router.get("/api/system/game-processes")
def get_system_game_processes():
    """实时扫描检测模拟器、游戏客户端与自动化脚本进程的运行状态与内存消耗"""
    target_names = process_monitor_service.get_target_process_names(
        configured_tools=config_manager.config.tools,
        configured_games=config_manager.config.games,
    )
    data = process_monitor_service.scan_active_processes(
        target_names=target_names,
        configured_tools=config_manager.config.tools,
        configured_games=config_manager.config.games,
    )
    return {"success": True, "data": data}


@router.post("/api/system/kill-process")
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


@router.post("/api/system/kill-all-games")
def kill_all_game_processes(req: Optional[KillAllGamesRequest] = Body(default=None)):
    """一键清理并强行终止所有相关的游戏客户端与模拟器残余进程"""
    additional_names = req.additional_names if req else None
    res = process_monitor_service.kill_all_game_and_emulator_processes(additional_names)
    runner_service.emit_system_log(f"用户执行了一键清理游戏/模拟器进程: {res.get('message')}")
    return res


@router.post("/api/logs/clear")
def clear_global_logs():
    runner_service.clear_global_logs()
    return {"success": True}


@router.post("/api/anomalies/clear")
def clear_anomaly_reports():
    config_manager.clear_anomalies()
    return {"success": True}


@router.get("/api/history/{run_id}/log")
def get_history_task_log(run_id: str):
    """获取指定运行记录留档的完整终端监控日志"""
    history = config_manager.load_history(200)
    target = next((item for item in history if item.get("run_id") == run_id), None)
    if not target:
        raise HTTPException(status_code=404, detail="未找到指定的历史运行记录")

    log_path = target.get("log_file", "")
    if not log_path or not os.path.exists(log_path):
        return {
            "success": False,
            "run_id": run_id,
            "tool_name": target.get("tool_name", ""),
            "start_time": target.get("start_time", ""),
            "status": target.get("status", ""),
            "duration_seconds": target.get("duration_seconds", 0),
            "log_path": log_path,
            "content": f"[系统提示] 本次运行记录 ({run_id}) 未找到物理日志文件或已被清理。\n任务: {target.get('tool_name')} | 状态: {target.get('status')} | 耗时: {target.get('duration_seconds')}s\n命令行: {target.get('command_line')}",
        }

    try:
        with open(log_path, "r", encoding="utf-8", errors="replace") as f:
            content = f.read()
        return {
            "success": True,
            "run_id": run_id,
            "tool_name": target.get("tool_name", ""),
            "start_time": target.get("start_time", ""),
            "status": target.get("status", ""),
            "duration_seconds": target.get("duration_seconds", 0),
            "command_line": target.get("command_line", ""),
            "log_path": log_path,
            "content": content,
        }
    except Exception as e:
        return {"success": False, "run_id": run_id, "error": f"读取日志文件失败: {e}"}


@router.post("/api/history/{run_id}/open-file", dependencies=[Depends(require_local_request)])
def open_history_log_in_editor(run_id: str):
    """在 Windows 系统默认文本编辑器中直接打开该运行记录的留档日志文件"""
    history = config_manager.load_history(200)
    target = next((item for item in history if item.get("run_id") == run_id), None)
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
