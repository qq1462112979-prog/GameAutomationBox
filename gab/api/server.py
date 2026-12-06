# -*- coding: utf-8 -*-
"""
GAB 后端核心 API 服务入口 (FastAPI + WebSocket + 静态前端托管)
仅负责应用装配、生命周期、远程鉴权中间件、实时 WebSocket 广播及路由挂载；
各业务域接口拆分于 gab/api/routers/。
"""

import asyncio
import os
import threading
import webbrowser  # noqa: F401 - 由 routers/system.py 复用，保留导出供单测 monkeypatch
from contextlib import asynccontextmanager
from typing import List, Optional
from urllib.parse import urlparse

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from gab.api.routers import ALL_ROUTERS
from gab.core.config import config_manager
from gab.core.io_utils import read_app_package_version
from gab.core.win_utils import get_resource_root
from gab.services.config_snapshot import config_snapshot_service
from gab.services.remote_access import remote_auth_manager
from gab.services.runner import runner_service
from gab.services.scheduler import scheduler_service
from gab.services.self_updater import self_updater_service
from gab.services.tray_service import tray_service
from gab.services.updater import updater_service
from gab.services.windows_scheduler import windows_scheduler_service


def _read_app_version() -> str:
    return read_app_package_version(get_resource_root(), fallback="1.0.0")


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
        if not self.loop or self.loop.is_closed() or not self.active_connections:
            return
        try:
            asyncio.run_coroutine_threadsafe(self._broadcast_async(message), self.loop)
        except RuntimeError:
            pass

    async def _broadcast_async(self, message: dict):
        dead = []
        for conn in list(self.active_connections):
            try:
                await conn.send_json(message)
            except Exception:
                dead.append(conn)
        for d in dead:
            self.disconnect(d)

    async def close_all(self):
        for conn in list(self.active_connections):
            try:
                await conn.close(code=1001)
            except Exception:
                pass
            self.disconnect(conn)


ws_manager = WSConnectionManager()


@asynccontextmanager
async def _app_lifespan(_app: FastAPI):
    ws_manager.loop = asyncio.get_running_loop()
    runner_service.add_ws_listener(ws_manager.broadcast_from_thread)
    config_snapshot_service.restore_all_stale_snapshots(emit_log=runner_service.emit_system_log)
    scheduler_service.start_background_scheduler()
    windows_scheduler_service.sync_all_configured_schedules()
    runner_service.emit_system_log("GameAutomationBox (GAB) 核心服务已就绪。")

    startup_cancel = threading.Event()
    if os.environ.get("GAB_DISABLE_STARTUP_TASKS", "").strip().lower() not in ("1", "true", "yes"):
        try:
            self_updater_service.cleanup_old_versions()
            if self_updater_service.has_stale_versions():
                def _deferred_old_version_cleanup():
                    if startup_cancel.wait(timeout=6.0):
                        return
                    try:
                        self_updater_service.cleanup_old_versions()
                    except Exception:
                        pass

                threading.Thread(target=_deferred_old_version_cleanup, daemon=True).start()
        except Exception:
            pass
    if (
        getattr(config_manager.config.settings, "check_updates_on_startup", False)
        and os.environ.get("GAB_DISABLE_STARTUP_TASKS", "").strip().lower() not in ("1", "true", "yes")
    ):
        def _startup_silent_update_worker():
            if startup_cancel.wait(timeout=5.0):
                return
            try:
                summary = updater_service.check_all_tools_updates_silent(source_label="启动静默")
                upd_list = summary.get("updated_tools") or []
                if upd_list and tray_service.is_active:
                    names = "、".join(u["tool_name"] for u in upd_list[:4])
                    extra = f" 等 {len(upd_list)} 项" if len(upd_list) > 4 else ""
                    tray_service.notify(
                        f"发现 {len(upd_list)} 项脚本更新",
                        f"可更新：{names}{extra}（双击托盘图标打开控制台升级）",
                        level="info",
                    )
                self_res = self_updater_service.check_self_update(force=True)
                if self_res.get("has_update"):
                    latest_tag = self_res.get("latest_version") or ""
                    runner_service.emit_system_log(
                        f"[启动静默版本巡检] 发现 GAB 新版本 {latest_tag}（当前 {self_res.get('current_version')}），可前往「全局设置」查看更新。"
                    )
                    if tray_service.is_active:
                        tray_service.notify(
                            f"发现 GAB 新版本 {latest_tag}",
                            "打开控制台顶部版本徽章或「全局设置」即可查看更新日志并升级",
                            level="info",
                        )
            except Exception as ex:
                runner_service.emit_system_log(f"[启动静默版本巡检] 检查异常: {ex}")

        threading.Thread(target=_startup_silent_update_worker, daemon=True, name="GAB-StartupUpdateCheck").start()

    try:
        yield
    finally:
        startup_cancel.set()
        runner_service.remove_ws_listener(ws_manager.broadcast_from_thread)
        scheduler_service.stop_background_scheduler()
        tray_service.stop()
        await ws_manager.close_all()
        ws_manager.loop = None


app = FastAPI(title="GameAutomationBox (GAB)", version=_read_app_version(), lifespan=_app_lifespan)

WEB_DIR = get_resource_root() / "gab" / "web"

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
                    status_code=401,
                )

    response = await call_next(request)
    if path in ("/", "/m", "/m/", "/mobile", "/sw.js", "/manifest.webmanifest") or path.startswith("/static"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


def _is_allowed_ws_origin(websocket: WebSocket) -> bool:
    """校验 WebSocket 握手 Origin，阻断跨站 WebSocket 劫持 (CSWSH)"""
    origin = (websocket.headers.get("origin") or "").strip()
    if not origin:
        return True
    origin_host = (urlparse(origin).hostname or "").strip().lower()
    if not origin_host:
        return False
    raw_host = (websocket.headers.get("host") or "").strip().lower()
    req_host = raw_host[1:raw_host.find("]")] if raw_host.startswith("[") and "]" in raw_host else raw_host.split(":", 1)[0]
    loopback = {"127.0.0.1", "localhost", "::1"}
    if origin_host in loopback and (not req_host or req_host in loopback):
        return True
    if origin_host == "tauri.localhost" and (not req_host or req_host in loopback):
        return True
    return bool(req_host and origin_host == req_host)


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    if not _is_allowed_ws_origin(websocket):
        await websocket.close(code=4403)
        return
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
        await websocket.send_json({
            "type": "init_logs",
            "data": {
                "logs": runner_service.global_logs[-300:],
                "running_tools": runner_service.get_running_tools_summary(),
                "queue_state": scheduler_service.get_queue_state(),
                "schedule_states": scheduler_service.get_schedule_states(),
                "shutdown_remaining_seconds": scheduler_service.get_shutdown_remaining_seconds(),
            },
        })
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
    except Exception:
        ws_manager.disconnect(websocket)


for _router in ALL_ROUTERS:
    app.include_router(_router)


if WEB_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")


@app.get("/")
def serve_index():
    return FileResponse(str(WEB_DIR / "index.html"))


@app.get("/m")
@app.get("/m/")
@app.get("/mobile")
def serve_mobile_portal():
    return FileResponse(str(WEB_DIR / "mobile.html"))


@app.get("/manifest.webmanifest")
def serve_pwa_manifest():
    return FileResponse(str(WEB_DIR / "manifest.webmanifest"), media_type="application/manifest+json")


@app.get("/sw.js")
def serve_pwa_service_worker():
    return FileResponse(str(WEB_DIR / "sw.js"), media_type="application/javascript")
