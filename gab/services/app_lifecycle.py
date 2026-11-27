# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 应用级生命周期服务 (App Lifecycle)
统一托管平滑重启、彻底退出及运行中任务安全停机逻辑，供系统托盘与 /api/system/exit 共用。
"""

import ctypes
import os
import subprocess
from typing import Any, Callable, Dict, Optional

from gab.core.config import config_manager
from gab.core.win_utils import (
    DETACHED_FLAGS,
    build_self_launch_command,
    get_app_base_dir,
    is_user_admin,
    request_graceful_shutdown,
)


def restart_backend_process(
    source_label: str = "后台服务",
    stop_tray_fn: Optional[Callable[[], None]] = None,
    popen_fn: Callable[..., Any] = subprocess.Popen,
    shutdown_fn: Callable[..., None] = request_graceful_shutdown,
) -> Dict[str, Any]:
    """平滑重启 GAB 后端服务（保持静默驻留托盘，不额外弹出前端窗口）"""
    from gab.services.remote_access import remote_auth_manager
    from gab.services.runner import runner_service

    base_dir = get_app_base_dir()
    port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
    launch_args = ["--port", str(port), "--tray", "--silent", "--wait-pid", str(os.getpid())]
    if not is_user_admin():
        launch_args.append("--no-elevate")

    target_exe, cmd_args = build_self_launch_command(launch_args, prefer_windowless=True)
    try:
        runner_service.emit_system_log(f"[{source_label}] 正在平滑重启 GAB 后台服务...")
        popen_fn([target_exe, *cmd_args], cwd=str(base_dir), creationflags=DETACHED_FLAGS, close_fds=True)
        if stop_tray_fn is not None:
            stop_tray_fn()
        shutdown_fn(delay_sec=0.25, force_fallback_sec=2.0)
        return {"success": True, "message": "后台服务正在平滑重启..."}
    except Exception as e:
        return {"success": False, "error": f"重启服务失败: {e}"}


def exit_gab_application(
    source_label: str = "系统托盘",
    interactive: bool = True,
    stop_running_tools: bool = False,
    stop_tray_fn: Optional[Callable[[], None]] = None,
    close_window: bool = True,
    delay_sec: float = 0.3,
    shutdown_fn: Callable[..., None] = request_graceful_shutdown,
) -> Dict[str, Any]:
    """彻底退出 GAB（运行中任务存在且为交互模式时弹出原生确认防误杀）"""
    from gab.services.runner import runner_service
    from gab.services.scheduler import scheduler_service
    from gab.services.window_manager import window_manager

    running_tasks = [
        it for it in (runner_service.get_running_tools_summary() or {}).values() if it.get("run_kind") != "service"
    ]
    queue_active = bool(scheduler_service.get_queue_state().get("running"))
    should_stop_tools = stop_running_tools

    if (running_tasks or queue_active) and interactive and os.name == "nt":
        ret = ctypes.windll.user32.MessageBoxW(
            0,
            "当前仍有自动化任务或队列正在运行。\n\n确定要中止运行中的任务并彻底退出 GameAutomationBox 吗？",
            "确认退出 GameAutomationBox",
            0x04 | 0x30 | 0x10000 | 0x40000,
        )
        if ret != 6:  # IDYES
            return {"success": False, "cancelled": True, "message": "已取消退出"}
        should_stop_tools = True

    runner_service.emit_system_log(f"[{source_label}] 收到彻底退出指令，正在优雅终止 GAB 后台服务...")
    if should_stop_tools:
        try:
            if queue_active:
                scheduler_service.stop_active_queue()
            for tid in list(runner_service.active_contexts.keys()):
                runner_service.stop_tool(tid, reason="GAB 彻底退出", kill_game=False)
        except Exception:
            pass

    if close_window:
        try:
            window_manager.close()
        except Exception:
            pass

    if stop_tray_fn is not None:
        stop_tray_fn()
    shutdown_fn(delay_sec=delay_sec, force_fallback_sec=3.0)
    return {"success": True, "message": "GAB 正在彻底退出"}

