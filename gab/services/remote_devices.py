# -*- coding: utf-8 -*-
"""
远程已授权设备会话存储服务 (Remote Device Session Registry)
负责：
1. 持久化已授权远程设备会话（device_id / jti / 设备名 / 客户端类型 / 过期与吊销状态）
2. 支持单设备踢下线、一键吊销全部设备、登出即刻服务端失效
3. 活跃时间节流落盘，避免高频请求引发磁盘 IO 抖动
"""

from __future__ import annotations

import hashlib
import json
import secrets
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from gab.core.io_utils import write_text_atomic
from gab.core.win_utils import get_app_base_dir

_MAX_STORED_DEVICES = 128
_MAX_OBSERVED_DEVICES = 64
_TOUCH_PERSIST_INTERVAL_SEC = 60.0
_OBSERVED_CLIENT_TTL_SEC = 1800.0
_VALID_CLIENT_TYPES = {"android_app", "mobile_pwa", "web_desktop", "api_client"}
_LOOPBACK_HOSTS = {"", "127.0.0.1", "::1", "localhost", "testclient"}


def _default_devices_file() -> Path:
    return get_app_base_dir() / "data" / "remote_devices.json"


class RemoteDeviceStore:
    """线程安全的远程设备会话注册表"""

    def __init__(self, storage_path: Optional[Path] = None) -> None:
        self._lock = threading.RLock()
        self._custom_path: Optional[Path] = storage_path
        self._loaded: bool = False
        self._devices: Dict[str, Dict[str, Any]] = {}
        self._last_touch_persist: Dict[str, float] = {}
        self._observed: Dict[str, Dict[str, Any]] = {}

    def _get_path(self) -> Path:
        return self._custom_path if self._custom_path is not None else _default_devices_file()

    def set_storage_path(self, storage_path: Optional[Path]) -> None:
        """测试隔离辅助：切换存储文件并重置内存缓存"""
        with self._lock:
            self._custom_path = storage_path
            self._loaded = False
            self._devices = {}
            self._last_touch_persist = {}
            self._observed = {}

    def _ensure_loaded(self) -> None:
        if self._loaded:
            return
        self._loaded = True
        path = self._get_path()
        if not path.is_file():
            self._devices = {}
            return
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            items = raw.get("devices") if isinstance(raw, dict) else []
            loaded: Dict[str, Dict[str, Any]] = {}
            if isinstance(items, list):
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    dev_id = str(item.get("device_id") or "").strip()
                    if not dev_id:
                        continue
                    loaded[dev_id] = item
            self._devices = loaded
        except Exception:
            self._devices = {}

    def _prune_locked(self, now: float) -> None:
        # 清理已过期超过 7 天的或已吊销超过 1 天的历史记录
        stale_ids: List[str] = []
        for dev_id, rec in self._devices.items():
            exp = float(rec.get("expires_at") or 0)
            revoked = bool(rec.get("revoked", False))
            revoked_at = float(rec.get("revoked_at") or 0)
            if revoked and revoked_at > 0 and (now - revoked_at) > 86400:
                stale_ids.append(dev_id)
            elif exp > 0 and (now - exp) > 86400 * 7:
                stale_ids.append(dev_id)
        for dev_id in stale_ids:
            self._devices.pop(dev_id, None)

        if len(self._devices) > _MAX_STORED_DEVICES:
            ordered = sorted(
                self._devices.items(),
                key=lambda kv: float(kv[1].get("last_seen_at") or kv[1].get("created_at") or 0),
                reverse=True,
            )
            self._devices = dict(ordered[:_MAX_STORED_DEVICES])

    def _save_locked(self) -> None:
        path = self._get_path()
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "schema_version": 1,
                "devices": list(self._devices.values()),
            }
            write_text_atomic(path, json.dumps(payload, ensure_ascii=False, indent=2))
        except Exception:
            pass

    @staticmethod
    def _normalize_client_type(client_type: str) -> str:
        norm = (client_type or "").strip().lower()
        return norm if norm in _VALID_CLIENT_TYPES else "mobile_pwa"

    @staticmethod
    def _infer_device_name(device_name: str, client_type: str, user_agent: str) -> str:
        cleaned = (device_name or "").strip()[:64]
        if cleaned:
            return cleaned
        ua = (user_agent or "").lower()
        if client_type == "android_app":
            return "Android 客户端"
        if "android" in ua:
            return "Android 移动端浏览器"
        if "iphone" in ua or "ipad" in ua:
            return "iOS 移动端浏览器"
        if "windows" in ua:
            return "Windows 远程浏览器"
        if "macintosh" in ua or "mac os" in ua:
            return "macOS 远程浏览器"
        return "远程设备"

    def create_session(
        self,
        *,
        expires_at: int,
        client_ip: str = "",
        device_name: str = "",
        client_type: str = "mobile_pwa",
        app_version: str = "",
        user_agent: str = "",
        device_id: str = "",
    ) -> Dict[str, Any]:
        """创建或刷新指定设备 ID 的会话记录，返回 {device_id, jti, expires_at, ...}"""
        now = time.time()
        norm_type = self._normalize_client_type(client_type)
        resolved_name = self._infer_device_name(device_name, norm_type, user_agent)
        clean_app_version = (app_version or "").strip()[:32]
        clean_dev_id = (device_id or "").strip()[:40]
        if not clean_dev_id or not all(ch.isalnum() or ch in ("_", "-") for ch in clean_dev_id):
            clean_dev_id = f"dev_{secrets.token_hex(6)}"
        jti = secrets.token_hex(8)

        with self._lock:
            self._ensure_loaded()
            self._prune_locked(now)
            existing = self._devices.get(clean_dev_id)
            created_at = float(existing.get("created_at", now)) if isinstance(existing, dict) else now
            record: Dict[str, Any] = {
                "device_id": clean_dev_id,
                "jti": jti,
                "device_name": resolved_name,
                "client_type": norm_type,
                "app_version": (app_version or "").strip()[:32],
                "user_agent": (user_agent or "").strip()[:160],
                "created_at": created_at,
                "last_seen_at": now,
                "last_ip": (client_ip or "").strip()[:64],
                "expires_at": expires_at,
                "revoked": False,
                "revoked_at": 0.0,
            }
            self._devices[clean_dev_id] = record
            self._observed.pop(clean_dev_id, None)
            self._last_touch_persist[clean_dev_id] = now
            self._save_locked()
            return dict(record)

    def verify_session(self, device_id: str, jti: str, client_ip: str = "") -> Optional[Dict[str, Any]]:
        """校验设备会话是否有效且未被吊销，有效时节流刷新最近活跃时间"""
        now = time.time()
        with self._lock:
            self._ensure_loaded()
            rec = self._devices.get(device_id)
            if not rec:
                return None
            if rec.get("revoked"):
                return None
            if str(rec.get("jti") or "") != jti:
                return None
            if now > float(rec.get("expires_at") or 0):
                return None

            rec["last_seen_at"] = now
            if client_ip:
                rec["last_ip"] = client_ip.strip()[:64]
            last_saved = self._last_touch_persist.get(device_id, 0.0)
            if (now - last_saved) >= _TOUCH_PERSIST_INTERVAL_SEC:
                self._last_touch_persist[device_id] = now
                self._save_locked()
            return dict(rec)

    @staticmethod
    def _infer_ua_family(user_agent: str) -> str:
        ua = (user_agent or "").lower()
        if "android" in ua:
            return "android"
        if "iphone" in ua or "ipad" in ua:
            return "ios"
        if "windows" in ua:
            return "windows"
        if "macintosh" in ua or "mac os" in ua:
            return "macos"
        if "linux" in ua:
            return "linux"
        return "other"

    def _prune_observed_locked(self, now: float) -> None:
        stale = [
            dev_id
            for dev_id, rec in self._observed.items()
            if (now - float(rec.get("last_seen_at") or 0)) > _OBSERVED_CLIENT_TTL_SEC
        ]
        for dev_id in stale:
            self._observed.pop(dev_id, None)
        if len(self._observed) > _MAX_OBSERVED_DEVICES:
            ordered = sorted(
                self._observed.items(),
                key=lambda kv: float(kv[1].get("last_seen_at") or 0),
                reverse=True,
            )
            self._observed = dict(ordered[:_MAX_OBSERVED_DEVICES])

    def touch_observed_client(
        self,
        *,
        client_ip: str = "",
        device_name: str = "",
        client_type: str = "",
        app_version: str = "",
        user_agent: str = "",
        device_id: str = "",
    ) -> bool:
        """记录免 PIN 模式下直连的远程活动客户端（仅内存态，30 分钟不活跃自动过期）。返回是否首次识别或信息变更。"""
        clean_ip = (client_ip or "").strip()[:64]
        if clean_ip.lower() in _LOOPBACK_HOSTS:
            return False

        raw_type = (client_type or "").strip().lower()
        if raw_type in _VALID_CLIENT_TYPES:
            norm_type = raw_type
        else:
            ua_low = (user_agent or "").lower()
            norm_type = (
                "mobile_pwa"
                if any(k in ua_low for k in ("android", "iphone", "ipad", "mobile"))
                else "web_desktop"
            )
        resolved_name = self._infer_device_name(device_name, norm_type, user_agent)
        clean_app_version = (app_version or "").strip()[:32]

        clean_dev_id = (device_id or "").strip()[:40]
        if not clean_dev_id or not all(ch.isalnum() or ch in ("_", "-") for ch in clean_dev_id):
            fingerprint = f"{clean_ip}|{self._infer_ua_family(user_agent)}|{norm_type}"
            digest = hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()[:10]
            clean_dev_id = f"obs_{digest}"

        now = time.time()
        with self._lock:
            self._ensure_loaded()
            self._prune_observed_locked(now)

            # 若该设备已拥有有效令牌会话，仅更新其活跃时间而不重复建条
            token_rec = self._devices.get(clean_dev_id)
            if token_rec and not token_rec.get("revoked"):
                exp = float(token_rec.get("expires_at") or 0)
                if exp <= 0 or now <= exp:
                    token_rec["last_seen_at"] = now
                    token_rec["last_ip"] = clean_ip
                    self._observed.pop(clean_dev_id, None)
                    return False

            existing = self._observed.get(clean_dev_id)
            if existing is not None:
                effective_version = clean_app_version or str(existing.get("app_version") or "")
                changed = (
                    existing.get("last_ip") != clean_ip
                    or existing.get("device_name") != resolved_name
                    or existing.get("client_type") != norm_type
                    or existing.get("app_version") != effective_version
                )
                existing["last_seen_at"] = now
                existing["last_ip"] = clean_ip
                existing["device_name"] = resolved_name
                existing["client_type"] = norm_type
                existing["app_version"] = effective_version
                existing["user_agent"] = (user_agent or "").strip()[:160]
                return changed

            self._observed[clean_dev_id] = {
                "device_id": clean_dev_id,
                "device_name": resolved_name,
                "client_type": norm_type,
                "app_version": clean_app_version,
                "user_agent": (user_agent or "").strip()[:160],
                "created_at": now,
                "last_seen_at": now,
                "last_ip": clean_ip,
                "expires_at": 0,
                "auth_mode": "open_access",
            }
            return True

    def revoke_device(self, device_id: str) -> bool:
        """吊销指定设备，使其已签发令牌立即失效；若为免 PIN 观察记录则将其移除"""
        now = time.time()
        with self._lock:
            self._ensure_loaded()
            rec = self._devices.get(device_id)
            if rec:
                rec["revoked"] = True
                rec["revoked_at"] = now
                self._observed.pop(device_id, None)
                self._save_locked()
                return True
            if device_id in self._observed:
                self._observed.pop(device_id, None)
                return True
            return False

    def revoke_all(self, except_device_id: str = "") -> int:
        """吊销全部（或除指定设备外）已授权设备，同时清理免 PIN 观察记录，返回清理总数"""
        now = time.time()
        count = 0
        with self._lock:
            self._ensure_loaded()
            for dev_id, rec in self._devices.items():
                if except_device_id and dev_id == except_device_id:
                    continue
                if not rec.get("revoked"):
                    rec["revoked"] = True
                    rec["revoked_at"] = now
                    count += 1
            if count > 0:
                self._save_locked()
            observed_keys = [
                dev_id for dev_id in list(self._observed.keys())
                if not (except_device_id and dev_id == except_device_id)
            ]
            for dev_id in observed_keys:
                self._observed.pop(dev_id, None)
                count += 1
        return count

    def list_devices(self, current_device_id: str = "", include_revoked: bool = False) -> List[Dict[str, Any]]:
        """列出已授权设备会话与免 PIN 活动远程客户端（按最近活跃降序）"""
        now = time.time()
        result: List[Dict[str, Any]] = []
        active_token_ids: set[str] = set()
        with self._lock:
            self._ensure_loaded()
            self._prune_observed_locked(now)
            for rec in self._devices.values():
                revoked = bool(rec.get("revoked", False))
                exp = float(rec.get("expires_at") or 0)
                expired = exp > 0 and now > exp
                if not include_revoked and (revoked or expired):
                    continue
                dev_id = str(rec.get("device_id") or "")
                if not revoked and not expired:
                    active_token_ids.add(dev_id)
                result.append({
                    "device_id": dev_id,
                    "device_name": rec.get("device_name", "远程设备"),
                    "client_type": rec.get("client_type", "mobile_pwa"),
                    "app_version": rec.get("app_version", ""),
                    "created_at": rec.get("created_at", 0.0),
                    "last_seen_at": rec.get("last_seen_at", 0.0),
                    "last_ip": rec.get("last_ip", ""),
                    "expires_at": int(exp),
                    "auth_mode": "token",
                    "revoked": revoked,
                    "expired": expired,
                    "is_current": bool(current_device_id and dev_id == current_device_id),
                })

            for dev_id, rec in self._observed.items():
                if dev_id in active_token_ids:
                    continue
                result.append({
                    "device_id": dev_id,
                    "device_name": rec.get("device_name", "远程设备"),
                    "client_type": rec.get("client_type", "mobile_pwa"),
                    "app_version": rec.get("app_version", ""),
                    "created_at": rec.get("created_at", 0.0),
                    "last_seen_at": rec.get("last_seen_at", 0.0),
                    "last_ip": rec.get("last_ip", ""),
                    "expires_at": 0,
                    "auth_mode": "open_access",
                    "revoked": False,
                    "expired": False,
                    "is_current": bool(current_device_id and dev_id == current_device_id),
                })
        result.sort(key=lambda item: float(item.get("last_seen_at") or 0), reverse=True)
        return result


remote_device_store = RemoteDeviceStore()
