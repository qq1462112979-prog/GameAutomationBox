# -*- coding: utf-8 -*-
"""安卓移动端与远程访问认证、扫码配对及防火墙路由"""

import subprocess
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from gab.core.config import config_manager
from gab.core.win_utils import (
    DETACHED_FLAGS,
    build_self_launch_command,
    get_app_base_dir,
    is_frozen_app,
    is_user_admin,
    request_graceful_shutdown,
)
from gab.services.remote_access import (
    allow_firewall_port,
    generate_qr_svg,
    get_firewall_status,
    get_lan_addresses,
    is_local_request,
    remote_auth_manager,
)
from gab.services.runner import runner_service
from gab.services.tray_service import tray_service

router = APIRouter()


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
        "is_admin": is_user_admin(),
        "firewall": get_firewall_status(port),
        "endpoints": endpoints,
    }


@router.get("/api/remote/auth-status")
def get_remote_auth_status(request: Request):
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


@router.post("/api/remote/auth")
def authenticate_remote_pin(req: RemoteAuthRequest, request: Request, response: Response):
    client_host = request.client.host if request.client else ""
    fwd_ip = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    rate_ip = fwd_ip or client_host

    ok, err_msg = remote_auth_manager.verify_pin_with_ratelimit(req.pin, rate_ip)
    if not ok:
        status_code = 429 if "次数过多" in err_msg else 401
        raise HTTPException(status_code=status_code, detail=err_msg)

    token = remote_auth_manager.issue_token()
    max_age = max(1, config_manager.config.remote.token_ttl_hours or 168) * 3600 if req.remember else None
    response.set_cookie(
        key=remote_auth_manager.cookie_name,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=max_age,
        path="/",
    )
    return {"success": True, "token": token}


@router.post("/api/remote/pair")
def exchange_pairing_code(req: RemotePairRequest, response: Response):
    if not remote_auth_manager.consume_pairing_code(req.code):
        raise HTTPException(status_code=401, detail="扫码配对链接已过期或已失效，请在电脑端重新生成")

    token = remote_auth_manager.issue_token()
    max_age = max(1, config_manager.config.remote.token_ttl_hours or 168) * 3600 if req.remember else None
    response.set_cookie(
        key=remote_auth_manager.cookie_name,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=max_age,
        path="/",
    )
    return {"success": True, "token": token}


@router.post("/api/remote/logout")
def logout_remote_session(response: Response):
    response.delete_cookie(key=remote_auth_manager.cookie_name, path="/")
    return {"success": True}


@router.get("/api/remote/info")
def get_remote_access_info(request: Request):
    return _build_remote_info(request)


@router.post("/api/remote/config")
def save_remote_access_config(req: RemoteConfigRequest, request: Request):
    rc = config_manager.config.remote
    rc.enabled = req.enabled
    rc.require_pin = req.require_pin
    rc.custom_remote_url = (req.custom_remote_url or "").strip()
    rc.token_ttl_hours = max(1, min(8760, req.token_ttl_hours or 168))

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


@router.post("/api/remote/generate-pin")
def regenerate_remote_pin(request: Request):
    client_host = request.client.host if request.client else None
    if not is_local_request(request.headers, client_host):
        raise HTTPException(status_code=403, detail="仅允许在电脑本机重新生成访问口令")
    new_pin = remote_auth_manager.generate_pin(6)
    config_manager.config.remote.pin_code = new_pin
    config_manager.save()
    return _build_remote_info(request)


@router.post("/api/remote/pairing-qr")
def build_mobile_pairing_qr(req: PairingQrRequest, request: Request):
    base = (req.base_url or "").strip().rstrip("/")
    if not base:
        raise HTTPException(status_code=400, detail="缺少目标接入地址")
    if not base.startswith(("http://", "https://")):
        base = f"http://{base}"

    target_url = base if base.endswith(("/m", "/mobile")) else f"{base}/m"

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


@router.get("/api/remote/qr")
def render_qr_svg_image(text: str):
    return Response(content=generate_qr_svg(text, pixel_size=220, border=2), media_type="image/svg+xml")


@router.post("/api/remote/firewall-allow")
def allow_windows_firewall_for_remote():
    port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
    res = allow_firewall_port(port)
    if res.get("success"):
        runner_service.emit_system_log(f"[安卓远程入口] {res.get('message')}")
    return res


@router.post("/api/remote/restart-server")
def restart_gab_server_binding():
    base_dir = get_app_base_dir()
    if not is_frozen_app() and not (base_dir / "run_gab.py").exists():
        raise HTTPException(status_code=500, detail="未找到 run_gab.py 启动脚本")

    port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
    launch_args = ["--port", str(port), "--tray", "--silent", "--delay-start", "0.9"]
    if not is_user_admin():
        launch_args.append("--no-elevate")

    target_exe, cmd_args = build_self_launch_command(launch_args, prefer_windowless=True)
    cmd = [target_exe, *cmd_args]

    try:
        runner_service.emit_system_log("[安卓远程入口] 正在平滑重启后台监听服务以应用新网络绑定...")
        tray_service.stop()
        subprocess.Popen(cmd, cwd=str(base_dir), creationflags=DETACHED_FLAGS, close_fds=True)
        request_graceful_shutdown(delay_sec=0.35, force_fallback_sec=2.0)
        return {"success": True, "message": "后台服务正在平滑重启，1~2 秒内自动恢复连接..."}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"重启服务失败: {e}")
