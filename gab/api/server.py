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
from pathlib import Path
from typing import Any, List, Optional, Tuple
from urllib.parse import urlparse

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from gab.api.routers import ALL_ROUTERS
from gab.core.config import config_manager
from gab.core.io_utils import read_app_package_version
from gab.core.win_utils import get_resource_root
from gab.services.config_snapshot import config_snapshot_service
from gab.services.remote_access import is_local_request, remote_auth_manager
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
    "/api/remote/status",
    "/api/remote/auth",
    "/api/remote/pair",
    "/api/remote/logout",
}

_DOCS_PATHS = {
    "/docs",
    "/redoc",
    "/openapi.json",
    "/docs/oauth2-redirect",
}

_CSRF_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def _default_port_for_scheme(scheme: str) -> int:
    return 443 if (scheme or "").strip().lower() in ("https", "wss") else 80


def _parse_host_header(raw_host: str, scheme: str = "http") -> Optional[Tuple[str, int]]:
    """解析 Host 头为 (小写 hostname, 端口)，兼容 IPv6 与缺省端口"""
    raw = (raw_host or "").strip()
    if not raw:
        return None
    default_port = _default_port_for_scheme(scheme)
    hostname = ""
    port_str = ""
    if raw.startswith("["):
        end = raw.find("]")
        if end == -1:
            return None
        hostname = raw[1:end]
        rest = raw[end + 1:].strip()
        if rest.startswith(":"):
            port_str = rest[1:]
        elif rest:
            return None
    elif raw.count(":") > 1:
        hostname = raw
    elif ":" in raw:
        hostname, port_str = raw.rsplit(":", 1)
    else:
        hostname = raw
    hostname = hostname.strip().strip("[]").lower()
    if not hostname:
        return None
    if port_str:
        try:
            port = int(port_str)
        except ValueError:
            return None
        if port < 1 or port > 65535:
            return None
    else:
        port = default_port
    return hostname, port


def _parse_origin_url(raw_url: str) -> Optional[Tuple[str, str, int]]:
    """解析 Origin/Referer URL 为 (http|https scheme, hostname, 端口)"""
    value = (raw_url or "").strip()
    if not value or value.lower() == "null":
        return None
    try:
        parsed = urlparse(value)
        scheme = (parsed.scheme or "").strip().lower()
        hostname = (parsed.hostname or "").strip().lower()
        if scheme not in ("http", "https") or not hostname:
            return None
        port = parsed.port
    except ValueError:
        return None
    if port is None:
        port = 443 if scheme == "https" else 80
    return scheme, hostname, port


def _origin_matches_host(raw_url: str, host_header: str, request_scheme: str) -> bool:
    origin_parts = _parse_origin_url(raw_url)
    host_parts = _parse_host_header(host_header, request_scheme)
    if origin_parts is None or host_parts is None:
        return False
    _scheme, origin_host, origin_port = origin_parts
    return (origin_host, origin_port) == host_parts


def _request_is_local_or_testclient(headers: Any, client_host: Optional[str]) -> bool:
    if is_local_request(headers, client_host):
        return True
    if (client_host or "").strip().lower() == "testclient":
        host_header = headers.get("host", "") if headers else ""
        host_parts = _parse_host_header(host_header, "http")
        if host_parts is not None and host_parts[0] in ("testserver", "127.0.0.1", "localhost", "::1"):
            return True
    return False


def _remote_non_local_fail_closed(local_req: bool) -> bool:
    """非本机回环请求且启用了口令保护但口令为空时，默认失败关闭"""
    if local_req:
        return False
    rc = config_manager.config.remote
    return rc.require_pin and not (rc.pin_code or "").strip()


@app.middleware("http")
async def remote_auth_and_cache_middleware(request: Request, call_next):
    """状态变更请求 CSRF 校验 + 远程访问口令鉴权校验 + 静态资源防缓存响应头"""
    path = request.url.path
    method = request.method.upper()
    if path.startswith("/api/") and method in _CSRF_METHODS:
        sec_fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
        if sec_fetch_site == "cross-site":
            return JSONResponse({"detail": "已拒绝跨站状态变更请求"}, status_code=403)
        origin = (request.headers.get("origin") or "").strip()
        referer = (request.headers.get("referer") or "").strip()
        host_header = request.headers.get("host") or ""
        if origin:
            if not _origin_matches_host(origin, host_header, request.url.scheme):
                return JSONResponse({"detail": "请求来源 Origin 校验失败"}, status_code=403)
        elif referer:
            if not _origin_matches_host(referer, host_header, request.url.scheme):
                return JSONResponse({"detail": "请求来源 Referer 校验失败"}, status_code=403)

    client_host = request.client.host if request.client else None
    local_req = _request_is_local_or_testclient(request.headers, client_host)
    if path in _DOCS_PATHS:
        if not local_req:
            token = remote_auth_manager.extract_token_from_request(
                request.headers, request.cookies, request.query_params
            )
            if not remote_auth_manager.verify_token(token):
                return JSONResponse(
                    {"detail": "需要访问口令认证", "auth_required": True},
                    status_code=401,
                )
    elif path.startswith("/api/") and path not in _PUBLIC_AUTH_PATHS:
        if _remote_non_local_fail_closed(local_req):
            return JSONResponse(
                {"detail": "远程访问口令未配置，已拒绝未认证请求", "auth_required": True},
                status_code=403,
            )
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
    # 静态资源与前端入口保持防缓存响应头
    if path in ("/", "/m", "/m/", "/mobile", "/legacy", "/legacy/m", "/sw.js", "/manifest.webmanifest", "/next", "/next/") or path.startswith("/static"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


def _is_allowed_ws_origin(websocket: WebSocket) -> bool:
    """校验 WebSocket 握手 Origin 完整 (scheme, host, port)，阻断跨站 WebSocket 劫持 (CSWSH)"""
    origin = (websocket.headers.get("origin") or "").strip()
    if not origin:
        return True
    origin_parts = _parse_origin_url(origin)
    if origin_parts is None:
        return False
    origin_scheme, origin_host, origin_port = origin_parts
    req_scheme = (websocket.url.scheme or "ws").strip().lower()
    expected_origin_scheme = "https" if req_scheme in ("wss", "https") else "http"
    if origin_scheme != expected_origin_scheme:
        return False
    raw_host = websocket.headers.get("host") or ""
    host_parts = _parse_host_header(raw_host, expected_origin_scheme)
    if host_parts is None:
        return False
    return (origin_host, origin_port) == host_parts


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    if not _is_allowed_ws_origin(websocket):
        await websocket.close(code=4403)
        return
    client_host = websocket.client.host if websocket.client else None
    local_req = _request_is_local_or_testclient(websocket.headers, client_host)
    if _remote_non_local_fail_closed(local_req):
        await websocket.close(code=4401)
        return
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


def _dist_index_path() -> Path:
    return WEB_DIR / "dist" / "index.html"


_NO_STORE_HEADERS = {"Cache-Control": "no-store"}


@app.get("/")
def serve_index():
    dist_index = _dist_index_path()
    target = dist_index if dist_index.is_file() else WEB_DIR / "index.html"
    return FileResponse(str(target), headers=_NO_STORE_HEADERS)


@app.get("/m")
@app.get("/m/")
@app.get("/mobile")
def serve_mobile_portal():
    dist_index = _dist_index_path()
    target = dist_index if dist_index.is_file() else WEB_DIR / "mobile.html"
    return FileResponse(str(target), headers=_NO_STORE_HEADERS)


@app.get("/legacy")
def serve_legacy_index():
    return FileResponse(str(WEB_DIR / "index.html"), headers=_NO_STORE_HEADERS)


@app.get("/legacy/m")
def serve_legacy_mobile():
    return FileResponse(str(WEB_DIR / "mobile.html"), headers=_NO_STORE_HEADERS)


@app.get("/manifest.webmanifest")
def serve_pwa_manifest():
    return FileResponse(str(WEB_DIR / "manifest.webmanifest"), media_type="application/manifest+json")


@app.get("/sw.js")
def serve_pwa_service_worker():
    return FileResponse(str(WEB_DIR / "sw.js"), media_type="application/javascript")


_NEXT_STATIC_EXTENSIONS = {
    ".js",
    ".css",
    ".map",
    ".woff2",
    ".woff",
    ".svg",
    ".png",
    ".ico",
    ".json",
    ".webp",
}

_NEXT_UNBUILT_HTML = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GAB Next 前端尚未构建</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center;
    background: #09090b; color: #fafafa; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 560px; padding: 32px; border: 1px solid #27272a; border-radius: 12px; background: #111113; }
  h1 { margin: 0 0 12px; font-size: 20px; }
  p { margin: 0 0 12px; color: #a1a1aa; line-height: 1.6; font-size: 14px; }
  code { display: block; padding: 10px 12px; margin: 8px 0 16px; border-radius: 8px;
    background: #18181b; color: #e4e4e7; font-family: ui-monospace, Consolas, monospace; font-size: 13px; }
  a { color: #60a5fa; font-size: 14px; }
</style>
</head>
<body>
<main>
  <h1>Phase 0 前端构建产物尚未生成</h1>
  <p>未找到 <code>gab/web/dist/index.html</code>。请先构建前端，或启动 Vite 开发服务器预览：</p>
  <code>npm --prefix frontend run build</code>
  <p>开发预览地址：<code>http://127.0.0.1:5173/next/</code></p>
  <a href="/">返回经典控制台</a>
</main>
</body>
</html>
"""


def _serve_next_preview(subpath: str) -> Response:
    dist_dir = (WEB_DIR / "dist").resolve()
    if subpath:
        candidate = (dist_dir / subpath).resolve()
        if not candidate.is_relative_to(dist_dir):
            raise HTTPException(status_code=404, detail="Not Found")
        if candidate.is_file():
            return FileResponse(str(candidate))
        if subpath.startswith("assets/") or candidate.suffix.lower() in _NEXT_STATIC_EXTENSIONS:
            raise HTTPException(status_code=404, detail="Not Found")
    index_file = dist_dir / "index.html"
    if not index_file.is_file():
        return HTMLResponse(content=_NEXT_UNBUILT_HTML, status_code=503)
    return FileResponse(
        str(index_file),
        headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
    )


@app.get("/next")
@app.get("/next/")
def serve_next_index() -> Response:
    return _serve_next_preview("")


@app.get("/next/{subpath:path}")
def serve_next_subpath(subpath: str) -> Response:
    return _serve_next_preview(subpath)
