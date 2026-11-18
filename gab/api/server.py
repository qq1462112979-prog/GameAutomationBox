# -*- coding: utf-8 -*-
"""
GAB 后端核心 API 服务入口 (FastAPI + WebSocket + 静态前端托管)
仅负责应用装配、生命周期、远程鉴权中间件、实时 WebSocket 广播及路由挂载；
各业务域接口拆分于 gab/api/routers/。
"""

import asyncio
import json
import webbrowser  # noqa: F401 - 由 routers/system.py 复用，保留导出供单测 monkeypatch
from contextlib import asynccontextmanager
from typing import List, Optional

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from gab.api.routers import ALL_ROUTERS
from gab.core.win_utils import get_resource_root
from gab.services.config_snapshot import config_snapshot_service
from gab.services.remote_access import remote_auth_manager
from gab.services.runner import runner_service
from gab.services.scheduler import scheduler_service
from gab.services.windows_scheduler import windows_scheduler_service


def _read_app_version() -> str:
    try:
        pkg_file = get_resource_root() / "package.json"
        if pkg_file.exists():
            return str(json.loads(pkg_file.read_text(encoding="utf-8")).get("version") or "1.0.0")
    except Exception:
        pass
    return "1.0.0"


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
    try:
        yield
    finally:
        scheduler_service.stop_background_scheduler()
        await ws_manager.close_all()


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
