# -*- coding: utf-8 -*-
"""
GAB 后端核心 API 服务 (FastAPI + WebSocket)
负责衔接前端管理面板与底层进程调度、工具探测、防卡死监控、窗口协同及自动更新服务
"""

import os
import sys
import time
import ctypes
import asyncio
import threading
import subprocess
from pathlib import Path
from typing import Dict, Any, List, Optional

from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

from gab.core.models import ToolConfig, TaskQueueConfig, ScheduleItem, GlobalPresetSettings, GameEntry
from gab.core.config import config_manager
from gab.core.win_utils import (
    NO_WINDOW_FLAGS,
    DETACHED_FLAGS,
    build_self_launch_command,
    get_app_base_dir,
    get_resource_root,
    is_frozen_app,
    resolve_python_executable,
    resolve_tool_python,
)
from gab.adapters.tool_inspector import ToolInspector
from gab.adapters.registry import adapter_registry
from gab.services.runner import runner_service
from gab.services.scheduler import scheduler_service
from gab.services.updater import updater_service
from gab.services.process_monitor import process_monitor_service
from gab.services.window_manager import window_manager
from gab.services.icon_extractor import (
    extract_icon_png,
    extract_tool_icon_png,
    resolve_tool_executable_path,
)
from gab.services.windows_scheduler import windows_scheduler_service
from gab.services.remote_access import (
    remote_auth_manager,
    is_local_request,
    get_lan_addresses,
    get_firewall_status,
    allow_firewall_port,
    generate_qr_svg,
)

app = FastAPI(title="GameAutomationBox (GAB)", version="1.0.0")

WEB_DIR = get_resource_root() / "gab" / "web"
FRONTEND_DIST_DIR = get_resource_root() / "frontend" / "dist"

_PUBLIC_AUTH_PATHS = {
    "/api/remote/auth-status",
    "/api/remote/auth",
    "/api/remote/pair",
    "/api/remote/logout",
}


@app.middleware("http")
async def remote_auth_and_cache_middleware(request: Request, call_next):
    """远程访问口令鉴权校验 + 静态资源防缓存响应头"""
    path = request.url.path
    if path.startswith("/api/") and path not in _PUBLIC_AUTH_PATHS:
        client_host = request.client.host if request.client else None
        if remote_auth_manager.is_auth_required_for_request(request.headers, client_host):
            token = remote_auth_manager.extract_token_from_request(
                request.headers, request.cookies, request.query_params
            )
            if not remote_auth_manager.verify_token(token):
                return JSONResponse(
                    {"detail": "需要访问口令认证", "auth_required": True},
                    status_code=401
                )

    response = await call_next(request)
    if path in ("/", "/m", "/m/", "/mobile", "/sw.js", "/manifest.webmanifest") or path.startswith(("/static", "/assets")):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


# -------------------------------------------------------------------------
# 请求参数模型
# -------------------------------------------------------------------------
class InspectDirRequest(BaseModel):
    path: str
    adapter_id: Optional[str] = None


class InspectCliRequest(BaseModel):
    exec_path: str = ""
    adapter_id: str = ""
    root_dir: str = ""
    run_probe: bool = False


class RunToolRequest(BaseModel):
    override_args: str = ""
    use_gui: bool = False
    dry_run: bool = False


class StdinRequest(BaseModel):
    text: str


class DialogPickRequest(BaseModel):
    mode: str = "folder"  # "folder" 或 "file"
    initial_dir: str = ""
    title: str = ""
    filetypes: Optional[List[List[str]]] = None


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
    windows_scheduler_service.sync_all_configured_schedules()
    runner_service.emit_system_log("GameAutomationBox (GAB) 核心服务已就绪。")


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    client_host = websocket.client.host if websocket.client else None
    if remote_auth_manager.is_auth_required_for_request(websocket.headers, client_host):
        token = remote_auth_manager.extract_token_from_request(
            websocket.headers, websocket.cookies, websocket.query_params
        )
        if not remote_auth_manager.verify_token(token):
            await websocket.close(code=4401)
            return

    await ws_manager.connect(websocket)
    try:
        # 初次连接时下发最近的终端日志缓存与当前状态
        await websocket.send_json({
            "type": "init_logs",
            "data": {
                "logs": runner_service.global_logs[-300:],
                "running_tools": runner_service.get_running_tools_summary(),
                "queue_state": scheduler_service.get_queue_state(),
                "shutdown_remaining_seconds": scheduler_service.get_shutdown_remaining_seconds(),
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
def _sanitized_config_dump() -> Dict[str, Any]:
    cfg_data = config_manager.config.model_dump()
    rc = config_manager.config.remote
    cfg_data["remote"] = {
        "enabled": rc.enabled,
        "require_pin": rc.require_pin,
        "has_pin": bool((rc.pin_code or "").strip()),
        "custom_remote_url": rc.custom_remote_url,
        "token_ttl_hours": rc.token_ttl_hours,
    }
    return cfg_data


@app.get("/api/state")
def get_full_state():
    """获取 GAB 全局配置、已注册适配器、运行状态、队列进度、历史记录与异常报告"""
    return {
        "config": _sanitized_config_dump(),
        "adapters": adapter_registry.list_adapters(),
        "running_tools": runner_service.get_running_tools_summary(),
        "queue_state": scheduler_service.get_queue_state(),
        "shutdown_remaining_seconds": scheduler_service.get_shutdown_remaining_seconds(),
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
        "queue_state": scheduler_service.get_queue_state(),
        "shutdown_remaining_seconds": scheduler_service.get_shutdown_remaining_seconds(),
    }


@app.post("/api/dialog/pick")
def open_native_file_dialog(req: DialogPickRequest):
    """调用 Windows 原生文件夹/文件选择对话框"""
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
    """基于已注册适配器规则扫描常见本地目录"""
    return {"discovered": ToolInspector.auto_discover_on_drives()}


@app.post("/api/tools/inspect")
def inspect_tool_directory(req: InspectDirRequest):
    """基于统一适配器框架探测目录结构、可执行入口、默认参数与版本信息"""
    return ToolInspector.inspect_directory(req.path, adapter_id=req.adapter_id)


@app.post("/api/tools/inspect-cli")
def inspect_tool_cli_options(req: InspectCliRequest):
    """根据绑定适配器与可执行程序路径，实时探测并返回可用启动参数对照表"""
    return ToolInspector.inspect_cli_options(
        exec_path=req.exec_path,
        adapter_id=req.adapter_id,
        root_dir=req.root_dir,
        run_probe=req.run_probe,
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
def remove_game_entry(game_id: str, delete_tools: bool = False):
    """删除游戏一级条目（默认仅解绑移入未归类，不级联删除脚本）"""
    ok = config_manager.delete_game(game_id, delete_inner_tools=delete_tools)
    return {"success": ok}


@app.get("/api/games/icon")
def get_game_executable_icon(path: str = "", size: int = 64):
    """从游戏路径对应的可执行文件/快捷方式/图标文件直读并输出透明 PNG 图标"""
    png_bytes = extract_icon_png(path, size=size)
    if not png_bytes:
        raise HTTPException(status_code=404, detail="未找到目标文件或无法提取图标")
    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"Cache-Control": "private, max-age=60"}
    )


@app.get("/api/tools/{tool_id}/icon")
def get_tool_executable_icon(tool_id: str, size: int = 48):
    """自动读取脚本卡片绑定的执行程序 (GUI/CLI/根目录资源) 并输出高清透明 PNG 图标"""
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定的脚本工具配置")

    parent_game = config_manager.get_game(tool.game_id) if tool.game_id else None
    fallback_game_path = parent_game.game_exec_path if parent_game else None

    png_bytes = extract_tool_icon_png(tool, size=size, fallback_game_path=fallback_game_path)
    if not png_bytes:
        raise HTTPException(status_code=404, detail="未能提取到该脚本执行程序的图标")

    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"Cache-Control": "private, max-age=120"}
    )


@app.get("/api/tools/icon")
def get_tool_icon_by_query(tool_id: str = "", path: str = "", root_dir: str = "", size: int = 48):
    """根据 tool_id 或直接根据执行路径与根目录提取图标"""
    if tool_id:
        return get_tool_executable_icon(tool_id=tool_id, size=size)

    class _DummyTool:
        def __init__(self, p: str, r: str):
            self.gui_exec_path = p
            self.cli_exec_path = p
            self.root_dir = r
            self.name = ""

    png_bytes = extract_tool_icon_png(_DummyTool(path, root_dir), size=size)
    if not png_bytes:
        raise HTTPException(status_code=404, detail="未能提取到目标图标")

    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"Cache-Control": "private, max-age=120"}
    )


def _find_running_exe_pid(exec_path: str) -> Optional[int]:
    """检测指定绝对路径的可执行文件是否已在运行"""
    if not exec_path or Path(exec_path).suffix.lower() != ".exe":
        return None
    try:
        import psutil
        target_norm = os.path.normcase(os.path.abspath(exec_path))
        for proc in psutil.process_iter(["pid", "exe"]):
            exe = proc.info.get("exe")
            if exe and os.path.normcase(os.path.abspath(exe)) == target_norm:
                return int(proc.info["pid"])
    except Exception:
        pass
    return None


def _launch_local_executable(exec_path: str, label: str) -> Dict[str, Any]:
    """直接启动本地游戏可执行文件或快捷方式"""
    ext = Path(exec_path).suffix.lower()
    work_dir = os.path.dirname(exec_path) or None

    if ext == ".exe":
        running_pid = _find_running_exe_pid(exec_path)
        if running_pid:
            return {
                "success": True,
                "already_running": True,
                "pid": running_pid,
                "message": f"【{label}】已在运行中 (PID: {running_pid})"
            }
        try:
            proc = subprocess.Popen(
                [exec_path],
                cwd=work_dir,
                creationflags=DETACHED_FLAGS,
                close_fds=True
            )
            runner_service.emit_system_log(f"已启动游戏 [{label}]: {exec_path} (PID: {proc.pid})")
            return {
                "success": True,
                "already_running": False,
                "pid": proc.pid,
                "message": f"已启动游戏【{label}】"
            }
        except OSError as e:
            # WinError 740: 目标程序清单要求管理员权限，触发系统提权启动
            if getattr(e, "winerror", None) == 740 and os.name == "nt":
                ret = ctypes.windll.shell32.ShellExecuteW(None, "runas", exec_path, None, work_dir, 1)
                if ret > 32:
                    runner_service.emit_system_log(f"已通过系统提权启动游戏 [{label}]: {exec_path}")
                    return {
                        "success": True,
                        "already_running": False,
                        "message": f"已请求启动游戏【{label}】"
                    }
            raise

    if os.name == "nt" and hasattr(os, "startfile"):
        os.startfile(exec_path)
        runner_service.emit_system_log(f"已通过快捷方式启动游戏 [{label}]: {exec_path}")
        return {
            "success": True,
            "already_running": False,
            "message": f"已启动游戏【{label}】"
        }

    proc = subprocess.Popen([exec_path], cwd=work_dir, creationflags=DETACHED_FLAGS, close_fds=True)
    return {
        "success": True,
        "already_running": False,
        "pid": proc.pid,
        "message": f"已启动游戏【{label}】"
    }


@app.post("/api/games/{game_id}/launch")
def launch_game_entry(game_id: str):
    """直接从游戏一级条目启动游戏程序（PC 客户端或模拟器/安卓客户端）"""
    game = config_manager.get_game(game_id)
    if not game:
        raise HTTPException(status_code=404, detail="未找到指定游戏条目")

    exec_path = (game.game_exec_path or "").strip()
    emu_dir = (game.emulator_dir or "").strip()
    emu_idx = int(getattr(game, "emulator_index", 0) or 0)
    platform = (getattr(game, "platform", "emulator") or "emulator").lower()
    ext = Path(exec_path).suffix.lower() if exec_path else ""

    image_exts = {".ico", ".png", ".jpg", ".jpeg", ".webp", ".bmp"}
    shortcut_exts = {".lnk", ".bat", ".cmd", ".url"}

    if platform == "emulator":
        ldconsole = os.path.join(emu_dir, "ldconsole.exe") if emu_dir else ""

        if exec_path and ext in shortcut_exts and os.path.exists(exec_path):
            try:
                return _launch_local_executable(exec_path, game.name)
            except Exception as e:
                raise HTTPException(status_code=500, detail=f"启动快捷方式失败: {e}")

        if ldconsole and os.path.exists(ldconsole):
            idx_str = str(emu_idx)
            try:
                out = subprocess.check_output(
                    [ldconsole, "isrunning", "--index", idx_str],
                    timeout=4,
                    creationflags=NO_WINDOW_FLAGS
                )
                out_text = out.decode("utf-8", errors="ignore").strip().lower()
                if out_text == "running":
                    return {
                        "success": True,
                        "already_running": True,
                        "mode": "emulator",
                        "message": f"【{game.name}】关联模拟器 (实例 #{emu_idx}) 已在运行中"
                    }
            except Exception:
                pass
            try:
                subprocess.Popen(
                    [ldconsole, "launch", "--index", idx_str],
                    cwd=emu_dir,
                    creationflags=DETACHED_FLAGS,
                    close_fds=True
                )
                runner_service.emit_system_log(f"[{game.name}] 已手动启动模拟器 (实例 #{emu_idx})")
                return {
                    "success": True,
                    "already_running": False,
                    "mode": "emulator",
                    "message": f"正在启动【{game.name}】关联模拟器 (实例 #{emu_idx})"
                }
            except Exception as e:
                raise HTTPException(status_code=500, detail=f"启动模拟器失败: {e}")

        if exec_path and ext not in image_exts and os.path.exists(exec_path):
            try:
                return _launch_local_executable(exec_path, game.name)
            except Exception as e:
                raise HTTPException(status_code=500, detail=f"启动游戏失败: {e}")

        if emu_dir and os.path.exists(emu_dir):
            for cand in ("dnplayer.exe", "MuMuPlayer.exe", "MuMuNxDevice.exe", "HD-Player.exe", "Nox.exe", "MEmu.exe"):
                cand_path = os.path.join(emu_dir, cand)
                if os.path.exists(cand_path):
                    try:
                        return _launch_local_executable(cand_path, game.name)
                    except Exception as e:
                        raise HTTPException(status_code=500, detail=f"启动模拟器失败: {e}")

        raise HTTPException(status_code=400, detail="未找到可启动的模拟器或游戏程序，请在「编辑游戏」中检查模拟器目录或游戏路径")

    # PC 桌面客户端模式
    if not exec_path:
        raise HTTPException(status_code=400, detail="请先点击「编辑游戏」配置游戏可执行文件路径 (.exe / .lnk)")
    if ext in image_exts:
        raise HTTPException(status_code=400, detail="当前「游戏路径」仅为图标文件，请在「编辑游戏」中填写 .exe 或 .lnk 启动路径")
    if not os.path.exists(exec_path):
        raise HTTPException(status_code=400, detail=f"未找到游戏程序文件: {exec_path}")

    try:
        return _launch_local_executable(exec_path, game.name)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"启动游戏失败: {e}")


# -------------------------------------------------------------------------
# 游戏与自动化进程实时监控接口 (Process Monitor)
# -------------------------------------------------------------------------
@app.get("/api/system/game-processes")
def get_system_game_processes():
    """实时扫描检测模拟器、游戏客户端与自动化脚本进程的运行状态与内存消耗（绝不误判 GAB 自身）"""
    target_names = process_monitor_service.get_target_process_names(
        configured_tools=config_manager.config.tools,
        configured_games=config_manager.config.games
    )
    data = process_monitor_service.scan_active_processes(
        target_names=target_names,
        configured_tools=config_manager.config.tools
    )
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
    """读取工具绑定适配器的契约详情及配置数据"""
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    return {"success": True, "data": ToolInspector.read_tool_config(tool)}


@app.post("/api/tools/{tool_id}/adapter-settings")
def save_tool_adapter_settings(tool_id: str, payload: Dict[str, Any]):
    """通过统一适配器写回配置"""
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到该工具")
    return ToolInspector.write_tool_config(tool, payload)


# -------------------------------------------------------------------------
# 单个工具运行控制、实时终端输入与内置 Web 前端启动
# -------------------------------------------------------------------------
@app.post("/api/tools/{tool_id}/run")
def run_single_tool(tool_id: str, req: RunToolRequest):
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定工具")
    return runner_service.start_tool_async(tool, req.override_args, req.use_gui, req.dry_run)


@app.post("/api/tools/{tool_id}/launch-gui")
def launch_tool_gui(tool_id: str, background: bool = False):
    """
    纯净启动第三方工具的前端客户端：
    仅供用户在目标工具的原生前端直接查看或修改设置。
    绝不附带任何自动化启动参数，绝不自动启动模拟器，绝不自动触发任务运行。
    """
    tool = config_manager.get_tool(tool_id)
    if not tool:
        raise HTTPException(status_code=404, detail="未找到指定工具")

    # 优先使用不带参数的 CLI 路径启动（通用自动化工具在不带参数启动时即为原生客户端 GUI）
    raw_gui_path = tool.cli_exec_path or tool.gui_exec_path
    from gab.core.win_utils import resolve_tool_executable_path
    gui_path = resolve_tool_executable_path(raw_gui_path, tool.root_dir, prefer_windowless=False)
    if not gui_path or not os.path.exists(gui_path):
        raise HTTPException(status_code=400, detail=f"未找到可执行程序: {raw_gui_path or '未填写'}")

    # 原生客户端启动：严格保证不带任何参数
    gui_args = ""
    current_gab_pid = os.getpid()
    bname = os.path.basename(gui_path).lower()
    is_shell_exe = bname in ("python.exe", "pythonw.exe", "cmd.exe", "powershell.exe")

    # 若客户端进程已在运行，直接复用/确认已运行，避免重复多开导致端口冲突（绝对排除 GAB 自身）
    if gui_path.lower().endswith((".exe", ".py")):
        try:
            import psutil
            import shlex
            target_norm = os.path.normcase(os.path.abspath(gui_path))
            is_py_gui = gui_path.lower().endswith(".py")
            arg_tokens = [tok.lower() for tok in shlex.split(gui_args, posix=False) if len(tok) > 2 and not tok.startswith("-")] if gui_args else []
            root_norm = os.path.normcase(os.path.abspath(tool.root_dir)) if tool.root_dir else ""

            for proc in psutil.process_iter(["pid", "exe", "cmdline"]):
                p_pid = proc.info.get("pid")
                if not p_pid or p_pid == current_gab_pid:
                    continue

                cmdline = [str(a).lower() for a in (proc.info.get("cmdline") or [])]
                cmdline_str = " ".join(cmdline)

                if is_shell_exe:
                    # 通用解释器：必须严格校验 cmdline 包含专属参数模块或 root_dir，杜绝把 GAB 或其他 Python 误判为客户端！
                    if arg_tokens and any(tok in cmdline_str for tok in arg_tokens):
                        return {"success": True, "already_running": True, "pid": p_pid, "message": f"{tool.name} 客户端已在运行中"}
                    if root_norm and any(root_norm in a for a in cmdline):
                        return {"success": True, "already_running": True, "pid": p_pid, "message": f"{tool.name} 客户端已在运行中"}
                elif not is_py_gui:
                    exe = proc.info.get("exe")
                    if exe and os.path.normcase(os.path.abspath(exe)) == target_norm:
                        if not arg_tokens or all(tok in cmdline_str for tok in arg_tokens):
                            return {"success": True, "already_running": True, "pid": p_pid, "message": f"{tool.name} 客户端已在运行中"}
                else:
                    for arg in cmdline[1:]:
                        if arg and os.path.normcase(os.path.abspath(arg)) == target_norm:
                            return {"success": True, "already_running": True, "pid": p_pid, "message": f"{tool.name} 客户端已在运行中"}
        except Exception:
            pass

    adapter = adapter_registry.get_adapter(tool.adapter_id)
    proc_env = adapter.build_runtime_env(tool.root_dir, os.environ.copy())
    proc_env.pop("__PYVENV_LAUNCHER__", None)

    cwd = tool.root_dir if (tool.root_dir and os.path.exists(tool.root_dir)) else os.path.dirname(gui_path)
    popen_kwargs: Dict[str, Any] = {
        "cwd": cwd,
        "env": proc_env,
        "creationflags": DETACHED_FLAGS,
        "close_fds": True,
    }
    if background and os.name == "nt":
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = 7  # SW_SHOWMINNOACTIVE: 最小化且不抢占当前窗口焦点
        popen_kwargs["startupinfo"] = si

    try:
        if gui_path.lower().endswith(".py"):
            py_exe = resolve_tool_python(tool.root_dir, prefer_windowless=True)
            cmd: Any = f'"{py_exe}" "{gui_path}" {gui_args}'.strip() if gui_args else [py_exe, gui_path]
        elif gui_args:
            cmd = f'"{gui_path}" {gui_args}'.strip()
        else:
            cmd = [gui_path]
        proc = subprocess.Popen(cmd, **popen_kwargs)
        mode_text = "后台最小化拉起" if background else "拉起"
        runner_service.emit_system_log(f"已{mode_text} [{tool.name}] 客户端程序 (PID: {proc.pid})", tool.id)
        return {"success": True, "already_running": False, "pid": proc.pid, "message": f"已{mode_text} {tool.name} 客户端"}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"打开客户端失败: {e}")


@app.post("/api/tools/{tool_id}/stop")
def stop_single_tool(tool_id: str, kill_game: bool = True):
    return runner_service.stop_tool(tool_id, reason="用户在控制面板点击停止", kill_game=kill_game)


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


@app.get("/api/tools/{tool_id}/update-progress")
def get_tool_update_progress(tool_id: str):
    return updater_service.get_tool_update_progress(tool_id)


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

    # 自动同步或注销 Windows 系统底层计划任务
    win_res = None
    if getattr(item, "sync_to_windows", False) and item.enabled:
        win_res = windows_scheduler_service.register_schedule(item)
        runner_service.emit_system_log(f"已同步计划至 Windows 任务计划: {win_res.get('message', '')}")
    else:
        win_res = windows_scheduler_service.unregister_schedule(item.id)

    return {"success": True, "schedule": item.model_dump(), "windows_sync": win_res}


@app.delete("/api/schedules/{sched_id}")
def delete_schedule_item(sched_id: str):
    config_manager.config.schedules = [s for s in config_manager.config.schedules if s.id != sched_id]
    config_manager.save()
    windows_scheduler_service.unregister_schedule(sched_id)
    return {"success": True}


@app.get("/api/schedules/windows-status")
def get_windows_schedules_status():
    """获取全部计划在 Windows 系统底层的注册与唤醒状态"""
    return windows_scheduler_service.get_all_schedules_status()


@app.post("/api/schedules/{sched_id}/sync-windows")
def sync_schedule_to_windows(sched_id: str):
    """手动将指定计划同步注册至 Windows 任务计划程序"""
    target = None
    for s in config_manager.config.schedules:
        if s.id == sched_id:
            target = s
            break
    if not target:
        raise HTTPException(status_code=404, detail="未找到定时计划")
    target.sync_to_windows = True
    config_manager.save()
    res = windows_scheduler_service.register_schedule(target)
    return res


@app.post("/api/schedules/{sched_id}/unsync-windows")
def unsync_schedule_from_windows(sched_id: str):
    """从 Windows 任务计划程序中注销该计划"""
    for s in config_manager.config.schedules:
        if s.id == sched_id:
            s.sync_to_windows = False
            break
    config_manager.save()
    res = windows_scheduler_service.unregister_schedule(sched_id)
    return res


@app.post("/api/schedules/{sched_id}/trigger")
def manually_trigger_schedule(sched_id: str):
    """手动立即触发指定的定时计划（包含其关联的任务与完成后的终止预设行为）"""
    target = None
    for s in config_manager.config.schedules:
        if s.id == sched_id:
            target = s
            break
    if not target:
        raise HTTPException(status_code=404, detail="未找到定时计划")
    scheduler_service._trigger_scheduled_item(target)
    return {"success": True, "message": f"已立即触发计划 【{target.name}】"}


@app.post("/api/system/cancel-shutdown")
def cancel_system_shutdown():
    """取消已触发的 Windows 系统关机倒计时 (shutdown /a)"""
    scheduler_service.clear_shutdown_pending()
    if os.name == "nt":
        subprocess.run("shutdown /a", shell=True, creationflags=NO_WINDOW_FLAGS)
    runner_service.emit_system_log("已执行取消 Windows 自动关机指令 (shutdown /a)")
    return {"success": True, "message": "已执行取消系统关机"}


@app.post("/api/system/exit")
def exit_gab_backend(stop_running_tools: bool = False):
    """彻底退出 GAB 后台服务进程（供前端关闭弹窗选择“彻底退出 GAB”调用）"""
    runner_service.emit_system_log("[系统退出] 收到彻底退出指令，正在终止 GAB 后台服务...")
    if stop_running_tools:
        try:
            for tid in list(runner_service.active_contexts.keys()):
                runner_service.stop_tool(tid, reason="GAB 彻底退出", kill_game=False)
        except Exception:
            pass

    def _delayed_exit():
        time.sleep(0.35)
        os._exit(0)

    threading.Thread(target=_delayed_exit, daemon=True).start()
    return {"success": True, "message": "GAB 后台服务正在退出"}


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
    """保存全局预设与前端自定义设置"""
    config_manager.config.settings = settings
    config_manager.config.check_updates_on_startup = settings.check_updates_on_startup
    config_manager.save()
    return {"success": True, "settings": settings.model_dump()}


# -------------------------------------------------------------------------
# 桌面窗口与 DPI 自适应控制接口
# -------------------------------------------------------------------------
class WindowResizeRequest(BaseModel):
    width: int
    height: int


@app.get("/api/window/metrics")
def get_window_display_metrics():
    """获取当前系统 DPI、物理屏幕、工作区及逻辑缩放比例"""
    return window_manager.get_display_metrics()


@app.post("/api/window/resize")
def resize_desktop_window(req: WindowResizeRequest):
    """即时按照指定逻辑尺寸重设 GAB 桌面窗口并居中"""
    res = window_manager.set_window_geometry(req.width, req.height, center=True)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "调整尺寸失败"))
    return res


@app.post("/api/window/minimize")
def minimize_desktop_window():
    """最小化桌面窗口"""
    return window_manager.minimize()


@app.post("/api/window/maximize")
def toggle_maximize_desktop_window():
    """最大化/还原桌面窗口"""
    return window_manager.toggle_maximize()


@app.post("/api/window/close")
def close_desktop_window():
    """关闭桌面窗口"""
    return window_manager.close()


# -------------------------------------------------------------------------
# 统一脚本适配器中心接口 (Single Source of Truth)
# -------------------------------------------------------------------------
class SaveAdapterYamlRequest(BaseModel):
    raw_yaml: str


class CreateAdapterRequest(BaseModel):
    adapter_id: str
    name: str
    description: str = ""


class TestAdapterRequest(BaseModel):
    root_dir: str


@app.get("/api/adapters")
def list_registered_adapters():
    """获取全部已注册适配器摘要列表"""
    return {"success": True, "adapters": adapter_registry.list_adapters()}


@app.post("/api/adapters/create")
def create_new_adapter(req: CreateAdapterRequest):
    """基于标准模板新建 YAML 适配器"""
    res = adapter_registry.create_adapter(req.adapter_id, req.name, req.description)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "创建失败"))
    return res


@app.get("/api/adapters/{adapter_id}")
def get_adapter_detail(adapter_id: str):
    """获取指定适配器的详细契约与原始 YAML 规则"""
    item = adapter_registry.get_adapter_detail(adapter_id)
    if not item:
        raise HTTPException(status_code=404, detail="未找到该适配器")
    return {"success": True, "adapter": item}


@app.post("/api/adapters/{adapter_id}")
def save_adapter_definition(adapter_id: str, req: SaveAdapterYamlRequest):
    """在线保存并校验适配器 YAML 规则文件"""
    res = adapter_registry.save_adapter_yaml(adapter_id, req.raw_yaml)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "保存失败"))
    return res


@app.delete("/api/adapters/{adapter_id}")
def delete_adapter_spec(adapter_id: str):
    """删除自定义适配器"""
    res = adapter_registry.delete_adapter(adapter_id)
    if not res.get("success"):
        raise HTTPException(status_code=400, detail=res.get("error", "删除失败"))
    return res


@app.post("/api/adapters/{adapter_id}/test")
def test_adapter_against_local_dir(adapter_id: str, req: TestAdapterRequest):
    """实测适配器在指定本地目录的特征探测结果"""
    res = adapter_registry.test_adapter_against_directory(adapter_id, req.root_dir)
    return res


# -------------------------------------------------------------------------
# 任务运行历史与终端日志留档接口
# -------------------------------------------------------------------------
@app.get("/api/history/{run_id}/log")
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
            "content": f"[系统提示] 本次运行记录 ({run_id}) 未找到物理日志文件或已被清理。\n任务: {target.get('tool_name')} | 状态: {target.get('status')} | 耗时: {target.get('duration_seconds')}s\n命令行: {target.get('command_line')}"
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
            "content": content
        }
    except Exception as e:
        return {
            "success": False,
            "run_id": run_id,
            "error": f"读取日志文件失败: {e}"
        }


@app.post("/api/history/{run_id}/open-file")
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


# -------------------------------------------------------------------------
# 安卓端 / 远程访问与扫码绑定接口
# -------------------------------------------------------------------------
class RemoteAuthRequest(BaseModel):
    pin: str = ""
    remember: bool = True


class RemotePairRequest(BaseModel):
    code: str = ""
    remember: bool = True


class RemoteConfigRequest(BaseModel):
    enabled: bool = False
    require_pin: bool = True
    pin_code: Optional[str] = None
    custom_remote_url: str = ""
    token_ttl_hours: int = 168


class PairingQrRequest(BaseModel):
    base_url: str
    with_pairing_code: bool = False


def _is_admin_process() -> bool:
    if os.name != "nt":
        return True
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def _build_remote_info(request: Request) -> Dict[str, Any]:
    rc = config_manager.config.remote
    client_host = request.client.host if request.client else None
    local_req = is_local_request(request.headers, client_host)
    port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
    listen_host = remote_auth_manager.runtime_listen_host
    expected_host = "0.0.0.0" if rc.enabled else "127.0.0.1"

    endpoints: List[Dict[str, str]] = []
    for item in get_lan_addresses():
        base_u = f"http://{item['ip']}:{port}"
        endpoints.append({
            "id": f"ip_{item['ip']}",
            "label": item["label"],
            "base_url": base_u,
            "mobile_url": f"{base_u}/m",
            "kind": item["kind"],
        })

    custom_raw = (rc.custom_remote_url or "").strip().rstrip("/")
    if custom_raw:
        if not custom_raw.startswith(("http://", "https://")):
            custom_raw = f"http://{custom_raw}"
        custom_mobile = custom_raw if custom_raw.endswith(("/m", "/mobile")) else f"{custom_raw}/m"
        custom_base = custom_raw[:-2] if custom_raw.endswith("/m") else (custom_raw[:-7] if custom_raw.endswith("/mobile") else custom_raw)
        endpoints.insert(0, {
            "id": "custom_remote",
            "label": "自定义远程地址 (Tailscale / FRP / 公网)",
            "base_url": custom_base.rstrip("/"),
            "mobile_url": custom_mobile,
            "kind": "custom",
        })

    endpoints.append({
        "id": "local_preview",
        "label": "本机预览地址 (仅限本机)",
        "base_url": f"http://127.0.0.1:{port}",
        "mobile_url": f"http://127.0.0.1:{port}/m",
        "kind": "local",
    })

    return {
        "success": True,
        "is_local": local_req,
        "enabled": rc.enabled,
        "require_pin": rc.require_pin,
        "has_pin": bool((rc.pin_code or "").strip()),
        "pin_code": (rc.pin_code or "") if local_req else "",
        "custom_remote_url": rc.custom_remote_url or "",
        "token_ttl_hours": rc.token_ttl_hours or 168,
        "runtime_listen_host": listen_host,
        "runtime_port": port,
        "needs_restart": listen_host != expected_host,
        "is_admin": _is_admin_process(),
        "firewall": get_firewall_status(port),
        "endpoints": endpoints,
    }


@app.get("/api/remote/auth-status")
def get_remote_auth_status(request: Request):
    """查询当前访问是否需要远程口令认证及当前会话是否已通过认证"""
    client_host = request.client.host if request.client else None
    local_req = is_local_request(request.headers, client_host)
    auth_req = remote_auth_manager.is_auth_required_for_request(request.headers, client_host)
    authenticated = True
    if auth_req:
        token = remote_auth_manager.extract_token_from_request(
            request.headers, request.cookies, request.query_params
        )
        authenticated = remote_auth_manager.verify_token(token)
    return {
        "is_local": local_req,
        "auth_required": auth_req,
        "authenticated": authenticated,
        "remote_enabled": config_manager.config.remote.enabled,
    }


@app.post("/api/remote/auth")
def authenticate_remote_pin(req: RemoteAuthRequest, request: Request, response: Response):
    """校验移动端输入的访问口令并下发签名会话 Cookie + Token"""
    client_host = request.client.host if request.client else ""
    fwd_ip = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    rate_ip = fwd_ip or client_host

    ok, err_msg = remote_auth_manager.verify_pin_with_ratelimit(req.pin, rate_ip)
    if not ok:
        status_code = 429 if "次数过多" in err_msg else 401
        raise HTTPException(status_code=status_code, detail=err_msg)

    token = remote_auth_manager.issue_token()
    max_age = max(1, int(config_manager.config.remote.token_ttl_hours or 168)) * 3600 if req.remember else None
    response.set_cookie(
        key=remote_auth_manager.cookie_name,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=max_age,
        path="/",
    )
    return {"success": True, "token": token}


@app.post("/api/remote/pair")
def exchange_pairing_code(req: RemotePairRequest, response: Response):
    """使用 5 分钟一次性扫码配对码兑换长期登录凭证"""
    if not remote_auth_manager.consume_pairing_code(req.code):
        raise HTTPException(status_code=401, detail="扫码配对链接已过期或已失效，请在电脑端重新生成")

    token = remote_auth_manager.issue_token()
    max_age = max(1, int(config_manager.config.remote.token_ttl_hours or 168)) * 3600 if req.remember else None
    response.set_cookie(
        key=remote_auth_manager.cookie_name,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=max_age,
        path="/",
    )
    return {"success": True, "token": token}


@app.post("/api/remote/logout")
def logout_remote_session(response: Response):
    """注销当前移动端的远程认证会话"""
    response.delete_cookie(key=remote_auth_manager.cookie_name, path="/")
    return {"success": True}


@app.get("/api/remote/info")
def get_remote_access_info(request: Request):
    """获取当前远程监听状态、本机局域网地址列表、防火墙状态及可用移动端链接"""
    return _build_remote_info(request)


@app.post("/api/remote/config")
def save_remote_access_config(req: RemoteConfigRequest, request: Request):
    """保存安卓端与远程访问接入配置 (仅限本机桌面或已认证会话修改)"""
    rc = config_manager.config.remote
    rc.enabled = bool(req.enabled)
    rc.require_pin = bool(req.require_pin)
    rc.custom_remote_url = (req.custom_remote_url or "").strip()
    rc.token_ttl_hours = max(1, min(8760, int(req.token_ttl_hours or 168)))

    if req.pin_code is not None:
        cleaned_pin = req.pin_code.strip()
        if rc.require_pin and cleaned_pin and len(cleaned_pin) < 4:
            raise HTTPException(status_code=400, detail="为保证安全，访问口令至少需要 4 位字符")
        rc.pin_code = cleaned_pin

    if rc.enabled and rc.require_pin and not (rc.pin_code or "").strip():
        remote_auth_manager.ensure_pin_initialized()
    else:
        config_manager.save()

    runner_service.emit_system_log(
        f"[安卓远程入口] 配置已更新: 远程监听={'开启(0.0.0.0)' if rc.enabled else '关闭(仅本机)'}, 口令保护={'开启' if rc.require_pin else '关闭'}"
    )
    return _build_remote_info(request)


@app.post("/api/remote/generate-pin")
def regenerate_remote_pin(request: Request):
    """重新随机生成 6 位数字访问口令并使旧会话失效"""
    client_host = request.client.host if request.client else None
    if not is_local_request(request.headers, client_host):
        raise HTTPException(status_code=403, detail="仅允许在电脑本机重新生成访问口令")
    new_pin = remote_auth_manager.generate_pin(6)
    config_manager.config.remote.pin_code = new_pin
    config_manager.save()
    return _build_remote_info(request)


@app.post("/api/remote/pairing-qr")
def build_mobile_pairing_qr(req: PairingQrRequest, request: Request):
    """生成安卓端扫码入口二维码 SVG (支持普通入口或 5 分钟免密配对链接)"""
    base = (req.base_url or "").strip().rstrip("/")
    if not base:
        raise HTTPException(status_code=400, detail="缺少目标接入地址")
    if not base.startswith(("http://", "https://")):
        base = f"http://{base}"

    if base.endswith(("/m", "/mobile")):
        target_url = base
    else:
        target_url = f"{base}/m"

    ttl_seconds = 0
    if req.with_pairing_code:
        client_host = request.client.host if request.client else None
        if not is_local_request(request.headers, client_host):
            raise HTTPException(status_code=403, detail="仅限电脑本机生成一次性免密配对二维码")
        pair = remote_auth_manager.create_pairing_code(ttl_sec=300)
        sep = "&" if "?" in target_url else "?"
        target_url = f"{target_url}{sep}pair={pair['code']}"
        ttl_seconds = pair["ttl_seconds"]

    svg = generate_qr_svg(target_url, pixel_size=220, border=2)
    return {"success": True, "url": target_url, "svg": svg, "ttl_seconds": ttl_seconds}


@app.get("/api/remote/qr")
def render_qr_svg_image(text: str):
    """直接返回指定文本/URL 的高对比度 SVG 二维码"""
    return Response(content=generate_qr_svg(text, pixel_size=220, border=2), media_type="image/svg+xml")


@app.post("/api/remote/firewall-allow")
def allow_windows_firewall_for_remote():
    """在 Windows 防火墙中添加当前 GAB 端口的入站放行规则"""
    port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
    res = allow_firewall_port(port)
    if res.get("success"):
        runner_service.emit_system_log(f"[安卓远程入口] {res.get('message')}")
    return res


@app.post("/api/remote/restart-server")
def restart_gab_server_binding(request: Request):
    """平滑重启 GAB 后台服务以切换 127.0.0.1 / 0.0.0.0 监听绑定 (保持桌面窗口不断开)"""
    base_dir = get_app_base_dir()
    if not is_frozen_app() and not (base_dir / "run_gab.py").exists():
        raise HTTPException(status_code=500, detail="未找到 run_gab.py 启动脚本")

    port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
    launch_args = ["--port", str(port), "--no-browser", "--silent", "--delay-start", "0.9"]
    if not _is_admin_process():
        launch_args.append("--no-elevate")

    target_exe, cmd_args = build_self_launch_command(launch_args, prefer_windowless=True)
    cmd = [target_exe, *cmd_args]

    try:
        subprocess.Popen(cmd, cwd=str(base_dir), creationflags=DETACHED_FLAGS, close_fds=True)
        runner_service.emit_system_log("[安卓远程入口] 正在平滑重启后台监听服务以应用新网络绑定...")

        def _exit_current():
            os._exit(0)

        threading.Timer(0.35, _exit_current).start()
        return {"success": True, "message": "后台服务正在平滑重启，1~2 秒内自动恢复连接..."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"重启服务失败: {e}")


# -------------------------------------------------------------------------
# 静态前端与移动端 PWA 入口托管
# -------------------------------------------------------------------------
if WEB_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")

if (FRONTEND_DIST_DIR / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST_DIR / "assets")), name="frontend_assets")


def _missing_frontend_response() -> Response:
    return Response(
        content="<h3>前端尚未构建</h3><p>请先在项目根目录执行 <code>npm run build:frontend</code>（或进入 <code>frontend/</code> 执行 <code>npm run build</code>）。</p>",
        media_type="text/html; charset=utf-8",
        status_code=503,
    )


@app.get("/")
def serve_index():
    react_index = FRONTEND_DIST_DIR / "index.html"
    if react_index.exists():
        return FileResponse(str(react_index))
    legacy_index = WEB_DIR / "index.html"
    if legacy_index.exists():
        return FileResponse(str(legacy_index))
    return _missing_frontend_response()


@app.get("/m")
@app.get("/m/")
@app.get("/mobile")
def serve_mobile_portal():
    react_mobile = FRONTEND_DIST_DIR / "mobile.html"
    if react_mobile.exists():
        return FileResponse(str(react_mobile))
    legacy_mobile = WEB_DIR / "mobile.html"
    if legacy_mobile.exists():
        return FileResponse(str(legacy_mobile))
    return _missing_frontend_response()


@app.get("/manifest.webmanifest")
def serve_pwa_manifest():
    return FileResponse(str(WEB_DIR / "manifest.webmanifest"), media_type="application/manifest+json")


@app.get("/sw.js")
def serve_pwa_service_worker():
    return FileResponse(str(WEB_DIR / "sw.js"), media_type="application/javascript")

