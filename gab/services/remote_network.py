# -*- coding: utf-8 -*-
"""
远程网络接口探测、防火墙治理与配对二维码服务 (Remote Network, Firewall & QR)
负责：
1. 探测本机物理局域网与虚拟局域网 (Tailscale / ZeroTier / WireGuard / EasyTier / NetBird / Radmin 等) IPv4 地址
2. 构建统一访问端点列表（自定义 / 首选局域网 / 虚拟局域网 / 本机）与 Android 多候选地址 Deep Link
3. 生成带标准 xmlns 的配对二维码 SVG 字符串
4. Windows Defender 防火墙入站放行、状态检测与旧端口残留规则清理
"""

from __future__ import annotations

import io
import os
import re
import socket
import subprocess
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import quote

try:
    import psutil
except ImportError:
    psutil = None

import segno

from gab.core.config import config_manager
from gab.core.win_utils import NO_WINDOW_FLAGS

__all__ = [
    "LOOPBACK_HOSTS",
    "generate_qr_svg",
    "get_lan_addresses",
    "invalidate_lan_cache",
    "build_access_endpoints",
    "build_app_pairing_uri",
    "is_remote_listen_host",
    "resolve_configured_listen_host",
    "get_firewall_status",
    "invalidate_firewall_cache",
    "allow_firewall_port",
    "revoke_firewall_rules",
]

LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost", "[::1]"}
_FIREWALL_RULE_PREFIX = "GameAutomationBox_Remote_"

# 网卡与 Windows 防火墙探测短 TTL 缓存（避免高频保存/切换页面反复阻塞执行 netsh 与 UDP 探测）
_LAN_CACHE_TTL_SEC = 20.0
_FIREWALL_CACHE_TTL_SEC = 45.0

_lan_cache_lock = threading.RLock()
_lan_cache_value: Optional[List[Dict[str, Any]]] = None
_lan_cache_ts: float = 0.0

_firewall_cache_lock = threading.RLock()
_firewall_cache: Dict[int, Tuple[float, Dict[str, Any]]] = {}

_VIRTUAL_NOISE_KEYWORDS = (
    "loopback",
    "vmware",
    "virtualbox",
    "vbox",
    "hyper-v",
    "vethernet",
    "wsl",
    "docker",
    "bluetooth",
    "npcap",
    "teredo",
    "isatap",
    "wan miniport",
)

_VPN_MESH_KEYWORDS = (
    "tailscale",
    "zerotier",
    "wireguard",
    "easytier",
    "astral",
    "netbird",
    "radmin",
    "hamachi",
    "nebula",
    "clash",
    "mihomo",
    "sing-box",
    "singbox",
    "wintun",
    "utun",
)

_WG_IFACE_PATTERN = re.compile(r"(?:^|[^a-z0-9])wg\d*(?:$|[^a-z0-9])")


def generate_qr_svg(text: str, pixel_size: int = 220, border: int = 2) -> str:
    """使用 segno 生成带标准 xmlns 的独立 SVG 字符串，确保 <img src="data:image/svg+xml,..."> 与内联渲染均正常"""
    try:
        qr = segno.make(text or "", error="m")
        safe_border = max(0, border)
        mod_size = qr.symbol_size(scale=1, border=safe_border)[0]
        scale = max(2, pixel_size // max(1, mod_size))
        buff = io.BytesIO()
        qr.save(
            buff,
            kind="svg",
            xmldecl=False,
            svgns=True,
            nl=False,
            scale=scale,
            border=safe_border,
            dark="#0f172a",
            light="#ffffff",
        )
        svg = buff.getvalue().decode("utf-8")
        if "xmlns=" not in svg[:160]:
            svg = svg.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ', 1)
        return svg
    except Exception as exc:
        raise RuntimeError(f"生成二维码 SVG 失败: {exc}") from exc


def is_remote_listen_host(host: str) -> bool:
    """判断监听绑定地址是否对外暴露（不仅限于 0.0.0.0，指定局域网/VPN 网卡 IP 也视为远程监听）"""
    norm = (host or "").strip().lower()
    if not norm:
        return False
    return norm not in LOOPBACK_HOSTS


def resolve_configured_listen_host(remote_cfg: Any = None) -> str:
    """根据当前配置解析期望的监听绑定地址"""
    rc = remote_cfg if remote_cfg is not None else config_manager.config.remote
    if not getattr(rc, "enabled", False):
        return "127.0.0.1"
    custom_host = str(getattr(rc, "listen_host", "") or "").strip()
    if custom_host and custom_host.lower() not in LOOPBACK_HOSTS:
        return custom_host
    return "0.0.0.0"


def _is_cgnat_vpn_ip(ip: str) -> bool:
    """识别 Tailscale / EasyTier / NetBird 常用的 100.64.0.0/10 CGNAT 虚拟组网段"""
    parts = ip.split(".")
    if len(parts) != 4:
        return False
    try:
        return int(parts[0]) == 100 and 64 <= int(parts[1]) <= 127
    except ValueError:
        return False


def _is_private_lan_ip(ip: str) -> bool:
    parts = ip.split(".")
    if len(parts) != 4:
        return False
    try:
        a, b = int(parts[0]), int(parts[1])
    except ValueError:
        return False
    return a == 10 or (a == 172 and 16 <= b <= 31) or (a == 192 and b == 168)


def _get_primary_outbound_ip() -> str:
    """优先通过公网 DNS 探针获取默认出网 IP；纯离线内网时回退探查私网默认路由"""
    for target in ("223.5.5.5", "192.168.1.1", "10.0.0.1", "172.16.0.1"):
        try:
            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                s.connect((target, 80))
                ip = s.getsockname()[0]
                if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                    return ip
        except Exception:
            continue
    return ""


def _classify_vpn_vendor(iface_name: str, ip: str) -> str:
    low = iface_name.lower()
    if "tailscale" in low:
        return "Tailscale"
    if "zerotier" in low:
        return "ZeroTier"
    if "wireguard" in low or _WG_IFACE_PATTERN.search(low):
        return "WireGuard"
    if "easytier" in low:
        return "EasyTier"
    if "astral" in low:
        return "Astral"
    if "netbird" in low:
        return "NetBird"
    if "radmin" in low:
        return "Radmin VPN"
    if "hamachi" in low:
        return "Hamachi"
    if "nebula" in low:
        return "Nebula"
    if "clash" in low or "mihomo" in low or "sing-box" in low or "singbox" in low:
        return "虚拟代理网"
    if _is_cgnat_vpn_ip(ip):
        return "虚拟局域网 (CGNAT)"
    return "虚拟局域网"


def invalidate_lan_cache() -> None:
    """使局域网/虚拟局域网网卡探测缓存立即失效"""
    global _lan_cache_value, _lan_cache_ts
    with _lan_cache_lock:
        _lan_cache_value = None
        _lan_cache_ts = 0.0


def _probe_lan_addresses() -> List[Dict[str, Any]]:
    """实际执行一次本机局域网/虚拟局域网 IPv4 网卡探测"""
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
                is_vpn_mesh = any(k in low_name for k in _VPN_MESH_KEYWORDS) or bool(_WG_IFACE_PATTERN.search(low_name))
                is_virtual = any(k in low_name for k in _VIRTUAL_NOISE_KEYWORDS) and not is_vpn_mesh

                for addr in addr_list:
                    if addr.family != socket.AF_INET:
                        continue
                    ip = addr.address
                    if not ip or ip.startswith("127.") or ip.startswith("169.254.") or ip in seen_ips:
                        continue
                    seen_ips.add(ip)

                    if _is_cgnat_vpn_ip(ip):
                        is_vpn_mesh = True
                        is_virtual = False

                    if is_vpn_mesh:
                        vendor = _classify_vpn_vendor(iface, ip)
                        kind = "vpn"
                        label = f"{vendor} ({iface})"
                        priority = 1 if ip != primary_ip else 0
                    elif ip == primary_ip:
                        kind = "primary"
                        label = f"首选局域网 ({iface})"
                        priority = 0
                    elif not is_virtual and _is_private_lan_ip(ip):
                        kind = "lan"
                        label = f"局域网 ({iface})"
                        priority = 2
                    elif not is_virtual:
                        kind = "lan"
                        label = f"网络接口 ({iface})"
                        priority = 3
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


def get_lan_addresses(force_refresh: bool = False) -> List[Dict[str, Any]]:
    """探测本机可用于局域网/虚拟局域网连接的 IPv4 地址列表 (带短 TTL 缓存，按推荐优先级排序)"""
    global _lan_cache_value, _lan_cache_ts
    now = time.monotonic()
    if not force_refresh:
        with _lan_cache_lock:
            if _lan_cache_value is not None and (now - _lan_cache_ts) < _LAN_CACHE_TTL_SEC:
                return [dict(item) for item in _lan_cache_value]

    probed = _probe_lan_addresses()
    with _lan_cache_lock:
        _lan_cache_value = [dict(item) for item in probed]
        _lan_cache_ts = time.monotonic()
    return [dict(item) for item in probed]


def _normalize_custom_url(raw_url: str) -> Tuple[str, str]:
    cleaned = (raw_url or "").strip().rstrip("/")
    if not cleaned:
        return "", ""
    if not cleaned.startswith(("http://", "https://")):
        cleaned = f"http://{cleaned}"
    if cleaned.endswith("/m"):
        base_url = cleaned[:-2].rstrip("/")
        mobile_url = cleaned
    elif cleaned.endswith("/mobile"):
        base_url = cleaned[:-7].rstrip("/")
        mobile_url = cleaned
    else:
        base_url = cleaned
        mobile_url = f"{cleaned}/m"
    return base_url, mobile_url


def build_access_endpoints(
    port: int,
    remote_cfg: Any = None,
    listen_host: str = "",
    lan_addresses_fn: Optional[Callable[[], List[Dict[str, Any]]]] = None,
    lan_addresses: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    """汇总全部可用访问端点（自定义 > 首选局域网 > 虚拟局域网 > 其他局域网 > 本机），兼顾桌面端与移动端链接"""
    rc = remote_cfg if remote_cfg is not None else config_manager.config.remote
    endpoints: List[Dict[str, Any]] = []
    seen_bases = set()

    custom_items = list(getattr(rc, "custom_remote_urls", None) or [])
    if not custom_items and getattr(rc, "custom_remote_url", ""):
        custom_items = [{"id": "custom_primary", "label": "自定义远程地址", "url": rc.custom_remote_url}]

    for idx, item in enumerate(custom_items):
        raw_url = item.url if hasattr(item, "url") else str(item.get("url") or "")
        label = (item.label if hasattr(item, "label") else str(item.get("label") or "")).strip() or f"自定义地址 {idx + 1}"
        ep_id = (item.id if hasattr(item, "id") else str(item.get("id") or "")).strip() or f"custom_{idx + 1}"
        base_u, mobile_u = _normalize_custom_url(raw_url)
        if not base_u or base_u in seen_bases:
            continue
        seen_bases.add(base_u)
        endpoints.append({
            "id": ep_id,
            "label": label,
            "iface": "自定义",
            "ip": "",
            "base_url": base_u,
            "desktop_url": f"{base_u}/",
            "mobile_url": mobile_u,
            "kind": "custom",
            "recommended": idx == 0,
        })

    bound_specific_ip = (
        listen_host.strip()
        if (listen_host and listen_host.strip() not in ("0.0.0.0", "::", "127.0.0.1", "localhost", "::1"))
        else ""
    )
    if lan_addresses is not None:
        resolved_lans = lan_addresses
    else:
        fetcher = lan_addresses_fn if lan_addresses_fn is not None else get_lan_addresses
        resolved_lans = fetcher()
    for item in resolved_lans:
        ip = str(item["ip"])
        if bound_specific_ip and ip != bound_specific_ip:
            continue
        base_u = f"http://{ip}:{port}"
        if base_u in seen_bases:
            continue
        seen_bases.add(base_u)
        endpoints.append({
            "id": f"ip_{ip}",
            "label": item["label"],
            "iface": item["iface"],
            "ip": ip,
            "base_url": base_u,
            "desktop_url": f"{base_u}/",
            "mobile_url": f"{base_u}/m",
            "kind": item["kind"],
            "recommended": item["kind"] in ("primary", "vpn"),
        })

    if bound_specific_ip:
        base_u = f"http://{bound_specific_ip}:{port}"
        if base_u not in seen_bases:
            seen_bases.add(base_u)
            endpoints.append({
                "id": f"ip_{bound_specific_ip}",
                "label": f"已绑定地址 ({bound_specific_ip})",
                "iface": "Bound",
                "ip": bound_specific_ip,
                "base_url": base_u,
                "desktop_url": f"{base_u}/",
                "mobile_url": f"{base_u}/m",
                "kind": "vpn" if _is_cgnat_vpn_ip(bound_specific_ip) else "lan",
                "recommended": True,
            })

    local_base = f"http://127.0.0.1:{port}"
    endpoints.append({
        "id": "local_preview",
        "label": "本机回环地址 (仅限本机)",
        "iface": "Loopback",
        "ip": "127.0.0.1",
        "base_url": local_base,
        "desktop_url": f"{local_base}/",
        "mobile_url": f"{local_base}/m",
        "kind": "local",
        "recommended": False,
    })

    return endpoints


def build_app_pairing_uri(
    *,
    code: str,
    server_id: str,
    server_name: str,
    candidate_urls: List[str],
    api_version: str = "2",
) -> str:
    """构建面向独立 Android 客户端的多候选地址 Deep Link 载荷"""
    cleaned_urls: List[str] = []
    for u in candidate_urls:
        norm = (u or "").strip().rstrip("/")
        if norm and norm not in cleaned_urls:
            cleaned_urls.append(norm)
    urls_param = quote(",".join(cleaned_urls[:8]), safe="")
    name_param = quote((server_name or socket.gethostname()).strip()[:48], safe="")
    sid_param = quote((server_id or "").strip(), safe="")
    code_param = quote((code or "").strip(), safe="")
    return f"gab://pair?v={api_version}&code={code_param}&sid={sid_param}&name={name_param}&urls={urls_param}"


def _list_gab_firewall_rule_names() -> List[str]:
    if os.name != "nt":
        return []
    try:
        res = subprocess.run(
            ["netsh", "advfirewall", "firewall", "show", "rule", "name=all"],
            capture_output=True,
            text=True,
            encoding="gbk",
            errors="replace",
            timeout=6,
            creationflags=NO_WINDOW_FLAGS,
        )
        if res.returncode != 0:
            return []
        return sorted(set(re.findall(r"GameAutomationBox_Remote_\d+", res.stdout or "")))
    except Exception:
        return []


def _delete_firewall_rule(rule_name: str) -> bool:
    if os.name != "nt" or not rule_name:
        return False
    try:
        res = subprocess.run(
            ["netsh", "advfirewall", "firewall", "delete", "rule", f"name={rule_name}"],
            capture_output=True,
            text=True,
            encoding="gbk",
            errors="replace",
            timeout=5,
            creationflags=NO_WINDOW_FLAGS,
        )
        return res.returncode == 0
    except Exception:
        return False


def invalidate_firewall_cache(port: Optional[int] = None) -> None:
    """使 Windows 防火墙状态缓存立即失效"""
    with _firewall_cache_lock:
        if port is None:
            _firewall_cache.clear()
        else:
            _firewall_cache.pop(port, None)


def _clone_firewall_status(payload: Dict[str, Any]) -> Dict[str, Any]:
    copied = dict(payload)
    if isinstance(copied.get("stale_rules"), list):
        copied["stale_rules"] = list(copied["stale_rules"])
    return copied


def get_firewall_status(port: int, force_refresh: bool = False) -> Dict[str, Any]:
    """检查 Windows 防火墙针对当前 GAB 端口的入站放行状态，并检测是否存在旧端口残留规则（带短 TTL 缓存）"""
    if os.name != "nt":
        return {"supported": False, "allowed": True, "rule_name": "", "stale_rules": [], "message": "非 Windows 环境"}

    target_port = port
    now = time.monotonic()
    if not force_refresh:
        with _firewall_cache_lock:
            cached = _firewall_cache.get(target_port)
            if cached is not None and (now - cached[0]) < _FIREWALL_CACHE_TTL_SEC:
                return _clone_firewall_status(cached[1])

    rule_name = f"{_FIREWALL_RULE_PREFIX}{target_port}"
    try:
        res = subprocess.run(
            ["netsh", "advfirewall", "firewall", "show", "rule", f"name={rule_name}"],
            capture_output=True,
            text=True,
            encoding="gbk",
            errors="replace",
            timeout=5,
            creationflags=NO_WINDOW_FLAGS,
        )
        exists = res.returncode == 0 and rule_name.lower() in (res.stdout or "").lower()
        all_rules = _list_gab_firewall_rule_names()
        stale_rules = [r for r in all_rules if r != rule_name]
        msg = f"已放行入站端口 TCP {target_port}" if exists else f"未检测到放行规则 ({rule_name})"
        if stale_rules:
            msg += f"（检测到 {len(stale_rules)} 条旧端口残留规则）"
        result: Dict[str, Any] = {
            "supported": True,
            "allowed": exists,
            "rule_name": rule_name,
            "stale_rules": stale_rules,
            "message": msg,
        }
        with _firewall_cache_lock:
            _firewall_cache[target_port] = (time.monotonic(), _clone_firewall_status(result))
        return result
    except Exception as e:
        return {"supported": True, "allowed": False, "rule_name": rule_name, "stale_rules": [], "message": f"检测异常: {e}"}


def allow_firewall_port(port: int, cleanup_stale: bool = True) -> Dict[str, Any]:
    """添加 Windows Defender 防火墙入站放行规则，并自动清理旧端口残留规则 (需管理员权限)"""
    if os.name != "nt":
        return {"success": False, "error": "仅支持 Windows 系统"}

    rule_name = f"{_FIREWALL_RULE_PREFIX}{port}"
    cleaned_stale: List[str] = []
    try:
        if cleanup_stale:
            for old_rule in _list_gab_firewall_rule_names():
                if old_rule != rule_name and _delete_firewall_rule(old_rule):
                    cleaned_stale.append(old_rule)

        _delete_firewall_rule(rule_name)
        res = subprocess.run(
            [
                "netsh", "advfirewall", "firewall", "add", "rule",
                f"name={rule_name}",
                "dir=in",
                "action=allow",
                "protocol=TCP",
                f"localport={port}",
                "profile=any",
            ],
            capture_output=True,
            text=True,
            encoding="gbk",
            errors="replace",
            timeout=8,
            creationflags=NO_WINDOW_FLAGS,
        )
        invalidate_firewall_cache()
        if res.returncode == 0:
            extra = f"，已清理 {len(cleaned_stale)} 条旧端口规则" if cleaned_stale else ""
            return {
                "success": True,
                "message": f"已成功添加防火墙入站放行规则 (TCP {port}){extra}",
                "rule_name": rule_name,
                "cleaned_rules": cleaned_stale,
            }
        err_msg = (res.stderr or res.stdout or "").strip()
        return {"success": False, "error": f"添加防火墙规则失败 (请确认已使用管理员权限运行 GAB): {err_msg}"}
    except Exception as e:
        invalidate_firewall_cache()
        return {"success": False, "error": f"执行防火墙命令异常: {e}"}


def revoke_firewall_rules() -> Dict[str, Any]:
    """清理全部由 GAB 创建的入站放行规则 (关闭远程监听时可选回收)"""
    if os.name != "nt":
        return {"success": False, "error": "仅支持 Windows 系统"}
    removed: List[str] = []
    try:
        for rule_name in _list_gab_firewall_rule_names():
            if _delete_firewall_rule(rule_name):
                removed.append(rule_name)
        invalidate_firewall_cache()
        if removed:
            return {"success": True, "removed": removed, "message": f"已清理 {len(removed)} 条 GAB 防火墙入站规则"}
        return {"success": True, "removed": [], "message": "未发现需要清理的 GAB 防火墙规则"}
    except Exception as e:
        invalidate_firewall_cache()
        return {"success": False, "error": f"清理防火墙规则异常: {e}"}
