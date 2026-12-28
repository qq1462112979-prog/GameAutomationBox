# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 应用级生命周期与系统电源终止服务 (App Lifecycle)
统一托管平滑重启、彻底退出、运行中任务安全停机，以及计划结束后的 OS 关机/休眠/关闭逻辑。
"""

import ctypes
import os
import subprocess
import threading
import time
from typing import Any, Callable, Dict, Optional

from gab.core.config import config_manager
from gab.core.win_utils import (
    DETACHED_FLAGS,
    NO_WINDOW_FLAGS,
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
    """平滑重启 GAB 后端服务（应用最新配置的 host 与 port，保持静默驻留托盘）"""
    from gab.services.remote_access import remote_auth_manager, resolve_configured_listen_host
    from gab.services.runner import runner_service

    base_dir = get_app_base_dir()
    current_port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
    target_port = config_manager.config.port or current_port or 8765
    target_host = resolve_configured_listen_host(config_manager.config.remote)

    launch_args = [
        "--host",
        target_host,
        "--port",
        str(target_port),
        "--tray",
        "--silent",
        "--wait-pid",
        str(os.getpid()),
    ]
    if not is_user_admin():
        launch_args.append("--no-elevate")

    target_exe, cmd_args = build_self_launch_command(launch_args, prefer_windowless=True)
    try:
        runner_service.emit_system_log(
            f"[{source_label}] 正在平滑重启 GAB 后台服务 (目标绑定: {target_host}:{target_port})..."
        )
        popen_fn([target_exe, *cmd_args], cwd=str(base_dir), creationflags=DETACHED_FLAGS, close_fds=True)
        if stop_tray_fn is not None:
            stop_tray_fn()
        shutdown_fn(delay_sec=0.25, force_fallback_sec=2.0)
        return {
            "success": True,
            "message": "后台服务正在平滑重启...",
            "target_port": target_port,
            "target_host": target_host,
            "port_changed": target_port != current_port,
        }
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

    has_running_tasks = runner_service.get_running_tasks_count() > 0
    queue_active = bool(scheduler_service.get_queue_state().get("running"))
    should_stop_tools = stop_running_tools

    if (has_running_tasks or queue_active) and interactive and os.name == "nt":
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
            runner_service.stop_all_tools(reason="GAB 彻底退出", kill_game=False)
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


def cancel_system_shutdown(
    clear_pending_fn: Optional[Callable[[], None]] = None,
    run_fn: Callable[..., Any] = subprocess.run,
    log_message: str = "已执行取消 Windows 自动关机指令 (shutdown /a)",
    response_message: str = "已执行取消系统关机",
) -> Dict[str, Any]:
    """取消已触发的 Windows 系统关机倒计时 (shutdown /a)"""
    from gab.services.runner import runner_service

    if clear_pending_fn is not None:
        clear_pending_fn()
    if os.name == "nt":
        run_fn(["shutdown", "/a"], shell=False, creationflags=NO_WINDOW_FLAGS)
    runner_service.emit_system_log(log_message)
    return {"success": True, "message": response_message}


def execute_termination_action(
    action: Optional[str],
    condition: Optional[str] = "always",
    success: bool = True,
    source_label: str = "定时任务",
    *,
    is_queue_running_fn: Optional[Callable[[], bool]] = None,
    os_name: Optional[str] = None,
) -> Dict[str, Any]:
    """在满足触发条件与安全守卫时，执行计划预设的后置关闭/退出/休眠/关机动作"""
    from gab.services.runner import runner_service

    act = action or "none"
    cond = condition or "always"
    current_os = os_name if os_name is not None else os.name

    if act == "none":
        return {"success": True, "action": "none", "executed": False}

    should_execute = (
        cond == "always"
        or (cond == "on_success" and success)
        or (cond == "on_failure" and not success)
    )
    status_text = "全部成功" if success else "出现异常/未完全成功"
    if not should_execute:
        runner_service.emit_system_log(
            f"[终止预设跳过] {source_label} 运行结束 (状态: {status_text})，不满足触发条件 '{cond}'，终止动作 [{act}] 未执行。"
        )
        return {"success": True, "action": act, "executed": False, "reason": "条件未满足"}

    if act in ("system_shutdown", "system_sleep", "exit_gab"):
        queue_running = is_queue_running_fn() if is_queue_running_fn is not None else False
        running_tools_count = runner_service.get_running_tasks_count()
        if queue_running or running_tools_count > 0:
            runner_service.emit_system_log(
                f"⚠️ [终止预设安全拦截] {source_label} 准备执行终止动作 [{act}]，但检测到当前系统仍有任务在运行中 "
                f"(队列正在执行={queue_running}, 运行中脚本数={running_tools_count})！为保护自动化任务，已紧急取消该终止行为！"
            )
            return {"success": False, "action": act, "executed": False, "reason": "系统仍有任务在运行中，已紧急拦截"}

    runner_service.emit_system_log(
        f"🎯 [触发终止预设] {source_label} 运行结束 (状态: {status_text})，命中条件 '{cond}'，正在执行终止行为: 【{act}】..."
    )

    if act == "close_games":
        from gab.services.process_monitor import process_monitor_service

        res = process_monitor_service.kill_all_game_and_emulator_processes()
        killed_list = res.get("killed_processes", [])
        runner_service.emit_system_log(f"[{source_label} 终止动作] 已查杀关闭全部游戏与模拟器进程: {killed_list}")
        return {"success": True, "action": act, "executed": True, "killed": killed_list}

    if act == "close_gab_window":
        runner_service.emit_system_log(f"[{source_label} 终止动作] 正在自动关闭 GAB 桌面应用窗口...")
        from gab.services.window_manager import window_manager

        window_manager.close()
        return {"success": True, "action": act, "executed": True}

    if act == "exit_gab":
        from gab.services.tray_service import tray_service

        exit_gab_application(
            source_label=f"{source_label} 终止动作",
            interactive=False,
            stop_running_tools=False,
            stop_tray_fn=tray_service.stop,
            close_window=True,
            delay_sec=2.0,
        )
        return {"success": True, "action": act, "executed": True}

    if act == "system_sleep":
        runner_service.emit_system_log(f"[{source_label} 终止动作] 电脑即将进入节能睡眠休眠状态...")

        def _sleep_delayed() -> None:
            time.sleep(3.0)
            if current_os == "nt":
                try:
                    ctypes.windll.PowrProf.SetSuspendState(0, 1, 0)
                except Exception:
                    subprocess.run(
                        ["rundll32.exe", "powrprof.dll,SetSuspendState", "0,1,0"],
                        shell=False,
                        creationflags=NO_WINDOW_FLAGS,
                    )

        threading.Thread(target=_sleep_delayed, daemon=True).start()
        return {"success": True, "action": act, "executed": True}

    if act == "system_shutdown":
        if current_os == "nt":
            proc = subprocess.run(
                [
                    "shutdown",
                    "/s",
                    "/t",
                    "60",
                    "/c",
                    "GAB 定时计划已完成，将在 60 秒后自动关机。运行 shutdown /a 可取消。",
                ],
                shell=False,
                capture_output=True,
                text=True,
                errors="replace",
                creationflags=NO_WINDOW_FLAGS,
            )
            if proc.returncode != 0:
                err_detail = (proc.stderr or proc.stdout or f"returncode={proc.returncode}").strip()
                runner_service.emit_system_log(f"[{source_label} 终止动作失败] 自动关机命令执行失败: {err_detail}")
                return {"success": False, "action": act, "executed": False, "reason": err_detail}
        pending_until = time.time() + 60.0
        runner_service.broadcast_event(
            "shutdown_countdown",
            {"remaining_seconds": 60, "source_label": source_label},
        )
        runner_service.emit_system_log(
            f"[{source_label} 终止动作] 电脑已触发自动关机！系统将在 60 秒后关机 (若需取消请在 CMD 执行 shutdown /a)..."
        )
        return {"success": True, "action": act, "executed": True, "shutdown_pending_until": pending_until}

    return {"success": False, "error": f"未知终止行为: {act}"}
