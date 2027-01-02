# -*- coding: utf-8 -*-
"""系统状态聚合、全局设置同步、自更新与电源生命周期路由"""

import os
import subprocess
from typing import Any, Dict
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from gab.adapters.registry import adapter_registry
from gab.core.config import config_manager
from gab.core.models import GlobalPresetSettings
from gab.core.win_utils import (
    get_app_base_dir,
    get_resource_root,
    is_user_admin,
)
from gab.services.remote_access import (
    is_remote_listen_host,
    remote_auth_manager,
    require_local_request,
    resolve_configured_listen_host,
)
from gab.services.runner import runner_service
from gab.services.scheduler import scheduler_service
from gab.services.self_updater import self_updater_service
from gab.services.tool_installer import tool_installer_service
from gab.services.tool_manager import is_under_local_tools_dir
from gab.services.tray_service import tray_service
from gab.services.updater import updater_service
from gab.services.window_manager import window_manager
from gab.services.windows_scheduler import windows_scheduler_service

router = APIRouter()


class OpenExternalUrlRequest(BaseModel):
    url: str = ""


class TrayNotifyRequest(BaseModel):
    kind: str = "minimized_to_tray"
    title: str = ""
    message: str = ""
    level: str = "info"


def _sanitized_config_dump() -> Dict[str, Any]:
    cfg_data = config_manager.config.model_dump()
    tools_list = config_manager.list_tools()
    for idx, tool_dict in enumerate(cfg_data.get("tools", [])):
        if idx < len(tools_list) and isinstance(tool_dict, dict):
            tool_dict["is_in_tools_dir"] = is_under_local_tools_dir(tools_list[idx].root_dir)
    resolved_by_id = {rp.id: rp for rp in config_manager.list_resolved_processes()}
    for proc_dict in cfg_data.get("processes", []):
        if not isinstance(proc_dict, dict):
            continue
        resolved = resolved_by_id.get(str(proc_dict.get("id") or ""))
        proc_dict["effective_execution_mode"] = (
            adapter_registry.resolve_tool_execution_mode(resolved) if resolved is not None else ""
        )
    rc = config_manager.config.remote
    cfg_data["remote"] = {
        "enabled": rc.enabled,
        "listen_host": rc.listen_host,
        "require_pin": rc.require_pin,
        "has_pin": bool((rc.pin_code or "").strip()),
        "server_id": rc.server_id,
        "server_name": rc.server_name,
        "custom_remote_url": rc.custom_remote_url,
        "custom_remote_urls": [item.model_dump() for item in (rc.custom_remote_urls or [])],
        "token_ttl_hours": rc.token_ttl_hours,
        "allow_mobile_app_cors": rc.allow_mobile_app_cors,
        "cors_allowed_origins": list(rc.cors_allowed_origins or []),
    }
    raw_settings = cfg_data.get("settings")
    if isinstance(raw_settings, dict):
        has_token = bool((getattr(config_manager.config.settings, "github_token", "") or "").strip())
        raw_settings["github_token"] = ""
        raw_settings["has_github_token"] = has_token
    return cfg_data


def _validate_external_url(raw_url: str) -> str:
    """允许在本机默认浏览器打开合法的 http/https 链接，严禁 file/javascript/data 等危险协议"""
    url = (raw_url or "").strip()
    if not url or any(ch.isspace() or ord(ch) < 32 for ch in url):
        raise HTTPException(status_code=400, detail="无效的外部链接地址")
    try:
        parsed = urlparse(url)
        _ = parsed.port
    except ValueError:
        raise HTTPException(status_code=400, detail="无效的外部链接端口")
    if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
        raise HTTPException(status_code=400, detail="仅允许打开合法的 http:// 或 https:// 链接")
    if parsed.username is not None or parsed.password is not None:
        raise HTTPException(status_code=400, detail="不支持携带内嵌凭据的链接")
    return url


@router.get("/api/system/instance-info")
def get_instance_info():
    """返回当前 GAB 后端进程的身份、工作目录与真实监听端口状态，用于单实例探测与控制台状态展示"""
    web_index = get_resource_root() / "gab" / "web" / "index.html"
    rc = config_manager.config.remote
    configured_port = config_manager.config.port or 8765
    runtime_port = remote_auth_manager.runtime_port or configured_port
    runtime_host = remote_auth_manager.runtime_listen_host
    configured_host = resolve_configured_listen_host(rc)
    return {
        "pid": os.getpid(),
        "base_dir": str(get_app_base_dir()),
        "is_admin": is_user_admin(),
        "web_exists": web_index.is_file(),
        "running_tools_count": runner_service.get_running_tasks_count(),
        "queue_running": bool(scheduler_service.get_queue_state().get("running")),
        "runtime_listen_host": runtime_host,
        "runtime_port": runtime_port,
        "configured_listen_host": configured_host,
        "configured_port": configured_port,
        "remote_enabled": rc.enabled,
        "remote_listening": is_remote_listen_host(runtime_host),
        "needs_restart": (runtime_host != configured_host) or (runtime_port != configured_port),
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
        "tool_updates": updater_service.list_active_update_tasks(),
        "tool_installs": tool_installer_service.list_active_install_tasks(),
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
        "tool_updates": updater_service.list_active_update_tasks(),
        "tool_installs": tool_installer_service.list_active_install_tasks(),
    }


@router.post("/api/system/open-url", dependencies=[Depends(require_local_request)])
def open_external_url(req: OpenExternalUrlRequest):
    """在本机系统默认浏览器中打开合法的 http/https 外部链接"""
    import gab.api.server as server_mod

    target_url = _validate_external_url(req.url)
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
    from gab.services.app_lifecycle import cancel_system_shutdown as _cancel_shutdown

    return _cancel_shutdown(
        clear_pending_fn=scheduler_service.clear_shutdown_pending,
        run_fn=subprocess.run,
    )


@router.post("/api/system/exit", dependencies=[Depends(require_local_request)])
def exit_gab_backend(stop_running_tools: bool = False):
    """彻底退出 GAB 后台服务进程"""
    from gab.services.app_lifecycle import exit_gab_application

    return exit_gab_application(
        source_label="系统退出",
        interactive=False,
        stop_running_tools=stop_running_tools,
        stop_tray_fn=tray_service.stop,
        close_window=False,
        delay_sec=0.35,
    )


@router.get("/api/system/tray-status")
def get_system_tray_status():
    """查询系统托盘运行态与 Windows 开机静默自启注册状态"""
    return {
        "success": True,
        "tray": tray_service.get_status(),
        "autostart": windows_scheduler_service.get_boot_autostart_status(),
    }


@router.post("/api/system/tray-notify", dependencies=[Depends(require_local_request)])
def send_system_tray_notification(req: TrayNotifyRequest):
    """由本机前端触发托盘气泡通知（如首次关闭窗口收起至托盘时的轻量提示）"""
    if req.kind == "minimized_to_tray":
        sent = tray_service.notify_minimized_to_tray_once()
        return {"success": True, "sent": sent, "tray_active": tray_service.is_active}

    sent = tray_service.notify(req.title or "GameAutomationBox", req.message, level=req.level)
    return {"success": True, "sent": sent, "tray_active": tray_service.is_active}


@router.get("/api/system/self-update/check")
def check_gab_self_update(force: bool = True):
    """检查 GAB 自身在 GitHub Releases 上的最新版本"""
    return self_updater_service.check_self_update(force=force)


@router.get("/api/system/self-update/status")
def get_gab_self_update_status():
    """读取 GAB 当前版本、是否便携态及最近一次自更新检查/下载进度"""
    return self_updater_service.get_status()


@router.post("/api/system/self-update/apply", dependencies=[Depends(require_local_request)])
def apply_gab_self_update():
    """在本机便携运行态下触发 GAB 下载校验并平滑覆盖升级"""
    return self_updater_service.start_self_upgrade()


@router.post("/api/settings", dependencies=[Depends(require_local_request)])
def save_global_settings(settings: GlobalPresetSettings):
    """保存全局预设与前端自定义设置（若静默定时唤醒或开机自启开关变更，自动同步系统底层）"""
    prev = config_manager.config.settings
    prev_silent = getattr(prev, "silent_schedule_wakeup", True)
    prev_autostart = getattr(prev, "auto_start_on_boot", False)
    prev_token = (getattr(prev, "github_token", "") or "").strip()

    incoming_token = (getattr(settings, "github_token", "") or "").strip()
    if getattr(settings, "clear_github_token", False):
        resolved_token = ""
    elif incoming_token:
        resolved_token = incoming_token
    else:
        resolved_token = prev_token
    settings = settings.model_copy(update={"github_token": resolved_token, "clear_github_token": False})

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
    sanitized_settings = settings.model_dump()
    sanitized_settings["github_token"] = ""
    sanitized_settings["has_github_token"] = bool(resolved_token)
    return {
        "success": True,
        "settings": sanitized_settings,
        "autostart_sync": autostart_sync,
        "schedules_resynced": schedules_resynced,
    }


@router.get("/api/window/monitors")
def list_window_monitors():
    """枚举当前主机所有可用显示器，供 PC 多显示器启动与窗口定位选择"""
    return {"success": True, "monitors": window_manager.list_monitors()}
