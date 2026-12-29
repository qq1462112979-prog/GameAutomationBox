# -*- coding: utf-8 -*-
"""
安卓端与远程访问鉴权门面 (Remote Access Auth, CORS & Pairing)
职责：
1. 本机回环请求判别、受控 CORS Origin 白名单校验（支持 Tauri Mobile / Capacitor 移动壳）
2. 基于 HMAC-SHA256 的 v2 有状态设备会话令牌签发与校验（向下兼容 v1 令牌）、一次性配对码与防爆破限流
3. 门面导出 remote_network 中的网卡探测、二维码生成与 Windows 防火墙助手，保持向后兼容
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import threading
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from fastapi import HTTPException, Request

from gab.core.config import config_manager
from gab.services.remote_devices import remote_device_store
from gab.services.remote_network import (
    LOOPBACK_HOSTS as _LOOPBACK_HOSTS,
    allow_firewall_port,
    build_access_endpoints as _build_access_endpoints_impl,
    build_app_pairing_uri,
    generate_qr_svg,
    get_firewall_status,
    get_lan_addresses,
    invalidate_firewall_cache,
    invalidate_lan_cache,
    is_remote_listen_host,
    resolve_configured_listen_host,
    revoke_firewall_rules,
)

__all__ = [
    "RemoteAuthManager",
    "remote_auth_manager",
    "generate_qr_svg",
    "get_lan_addresses",
    "invalidate_lan_cache",
    "build_access_endpoints",
    "get_firewall_status",
    "invalidate_firewall_cache",
    "allow_firewall_port",
    "revoke_firewall_rules",
    "is_local_request",
    "require_local_request",
    "is_remote_listen_host",
    "resolve_configured_listen_host",
    "build_app_pairing_uri",
]

_MAX_PAIRING_CODES = 64
_RATE_LIMIT_WINDOW_SEC = 300.0
_RATE_LIMIT_MAX_ATTEMPTS = 8

# 标准独立移动端 WebView 壳（Tauri Mobile / Capacitor / Ionic）默认放行的本地 Origin
# 仅精确放行无端口标准壳 Origin（_normalize_origin 会保留非默认端口，如 http://localhost:5173 仍会被严格拦截）
_DEFAULT_MOBILE_SHELL_ORIGINS = {
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
    "http://capacitor.localhost",
    "https://capacitor.localhost",
    "capacitor://localhost",
    "ionic://localhost",
    "http://localhost",
    "https://localhost",
}


def build_access_endpoints(
    port: int,
    remote_cfg: Any = None,
    listen_host: str = "",
    lan_addresses: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """委派至 remote_network.build_access_endpoints，同时保留对本模块 get_lan_addresses monkeypatch 的兼容"""
    return _build_access_endpoints_impl(
        port=port,
        remote_cfg=remote_cfg,
        listen_host=listen_host,
        lan_addresses_fn=get_lan_addresses,
        lan_addresses=lan_addresses,
    )


def _extract_hostname(host_header: str) -> str:
    h = (host_header or "").strip().lower()
    if not h:
        return ""
    if h.startswith("["):
        end = h.find("]")
        return h[:end + 1] if end != -1 else h
    return h.split(":", 1)[0]


def is_local_request(headers: Any, client_host: Optional[str]) -> bool:
    """
    严格判断请求是否来自本机回环：
    若存在反向代理/内网穿透透传头 (X-Forwarded-For / X-Forwarded-Proto 等) 或 Host 非 localhost/127.0.0.1，一律判定为远程请求。
    """
    ip = (client_host or "").strip().lower()
    if ip not in ("127.0.0.1", "::1", "localhost"):
        return False

    if headers:
        for proxy_hdr in (
            "x-forwarded-for",
            "x-real-ip",
            "forwarded",
            "cf-connecting-ip",
            "x-forwarded-host",
            "x-forwarded-proto",
        ):
            val = headers.get(proxy_hdr)
            if val:
                cleaned = str(val).strip().lower()
                if proxy_hdr == "x-forwarded-proto" or cleaned not in _LOOPBACK_HOSTS:
                    return False

        host_hdr = _extract_hostname(headers.get("host", ""))
        if host_hdr and host_hdr not in _LOOPBACK_HOSTS:
            return False

    return True


def require_local_request(request: Request) -> None:
    """FastAPI 依赖守卫：仅允许本机桌面回环请求访问宿主独占接口"""
    client_host = request.client.host if request.client else None
    if not is_local_request(request.headers, client_host):
        raise HTTPException(status_code=403, detail="仅允许本机桌面客户端访问该接口")


def _normalize_origin(raw_origin: str) -> str:
    val = (raw_origin or "").strip().rstrip("/")
    if not val or val.lower() == "null":
        return ""
    try:
        parsed = urlparse(val)
        scheme = (parsed.scheme or "").strip().lower()
        host = (parsed.hostname or "").strip().lower()
        if not scheme or not host:
            return ""
        port = parsed.port
        if port is None or (scheme == "http" and port == 80) or (scheme == "https" and port == 443):
            return f"{scheme}://{host}"
        return f"{scheme}://{host}:{port}"
    except Exception:
        return ""


class RemoteAuthManager:
    """管理移动端访问口令校验、v2 有状态设备会话凭证、一次性配对码、CORS 与防爆破限流"""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._pairing_codes: Dict[str, float] = {}
        self._failed_attempts: Dict[str, List[float]] = {}
        self._pair_attempts: Dict[str, List[float]] = {}
        self.cookie_name = "gab_remote_token"
        self.runtime_listen_host: str = "127.0.0.1"
        self.runtime_port: int = 8765

    def set_runtime_binding(self, host: str, port: int) -> None:
        self.runtime_listen_host = host
        self.runtime_port = port

    @staticmethod
    def generate_pin(length: int = 6) -> str:
        digits = "0123456789"
        return "".join(secrets.choice(digits) for _ in range(length))

    def ensure_pin_initialized(self) -> str:
        rc = config_manager.config.remote
        dirty = False
        if not (rc.pin_code or "").strip():
            rc.pin_code = self.generate_pin(6)
            dirty = True
        if not (rc.auth_secret or "").strip():
            rc.auth_secret = secrets.token_hex(32)
            dirty = True
        if dirty:
            config_manager.save()
        return rc.pin_code

    def _signing_key(self) -> bytes:
        rc = config_manager.config.remote
        secret = (rc.auth_secret or "").strip()
        if not secret:
            secret = secrets.token_hex(32)
            rc.auth_secret = secret
            try:
                config_manager.save()
            except Exception:
                pass
        pin = (rc.pin_code or "").strip()
        return hashlib.sha256(f"{secret}:{pin}".encode("utf-8")).digest()

    def is_auth_required_for_request(self, headers: Any, client_host: Optional[str]) -> bool:
        if is_local_request(headers, client_host):
            return False
        rc = config_manager.config.remote
        if not rc.require_pin:
            return False
        return bool((rc.pin_code or "").strip())

    def is_allowed_cors_origin(self, raw_origin: str) -> bool:
        """判断是否允许独立移动端壳或白名单配置 Origin 跨域访问（绝不裸开 * 或放行任意本地端口）"""
        norm = _normalize_origin(raw_origin)
        if not norm:
            return False
        rc = config_manager.config.remote
        if getattr(rc, "allow_mobile_app_cors", True) and norm in _DEFAULT_MOBILE_SHELL_ORIGINS:
            return True
        for allowed in getattr(rc, "cors_allowed_origins", None) or []:
            if _normalize_origin(allowed) == norm:
                return True
        return False

    @staticmethod
    def has_explicit_header_token(headers: Any) -> bool:
        """判断请求是否显式携带了 Bearer / X-GAB-Token（天然免疫浏览器自动附带 Cookie 的 CSRF）"""
        if not headers:
            return False
        if (headers.get("x-gab-token") or "").strip():
            return True
        auth_hdr = (headers.get("authorization") or "").strip()
        return auth_hdr.lower().startswith("bearer ") and len(auth_hdr) > 7

    def issue_token(
        self,
        *,
        client_ip: str = "",
        device_name: str = "",
        client_type: str = "mobile_pwa",
        app_version: str = "",
        user_agent: str = "",
        device_id: str = "",
        register_device: bool = True,
    ) -> str:
        """签发会话令牌：默认签发 v2 有状态设备令牌 (支持单设备查看与踢下线)"""
        rc = config_manager.config.remote
        ttl_hours = max(1, rc.token_ttl_hours or 168)
        exp = int(time.time()) + ttl_hours * 3600

        if register_device:
            session = remote_device_store.create_session(
                expires_at=exp,
                client_ip=client_ip,
                device_name=device_name,
                client_type=client_type,
                app_version=app_version,
                user_agent=user_agent,
                device_id=device_id,
            )
            payload = f"v2:{session['device_id']}:{exp}:{session['jti']}"
            sig = hmac.new(self._signing_key(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
            return f"{payload}.{sig}"

        nonce = secrets.token_hex(8)
        payload = f"{exp}:{nonce}"
        sig = hmac.new(self._signing_key(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
        return f"{payload}.{sig}"

    def inspect_token(self, token: Optional[str], client_ip: str = "") -> Optional[Dict[str, Any]]:
        """校验令牌并解析载荷；v2 令牌同时校验服务端设备吊销状态，向下兼容 v1 令牌"""
        if not token or "." not in token or ":" not in token:
            return None
        try:
            payload, sig = token.rsplit(".", 1)
            expected_sig = hmac.new(self._signing_key(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
            if not hmac.compare_digest(sig, expected_sig):
                return None

            if payload.startswith("v2:"):
                parts = payload.split(":")
                if len(parts) != 4:
                    return None
                _, dev_id, exp_str, jti = parts
                exp_ts = int(exp_str)
                if time.time() > exp_ts:
                    return None
                session = remote_device_store.verify_session(dev_id, jti, client_ip=client_ip)
                if session is None:
                    return None
                return {
                    "version": 2,
                    "device_id": dev_id,
                    "expires_at": exp_ts,
                    "session": session,
                }

            exp_str, _nonce = payload.split(":", 1)
            exp_ts = int(exp_str)
            if time.time() > exp_ts:
                return None
            return {
                "version": 1,
                "device_id": "",
                "expires_at": exp_ts,
                "session": None,
            }
        except Exception:
            return None

    def verify_token(self, token: Optional[str], client_ip: str = "") -> bool:
        return self.inspect_token(token, client_ip=client_ip) is not None

    def revoke_token(self, token: Optional[str]) -> bool:
        """吊销指定令牌对应的设备会话（登出即刻失效）"""
        info = self.inspect_token(token)
        if info and info.get("device_id"):
            return remote_device_store.revoke_device(str(info["device_id"]))
        return False

    def extract_token_from_request(self, headers: Any, cookies: Dict[str, str], query_params: Any = None) -> str:
        if headers:
            x_tok = headers.get("x-gab-token")
            if x_tok:
                return str(x_tok).strip()
            auth_hdr = str(headers.get("authorization") or "")
            if auth_hdr.lower().startswith("bearer "):
                return auth_hdr[7:].strip()
            ws_proto = str(headers.get("sec-websocket-protocol") or "")
            if ws_proto:
                for item in ws_proto.split(","):
                    part = item.strip()
                    if part.startswith("gab-auth.") and len(part) > 9:
                        return part[9:].strip()
        if cookies and cookies.get(self.cookie_name):
            return cookies[self.cookie_name].strip()
        if query_params and query_params.get("token"):
            return str(query_params.get("token")).strip()
        return ""

    def _prune_rate_map_locked(self, rate_map: Dict[str, List[float]], ip_key: str, now: float) -> List[float]:
        cutoff = now - _RATE_LIMIT_WINDOW_SEC
        stale_keys = []
        for k, ts_list in rate_map.items():
            fresh = [ts for ts in ts_list if ts > cutoff]
            if fresh:
                rate_map[k] = fresh
            else:
                stale_keys.append(k)
        for k in stale_keys:
            rate_map.pop(k, None)

        if ip_key not in rate_map and len(rate_map) >= 1024:
            oldest_key = min(rate_map, key=lambda k: rate_map[k][-1])
            rate_map.pop(oldest_key, None)

        return list(rate_map.get(ip_key, []))

    def verify_pin_detailed(self, pin_input: str, client_ip: str) -> Tuple[bool, str, str]:
        """校验访问口令并返回 (ok, error_code, message)"""
        now = time.time()
        ip_key = (client_ip or "unknown").strip() or "unknown"
        with self._lock:
            hist = self._prune_rate_map_locked(self._failed_attempts, ip_key, now)
            if len(hist) >= _RATE_LIMIT_MAX_ATTEMPTS:
                wait_sec = max(1, int(_RATE_LIMIT_WINDOW_SEC - (now - hist[0])))
                return False, "rate_limited", f"口令错误次数过多，请 {wait_sec} 秒后再试"

            expected = (config_manager.config.remote.pin_code or "").strip()
            if not expected:
                return False, "pin_not_configured", "尚未配置远程访问口令，请先在电脑端设置 PIN 码"

            if hmac.compare_digest((pin_input or "").strip(), expected):
                self._failed_attempts.pop(ip_key, None)
                return True, "ok", ""

            hist.append(now)
            self._failed_attempts[ip_key] = hist
            remain = max(0, _RATE_LIMIT_MAX_ATTEMPTS - len(hist))
            return False, "invalid_pin", f"访问口令不正确 (剩余尝试次数: {remain})"

    def verify_pin_with_ratelimit(self, pin_input: str, client_ip: str) -> Tuple[bool, str]:
        ok, _code, msg = self.verify_pin_detailed(pin_input, client_ip)
        return ok, msg

    def create_pairing_code(self, ttl_sec: int = 300) -> Dict[str, Any]:
        now = time.time()
        with self._lock:
            self._pairing_codes = {k: v for k, v in self._pairing_codes.items() if v > now}
            if len(self._pairing_codes) >= _MAX_PAIRING_CODES:
                oldest = sorted(self._pairing_codes.items(), key=lambda kv: kv[1])
                for k, _ in oldest[: len(self._pairing_codes) - _MAX_PAIRING_CODES + 1]:
                    self._pairing_codes.pop(k, None)
            code = secrets.token_urlsafe(12)
            expires_at = now + ttl_sec
            self._pairing_codes[code] = expires_at
            return {"code": code, "ttl_seconds": ttl_sec, "expires_at": expires_at}

    def consume_pairing_code_detailed(self, code: str, client_ip: str = "unknown") -> Tuple[bool, str, str]:
        """消费一次性配对码，附带按 IP 防爆破限流"""
        now = time.time()
        ip_key = (client_ip or "unknown").strip() or "unknown"
        cleaned = (code or "").strip()
        with self._lock:
            hist = self._prune_rate_map_locked(self._pair_attempts, ip_key, now)
            if len(hist) >= _RATE_LIMIT_MAX_ATTEMPTS:
                wait_sec = max(1, int(_RATE_LIMIT_WINDOW_SEC - (now - hist[0])))
                return False, "rate_limited", f"配对验证尝试过于频繁，请 {wait_sec} 秒后再试"

            self._pairing_codes = {k: v for k, v in self._pairing_codes.items() if v > now}
            if not cleaned:
                hist.append(now)
                self._pair_attempts[ip_key] = hist
                return False, "invalid_code", "缺少有效的配对码"

            exp = self._pairing_codes.pop(cleaned, None)
            if exp is not None and exp > now:
                self._pair_attempts.pop(ip_key, None)
                return True, "ok", ""

            hist.append(now)
            self._pair_attempts[ip_key] = hist
            return False, "invalid_code", "扫码配对链接已过期或已失效，请在电脑端重新生成"

    def consume_pairing_code(self, code: str, client_ip: str = "unknown") -> bool:
        ok, _code, _msg = self.consume_pairing_code_detailed(code, client_ip=client_ip)
        return ok


remote_auth_manager = RemoteAuthManager()
