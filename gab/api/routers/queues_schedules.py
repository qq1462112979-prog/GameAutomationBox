# -*- coding: utf-8 -*-
"""
任务集中执行队列与定时周期计划路由
"""

import re

from fastapi import APIRouter, HTTPException

from gab.core.config import config_manager
from gab.core.models import ScheduleItem, TaskQueueConfig
from gab.services.runner import runner_service
from gab.services.scheduler import scheduler_service
from gab.services.windows_scheduler import windows_scheduler_service

router = APIRouter()


@router.post("/api/queues")
def save_task_queue(queue: TaskQueueConfig):
    for step in queue.steps:
        if not config_manager.get_process(step.tool_id):
            raise HTTPException(
                status_code=400,
                detail=f"步骤关联的流程预设不存在: {step.tool_id}",
            )
    config_manager.upsert_queue(queue)
    return {"success": True, "queue": queue.model_dump()}


@router.delete("/api/queues/{queue_id}")
def delete_task_queue(queue_id: str):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", queue_id or ""):
        raise HTTPException(status_code=400, detail="队列 ID 非法，仅允许字母、数字、下划线与连字符")
    if config_manager.get_queue(queue_id) is None:
        raise HTTPException(status_code=404, detail="未找到指定流水线预设")
    q_state = scheduler_service.get_queue_state()
    if q_state.get("running") and q_state.get("queue_id") == queue_id:
        raise HTTPException(status_code=409, detail="该流水线预设正在执行中，无法删除")
    if len(config_manager.config.queues) <= 1:
        raise HTTPException(status_code=400, detail="至少需要保留一个流水线预设")
    config_manager.delete_queue(queue_id)
    return {"success": True}


@router.post("/api/queues/{queue_id}/start")
def start_task_queue(queue_id: str):
    return scheduler_service.start_queue_async(queue_id)


@router.post("/api/queues/stop")
def stop_task_queue():
    return scheduler_service.stop_active_queue()


@router.post("/api/schedules")
def save_schedule_item(item: ScheduleItem):
    if item.target_type == "tool" and not config_manager.get_process(item.target_id):
        raise HTTPException(
            status_code=400,
            detail=f"定时计划关联的流程预设不存在: {item.target_id}",
        )
    if item.target_type == "queue" and config_manager.get_queue(item.target_id) is None:
        raise HTTPException(
            status_code=400,
            detail=f"定时计划关联的队列不存在: {item.target_id}",
        )
    saved_item = config_manager.upsert_schedule(item)

    if getattr(saved_item, "sync_to_windows", False) and saved_item.enabled:
        win_res = windows_scheduler_service.register_schedule(saved_item)
        if win_res.get("success"):
            runner_service.emit_system_log(f"已同步计划至 Windows 任务计划: {win_res.get('message', '')}")
        else:
            config_manager.set_schedule_windows_sync(saved_item.id, False)
            saved_item.sync_to_windows = False
            runner_service.emit_system_log(
                f"同步计划至 Windows 任务计划失败，已回滚同步标记: {win_res.get('error', win_res.get('message', '未知错误'))}"
            )
    else:
        win_res = windows_scheduler_service.unregister_schedule(saved_item.id)

    return {"success": True, "schedule": saved_item.model_dump(), "windows_sync": win_res}


@router.delete("/api/schedules/{sched_id}")
def delete_schedule_item(sched_id: str):
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", sched_id or ""):
        raise HTTPException(status_code=400, detail="定时计划 ID 非法，仅允许字母、数字、下划线与连字符")
    if config_manager.get_schedule(sched_id) is None:
        raise HTTPException(status_code=404, detail="未找到指定定时计划")
    if sched_id in scheduler_service.get_schedule_states():
        scheduler_service.stop_schedule(sched_id)
    config_manager.delete_schedule(sched_id)
    win_res = windows_scheduler_service.unregister_schedule(sched_id)
    if not win_res.get("success"):
        runner_service.emit_system_log(
            f"从 Windows 任务计划移除定时计划失败: {win_res.get('error', win_res.get('message', '未知错误'))}"
        )
    return {"success": True, "windows_sync": win_res}


@router.post("/api/schedules/{sched_id}/trigger")
def manually_trigger_schedule(sched_id: str, scheduled: bool = False):
    target = config_manager.get_schedule(sched_id)
    if not target:
        raise HTTPException(status_code=404, detail="未找到定时计划")
    return scheduler_service.trigger_schedule_now(target, scheduled_run=scheduled)


@router.post("/api/schedules/{sched_id}/stop")
def stop_running_schedule(sched_id: str):
    return scheduler_service.stop_schedule(sched_id)
