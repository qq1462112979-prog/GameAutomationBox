# -*- coding: utf-8 -*-
"""
安卓端与远程访问服务 (Remote Access, Auth, LAN Discovery & Pure-Python QR SVG)
负责：
1. 判断请求来源是本机回环 (127.0.0.1/localhost) 还是局域网/异地远程请求
2. 基于 HMAC-SHA256 的远程访问口令认证、一次性 5 分钟扫码配对码、防爆破限流
3. 自动探测本机活跃局域网 / Tailscale / ZeroTier IP 地址
4. 零外部依赖纯 Python QR Code SVG 生成器 (Byte 模式 UTF-8, ECC Level M, Version 1~10)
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

from gab.core.config import config_manager
from gab.core.win_utils import NO_WINDOW_FLAGS


# -------------------------------------------------------------------------
# 1. 纯 Python QR Code SVG 生成器 (ISO/IEC 18004, ECC-M, Versions 1..10)
# -------------------------------------------------------------------------
_QR_GF_EXP = [0] * 512
_QR_GF_LOG = [0] * 256
_x = 1
for _i in range(255):
    _QR_GF_EXP[_i] = _x
    _QR_GF_LOG[_x] = _i
    _x <<= 1
    if _x & 0x100:
        _x ^= 0x11D
for _i in range(255, 512):
    _QR_GF_EXP[_i] = _QR_GF_EXP[_i - 255]


def _gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _QR_GF_EXP[_QR_GF_LOG[a] + _QR_GF_LOG[b]]


def _rs_generator(degree: int) -> List[int]:
    poly = [1]
    for i in range(degree):
        root = _QR_GF_EXP[i]
        nxt = [0] * (len(poly) + 1)
        for j, c in enumerate(poly):
            nxt[j] ^= c
            nxt[j + 1] ^= _gf_mul(c, root)
        poly = nxt
    return poly


def _rs_encode(data: List[int], ec_len: int) -> List[int]:
    gen = _rs_generator(ec_len)
    buf = list(data) + [0] * ec_len
    for i in range(len(data)):
        coef = buf[i]
        if coef != 0:
            for j in range(1, len(gen)):
                buf[i + j] ^= _gf_mul(gen[j], coef)
    return buf[len(data):]


# Version -> (total_data_cw, ec_cw_per_block, g1_blocks, g1_dc, g2_blocks, g2_dc, align_coords)
_QR_M_SPECS: Dict[int, Tuple[int, int, int, int, int, int, List[int]]] = {
    1: (16, 10, 1, 16, 0, 0, []),
    2: (28, 16, 1, 28, 0, 0, [6, 18]),
    3: (44, 26, 1, 44, 0, 0, [6, 22]),
    4: (64, 18, 2, 32, 0, 0, [6, 26]),
    5: (86, 24, 2, 43, 0, 0, [6, 30]),
    6: (108, 16, 4, 27, 0, 0, [6, 34]),
    7: (124, 18, 4, 31, 0, 0, [6, 22, 38]),
    8: (154, 22, 2, 38, 2, 39, [6, 24, 42]),
    9: (182, 22, 3, 36, 2, 37, [6, 26, 46]),
    10: (216, 26, 4, 43, 1, 44, [6, 28, 50]),
}

_QR_VERSION_INFO_BITS: Dict[int, int] = {
    7: 0x07C94,
    8: 0x085BC,
    9: 0x09A99,
    10: 0x0A4D3,
}

# Format info precomputed for ECC-M (bits 00) + mask 0..7 (BCH(15,5) ^ 0x5412)
_QR_FORMAT_M_BITS = [
    0x5412,
    0x5125,
    0x5E7C,
    0x5B4B,
    0x45F9,
    0x40CE,
    0x4F97,
    0x4AA0,
]


def encode_qr_matrix(text: str) -> List[List[bool]]:
    """将文本编码为二维布尔矩阵 (True=深色模块, False=浅色模块)"""
    raw = text.encode("utf-8")
    version = None
    for v in range(1, 11):
        total_dc = _QR_M_SPECS[v][0]
        count_bits = 8 if v <= 9 else 16
        avail_bytes = (total_dc * 8 - 4 - count_bits) // 8
        if len(raw) <= avail_bytes:
            version = v
            break
    if version is None:
        raise ValueError(f"二维码内容过长 ({len(raw)} 字节)，超出支持上限")

    total_dc, ec_per_blk, g1_cnt, g1_dc, g2_cnt, g2_dc, align_coords = _QR_M_SPECS[version]
    count_bits = 8 if version <= 9 else 16

    # 1. 构建数据位流 (Byte mode: 0100)
    bits: List[int] = [0, 1, 0, 0]
    for shift in range(count_bits - 1, -1, -1):
        bits.append((len(raw) >> shift) & 1)
    for b in raw:
        for shift in range(7, -1, -1):
            bits.append((b >> shift) & 1)

    max_bits = total_dc * 8
    term_len = min(4, max_bits - len(bits))
    bits.extend([0] * term_len)
    while len(bits) % 8 != 0:
        bits.append(0)

    data_cw: List[int] = []
    for i in range(0, len(bits), 8):
        byte_val = 0
        for bit in bits[i:i + 8]:
            byte_val = (byte_val << 1) | bit
        data_cw.append(byte_val)

    pad_bytes = (0xEC, 0x11)
    pad_idx = 0
    while len(data_cw) < total_dc:
        data_cw.append(pad_bytes[pad_idx % 2])
        pad_idx += 1

    # 2. 分块并计算 Reed-Solomon 纠错码字
    data_blocks: List[List[int]] = []
    ec_blocks: List[List[int]] = []
    offset = 0
    for _ in range(g1_cnt):
        blk = data_cw[offset:offset + g1_dc]
        offset += g1_dc
        data_blocks.append(blk)
        ec_blocks.append(_rs_encode(blk, ec_per_blk))
    for _ in range(g2_cnt):
        blk = data_cw[offset:offset + g2_dc]
        offset += g2_dc
        data_blocks.append(blk)
        ec_blocks.append(_rs_encode(blk, ec_per_blk))

    # 3. 交织数据码字与纠错码字
    final_cw: List[int] = []
    max_dc = max(len(b) for b in data_blocks)
    for i in range(max_dc):
        for blk in data_blocks:
            if i < len(blk):
                final_cw.append(blk[i])
    for i in range(ec_per_blk):
        for blk in ec_blocks:
            final_cw.append(blk[i])

    # 4. 构造功能区矩阵
    size = 17 + 4 * version
    modules = [[False] * size for _ in range(size)]
    is_func = [[False] * size for _ in range(size)]

    def set_func(r: int, c: int, val: bool):
        modules[r][c] = val
        is_func[r][c] = True

    def draw_finder(top: int, left: int):
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                r, c = top + dr, left + dc
                if 0 <= r < size and 0 <= c < size:
                    is_dark = (
                        0 <= dr <= 6 and 0 <= dc <= 6
                        and (dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4))
                    )
                    set_func(r, c, is_dark)

    draw_finder(0, 0)
    draw_finder(0, size - 7)
    draw_finder(size - 7, 0)

    # 校正图形 (Alignment patterns)
    for ar in align_coords:
        for ac in align_coords:
            if (ar <= 8 and ac <= 8) or (ar <= 8 and ac >= size - 9) or (ar >= size - 9 and ac <= 8):
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    is_dark = (abs(dr) == 2 or abs(dc) == 2 or (dr == 0 and dc == 0))
                    set_func(ar + dr, ac + dc, is_dark)

    # 定位时序线 (Timing patterns)
    for i in range(8, size - 8):
        val = (i % 2 == 0)
        if not is_func[6][i]:
            set_func(6, i, val)
        if not is_func[i][6]:
            set_func(i, 6, val)

    # 保留格式信息区与暗模块
    set_func(size - 8, 8, True)
    for i in range(9):
        if not is_func[8][i]:
            set_func(8, i, False)
        if not is_func[i][8]:
            set_func(i, 8, False)
    for i in range(8):
        if not is_func[8][size - 1 - i]:
            set_func(8, size - 1 - i, False)
    for i in range(7):
        if not is_func[size - 1 - i][8]:
            set_func(size - 1 - i, 8, False)

    # 版本信息 (Version >= 7)
    if version >= 7:
        vbits = _QR_VERSION_INFO_BITS[version]
        for i in range(18):
            bit = bool((vbits >> i) & 1)
            r = i // 3
            c = size - 11 + (i % 3)
            set_func(r, c, bit)
            set_func(c, r, bit)

    # 5. 蛇形填充数据位流
    stream_bits: List[bool] = []
    for cw in final_cw:
        for shift in range(7, -1, -1):
            stream_bits.append(bool((cw >> shift) & 1))

    bit_idx = 0
    col = size - 1
    upward = True
    while col > 0:
        if col == 6:
            col -= 1
        row_range = range(size - 1, -1, -1) if upward else range(size)
        for row in row_range:
            for dc in (0, -1):
                c = col + dc
                if not is_func[row][c]:
                    if bit_idx < len(stream_bits):
                        modules[row][c] = stream_bits[bit_idx]
                        bit_idx += 1
                    else:
                        modules[row][c] = False
        upward = not upward
        col -= 2

    # 6. 评估 8 种掩码并选择罚分最低者
    def apply_mask_and_format(mask_id: int) -> List[List[bool]]:
        mat = [row[:] for row in modules]
        for r in range(size):
            for c in range(size):
                if is_func[r][c]:
                    continue
                if mask_id == 0:
                    inv = (r + c) % 2 == 0
                elif mask_id == 1:
                    inv = r % 2 == 0
                elif mask_id == 2:
                    inv = c % 3 == 0
                elif mask_id == 3:
                    inv = (r + c) % 3 == 0
                elif mask_id == 4:
                    inv = (r // 2 + c // 3) % 2 == 0
                elif mask_id == 5:
                    inv = ((r * c) % 2) + ((r * c) % 3) == 0
                elif mask_id == 6:
                    inv = (((r * c) % 2) + ((r * c) % 3)) % 2 == 0
                else:
                    inv = (((r + c) % 2) + ((r * c) % 3)) % 2 == 0
                if inv:
                    mat[r][c] = not mat[r][c]

        fmt = _QR_FORMAT_M_BITS[mask_id]
        # 左上角格式信息
        for i in range(6):
            mat[8][i] = bool((fmt >> (14 - i)) & 1)
        mat[8][7] = bool((fmt >> 8) & 1)
        mat[8][8] = bool((fmt >> 7) & 1)
        mat[7][8] = bool((fmt >> 6) & 1)
        for i in range(9, 15):
            mat[14 - i][8] = bool((fmt >> (14 - i)) & 1)
        # 右上角 & 左下角格式信息
        for i in range(8):
            mat[8][size - 1 - i] = bool((fmt >> i) & 1)
        for i in range(7):
            mat[size - 1 - i][8] = bool((fmt >> (14 - i)) & 1)
        return mat

    def penalty_score(mat: List[List[bool]]) -> int:
        score = 0
        # Rule 1: runs of 5+
        for r in range(size):
            run_col = mat[r][0]
            run_len = 1
            for c in range(1, size):
                if mat[r][c] == run_col:
                    run_len += 1
                else:
                    if run_len >= 5:
                        score += 3 + (run_len - 5)
                    run_col = mat[r][c]
                    run_len = 1
            if run_len >= 5:
                score += 3 + (run_len - 5)
        for c in range(size):
            run_col = mat[0][c]
            run_len = 1
            for r in range(1, size):
                if mat[r][c] == run_col:
                    run_len += 1
                else:
                    if run_len >= 5:
                        score += 3 + (run_len - 5)
                    run_col = mat[r][c]
                    run_len = 1
            if run_len >= 5:
                score += 3 + (run_len - 5)

        # Rule 2: 2x2 blocks
        for r in range(size - 1):
            for c in range(size - 1):
                v = mat[r][c]
                if v == mat[r][c + 1] == mat[r + 1][c] == mat[r + 1][c + 1]:
                    score += 3

        # Rule 3: finder-like patterns
        pat1 = [True, False, True, True, True, False, True, False, False, False, False]
        pat2 = [False, False, False, False, True, False, True, True, True, False, True]
        for r in range(size):
            row = mat[r]
            for c in range(size - 10):
                seg = row[c:c + 11]
                if seg == pat1 or seg == pat2:
                    score += 40
        for c in range(size):
            for r in range(size - 10):
                seg = [mat[r + k][c] for k in range(11)]
                if seg == pat1 or seg == pat2:
                    score += 40

        # Rule 4: dark ratio
        dark = sum(1 for r in mat for cell in r if cell)
        pct = (dark * 100) / (size * size)
        k = int(abs(pct - 50) // 5)
        score += k * 10
        return score

    best_mat = None
    best_score = 10**9
    for mid in range(8):
        cand = apply_mask_and_format(mid)
        sc = penalty_score(cand)
        if sc < best_score:
            best_score = sc
            best_mat = cand

    return best_mat if best_mat is not None else apply_mask_and_format(0)


def generate_qr_svg(text: str, pixel_size: int = 220, border: int = 2) -> str:
    """生成高对比度矢量二维码 SVG 字符串"""
    mat = encode_qr_matrix(text)
    n = len(mat)
    vb = n + border * 2
    rects = []
    for r in range(n):
        c = 0
        while c < n:
            if mat[r][c]:
                start = c
                while c < n and mat[r][c]:
                    c += 1
                rects.append(f'<rect x="{start + border}" y="{r + border}" width="{c - start}" height="1"/>')
            else:
                c += 1
    path_body = "".join(rects)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {vb} {vb}" '
        f'width="{pixel_size}" height="{pixel_size}" shape-rendering="crispEdges">'
        f'<rect width="{vb}" height="{vb}" fill="#ffffff"/>'
        f'<g fill="#0b0f19">{path_body}</g>'
        f'</svg>'
    )


# -------------------------------------------------------------------------
# 2. 局域网 / 异地组网 IP 探测与 Windows 防火墙助手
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
