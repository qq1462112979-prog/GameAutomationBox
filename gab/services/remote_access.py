# -*- coding: utf-8 -*-
"""
安卓端与远程访问服务 (Remote Access, Auth, LAN Discovery & QR SVG)
负责：
1. 判断请求来源是本机回环 (127.0.0.1/localhost) 还是局域网/异地远程请求
2. 基于 HMAC-SHA256 的远程访问口令认证、一次性 5 分钟扫码配对码、防爆破限流
3. 自动探测本机活跃局域网 / Tailscale / ZeroTier IP 地址
4. 基于 segno 的轻量化配对二维码 SVG 生成器
5. Windows 防火墙端口检测与管理员权限下一键放行
"""

import os
import time
import hmac
import socket
import hashlib
import secrets
import threading
import subprocess
from typing import List, Dict, Any, Optional, Tuple

from fastapi import HTTPException, Request

try:
    import psutil
except ImportError:
    psutil = None

import segno

from gab.core.config import config_manager
from gab.core.win_utils import NO_WINDOW_FLAGS

__all__ = [
    "RemoteAuthManager",
    "remote_auth_manager",
    "generate_qr_svg",
    "get_lan_addresses",
    "get_firewall_status",
    "allow_firewall_port",
    "is_local_request",
    "require_local_request",
]


def generate_qr_svg(text: str, pixel_size: int = 220, border: int = 2) -> str:
    """使用 segno 生成简洁清晰的配对二维码 SVG 字符串"""
    qr = segno.make(text or "", error="m")
    mod_size = qr.symbol_size(scale=1, border=max(0, border))[0]
    scale = max(1, pixel_size // max(1, mod_size))
    return qr.svg_inline(
        scale=scale,
        border=max(0, border),
        dark="#0f172a",
        light="#ffffff",
    )


# -------------------------------------------------------------------------
# 1. 局域网 / 异地组网 IP 探测与 Windows 防火墙助手
# -------------------------------------------------------------------------
_VIRTUAL_IFACE_KEYWORDS = (
    "loopback", "vmware", "virtualbox", "vbox", "hyper-v", "vethernet",
    "wsl", "docker", "bluetooth", "npcap", "tunnel", "teredo", "isatap"
)


def _get_primary_outbound_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("223.5.5.5", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
    except Exception:
        pass
    return ""


def get_lan_addresses() -> List[Dict[str, Any]]:
    """探测本机可用于安卓端连接的 IPv4 地址列表 (按推荐优先级排序)"""
    primary_ip = _get_primary_outbound_ip()
    found: List[Dict[str, Any]] = []
    seen_ips = set()

    if psutil is not None:
        try:
            addrs = psutil.net_if_addrs()
            stats = psutil.net_if_stats()
            for iface, addr_list in addrs.items():
                st = stats.get(iface)
                if st is not None and not st.isup:
                    continue
                low_name = iface.lower()
                is_vpn_mesh = (
                    "tailscale" in low_name
                    or "zerotier" in low_name
                    or "wireguard" in low_name
                    or "radmin" in low_name
                )
                is_virtual = any(k in low_name for k in _VIRTUAL_IFACE_KEYWORDS) and not is_vpn_mesh

                for addr in addr_list:
                    if addr.family != socket.AF_INET:
                        continue
                    ip = addr.address
                    if not ip or ip.startswith("127.") or ip.startswith("169.254.") or ip in seen_ips:
                        continue
                    seen_ips.add(ip)

                    # 识别 Tailscale CGNAT 网段 (100.64.0.0/10)
                    parts = ip.split(".")
                    if len(parts) == 4 and parts[0] == "100" and 64 <= int(parts[1]) <= 127:
                        is_vpn_mesh = True
                        is_virtual = False

                    if ip == primary_ip:
                        kind = "primary"
                        label = f"首选局域网 ({iface})"
                        priority = 0
                    elif is_vpn_mesh:
                        kind = "vpn"
                        label = f"异地组网 ({iface})"
                        priority = 1
                    elif not is_virtual:
                        kind = "lan"
                        label = f"局域网 ({iface})"
                        priority = 2
                    else:
                        kind = "virtual"
                        label = f"虚拟网卡 ({iface})"
                        priority = 9

                    found.append({
                        "ip": ip,
                        "iface": iface,
                        "kind": kind,
                        "label": label,
                        "priority": priority,
                    })
        except Exception:
            pass

    if primary_ip and primary_ip not in seen_ips:
        found.insert(0, {
            "ip": primary_ip,
            "iface": "Default",
            "kind": "primary",
            "label": "首选局域网",
            "priority": 0,
        })

    found.sort(key=lambda item: (item["priority"], item["ip"]))
    return found


def get_firewall_status(port: int) -> Dict[str, Any]:
    """检查 Windows 防火墙针对当前 GAB 端口的入站放行状态"""
    if os.name != "nt":
        return {"supported": False, "allowed": True, "rule_name": "", "message": "非 Windows 环境"}

    rule_name = f"GameAutomationBox_Remote_{port}"
    try:
        res = subprocess.run(
            ["netsh", "advfirewall", "firewall", "show", "rule", f"name={rule_name}"],
            capture_output=True,
            text=True,
            encoding="gbk",
            errors="replace",
            timeout=5,
            creationflags=NO_WINDOW_FLAGS
        )
        exists = (res.returncode == 0 and rule_name.lower() in (res.stdout or "").lower())
        return {
            "supported": True,
            "allowed": exists,
            "rule_name": rule_name,
            "message": f"已放行入站端口 TCP {port}" if exists else f"未检测到放行规则 ({rule_name})"
        }
    except Exception as e:
        return {"supported": True, "allowed": False, "rule_name": rule_name, "message": f"检测异常: {e}"}


def allow_firewall_port(port: int) -> Dict[str, Any]:
    """添加 Windows Defender 防火墙入站放行规则 (需管理员权限)"""
    if os.name != "nt":
        return {"success": False, "error": "仅支持 Windows 系统"}

    rule_name = f"GameAutomationBox_Remote_{port}"
    try:
        subprocess.run(
            ["netsh", "advfirewall", "firewall", "delete", "rule", f"name={rule_name}"],
            capture_output=True,
            text=True,
            encoding="gbk",
            errors="replace",
            timeout=5,
            creationflags=NO_WINDOW_FLAGS
        )
        res = subprocess.run(
            [
                "netsh", "advfirewall", "firewall", "add", "rule",
                f"name={rule_name}",
                "dir=in",
                "action=allow",
                "protocol=TCP",
                f"localport={port}",
                "profile=any"
            ],
            capture_output=True,
            text=True,
            encoding="gbk",
            errors="replace",
            timeout=8,
            creationflags=NO_WINDOW_FLAGS
        )
        if res.returncode == 0:
            return {"success": True, "message": f"已成功添加防火墙入站放行规则 (TCP {port})", "rule_name": rule_name}
        err_msg = (res.stderr or res.stdout or "").strip()
        return {"success": False, "error": f"添加防火墙规则失败 (请确认已使用管理员权限运行 GAB): {err_msg}"}
    except Exception as e:
        return {"success": False, "error": f"执行防火墙命令异常: {e}"}


# -------------------------------------------------------------------------
# 3. 远程访问判别与签名 Token 认证管理器
# -------------------------------------------------------------------------
_LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost", "[::1]"}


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
    若存在反向代理/内网穿透透传头 (X-Forwarded-For 等) 或 Host 非 localhost/127.0.0.1，一律判定为远程请求，触发口令校验。
    """
    ip = (client_host or "").strip().lower()
    if ip not in ("127.0.0.1", "::1", "localhost"):
        return False

    if headers:
        for proxy_hdr in ("x-forwarded-for", "x-real-ip", "forwarded", "cf-connecting-ip", "x-forwarded-host"):
            val = headers.get(proxy_hdr)
            if val:
                cleaned = val.strip().lower()
                if cleaned not in _LOOPBACK_HOSTS:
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


class RemoteAuthManager:
    """管理移动端访问口令校验、HMAC 会话凭证、一次性配对码及防爆破限流"""

    def __init__(self):
        self._lock = threading.RLock()
        self._pairing_codes: Dict[str, float] = {}   # code -> expires_ts
        self._failed_attempts: Dict[str, List[float]] = {}  # ip -> [ts, ...]
        self._ephemeral_secret: str = secrets.token_hex(32)
        self.cookie_name = "gab_remote_token"
        self.runtime_listen_host: str = "127.0.0.1"
        self.runtime_port: int = 8765

    def set_runtime_binding(self, host: str, port: int):
        self.runtime_listen_host = host
        self.runtime_port = port

    @staticmethod
    def generate_pin(length: int = 6) -> str:
        digits = "0123456789"
        return "".join(secrets.choice(digits) for _ in range(length))

    def ensure_pin_initialized(self) -> str:
        rc = config_manager.config.remote
        dirty = False
        if not rc.pin_code:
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
                secret = self._ephemeral_secret
        pin = rc.pin_code or ""
        return hashlib.sha256(f"{secret}:{pin}".encode("utf-8")).digest()

    def is_auth_required_for_request(self, headers: Any, client_host: Optional[str]) -> bool:
        if is_local_request(headers, client_host):
            return False
        rc = config_manager.config.remote
        if not rc.require_pin:
            return False
        return bool((rc.pin_code or "").strip())

    def issue_token(self) -> str:
        rc = config_manager.config.remote
        ttl_hours = max(1, rc.token_ttl_hours or 168)
        exp = int(time.time()) + ttl_hours * 3600
        nonce = secrets.token_hex(8)
        payload = f"{exp}:{nonce}"
        sig = hmac.new(self._signing_key(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
        return f"{payload}.{sig}"

    def verify_token(self, token: Optional[str]) -> bool:
        if not token or "." not in token or ":" not in token:
            return False
        try:
            payload, sig = token.rsplit(".", 1)
            exp_str, _nonce = payload.split(":", 1)
            exp_ts = int(exp_str)
            if time.time() > exp_ts:
                return False
            expected_sig = hmac.new(self._signing_key(), payload.encode("utf-8"), hashlib.sha256).hexdigest()
            return hmac.compare_digest(sig, expected_sig)
        except Exception:
            return False

    def extract_token_from_request(self, headers: Any, cookies: Dict[str, str], query_params: Any = None) -> str:
        if headers:
            x_tok = headers.get("x-gab-token")
            if x_tok:
                return x_tok.strip()
            auth_hdr = headers.get("authorization", "")
            if auth_hdr.lower().startswith("bearer "):
                return auth_hdr[7:].strip()
        if cookies and cookies.get(self.cookie_name):
            return cookies[self.cookie_name].strip()
        if query_params and query_params.get("token"):
            return str(query_params.get("token")).strip()
        return ""

    def verify_pin_with_ratelimit(self, pin_input: str, client_ip: str) -> Tuple[bool, str]:
        now = time.time()
        ip_key = (client_ip or "unknown").strip() or "unknown"
        with self._lock:
            # 定期清理已过期 IP 记录并限制字典上界，防止伪造或海量来源耗尽内存
            cutoff = now - 300.0
            stale_keys = []
            for k, ts_list in self._failed_attempts.items():
                fresh = [ts for ts in ts_list if ts > cutoff]
                if fresh:
                    self._failed_attempts[k] = fresh
                else:
                    stale_keys.append(k)
            for k in stale_keys:
                self._failed_attempts.pop(k, None)

            if ip_key not in self._failed_attempts and len(self._failed_attempts) >= 1024:
                oldest_key = min(self._failed_attempts, key=lambda k: self._failed_attempts[k][-1])
                self._failed_attempts.pop(oldest_key, None)

            hist = list(self._failed_attempts.get(ip_key, []))
            if len(hist) >= 8:
                wait_sec = max(1, int(300 - (now - hist[0])))
                return False, f"口令错误次数过多，请 {wait_sec} 秒后再试"

            expected = (config_manager.config.remote.pin_code or "").strip()
            if not expected:
                return True, ""

            if hmac.compare_digest((pin_input or "").strip(), expected):
                self._failed_attempts.pop(ip_key, None)
                return True, ""

            hist.append(now)
            self._failed_attempts[ip_key] = hist
            remain = max(0, 8 - len(hist))
            return False, f"访问口令不正确 (剩余尝试次数: {remain})"

    def create_pairing_code(self, ttl_sec: int = 300) -> Dict[str, Any]:
        now = time.time()
        with self._lock:
            # 清理过期配对码
            self._pairing_codes = {k: v for k, v in self._pairing_codes.items() if v > now}
            code = secrets.token_urlsafe(12)
            expires_at = now + ttl_sec
            self._pairing_codes[code] = expires_at
            return {"code": code, "ttl_seconds": ttl_sec, "expires_at": expires_at}

    def consume_pairing_code(self, code: str) -> bool:
        now = time.time()
        cleaned = (code or "").strip()
        if not cleaned:
            return False
        with self._lock:
            self._pairing_codes = {k: v for k, v in self._pairing_codes.items() if v > now}
            exp = self._pairing_codes.pop(cleaned, None)
            return exp is not None and exp > now


remote_auth_manager = RemoteAuthManager()
