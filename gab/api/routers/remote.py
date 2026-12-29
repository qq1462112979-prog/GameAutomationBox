# -*- coding: utf-8 -*-
"""安卓移动端与远程访问认证、设备会话管理、扫码配对及防火墙路由"""

from __future__ import annotations

import ipaddress
import re
import socket
from typing import Any, Dict, List, Literal, Optional, Set
from urllib.parse import urlparse

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field

from gab.core.config import config_manager
from gab.core.io_utils import read_app_package_version
from gab.core.models import CustomRemoteEndpoint
from gab.core.win_utils import (
    get_app_base_dir,
    get_resource_root,
    is_frozen_app,
    is_user_admin,
)
from gab.services.remote_access import (
    allow_firewall_port,
    build_access_endpoints,
    build_app_pairing_uri,
    generate_qr_svg,
    get_firewall_status,
    get_lan_addresses,
    is_local_request,
    is_remote_listen_host,
    remote_auth_manager,
    require_local_request,
    resolve_configured_listen_host,
    revoke_firewall_rules,
)
from gab.services.remote_devices import remote_device_store
from gab.services.remote_inbox import remote_inbox_service
from gab.services.runner import runner_service
from gab.services.tray_service import tray_service

router = APIRouter()

_REMOTE_API_VERSION = "2.0"


class RemoteAuthRequest(BaseModel):
    pin: str = ""
    remember: bool = True
    device_name: str = ""
    client_type: str = "mobile_pwa"
    app_version: str = ""
    device_id: str = ""


class RemotePairRequest(BaseModel):
    code: str = ""
    remember: bool = True
    device_name: str = ""
    client_type: str = "mobile_pwa"
    app_version: str = ""
    device_id: str = ""


class CustomRemoteEndpointPayload(BaseModel):
    id: str = ""
    label: str = ""
    url: str = ""


class RemoteConfigRequest(BaseModel):
    enabled: Optional[bool] = None
    port: Optional[int] = None
    listen_host: Optional[str] = None
    require_pin: Optional[bool] = None
    pin_code: Optional[str] = None
    server_name: Optional[str] = None
    custom_remote_url: Optional[str] = None
    custom_remote_urls: Optional[List[CustomRemoteEndpointPayload]] = None
    token_ttl_hours: Optional[int] = None
    allow_mobile_app_cors: Optional[bool] = None
    cors_allowed_origins: Optional[List[str]] = None
    daily_report_enabled: Optional[bool] = None
    daily_report_time: Optional[str] = None


RemoteConfigUpdateRequest = RemoteConfigRequest


class RemoteInboxItemModel(BaseModel):
    seq: int
    id: str
    kind: str
    severity: str
    title: str = ""
    summary: str = ""
    created_at: str = ""
    date: str = ""
    dedupe_key: Optional[str] = None
    payload: Dict[str, Any] = Field(default_factory=dict)


class RemoteInboxResponse(BaseModel):
    success: bool = True
    latest_seq: int = 0
    has_more: bool = False
    items: List[RemoteInboxItemModel] = Field(default_factory=list)


class DailyReportTriggerRequest(BaseModel):
    date: Optional[str] = None
    force: bool = True


class DailyReportTriggerResponse(BaseModel):
    success: bool = True
    item: RemoteInboxItemModel
    report: Dict[str, Any] = Field(default_factory=dict)


class PairingQrRequest(BaseModel):
    base_url: str = ""
    with_pairing_code: bool = False
    mode: Literal["pwa", "app"] = "pwa"


class RevokeAllDevicesRequest(BaseModel):
    keep_current: bool = False


class FirewallAllowRequest(BaseModel):
    port: Optional[int] = None
    cleanup_stale: bool = True


def _validate_http_url(raw_url: str, field_name: str = "远程地址") -> str:
    cleaned = (raw_url or "").strip().rstrip("/")
    if not cleaned:
        return ""
    if any(ch.isspace() or ord(ch) < 32 for ch in cleaned):
        raise HTTPException(status_code=400, detail=f"{field_name}包含非法空白或控制字符")
    if not cleaned.startswith(("http://", "https://")):
        cleaned = f"http://{cleaned}"
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(status_code=400, detail=f"{field_name}格式无效，请填写有效的 http(s):// 地址")
    return cleaned


def _validate_listen_host(raw_host: str) -> str:
    cleaned = (raw_host or "").strip()
    if not cleaned or cleaned in ("0.0.0.0", "127.0.0.1", "localhost"):
        return "" if cleaned in ("0.0.0.0", "127.0.0.1", "localhost") else ""
    try:
        ip_obj = ipaddress.ip_address(cleaned)
        if ip_obj.is_loopback or ip_obj.is_unspecified:
            return ""
        return str(ip_obj)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"无效的监听绑定 IP 地址: {cleaned}") from exc


def _validate_cors_origin(raw_origin: str) -> str:
    cleaned = (raw_origin or "").strip().rstrip("/")
    if not cleaned:
        return ""
    if cleaned == "*":
        raise HTTPException(status_code=400, detail="出于安全考虑，不允许在 CORS 白名单中使用通配符 *")
    parsed = urlparse(cleaned)
    if not parsed.scheme or not parsed.hostname:
        raise HTTPException(status_code=400, detail=f"无效的 CORS Origin 格式: {cleaned}")
    return cleaned


def _resolve_server_name() -> str:
    custom_name = (config_manager.config.remote.server_name or "").strip()
    if custom_name:
        return custom_name
    try:
        return socket.gethostname() or "GAB Host"
    except Exception:
        return "GAB Host"


def _broadcast_remote_devices_changed() -> None:
    try:
        import gab.api.server as server_mod

        server_mod.ws_manager.broadcast_from_thread({"type": "remote_devices_changed"})
    except Exception:
        pass


def _get_active_run_ids_for_inbox() -> Set[str]:
    active_ids: Set[str] = set()
    active_contexts = getattr(runner_service, "active_contexts", None)
    if isinstance(active_contexts, dict):
        for ctx in list(active_contexts.values()):
            rec = getattr(ctx, "run_record", None)
            rid = getattr(rec, "run_id", None)
            if isinstance(rid, str) and rid:
                active_ids.add(rid)
    return active_ids


def _extract_client_meta(request: Request, req_obj: Any) -> Dict[str, str]:
    headers = request.headers
    return {
        "client_ip": request.client.host if request.client else "unknown",
        "device_name": (getattr(req_obj, "device_name", "") or headers.get("x-gab-device-name") or "").strip(),
        "client_type": (getattr(req_obj, "client_type", "") or headers.get("x-gab-client-type") or "mobile_pwa").strip(),
        "app_version": (getattr(req_obj, "app_version", "") or headers.get("x-gab-app-version") or "").strip(),
        "device_id": (getattr(req_obj, "device_id", "") or headers.get("x-gab-device-id") or "").strip(),
        "user_agent": (headers.get("user-agent") or "").strip(),
    }


def _build_remote_info(request: Request, *, force_refresh: bool = False) -> Dict[str, Any]:
    rc = config_manager.config.remote
    client_host = request.client.host if request.client else None
    local_req = is_local_request(request.headers, client_host)
    configured_port = config_manager.config.port or 8765
    runtime_port = remote_auth_manager.runtime_port or configured_port
    runtime_host = remote_auth_manager.runtime_listen_host
    configured_host = resolve_configured_listen_host(rc)

    # 同一请求内仅探测一次网卡，并在常规读取/自动保存时命中短 TTL 缓存，仅显式 ?refresh=true 绕过缓存
    lan_interfaces = get_lan_addresses(force_refresh=True) if force_refresh else get_lan_addresses()
    endpoints = build_access_endpoints(
        port=runtime_port,
        remote_cfg=rc,
        listen_host=runtime_host if is_remote_listen_host(runtime_host) else "",
        lan_addresses=lan_interfaces,
    )

    # 解析当前请求携带的设备 ID（用于列表高亮当前设备）
    req_token = remote_auth_manager.extract_token_from_request(
        request.headers, request.cookies, request.query_params
    )
    token_info = remote_auth_manager.inspect_token(req_token) if req_token else None
    current_device_id = str(token_info.get("device_id") or "") if token_info else ""
    firewall_status = (
        get_firewall_status(configured_port, force_refresh=True)
        if force_refresh
        else get_firewall_status(configured_port)
    )

    return {
        "success": True,
        "api_version": _REMOTE_API_VERSION,
        "is_local": local_req,
        "enabled": rc.enabled,
        "require_pin": rc.require_pin,
        "has_pin": bool((rc.pin_code or "").strip()),
        "pin_code": (rc.pin_code or "") if local_req else "",
        "server_id": rc.server_id,
        "server_name": rc.server_name or "",
        "resolved_server_name": _resolve_server_name(),
        "listen_host": rc.listen_host or "",
        "configured_listen_host": configured_host,
        "configured_port": configured_port,
        "runtime_listen_host": runtime_host,
        "runtime_port": runtime_port,
        "remote_listening": is_remote_listen_host(runtime_host),
        "needs_restart": (runtime_host != configured_host) or (runtime_port != configured_port),
        "custom_remote_url": rc.custom_remote_url or "",
        "custom_remote_urls": [item.model_dump() for item in (rc.custom_remote_urls or [])],
        "token_ttl_hours": rc.token_ttl_hours or 168,
        "allow_mobile_app_cors": rc.allow_mobile_app_cors,
        "cors_allowed_origins": list(rc.cors_allowed_origins or []),
        "daily_report_enabled": rc.daily_report_enabled,
        "daily_report_time": rc.daily_report_time,
        "is_admin": is_user_admin(),
        "firewall": firewall_status,
        "endpoints": endpoints,
        "lan_interfaces": lan_interfaces,
        "devices": remote_device_store.list_devices(current_device_id=current_device_id) if local_req else [],
    }


@router.get("/api/remote/handshake")
def get_remote_handshake(request: Request):
    """公开轻量握手与能力协商端点（面向独立 Android 客户端 / 跨端口健康探测，不暴露敏感信息）"""
    client_host = request.client.host if request.client else None
    local_req = is_local_request(request.headers, client_host)
    rc = config_manager.config.remote
    pin_configured = bool((rc.pin_code or "").strip())
    fail_closed = (not local_req) and rc.require_pin and not pin_configured
    auth_req = fail_closed or remote_auth_manager.is_auth_required_for_request(request.headers, client_host)

    return {
        "ok": True,
        "api_version": _REMOTE_API_VERSION,
        "gab_version": read_app_package_version(get_resource_root()),
        "server_id": rc.server_id,
        "server_name": _resolve_server_name(),
        "is_local": local_req,
        "remote_enabled": rc.enabled,
        "auth_required": auth_req,
        "pin_configured": pin_configured,
        "ws_path": "/ws",
        "auth_methods": ["bearer", "x_gab_token", "cookie", "ws_auth_frame", "ws_subprotocol"],
        "capabilities": {
            "device_sessions": True,
            "multi_endpoint_pair": True,
            "ws_frame_auth": True,
            "cors_mobile_shell": rc.allow_mobile_app_cors,
            "offline_inbox": True,
            "calendar_sync_manifest": True,
        },
    }


@router.get("/api/remote/auth-status")
def get_remote_auth_status(request: Request):
    client_host = request.client.host if request.client else None
    local_req = is_local_request(request.headers, client_host)
    rc = config_manager.config.remote
    fail_closed = (not local_req) and rc.require_pin and not (rc.pin_code or "").strip()
    auth_req = fail_closed or remote_auth_manager.is_auth_required_for_request(request.headers, client_host)
    authenticated = True
    device_id = ""
    expires_at = 0
    if auth_req:
        token = remote_auth_manager.extract_token_from_request(
            request.headers, request.cookies, request.query_params
        )
        info = None if fail_closed else remote_auth_manager.inspect_token(token, client_ip=client_host or "")
        authenticated = info is not None
        if info is not None:
            device_id = str(info.get("device_id") or "")
            expires_at = int(info.get("expires_at") or 0)
    return {
        "api_version": _REMOTE_API_VERSION,
        "is_local": local_req,
        "auth_required": auth_req,
        "authenticated": authenticated,
        "remote_enabled": rc.enabled,
        "server_id": rc.server_id,
        "server_name": _resolve_server_name(),
        "device_id": device_id,
        "expires_at": expires_at,
    }


@router.post("/api/remote/auth")
def authenticate_remote_pin(req: RemoteAuthRequest, request: Request, response: Response):
    # 限流严格绑定真实 TCP 来源 IP，禁止信任客户端伪造的 X-Forwarded-For
    meta = _extract_client_meta(request, req)
    ok, err_code, err_msg = remote_auth_manager.verify_pin_detailed(req.pin, meta["client_ip"])
    if not ok:
        if err_code == "rate_limited":
            status_code = 429
        elif err_code == "pin_not_configured":
            status_code = 403
        else:
            status_code = 401
        raise HTTPException(status_code=status_code, detail=err_msg)

    token = remote_auth_manager.issue_token(
        client_ip=meta["client_ip"],
        device_name=meta["device_name"],
        client_type=meta["client_type"],
        app_version=meta["app_version"],
        user_agent=meta["user_agent"],
        device_id=meta["device_id"],
    )
    info = remote_auth_manager.inspect_token(token) or {}
    max_age = max(1, config_manager.config.remote.token_ttl_hours or 168) * 3600 if req.remember else None
    response.set_cookie(
        key=remote_auth_manager.cookie_name,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=max_age,
        path="/",
    )
    _broadcast_remote_devices_changed()
    return {
        "success": True,
        "token": token,
        "device_id": info.get("device_id", ""),
        "expires_at": info.get("expires_at", 0),
        "server_id": config_manager.config.remote.server_id,
        "server_name": _resolve_server_name(),
    }


@router.post("/api/remote/pair")
def exchange_pairing_code(req: RemotePairRequest, request: Request, response: Response):
    meta = _extract_client_meta(request, req)
    ok, err_code, err_msg = remote_auth_manager.consume_pairing_code_detailed(
        req.code, client_ip=meta["client_ip"]
    )
    if not ok:
        status_code = 429 if err_code == "rate_limited" else 401
        raise HTTPException(status_code=status_code, detail=err_msg)

    token = remote_auth_manager.issue_token(
        client_ip=meta["client_ip"],
        device_name=meta["device_name"],
        client_type=meta["client_type"],
        app_version=meta["app_version"],
        user_agent=meta["user_agent"],
        device_id=meta["device_id"],
    )
    info = remote_auth_manager.inspect_token(token) or {}
    max_age = max(1, config_manager.config.remote.token_ttl_hours or 168) * 3600 if req.remember else None
    response.set_cookie(
        key=remote_auth_manager.cookie_name,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=max_age,
        path="/",
    )
    _broadcast_remote_devices_changed()
    return {
        "success": True,
        "token": token,
        "device_id": info.get("device_id", ""),
        "expires_at": info.get("expires_at", 0),
        "server_id": config_manager.config.remote.server_id,
        "server_name": _resolve_server_name(),
    }


@router.post("/api/remote/logout")
def logout_remote_session(request: Request, response: Response):
    token = remote_auth_manager.extract_token_from_request(
        request.headers, request.cookies, request.query_params
    )
    if token:
        remote_auth_manager.revoke_token(token)
    response.delete_cookie(key=remote_auth_manager.cookie_name, path="/")
    return {"success": True}


@router.get("/api/remote/inbox", response_model=RemoteInboxResponse)
def get_remote_inbox(
    since_seq: int = 0,
    limit: int = 50,
    kind: Optional[str] = None,
):
    """增量查询离线通知箱事件（since_seq=0 返回最新尾页，since_seq>0 按游标增量拉取）"""
    res = remote_inbox_service.list_items(since_seq=since_seq, limit=limit, kind=kind)
    return {
        "success": True,
        "latest_seq": res.get("latest_seq", 0),
        "has_more": bool(res.get("has_more", False)),
        "items": res.get("items", []),
    }


@router.post("/api/remote/inbox/daily-report", response_model=DailyReportTriggerResponse)
def trigger_daily_report(req: Optional[DailyReportTriggerRequest] = Body(default=None)):
    """手动生成或强制刷新指定日期的运行日报（非法日期返回 400）"""
    payload = req or DailyReportTriggerRequest()
    try:
        result = remote_inbox_service.generate_daily_report(
            date_str=payload.date,
            force=payload.force,
            active_run_ids=_get_active_run_ids_for_inbox(),
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    report = result.get("payload") if isinstance(result.get("payload"), dict) else {}
    return {"success": True, "item": result, "report": report}


@router.get("/api/remote/info")
def get_remote_access_info(request: Request, refresh: bool = False):
    return _build_remote_info(request, force_refresh=refresh)


@router.post("/api/remote/config", dependencies=[Depends(require_local_request)])
@router.put("/api/remote/config", dependencies=[Depends(require_local_request)])
def save_remote_access_config(req: RemoteConfigRequest, request: Request):
    current_rc = config_manager.config.remote
    enabled = current_rc.enabled if req.enabled is None else req.enabled
    require_pin = current_rc.require_pin if req.require_pin is None else req.require_pin
    token_ttl_hours = (
        current_rc.token_ttl_hours or 168
        if req.token_ttl_hours is None
        else max(1, min(8760, req.token_ttl_hours or 168))
    )

    new_port = config_manager.config.port or 8765
    if req.port is not None:
        if req.port < 1024 or req.port > 65535:
            raise HTTPException(status_code=400, detail="监听端口必须在 1024 ~ 65535 之间")
        new_port = req.port

    new_listen_host = current_rc.listen_host
    if req.listen_host is not None:
        new_listen_host = _validate_listen_host(req.listen_host)

    cleaned_pin: Optional[str] = None
    if req.pin_code is not None:
        cleaned_pin = req.pin_code.strip()
        if require_pin and cleaned_pin and (len(cleaned_pin) < 4 or len(cleaned_pin) > 32):
            raise HTTPException(status_code=400, detail="为保证安全，访问口令长度需为 4~32 位非空白字符")
        if req.pin_code and not cleaned_pin:
            raise HTTPException(status_code=400, detail="访问口令不能仅包含空白字符")

    new_server_name = current_rc.server_name
    if req.server_name is not None:
        new_server_name = req.server_name.strip()[:64]

    new_custom_list: Optional[List[CustomRemoteEndpoint]] = None
    if req.custom_remote_urls is not None:
        validated_list: List[CustomRemoteEndpoint] = []
        seen_urls = set()
        for idx, item in enumerate(req.custom_remote_urls):
            norm_u = _validate_http_url(item.url, field_name="自定义远程地址")
            if not norm_u or norm_u in seen_urls:
                continue
            seen_urls.add(norm_u)
            ep_id = (item.id or "").strip() or f"custom_{idx + 1}"
            label = (item.label or "").strip()[:48] or f"自定义地址 {idx + 1}"
            validated_list.append(CustomRemoteEndpoint(id=ep_id, label=label, url=norm_u))
        new_custom_list = validated_list
    elif req.custom_remote_url is not None:
        norm_single = _validate_http_url(req.custom_remote_url, field_name="自定义远程地址")
        if norm_single:
            new_custom_list = [CustomRemoteEndpoint(id="custom_primary", label="自定义远程地址", url=norm_single)]
        else:
            new_custom_list = []

    new_cors_origins: Optional[List[str]] = None
    if req.cors_allowed_origins is not None:
        validated_origins: List[str] = []
        for raw_o in req.cors_allowed_origins:
            cleaned_o = _validate_cors_origin(raw_o)
            if cleaned_o and cleaned_o not in validated_origins:
                validated_origins.append(cleaned_o)
        new_cors_origins = validated_origins

    new_daily_report_enabled = (
        current_rc.daily_report_enabled
        if req.daily_report_enabled is None
        else req.daily_report_enabled
    )
    new_daily_report_time = current_rc.daily_report_time
    if req.daily_report_time is not None:
        cleaned_time = req.daily_report_time.strip()
        if not re.match(r"^(?:[01]\d|2[0-3]):[0-5]\d$", cleaned_time):
            raise HTTPException(status_code=400, detail="日报推送时间必须为 HH:MM (00:00~23:59) 格式")
        new_daily_report_time = cleaned_time

    with config_manager._lock:
        rc = config_manager.config.remote
        config_manager.config.port = new_port
        rc.enabled = enabled
        rc.listen_host = new_listen_host
        rc.require_pin = require_pin
        rc.token_ttl_hours = token_ttl_hours
        rc.server_name = new_server_name
        rc.daily_report_enabled = new_daily_report_enabled
        rc.daily_report_time = new_daily_report_time
        if req.allow_mobile_app_cors is not None:
            rc.allow_mobile_app_cors = req.allow_mobile_app_cors
        if new_cors_origins is not None:
            rc.cors_allowed_origins = new_cors_origins
        if new_custom_list is not None:
            rc.custom_remote_urls = new_custom_list
            rc.custom_remote_url = new_custom_list[0].url if new_custom_list else ""
        if cleaned_pin is not None:
            rc.pin_code = cleaned_pin

        if rc.enabled and rc.require_pin and not (rc.pin_code or "").strip():
            remote_auth_manager.ensure_pin_initialized()
        config_manager.save()

    target_host = resolve_configured_listen_host(config_manager.config.remote)
    runner_service.emit_system_log(
        f"[远程访问] 配置已更新: 目标监听={target_host}:{new_port}, 口令保护={'开启' if require_pin else '关闭'}"
    )
    return _build_remote_info(request)


@router.post("/api/remote/generate-pin", dependencies=[Depends(require_local_request)])
def regenerate_remote_pin(request: Request):
    with config_manager._lock:
        new_pin = remote_auth_manager.generate_pin(6)
        config_manager.config.remote.pin_code = new_pin
        config_manager.save()
    return _build_remote_info(request)


@router.get("/api/remote/devices", dependencies=[Depends(require_local_request)])
def list_authorized_remote_devices(request: Request):
    req_token = remote_auth_manager.extract_token_from_request(
        request.headers, request.cookies, request.query_params
    )
    token_info = remote_auth_manager.inspect_token(req_token) if req_token else None
    current_id = str(token_info.get("device_id") or "") if token_info else ""
    return {
        "success": True,
        "devices": remote_device_store.list_devices(current_device_id=current_id),
    }


@router.delete("/api/remote/devices/{device_id}", dependencies=[Depends(require_local_request)])
def revoke_remote_device(device_id: str, request: Request):
    revoked = remote_device_store.revoke_device(device_id)
    if not revoked:
        raise HTTPException(status_code=404, detail="未找到指定的远程设备会话")
    runner_service.emit_system_log(f"[远程访问] 已吊销远程设备会话: {device_id}")
    _broadcast_remote_devices_changed()
    return {
        "success": True,
        "device_id": device_id,
        "devices": remote_device_store.list_devices(),
    }


@router.post("/api/remote/devices/revoke-all", dependencies=[Depends(require_local_request)])
def revoke_all_remote_devices(req: RevokeAllDevicesRequest, request: Request):
    except_id = ""
    if req.keep_current:
        req_token = remote_auth_manager.extract_token_from_request(
            request.headers, request.cookies, request.query_params
        )
        token_info = remote_auth_manager.inspect_token(req_token) if req_token else None
        except_id = str(token_info.get("device_id") or "") if token_info else ""
    count = remote_device_store.revoke_all(except_device_id=except_id)
    runner_service.emit_system_log(f"[远程访问] 已批量吊销 {count} 台远程设备会话")
    _broadcast_remote_devices_changed()
    return {
        "success": True,
        "revoked_count": count,
        "devices": remote_device_store.list_devices(current_device_id=except_id),
    }


@router.post("/api/remote/pairing-qr")
def build_mobile_pairing_qr(req: PairingQrRequest, request: Request):
    rc = config_manager.config.remote
    port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
    client_host = request.client.host if request.client else None
    local_req = is_local_request(request.headers, client_host)

    if req.mode == "app":
        if not local_req:
            raise HTTPException(status_code=403, detail="仅限电脑本机生成 Android 客户端多地址配对二维码")
        endpoints = build_access_endpoints(
            port=port,
            remote_cfg=rc,
            listen_host=remote_auth_manager.runtime_listen_host
            if is_remote_listen_host(remote_auth_manager.runtime_listen_host)
            else "",
        )
        candidate_urls: List[str] = []
        primary_base = (req.base_url or "").strip().rstrip("/")
        if primary_base:
            norm_primary = _validate_http_url(primary_base, field_name="目标接入地址")
            if norm_primary:
                candidate_urls.append(norm_primary)
        for ep in endpoints:
            if ep.get("kind") == "local":
                continue
            b = str(ep.get("base_url") or "").rstrip("/")
            if b and b not in candidate_urls:
                candidate_urls.append(b)
        if not candidate_urls:
            raise HTTPException(status_code=400, detail="未检测到可用的局域网或自定义远程地址")

        code = ""
        ttl_seconds = 0
        if req.with_pairing_code:
            pair = remote_auth_manager.create_pairing_code(ttl_sec=300)
            code = str(pair["code"])
            ttl_seconds = int(pair["ttl_seconds"])

        server_name = _resolve_server_name()
        app_uri = build_app_pairing_uri(
            code=code,
            server_id=rc.server_id,
            server_name=server_name,
            candidate_urls=candidate_urls,
        )
        try:
            svg = generate_qr_svg(app_uri, pixel_size=240, border=2)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"生成二维码失败: {exc}") from exc
        return {
            "success": True,
            "mode": "app",
            "url": app_uri,
            "svg": svg,
            "ttl_seconds": ttl_seconds,
            "app_payload": {
                "version": 1,
                "server_id": rc.server_id,
                "server_name": server_name,
                "code": code,
                "candidate_urls": candidate_urls,
                "ttl_seconds": ttl_seconds,
            },
        }

    base = (req.base_url or "").strip().rstrip("/")
    if not base:
        raise HTTPException(status_code=400, detail="缺少目标接入地址")
    base = _validate_http_url(base, field_name="目标接入地址")

    target_url = base if base.endswith(("/m", "/mobile")) else f"{base}/m"

    ttl_seconds = 0
    if req.with_pairing_code:
        if not local_req:
            raise HTTPException(status_code=403, detail="仅限电脑本机生成一次性免密配对二维码")
        pair = remote_auth_manager.create_pairing_code(ttl_sec=300)
        sep = "&" if "?" in target_url else "?"
        target_url = f"{target_url}{sep}pair={pair['code']}"
        ttl_seconds = int(pair["ttl_seconds"])

    try:
        svg = generate_qr_svg(target_url, pixel_size=220, border=2)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"生成二维码失败: {exc}") from exc
    return {"success": True, "mode": "pwa", "url": target_url, "svg": svg, "ttl_seconds": ttl_seconds}


@router.post("/api/remote/firewall-allow", dependencies=[Depends(require_local_request)])
def allow_windows_firewall_for_remote(req: Optional[FirewallAllowRequest] = None):
    target_port = (
        req.port
        if (req is not None and req.port is not None and 1024 <= req.port <= 65535)
        else (config_manager.config.port or remote_auth_manager.runtime_port or 8765)
    )
    cleanup_stale = True if req is None else req.cleanup_stale
    res = allow_firewall_port(target_port, cleanup_stale=cleanup_stale)
    if res.get("success"):
        runner_service.emit_system_log(f"[远程访问] {res.get('message')}")
    configured_port = config_manager.config.port or target_port
    res["firewall"] = get_firewall_status(configured_port, force_refresh=True)
    return res


@router.post("/api/remote/firewall-revoke", dependencies=[Depends(require_local_request)])
def revoke_windows_firewall_for_remote():
    res = revoke_firewall_rules()
    if res.get("success"):
        runner_service.emit_system_log(f"[远程访问] {res.get('message')}")
    configured_port = config_manager.config.port or remote_auth_manager.runtime_port or 8765
    res["firewall"] = get_firewall_status(configured_port, force_refresh=True)
    return res


@router.post("/api/remote/restart-server", dependencies=[Depends(require_local_request)])
def restart_gab_server_binding():
    base_dir = get_app_base_dir()
    if not is_frozen_app() and not (base_dir / "run_gab.py").exists():
        raise HTTPException(status_code=500, detail="未找到 run_gab.py 启动脚本")

    res = tray_service.restart_backend_silent(source_label="远程访问")
    if not res.get("success"):
        raise HTTPException(status_code=500, detail=res.get("error") or "重启服务失败")
    return {
        "success": True,
        "message": "后台服务正在平滑重启，1~2 秒内自动恢复连接...",
        "target_port": res.get("target_port"),
        "target_host": res.get("target_host"),
        "port_changed": bool(res.get("port_changed", False)),
    }
