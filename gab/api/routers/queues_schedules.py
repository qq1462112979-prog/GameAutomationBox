# -*- coding: utf-8 -*-
"""
任务集中执行队列与定时周期计划路由
"""

from fastapi import APIRouter, HTTPException

from gab.core.config import config_manager
from gab.core.models import ScheduleItem, TaskQueueConfig
from gab.services.runner import runner_service
from gab.services.scheduler import scheduler_service
from gab.services.windows_scheduler import windows_scheduler_service

router = APIRouter()


@router.post("/api/queues")
def save_task_queue(queue: TaskQueueConfig):
    config_manager.upsert_queue(queue)
    return {"success": True, "queue": queue.model_dump()}


@router.post("/api/queues/{queue_id}/start")
def start_task_queue(queue_id: str, dry_run: bool = False):
    return scheduler_service.start_queue_async(queue_id, dry_run=dry_run)


@router.post("/api/queues/stop")
def stop_task_queue():
    return scheduler_service.stop_active_queue()


@router.post("/api/schedules")
def save_schedule_item(item: ScheduleItem):
    config_manager.upsert_schedule(item)

    if getattr(item, "sync_to_windows", False) and item.enabled:
        win_res = windows_scheduler_service.register_schedule(item)
        if win_res.get("success"):
            runner_service.emit_system_log(f"已同步计划至 Windows 任务计划: {win_res.get('message', '')}")
        else:
            config_manager.set_schedule_windows_sync(item.id, False)
            item.sync_to_windows = False
            runner_service.emit_system_log(
                f"同步计划至 Windows 任务计划失败，已回滚同步标记: {win_res.get('error', win_res.get('message', '未知错误'))}"
            )
    else:
        win_res = windows_scheduler_service.unregister_schedule(item.id)

    return {"success": True, "schedule": item.model_dump(), "windows_sync": win_res}


@router.delete("/api/schedules/{sched_id}")
def delete_schedule_item(sched_id: str):
    if sched_id in scheduler_service.get_schedule_states():
        scheduler_service.stop_schedule(sched_id)
    config_manager.delete_schedule(sched_id)
    windows_scheduler_service.unregister_schedule(sched_id)
    return {"success": True}


@router.get("/api/schedules/windows-status")
def get_windows_schedules_status():
    return windows_scheduler_service.get_all_schedules_status()


@router.post("/api/schedules/{sched_id}/sync-windows")
def sync_schedule_to_windows(sched_id: str):
    target = next((s for s in config_manager.config.schedules if s.id == sched_id), None)
    if not target:
        raise HTTPException(status_code=404, detail="未找到定时计划")
    win_res = windows_scheduler_service.register_schedule(target)
    if win_res.get("success"):
        config_manager.set_schedule_windows_sync(sched_id, True)
    return win_res


@router.post("/api/schedules/{sched_id}/unsync-windows")
def unsync_schedule_from_windows(sched_id: str):
    config_manager.set_schedule_windows_sync(sched_id, False)
    return windows_scheduler_service.unregister_schedule(sched_id)


@router.post("/api/schedules/{sched_id}/trigger")
def manually_trigger_schedule(sched_id: str):
    target = config_manager.get_schedule(sched_id)
    if not target:
        raise HTTPException(status_code=404, detail="未找到定时计划")
    return scheduler_service.trigger_schedule_now(target)


@router.post("/api/schedules/{sched_id}/stop")
def stop_running_schedule(sched_id: str):
    return scheduler_service.stop_schedule(sched_id)
