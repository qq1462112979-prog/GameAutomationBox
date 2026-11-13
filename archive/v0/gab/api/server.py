# -*- coding: utf-8 -*-
"""
GAB 后端核心 API 服务 (FastAPI + WebSocket)
负责衔接前端管理面板与底层进程调度、工具探测、防卡死监控、窗口协同及自动更新服务
"""

import os
import asyncio
import threading
from pathlib import Path
from typing import Dict, Any, List, Optional

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel

from gab.core.models import ToolConfig, TaskQueueConfig, ScheduleItem, GlobalPresetSettings, GameEntry
from gab.core.config import config_manager
from gab.adapters.tool_inspector import ToolInspector
from gab.services.runner import runner_service
from gab.services.scheduler import scheduler_service
from gab.services.updater import updater_service
from gab.services.maafgo_controller import MaaFgoController
from gab.services.process_monitor import process_monitor_service

app = FastAPI(title="GameAutomationBox (GAB)", version="1.0.0")

WEB_DIR = Path(__file__).resolve().parent.parent / "web"


# -------------------------------------------------------------------------
# 请求参数模型
# -------------------------------------------------------------------------
class InspectDirRequest(BaseModel):
    path: str


class InspectCliRequest(BaseModel):
    exec_path: str = ""
    tool_type: str = ""
    root_dir: str = ""


class RunToolRequest(BaseModel):
    override_args: str = ""
    use_gui: bool = False
    dry_run: bool = False


class StdinRequest(BaseModel):
    text: str


class SaveMaaConfigRequest(BaseModel):
    preset_data: Optional[Dict[str, Any]] = None
    instance_tasks: Optional[List[Dict[str, Any]]] = None
    instance_id: Optional[str] = None


class SaveZzzConfigRequest(BaseModel):
    structured_steps: List[Dict[str, Any]]
    after_done: Optional[str] = None
    instance_run: Optional[str] = None
    enable_notify: Optional[bool] = None
    instance_name: Optional[str] = None


class LaunchFgoRequest(BaseModel):
    emulator_dir: str = r"J:\leidian\LDPlayer14"
    index: int = 0
    server_name: str = "B服"


class MaaFgoOneClickRequest(BaseModel):
    preset_name: str = "current"
    server_name: str = "B服"
    launch_fgo_first: bool = True
    quit_after_run: bool = False


class DialogPickRequest(BaseModel):
    mode: str = "folder"  # "folder" 或 "file"
    initial_dir: str = ""


class KillProcessRequest(BaseModel):
    pid: Optional[int] = None
    process_name: Optional[str] = None


class KillAllGamesRequest(BaseModel):
    additional_names: Optional[List[str]] = None


# -------------------------------------------------------------------------
# 生命周期与实时 WebSocket 广播桥接
# -------------------------------------------------------------------------
class WSConnectionManager:
    def __init__(self):
        self.active_connections: List[WebSocket] = []
        self.loop: Optional[asyncio.AbstractEventLoop] = None

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket):
        if websocket in self.active_connections:
            self.active_connections.remove(websocket)

    def broadcast_from_thread(self, message: dict):
        if not self.loop or not self.active_connections:
            return
        asyncio.run_coroutine_threadsafe(self._broadcast_async(message), self.loop)

    async def _broadcast_async(self, message: dict):
        dead = []
        for conn in list(self.active_connections):
            try:
                await conn.send_json(message)
            except Exception:
                dead.append(conn)
        for d in dead:
            self.disconnect(d)


ws_manager = WSConnectionManager()


@app.on_event("startup")
async def on_startup():
    ws_manager.loop = asyncio.get_running_loop()
    runner_service.add_ws_listener(ws_manager.broadcast_from_thread)
    scheduler_service.start_background_scheduler()
    runner_service.emit_system_log("GameAutomationBox (GAB) 核心服务已就绪。")


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    await ws_manager.connect(websocket)
    try:
        # 初次连接时下发最近的终端日志缓存与当前状态
        await websocket.send_json({
            "type": "init_logs",
            "data": {
                "logs": runner_service.global_logs[-300:],
                "running_tools": runner_service.get_running_tools_summary(),
                "queue_state": scheduler_service.get_queue_state()
            }
        })
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
    except Exception:
        ws_manager.disconnect(websocket)


# -------------------------------------------------------------------------
# 全局状态与系统对话框接口
# -------------------------------------------------------------------------
@app.get("/api/state")
def get_full_state():
    """获取 GAB 全局配置、运行状态、队列进度、历史记录与异常报告"""
    return {
        "config": config_manager.config.model_dump(),
        "running_tools": runner_service.get_running_tools_summary(),
        "queue_state": scheduler_service.get_queue_state(),
        "history": config_manager.load_history(limit=40),
        "anomalies": config_manager.load_anomalies(limit=30),
        "logs": runner_service.global_logs[-200:]
    }


@app.get("/api/events/poll")
def poll_realtime_events():
    """HTTP 增量轮询备份通道（当环境不支持 WebSocket 时自动无缝降级，避免 /ws 404 刷屏）"""
    return {
        "logs": runner_service.global_logs[-200:],
        "running_tools": runner_service.get_running_tools_summary(),
        "queue_state": scheduler_service.get_queue_state()
    }


@app.post("/api/dialog/pick")
def open_native_file_dialog(req: DialogPickRequest):
    """调用 Windows 原生文件夹/文件选择对话框，方便用户直接点选 MaaFgo 或 ZZZAuto 路径"""
    selected_path = {"value": ""}

    def _open_tk():
        try:
            import tkinter as tk
            from tkinter import filedialog
            root = tk.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            init_d = req.initial_dir if (req.initial_dir and os.path.exists(req.initial_dir)) else ""
            if req.mode == "file":
                p = filedialog.askopenfilename(
                    title="选择脚本或可执行程序",
                    initialdir=init_d
                )
            else:
                p = filedialog.askdirectory(
                    title="选择第三方自动化工具根目录 (如 MaaFgo 或 ZenlessZoneZero-OneDragon)",
                    initialdir=init_d
                )
            if p:
                selected_path["value"] = os.path.normpath(p)
            root.destroy()
        except Exception as e:
            selected_path["error"] = str(e)

    t = threading.Thread(target=_open_tk)
    t.start()
    t.join(timeout=120)
    return {"success": bool(selected_path["value"]), "path": selected_path["value"], "error": selected_path.get("error")}


# -------------------------------------------------------------------------
# 游戏库与第三方脚本工具管理接口
# -------------------------------------------------------------------------
@app.get("/api/tools/discover")
def auto_discover_tools_on_drives():
    """一键扫描全盘常见目录，发现已安装的 MaaFgo、ZZZAuto 等工具"""
    return {"discovered": ToolInspector.auto_discover_on_drives()}


@app.post("/api/tools/inspect")
def inspect_tool_directory(req: InspectDirRequest):
    """智能扫描第三方工具目录，自动识别 MaaFgo / ZZZAuto / 通用 MAA 项目并返回推荐配置"""
    return ToolInspector.inspect_directory(req.path)


@app.post("/api/tools/inspect-cli")
def inspect_tool_cli_options(req: InspectCliRequest):
    """根据可执行程序路径或工具类型，实时探测并返回可用启动参数与官方对照表"""
    return ToolInspector.inspect_cli_options(
        exec_path=req.exec_path,
        tool_type=req.tool_type,
        root_dir=req.root_dir
    )


# -------------------------------------------------------------------------
# 游戏条目分级管理接口 (Game Entries)
# -------------------------------------------------------------------------
@app.get("/api/games")
def get_all_games():
    """获取所有游戏一级条目及每个游戏名下包含的脚本列表"""
    games = config_manager.get_games()
    tools = config_manager.config.tools
    result = []
    for g in games:
        g_data = g.model_dump()
        g_data["tools"] = [t.model_dump() for t in tools if t.game_id == g.id]
        result.append(g_data)
    return {"success": True, "games": result}


@app.post("/api/games")
def save_game_entry(game: GameEntry):
    """创建或更新游戏一级条目"""
    config_manager.upsert_game(game)
    return {"success": True, "game": game.model_dump()}


@app.delete("/api/games/{game_id}")
def remove_game_entry(game_id: str, delete_tools: bool = True):
    """删除游戏一级条目（默认级联删除名下所有脚本）"""
    ok = config_manager.delete_game(game_id, delete_inner_tools=delete_tools)
    return {"success": ok}


# -------------------------------------------------------------------------
# 游戏与自动化进程实时监控接口 (Process Monitor)
# -------------------------------------------------------------------------
@app.get("/api/system/game-processes")
def get_system_game_processes():
    """实时扫描检测模拟器、游戏客户端与自动化脚本进程的运行状态与内存消耗"""
    target_names = process_monitor_service.get_target_process_names(
        configured_tools=config_manager.config.tools,
        configured_games=config_manager.config.games
    )
    data = process_monitor_service.scan_active_processes(target_names)
    return {"success": True, "data": data}


@app.post("/api/system/kill-process")
def kill_single_process(req: KillProcessRequest):
    """强行终止指定的进程 (PID 或进程名)"""
    res = process_monitor_service.kill_process(pid=req.pid, process_name=req.process_name)
    runner_service.emit_system_log(f"用户在监控面板终止进程: {res.get('message')}")
    return res


@app.post("/api/system/kill-all-games")
def kill_all_game_processes(req: KillAllGamesRequest):
    """一键清理并强行终止所有相关的游戏客户端与模拟器残余进程"""
    res = process_monitor_service.kill_all_game_and_emulator_processes(req.additional_names)
    runner_service.emit_system_log(f"用户执行了一键清理游戏/模拟器进程: {res.get('message')}")
    return res


@app.post("/api/tools")
def save_tool_config(tool: ToolConfig):
    """新增或更新第三方工具配置"""
    config_manager.upsert_tool(tool)
    return {"success": True, "tool": tool.model_dump()}


@app.delete("/api/tools/{tool_id}")
def remove_tool_config(tool_id: str):
    """删除指定的第三方工具配置"""
    if runner_service.is_tool_running(tool_id):
        raise HTTPException(status_code=400, detail="该工具正在运行中，请先停止后再删除")
    ok = config_manager.delete_tool(tool_id)
    return {"success": ok}


@app.get("/api/tools/{tool_id}/adapter-settings")
def get_tool_adapter_settings(tool_id: str):
    """
    直接读取第三方工具内部的任务序列配置：
    - MaaFgo: 读取 tasks/preset/default.json + tasks/*.json + config/mxu-MaaFgo.json
    - ZZZAuto: 读取 config/{inst}/one_dragon/_group.yml + config/one_dragon.yml + app_run_record
    """
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")

    if tool.tool_type.value in ("maafgo", "maa_generic") or os.path.exists(os.path.join(tool.root_dir or "", "interface.json")):
        return {"adapter": "maa", "data": ToolInspector.read_maa_settings(tool.root_dir)}
    elif tool.tool_type.value == "zzzauto":
        return {"adapter": "zzzauto", "data": ToolInspector.read_zzz_settings(tool.root_dir)}
    else:
        return {"adapter": "custom", "data": {"supported": False, "reason": "自定义脚本可直接通过启动参数配置"}}


@app.post("/api/tools/{tool_id}/maa-config")
def save_tool_maa_config(tool_id: str, req: SaveMaaConfigRequest):
    """
    将用户在 GAB 界面修改后的任务序列写回 MaaFgo 的:
    1. tasks/preset/default.json (预设任务序列)
    2. config/mxu-MaaFgo.json (MXU 实际运行实例任务列表)
    """
    tool = config_manager.get_tool(tool_id)
    if not tool or not tool.root_dir:
        raise HTTPException(status_code=400, detail="工具路径未配置")
    return ToolInspector.save_maa_preset_and_mxu(
        root_dir=tool.root_dir,
        updated_preset_data=req.preset_data,
        updated_instance_tasks=req.instance_tasks,
        instance_id=req.instance_id
    )


@app.post("/api/tools/{tool_id}/zzz-config")
def save_tool_zzz_config(tool_id: str, req: SaveZzzConfigRequest):
    """将用户在 GAB 界面勾选和排序后的绝区零一条龙任务序列写回 config/{inst}/one_dragon/_group.yml"""
    tool = config_manager.get_tool(tool_id)
    if not tool or not tool.root_dir:
        raise HTTPException(status_code=400, detail="工具路径未配置")
    return ToolInspector.save_zzz_pipeline(
        root_dir=tool.root_dir,
        structured_steps=req.structured_steps,
        after_done=req.after_done,
        instance_run=req.instance_run,
        enable_notify=req.enable_notify,
        instance_name=req.instance_name
    )


# -------------------------------------------------------------------------
# 单个工具运行控制、实时终端输入与内置 Web 前端启动
# -------------------------------------------------------------------------
@app.post("/api/tools/{tool_id}/run")
def run_single_tool(tool_id: str, req: RunToolRequest):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定工具")
    if runner_service.is_tool_running(tool_id):
        return {"success": False, "error": f"{tool.name} 当前已在运行中"}

    t = threading.Thread(
        target=runner_service.run_tool_sync,
        args=(tool, req.override_args, req.use_gui, req.dry_run),
        daemon=True
    )
    t.start()
    return {"success": True, "message": f"已启动 {tool.name}"}


@app.post("/api/tools/{tool_id}/launch-gui")
def launch_tool_gui(tool_id: str):
    """
    纯净启动第三方工具的前端客户端：
    仅供用户在目标工具的原生前端直接查看或修改设置。
    绝不附带任何自动化启动参数，绝不自动启动模拟器，绝不自动触发任务运行。
    """
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定工具")

    gui_path = tool.gui_exec_path or tool.cli_exec_path
    if not gui_path or not os.path.exists(gui_path):
        raise HTTPException(status_code=400, detail=f"未找到可执行程序: {gui_path}")

    # 若为 MaaFgo，关闭 autoRunOnLaunch，绝不自动跑任务或拉起模拟器
    if tool.tool_type.value == "maafgo" and tool.root_dir and os.path.exists(tool.root_dir):
        try:
            from gab.services.maafgo_controller import MaaFgoController
            MaaFgoController.ensure_safe_gui_config(tool.root_dir)
        except Exception:
            pass

    cwd = tool.root_dir if (tool.root_dir and os.path.exists(tool.root_dir)) else os.path.dirname(gui_path)
    try:
        import subprocess
        DETACHED_FLAGS = 0x00000008 | 0x00000200
        if gui_path.lower().endswith(".py"):
            subprocess.Popen([sys.executable, gui_path], cwd=cwd, creationflags=DETACHED_FLAGS, close_fds=True)
        else:
            subprocess.Popen([gui_path], cwd=cwd, creationflags=DETACHED_FLAGS, close_fds=True)
        runner_service.emit_system_log(f"已拉起 [{tool.name}] 原生客户端程序，供前台交互与修改设置", tool.id)
        return {"success": True, "message": f"已打开 {tool.name} 客户端"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"打开客户端失败: {e}")


@app.post("/api/tools/{tool_id}/stop")
def stop_single_tool(tool_id: str):
    return runner_service.stop_tool(tool_id, reason="用户在控制面板点击停止")


@app.post("/api/tools/{tool_id}/stdin")
def send_tool_stdin(tool_id: str, req: StdinRequest):
    return runner_service.send_stdin(tool_id, req.text)


@app.post("/api/tools/{tool_id}/start-web-editor")
def start_tool_web_editor(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到工具")
    return runner_service.start_tool_web_editor(tool)


# -------------------------------------------------------------------------
# MaaFgo 专属控制接口 (FGO 模拟器游戏入口 + 一键启动预设任务 + 调用 MaaFgo 开始任务接口)
# -------------------------------------------------------------------------
@app.get("/api/maafgo/status")
def get_maafgo_live_status():
    tool = config_manager.get_tool("tool_maafgo")
    em_dir = (tool.emulator_dir if tool and tool.emulator_dir else r"J:\leidian\LDPlayer14")
    idx = tool.emulator_index if tool else 0
    return MaaFgoController.get_emulator_and_fgo_status(em_dir, idx)


@app.post("/api/maafgo/launch-fgo")
def launch_fgo_emulator_and_game(req: LaunchFgoRequest):
    """单独一键启动雷电模拟器并打开 FGO 游戏"""
    threading.Thread(
        target=MaaFgoController.launch_emulator_and_fgo,
        args=(req.emulator_dir, req.index, req.server_name, False),
        daemon=True
    ).start()
    return {
        "success": True,
        "message": f"正在启动雷电模拟器并打开 FGO ({req.server_name})，请查看终端日志"
    }


@app.post("/api/maafgo/one-click-start")
def maafgo_one_click_start(req: MaaFgoOneClickRequest):
    """
    MaaFgo 一键全自动启动：
    1. 启动雷电模拟器并打开 FGO 客户端 (可选)
    2. 将指定预设 (如 default 日常戴冠战 / daily_event 日常活动 / current 当前勾选) 写入 mxu-MaaFgo.json
    3. 拉起或唤醒 MaaFgo.exe 并直接调用其内部开始任务接口 (mxu-start-tasks / 12701 API)
    """
    tool = config_manager.get_tool("tool_maafgo")
    if not tool:
        raise HTTPException(status_code=404, detail="未找到 MaaFgo 工具配置")
    return MaaFgoController.one_click_start_fgo_and_maafgo(
        tool=tool,
        preset_name=req.preset_name,
        server_name=req.server_name,
        launch_fgo_first=req.launch_fgo_first,
        quit_after_run=req.quit_after_run
    )


@app.post("/api/maafgo/trigger-start-only")
def maafgo_trigger_start_interface():
    """当 MaaFgo 已打开时，直接触发其开始任务接口 (F10 / mxu-start-tasks)"""
    ok = MaaFgoController.send_mxu_hotkey_signal(stop=False)
    runner_service.emit_system_log("[MaaFgo控制] 已向 MaaFgo 发送『开始任务』接口指令 (mxu-start-tasks / F10)", "tool_maafgo")
    return {"success": ok, "message": "已向 MaaFgo 发送开始任务指令"}


@app.post("/api/maafgo/stop-tasks")
def maafgo_stop_running_tasks():
    """直接调用 MaaFgo 的 12701 /api/maa/instances/{id}/tasks/stop 接口与 F11 停止任务"""
    return MaaFgoController.stop_maafgo_tasks(12701)


# -------------------------------------------------------------------------
# 自动更新检测与执行接口
# -------------------------------------------------------------------------
@app.post("/api/tools/{tool_id}/check-update")
def check_tool_update(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到工具")
    return updater_service.check_tool_update(tool)


@app.post("/api/tools/{tool_id}/execute-update")
def execute_tool_update(tool_id: str):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到工具")
    return updater_service.execute_tool_update(tool)


# -------------------------------------------------------------------------
# 序列化集中执行队列与定时计划接口
# -------------------------------------------------------------------------
@app.post("/api/queues")
def save_task_queue(queue: TaskQueueConfig):
    queues = config_manager.config.queues
    updated = False
    for idx, q in enumerate(queues):
        if q.id == queue.id:
            queues[idx] = queue
            updated = True
            break
    if not updated:
        queues.append(queue)
    config_manager.save()
    return {"success": True, "queue": queue.model_dump()}


@app.post("/api/queues/{queue_id}/start")
def start_task_queue(queue_id: str, dry_run: bool = False):
    return scheduler_service.start_queue_async(queue_id, dry_run=dry_run)


@app.post("/api/queues/stop")
def stop_task_queue():
    return scheduler_service.stop_active_queue()


@app.post("/api/schedules")
def save_schedule_item(item: ScheduleItem):
    schedules = config_manager.config.schedules
    updated = False
    for idx, s in enumerate(schedules):
        if s.id == item.id:
            schedules[idx] = item
            updated = True
            break
    if not updated:
        schedules.append(item)
    config_manager.save()
    return {"success": True, "schedule": item.model_dump()}


@app.delete("/api/schedules/{sched_id}")
def delete_schedule_item(sched_id: str):
    config_manager.config.schedules = [s for s in config_manager.config.schedules if s.id != sched_id]
    config_manager.save()
    return {"success": True}


@app.post("/api/logs/clear")
def clear_global_logs():
    runner_service.global_logs.clear()
    return {"success": True}


@app.post("/api/anomalies/clear")
def clear_anomaly_reports():
    config_manager.clear_anomalies()
    return {"success": True}


@app.post("/api/settings")
def save_global_settings(settings: GlobalPresetSettings):
    """保存全局预设与前端自定义设置，并同步更新 MaaFgo 的底层 mxu-MaaFgo.json 设置项"""
    config_manager.config.settings = settings
    config_manager.config.check_updates_on_startup = settings.check_updates_on_startup

    # 同步默认模拟器目录到 MaaFgo 工具配置
    fgo_tool = config_manager.get_tool("tool_maafgo")
    if fgo_tool and settings.default_emulator_dir:
        fgo_tool.emulator_dir = settings.default_emulator_dir
        fgo_tool.emulator_index = settings.default_emulator_index

    config_manager.save()

    # 若本地存在 MaaFgo，同步更新其 config/mxu-MaaFgo.json 中的全局开关
    if fgo_tool and fgo_tool.root_dir:
        import json
        mxu_path = os.path.join(fgo_tool.root_dir, "config", "mxu-MaaFgo.json")
        if os.path.exists(mxu_path):
            try:
                with open(mxu_path, "r", encoding="utf-8") as f:
                    mxu_data = json.load(f)
                s = mxu_data.setdefault("settings", {})
                s["webServerEnabled"] = True
                s["webServerPort"] = settings.mxu_web_port
                s["preActionConnectDelaySec"] = settings.mxu_pre_connect_delay_sec
                s["confirmBeforeDelete"] = settings.confirm_before_delete
                mc = s.setdefault("mirrorChyan", {})
                mc["autoUpdateEnabled"] = not settings.mxu_disable_update_popup
                hk = s.setdefault("hotkeys", {})
                hk["globalEnabled"] = settings.mxu_enable_global_hotkeys
                with open(mxu_path, "w", encoding="utf-8") as f:
                    json.dump(mxu_data, f, ensure_ascii=False, indent=2)
            except Exception:
                pass

    return {"success": True, "settings": settings.model_dump()}


# -------------------------------------------------------------------------
# 静态前端托管
# -------------------------------------------------------------------------
if WEB_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


@app.get("/")
def serve_index():
    return FileResponse(str(WEB_DIR / "index.html"))

