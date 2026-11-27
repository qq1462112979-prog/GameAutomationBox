# -*- coding: utf-8 -*-
"""系统状态、进程监控、文件对话框、窗口控制与历史日志路由"""

import asyncio
import os
import subprocess
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

from fastapi import APIRouter, Body, HTTPException, Request
from pydantic import BaseModel

from gab.adapters.registry import adapter_registry
from gab.core.config import config_manager
from gab.core.models import GlobalPresetSettings
from gab.core.win_utils import (
    NO_WINDOW_FLAGS,
    get_app_base_dir,
    get_resource_root,
    is_user_admin,
    request_graceful_shutdown,
)
from gab.services.process_monitor import process_monitor_service
from gab.services.remote_access import is_local_request
from gab.services.runner import runner_service
from gab.services.scheduler import scheduler_service
from gab.services.tray_service import tray_service
from gab.services.window_manager import window_manager
from gab.services.windows_scheduler import windows_scheduler_service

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


class OpenExternalUrlRequest(BaseModel):
    url: str = ""


class WindowResizeRequest(BaseModel):
    width: int
    height: int


class TrayNotifyRequest(BaseModel):
    kind: str = "minimized_to_tray"
    title: str = ""
    message: str = ""
    level: str = "info"


class BootAutoStartRequest(BaseModel):
    enabled: bool = False


def _sanitized_config_dump() -> Dict[str, Any]:
    cfg_data = config_manager.config.model_dump()
    tools_list = config_manager.config.tools
    for idx, tool_dict in enumerate(cfg_data.get("tools", [])):
        if idx < len(tools_list) and isinstance(tool_dict, dict):
            tool_dict["effective_execution_mode"] = adapter_registry.resolve_tool_execution_mode(tools_list[idx])
    rc = config_manager.config.remote
    cfg_data["remote"] = {
        "enabled": rc.enabled,
        "require_pin": rc.require_pin,
        "has_pin": bool((rc.pin_code or "").strip()),
        "custom_remote_url": rc.custom_remote_url,
        "token_ttl_hours": rc.token_ttl_hours,
    }
    return cfg_data


def _validate_github_external_url(raw_url: str) -> str:
    """仅允许打开合法的 https://github.com/<owner>/<repo>... 页面地址"""
    url = (raw_url or "").strip()
    if not url or any(ch.isspace() or ord(ch) < 32 for ch in url):
        raise HTTPException(status_code=400, detail="无效的 GitHub 页面地址")
    parsed = urlparse(url)
    if parsed.scheme.lower() != "https" or parsed.netloc.lower() != "github.com":
        raise HTTPException(status_code=400, detail="仅允许跳转到 https://github.com 页面")
    parts = [p for p in parsed.path.split("/") if p]
    if len(parts) < 2:
        raise HTTPException(status_code=400, detail="GitHub 地址缺少仓库路径 (owner/repo)")
    return url


@router.get("/api/system/instance-info")
def get_instance_info():
    """返回当前 GAB 后端进程的身份与工作目录信息，用于单实例探测与残留进程识别"""
    web_index = get_resource_root() / "gab" / "web" / "index.html"
    return {
        "pid": os.getpid(),
        "base_dir": str(get_app_base_dir()),
        "is_admin": is_user_admin(),
        "web_exists": web_index.is_file(),
        "running_tools_count": len(runner_service.get_running_tools_summary()),
        "queue_running": bool(scheduler_service.get_queue_state().get("running")),
    }


@router.get("/api/state")
def get_full_state():
    """获取 GAB 全局配置、已注册适配器、运行状态、队列进度、定时计划运行态、历史记录与异常报告"""
    return {
        "config": _sanitized_config_dump(),
        "adapters": adapter_registry.list_adapters(),
        "running_tools": runner_service.get_running_tools_summary(),
        "queue_state": scheduler_service.get_queue_state(),
        "schedule_states": scheduler_service.get_schedule_states(),
        "shutdown_remaining_seconds": scheduler_service.get_shutdown_remaining_seconds(),
        "history": config_manager.load_history(limit=40),
        "anomalies": config_manager.load_anomalies(limit=30),
        "logs": runner_service.global_logs[-200:],
        "tray_status": tray_service.get_status(),
    }


@router.get("/api/events/poll")
def poll_realtime_events():
    """HTTP 增量轮询备份通道（当环境不支持 WebSocket 时自动无缝降级）"""
    return {
        "logs": runner_service.global_logs[-200:],
        "running_tools": runner_service.get_running_tools_summary(),
        "queue_state": scheduler_service.get_queue_state(),
        "schedule_states": scheduler_service.get_schedule_states(),
        "shutdown_remaining_seconds": scheduler_service.get_shutdown_remaining_seconds(),
    }


@router.post("/api/dialog/pick")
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


@router.post("/api/system/open-url")
def open_external_url(req: OpenExternalUrlRequest, request: Request):
    """在本机系统默认浏览器中打开受信任的 GitHub 页面"""
    import gab.api.server as server_mod

    client_host = request.client.host if request.client else None
    if not is_local_request(request.headers, client_host):
        raise HTTPException(status_code=403, detail="仅允许本机客户端调起桌面默认浏览器")

    target_url = _validate_github_external_url(req.url)
    try:
        opened = server_mod.webbrowser.open(target_url, new=2)
        if not opened and os.name == "nt":
            os.startfile(target_url)
        return {"success": True, "url": target_url}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"唤起系统默认浏览器失败: {e}")


@router.post("/api/system/cancel-shutdown")
def cancel_system_shutdown():
    """取消已触发的 Windows 系统关机倒计时 (shutdown /a)"""
    scheduler_service.clear_shutdown_pending()
    if os.name == "nt":
        subprocess.run(["shutdown", "/a"], shell=False, creationflags=NO_WINDOW_FLAGS)
    runner_service.emit_system_log("已执行取消 Windows 自动关机指令 (shutdown /a)")
    return {"success": True, "message": "已执行取消系统关机"}


@router.post("/api/system/exit")
def exit_gab_backend(stop_running_tools: bool = False):
    """彻底退出 GAB 后台服务进程"""
    runner_service.emit_system_log("[系统退出] 收到彻底退出指令，正在优雅终止 GAB 后台服务...")
    if stop_running_tools:
        try:
            for tid in list(runner_service.active_contexts.keys()):
                runner_service.stop_tool(tid, reason="GAB 彻底退出", kill_game=False)
        except Exception:
            pass

    tray_service.stop()
    request_graceful_shutdown(delay_sec=0.35, force_fallback_sec=3.0)
    return {"success": True, "message": "GAB 后台服务正在退出"}


@router.get("/api/system/tray-status")
def get_system_tray_status():
    """查询系统托盘运行态与 Windows 开机静默自启注册状态"""
    return {
        "success": True,
        "tray": tray_service.get_status(),
        "autostart": windows_scheduler_service.get_boot_autostart_status(),
    }


@router.post("/api/system/tray-notify")
def send_system_tray_notification(req: TrayNotifyRequest, request: Request):
    """由本机前端触发托盘气泡通知（如首次关闭窗口收起至托盘时的轻量提示）"""
    client_host = request.client.host if request.client else None
    if not is_local_request(request.headers, client_host):
        raise HTTPException(status_code=403, detail="仅允许本机客户端触发托盘通知")

    if req.kind == "minimized_to_tray":
        sent = tray_service.notify_minimized_to_tray_once()
        return {"success": True, "sent": sent, "tray_active": tray_service.is_active}

    sent = tray_service.notify(req.title or "GameAutomationBox", req.message, level=req.level)
    return {"success": True, "sent": sent, "tray_active": tray_service.is_active}


@router.post("/api/system/autostart")
def toggle_windows_boot_autostart(req: BootAutoStartRequest, request: Request):
    """独立切换 Windows 登录静默自启并立即同步系统任务计划程序"""
    client_host = request.client.host if request.client else None
    if not is_local_request(request.headers, client_host):
        raise HTTPException(status_code=403, detail="仅允许本机客户端修改开机自启配置")

    res = windows_scheduler_service.sync_boot_autostart(req.enabled)
    if res.get("success"):
        new_settings = config_manager.config.settings.model_copy(update={"auto_start_on_boot": req.enabled})
        config_manager.update_settings(new_settings)
        runner_service.emit_system_log(f"[开机静默自启] {res.get('message', '')}")
    return {
        **res,
        "autostart": windows_scheduler_service.get_boot_autostart_status(),
    }


@router.post("/api/system/focus-window")
def focus_or_open_desktop_window(request: Request):
    """按需聚焦或重新拉起本机桌面控制台窗口"""
    client_host = request.client.host if request.client else None
    if not is_local_request(request.headers, client_host):
        raise HTTPException(status_code=403, detail="仅允许本机客户端唤起桌面窗口")
    return window_manager.open_or_focus_desktop_window(wait_ready=False)


@router.post("/api/logs/clear")
def clear_global_logs():
    runner_service.clear_global_logs()
    return {"success": True}


@router.post("/api/anomalies/clear")
def clear_anomaly_reports():
    config_manager.clear_anomalies()
    return {"success": True}


@router.post("/api/settings")
def save_global_settings(settings: GlobalPresetSettings):
    """保存全局预设与前端自定义设置（若静默定时唤醒或开机自启开关变更，自动同步系统底层）"""
    prev = config_manager.config.settings
    prev_silent = getattr(prev, "silent_schedule_wakeup", True)
    prev_autostart = getattr(prev, "auto_start_on_boot", False)

    config_manager.update_settings(settings)

    autostart_sync = None
    if settings.auto_start_on_boot != prev_autostart:
        autostart_sync = windows_scheduler_service.sync_boot_autostart(settings.auto_start_on_boot)
        if not autostart_sync.get("success"):
            # 若系统底层注册失败（例如用户取消 UAC），回滚持久化开关避免界面假状态
            reverted = settings.model_copy(update={"auto_start_on_boot": prev_autostart})
            config_manager.update_settings(reverted)
            settings = reverted

    schedules_resynced = False
    if settings.silent_schedule_wakeup != prev_silent:
        windows_scheduler_service.sync_all_configured_schedules()
        schedules_resynced = True

    tray_service.request_refresh(immediate=True)
    return {
        "success": True,
        "settings": settings.model_dump(),
        "autostart_sync": autostart_sync,
        "schedules_resynced": schedules_resynced,
    }


@router.get("/api/window/metrics")
def get_window_display_metrics():
    return window_manager.get_display_metrics()


@router.post("/api/window/resize")
def resize_desktop_window(req: WindowResizeRequest):
    res = window_manager.set_window_geometry(req.width, req.height, center=True)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "调整尺寸失败"))
    return res


@router.post("/api/window/minimize")
def minimize_desktop_window():
    return window_manager.minimize()


@router.post("/api/window/maximize")
def toggle_maximize_desktop_window():
    return window_manager.toggle_maximize()


@router.post("/api/window/close")
def close_desktop_window():
    return window_manager.close()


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


@router.post("/api/history/{run_id}/open-file")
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
