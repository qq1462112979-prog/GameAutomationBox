# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 在线适配器目录服务 (Adapter Catalog Service)

核心职责：
1. 通过静态 URL（raw.githubusercontent.com / CDN + 镜像加速）拉取上游 index.json，零 REST API 限流消耗；
2. 维护本地索引缓存（ETag + 30 分钟 TTL），离线可浏览上次缓存目录；
3. 校验 sha256、AdapterSpec 契约与 min_gab_version 兼容性，安全安装/升级/卸载适配器至
   data/adapters/catalog/（Layer 1），绝不覆盖用户手工编辑层 data/adapters/（Layer 2）。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import yaml

from gab.adapters.registry import (
    AdapterRegistry,
    CATALOG_MANIFEST_FILENAME,
    TEMPLATE_FILENAME,
    _SAFE_ADAPTER_FILE_SLUG_RE,
    _adapter_file_slug,
    adapter_registry,
)
from gab.adapters.schema import AdapterSpec, is_valid_adapter_id
from gab.core.config import config_manager
from gab.core.io_utils import read_app_package_version, write_text_atomic
from gab.core.win_utils import get_resource_root
from gab.services.github_release_client import get_network_config, github_get, is_newer_version

DEFAULT_ADAPTER_CATALOG_REPO = "qq1462112979-prog/GameAutomationBox-Adapters"
DEFAULT_ADAPTER_CATALOG_URL = (
    f"https://raw.githubusercontent.com/{DEFAULT_ADAPTER_CATALOG_REPO}/main/index.json"
)
CATALOG_INDEX_CACHE_FILENAME = ".index_cache.json"
CATALOG_CACHE_TTL_SEC = 1800.0
_SEMVER_RE = re.compile(r"^v?(\d+(?:\.\d+)*)")


def _parse_version_tuple(raw: str) -> Optional[Tuple[int, ...]]:
    m = _SEMVER_RE.match((raw or "").strip())
    if not m:
        return None
    return tuple(int(part) for part in m.group(1).split("."))


def is_gab_version_compatible(current_version: str, min_gab_version: str) -> bool:
    """判定当前 GAB 版本是否满足适配器声明的 min_gab_version 要求"""
    req = (min_gab_version or "").strip()
    if not req:
        return True
    cur_t = _parse_version_tuple(current_version)
    req_t = _parse_version_tuple(req)
    if cur_t is None or req_t is None:
        return True
    max_len = max(len(cur_t), len(req_t))
    cur_pad = cur_t + (0,) * (max_len - len(cur_t))
    req_pad = req_t + (0,) * (max_len - len(req_t))
    return cur_pad >= req_pad


def _validate_catalog_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    if not url:
        return DEFAULT_ADAPTER_CATALOG_URL
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
        raise ValueError("适配器目录 URL 仅支持合法的 http:// 或 https:// 地址")
    return url


def _build_static_fetch_attempts(url: str, mirror_prefix: str) -> List[Tuple[str, str]]:
    """对 GitHub 静态资源优先走加速镜像，失败自动回退直连"""
    clean_url = (url or "").strip()
    attempts: List[Tuple[str, str]] = []
    if mirror_prefix and (
        clean_url.startswith("https://raw.githubusercontent.com/")
        or clean_url.startswith("https://github.com/")
    ):
        attempts.append(("mirror", f"{mirror_prefix}{clean_url}"))
    attempts.append(("direct", clean_url))
    return attempts


def _fetch_static_text(
    url: str,
    net_cfg: Dict[str, Any],
    *,
    etag: str = "",
    timeout: int = 12,
) -> Dict[str, Any]:
    """静态拉取文本资源（支持 ETag 304 与镜像自动回退）"""
    proxies = net_cfg.get("proxies") or {}
    mirror_prefix = str(net_cfg.get("mirror_prefix") or "").strip()
    attempts = _build_static_fetch_attempts(url, mirror_prefix)
    headers = {"User-Agent": "GameAutomationBox/1.0"}
    if etag:
        headers["If-None-Match"] = etag

    last_err = ""
    for mode, target_url in attempts:
        try:
            resp = github_get(target_url, headers, proxies, timeout=timeout)
            if resp.status_code == 304:
                return {"not_modified": True, "text": "", "etag": etag, "source_mode": mode}
            if resp.status_code == 200:
                resp_headers = getattr(resp, "headers", None) or {}
                new_etag = str(resp_headers.get("ETag") or resp_headers.get("etag") or "").strip()
                return {
                    "not_modified": False,
                    "text": resp.text,
                    "etag": new_etag,
                    "source_mode": mode,
                }
            last_err = f"HTTP {resp.status_code} ({mode})"
        except Exception as exc:
            last_err = f"{mode}: {exc}"

    raise RuntimeError(f"无法获取远端资源: {last_err or '未知网络错误'}")


class AdapterCatalogService:
    """在线适配器目录抓取、缓存、校验与三层安装管理器"""

    def __init__(self, registry: Optional[AdapterRegistry] = None):
        self._lock = threading.RLock()
        self._registry = registry or adapter_registry

    def _catalog_dir(self) -> Path:
        target = self._registry.catalog_specs_dir
        if target is None:
            target = self._registry._writable_specs_dir / "catalog"
        target.mkdir(parents=True, exist_ok=True)
        return target

    def _cache_path(self) -> Path:
        return self._catalog_dir() / CATALOG_INDEX_CACHE_FILENAME

    def _manifest_path(self) -> Path:
        return self._catalog_dir() / CATALOG_MANIFEST_FILENAME

    def get_catalog_url(self) -> str:
        raw = ""
        try:
            raw = (getattr(config_manager.config.settings, "adapter_catalog_url", "") or "").strip()
        except Exception:
            raw = ""
        return _validate_catalog_url(raw) if raw else DEFAULT_ADAPTER_CATALOG_URL

    def _read_index_cache(self) -> Optional[Dict[str, Any]]:
        path = self._cache_path()
        if not path.is_file():
            return None
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and isinstance(data.get("index"), dict):
                return data
        except Exception:
            pass
        return None

    def _write_index_cache(self, url: str, etag: str, index_data: Dict[str, Any]) -> None:
        payload = {
            "url": url,
            "etag": etag,
            "fetched_at": time.time(),
            "index": index_data,
        }
        write_text_atomic(self._cache_path(), json.dumps(payload, ensure_ascii=False, indent=2))

    def _read_manifest(self) -> Dict[str, Any]:
        path = self._manifest_path()
        if path.is_file():
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(data, dict) and isinstance(data.get("adapters"), dict):
                    return data
            except Exception:
                pass
        return {"version": 1, "adapters": {}}

    def _write_manifest(self, manifest: Dict[str, Any]) -> None:
        write_text_atomic(self._manifest_path(), json.dumps(manifest, ensure_ascii=False, indent=2))

    def _load_index(self, *, force_refresh: bool = False) -> Tuple[Dict[str, Any], Dict[str, Any]]:
        """加载目录 index.json，返回 (index_dict, meta_dict)"""
        catalog_url = self.get_catalog_url()
        cached = self._read_index_cache()
        same_url_cache = cached if (cached and cached.get("url") == catalog_url) else None
        now = time.time()

        if (
            not force_refresh
            and same_url_cache is not None
            and (now - float(same_url_cache.get("fetched_at") or 0.0)) < CATALOG_CACHE_TTL_SEC
        ):
            return same_url_cache["index"], {
                "catalog_url": catalog_url,
                "cached": True,
                "stale": False,
                "fetched_at": float(same_url_cache.get("fetched_at") or 0.0),
                "source_mode": "cache",
                "warning": "",
            }

        net_cfg = get_network_config()
        cached_etag = str(same_url_cache.get("etag") or "") if (same_url_cache and not force_refresh) else ""
        try:
            fetched = _fetch_static_text(catalog_url, net_cfg, etag=cached_etag, timeout=12)
            if fetched.get("not_modified") and same_url_cache is not None:
                self._write_index_cache(catalog_url, cached_etag, same_url_cache["index"])
                return same_url_cache["index"], {
                    "catalog_url": catalog_url,
                    "cached": True,
                    "stale": False,
                    "fetched_at": time.time(),
                    "source_mode": fetched.get("source_mode", "direct"),
                    "warning": "",
                }

            parsed = json.loads(str(fetched.get("text") or ""))
            if not isinstance(parsed, dict) or not isinstance(parsed.get("adapters"), list):
                raise ValueError("目录索引 index.json 格式无效：缺少 adapters 数组")
            new_etag = str(fetched.get("etag") or "")
            self._write_index_cache(catalog_url, new_etag, parsed)
            return parsed, {
                "catalog_url": catalog_url,
                "cached": False,
                "stale": False,
                "fetched_at": time.time(),
                "source_mode": fetched.get("source_mode", "direct"),
                "warning": "",
            }
        except Exception as exc:
            if same_url_cache is not None:
                return same_url_cache["index"], {
                    "catalog_url": catalog_url,
                    "cached": True,
                    "stale": True,
                    "fetched_at": float(same_url_cache.get("fetched_at") or 0.0),
                    "source_mode": "stale_cache",
                    "warning": f"远端目录拉取失败，已展示本地缓存：{exc}",
                }
            raise

    def list_catalog_adapters(self, *, force_refresh: bool = False) -> Dict[str, Any]:
        """拉取并合并本地三层状态的在线适配器目录"""
        with self._lock:
            index_data, meta = self._load_index(force_refresh=force_refresh)
            current_gab_ver = read_app_package_version(get_resource_root(), fallback="0.0.0")
            items: List[Dict[str, Any]] = []
            for raw in index_data.get("adapters", []):
                if not isinstance(raw, dict):
                    continue
                aid = str(raw.get("adapter_id") or "").strip()
                if not aid or aid == "generic" or not is_valid_adapter_id(aid):
                    continue
                remote_version = str(raw.get("version") or "1.0.0").strip()
                remote_sha = str(raw.get("sha256") or "").strip().lower()
                min_gab_ver = str(raw.get("min_gab_version") or "").strip()
                compatible = is_gab_version_compatible(current_gab_ver, min_gab_ver)
                layer_state = self._registry.get_layer_state(aid)

                has_catalog = bool(layer_state.get("has_catalog"))
                has_local_override = bool(layer_state.get("has_local_override"))
                installed_version = str(layer_state.get("catalog_version") or "")
                installed_sha = str(layer_state.get("catalog_sha256") or "").lower()

                update_available = False
                if has_catalog:
                    if is_newer_version(installed_version, remote_version):
                        update_available = True
                    elif remote_sha and installed_sha and remote_sha != installed_sha:
                        update_available = True

                if not compatible:
                    status = "incompatible"
                elif has_local_override:
                    status = "overridden_locally"
                elif has_catalog and update_available:
                    status = "update_available"
                elif has_catalog:
                    status = "installed"
                else:
                    status = "not_installed"

                items.append({
                    "adapter_id": aid,
                    "name": str(raw.get("name") or aid),
                    "version": remote_version,
                    "author": str(raw.get("author") or "GAB"),
                    "description": str(raw.get("description") or ""),
                    "min_gab_version": min_gab_ver,
                    "compatible": compatible,
                    "tags": [str(t) for t in (raw.get("tags") or []) if str(t).strip()],
                    "github_repo": str(raw.get("github_repo") or ""),
                    "update_method": str(raw.get("update_method") or "github_release"),
                    "installable": bool(raw.get("installable") and str(raw.get("github_repo") or "").strip()),
                    "default_install_folder": str(raw.get("default_install_folder") or ""),
                    "install_notes": str(raw.get("install_notes") or ""),
                    "execution_mode": str(raw.get("execution_mode") or "cli"),
                    "takeover_mode": str(raw.get("takeover_mode") or "auto"),
                    "path": str(raw.get("path") or f"adapters/{aid}.yml"),
                    "download_url": str(raw.get("download_url") or ""),
                    "sha256": remote_sha,
                    "status": status,
                    "installed_version": installed_version,
                    "has_catalog": has_catalog,
                    "has_local_override": has_local_override,
                    "update_available": update_available,
                })

            return {
                "success": True,
                "catalog_url": meta["catalog_url"],
                "catalog_version": int(index_data.get("catalog_version") or 1),
                "generated_at": str(index_data.get("generated_at") or ""),
                "current_gab_version": current_gab_ver,
                "cached": bool(meta["cached"]),
                "stale": bool(meta["stale"]),
                "fetched_at": float(meta["fetched_at"]),
                "source_mode": str(meta["source_mode"]),
                "warning": str(meta["warning"]),
                "adapters": items,
            }

    def _resolve_entry_download_url(self, catalog_url: str, entry: Dict[str, Any]) -> str:
        explicit = str(entry.get("download_url") or "").strip()
        if explicit:
            parsed = urllib.parse.urlparse(explicit)
            if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
                raise ValueError("适配器下载地址协议非法")
            return explicit
        rel_path = str(entry.get("path") or "").strip().lstrip("/")
        if not rel_path or ".." in Path(rel_path).parts:
            raise ValueError(f"非法的适配器相对路径: {rel_path}")
        return urllib.parse.urljoin(catalog_url, rel_path)

    def install_catalog_adapter(
        self,
        adapter_id: str,
        *,
        force_refresh: bool = False,
    ) -> Dict[str, Any]:
        """从在线目录拉取、校验并安装/升级单个适配器到 Layer 1 (data/adapters/catalog/)"""
        clean_aid = (adapter_id or "").strip()
        if not clean_aid or clean_aid == "generic" or not is_valid_adapter_id(clean_aid):
            return {"success": False, "error": f"非法的适配器 ID: {adapter_id}"}

        with self._lock:
            try:
                catalog = self.list_catalog_adapters(force_refresh=force_refresh)
            except Exception as exc:
                return {"success": False, "error": f"读取在线适配器目录失败: {exc}"}

            entry = next(
                (item for item in catalog["adapters"] if item["adapter_id"] == clean_aid),
                None,
            )
            if entry is None:
                return {"success": False, "error": f"在线目录中未找到适配器: {clean_aid}"}

            if not entry.get("compatible", True):
                return {
                    "success": False,
                    "error": (
                        f"适配器 [{entry['name']}] 要求 GAB >= {entry['min_gab_version']}，"
                        f"当前版本为 {catalog['current_gab_version']}"
                    ),
                }

            try:
                download_url = self._resolve_entry_download_url(catalog["catalog_url"], entry)
                net_cfg = get_network_config()
                fetched = _fetch_static_text(download_url, net_cfg, timeout=15)
                raw_yaml = str(fetched.get("text") or "")
            except Exception as exc:
                return {"success": False, "error": f"下载适配器 [{clean_aid}] 失败: {exc}"}

            expected_sha = str(entry.get("sha256") or "").strip().lower()
            actual_sha = hashlib.sha256(raw_yaml.encode("utf-8")).hexdigest().lower()
            if expected_sha and actual_sha != expected_sha:
                return {
                    "success": False,
                    "error": f"适配器 [{clean_aid}] SHA256 校验失败（期望 {expected_sha[:12]}，实际 {actual_sha[:12]}）",
                }

            try:
                parsed = yaml.safe_load(raw_yaml)
                if not isinstance(parsed, dict):
                    return {"success": False, "error": "远端 YAML 内容不是合法的映射结构"}
                if str(parsed.get("adapter_id") or "").strip() != clean_aid:
                    return {
                        "success": False,
                        "error": f"远端 YAML 内 adapter_id ({parsed.get('adapter_id')}) 与目标 ({clean_aid}) 不一致",
                    }
                spec = AdapterSpec(**parsed)
            except Exception as exc:
                return {"success": False, "error": f"远端适配器契约校验失败: {exc}"}

            safe_slug = _adapter_file_slug(spec.adapter_id)
            if (
                not safe_slug
                or not _SAFE_ADAPTER_FILE_SLUG_RE.fullmatch(safe_slug)
                or f"{safe_slug}.yml".lower() == TEMPLATE_FILENAME.lower()
            ):
                return {"success": False, "error": f"无法为适配器生成安全文件名: {spec.adapter_id}"}

            catalog_dir = self._catalog_dir().resolve()
            dest_path = (catalog_dir / f"{safe_slug}.yml").resolve()
            if dest_path.parent != catalog_dir:
                return {"success": False, "error": "适配器目标路径越界"}

            write_text_atomic(dest_path, raw_yaml)
            manifest = self._read_manifest()
            manifest["adapters"][spec.adapter_id] = {
                "adapter_id": spec.adapter_id,
                "version": spec.version,
                "sha256": actual_sha,
                "file": dest_path.name,
                "source_url": download_url,
                "installed_at": datetime.now().isoformat(timespec="seconds"),
            }
            self._write_manifest(manifest)
            self._registry.reload()

            layer_state = self._registry.get_layer_state(spec.adapter_id)
            overridden_locally = bool(layer_state.get("has_local_override"))
            detail = self._registry.get_adapter_detail(spec.adapter_id)
            msg = (
                f"已更新上游目录适配器 [{spec.name}] v{spec.version}（当前仍优先使用你的本地覆写版本）"
                if overridden_locally
                else f"已安装适配器 [{spec.name}] v{spec.version} 并即时生效"
            )
            return {
                "success": True,
                "message": msg,
                "adapter_id": spec.adapter_id,
                "version": spec.version,
                "sha256": actual_sha,
                "overridden_locally": overridden_locally,
                "adapter": detail,
            }

    def uninstall_catalog_adapter(self, adapter_id: str) -> Dict[str, Any]:
        """卸载 Layer 1 (data/adapters/catalog/) 中的目录适配器（不动用户本地覆写与第三方工具目录）"""
        clean_aid = (adapter_id or "").strip()
        if not clean_aid or clean_aid == "generic":
            return {"success": False, "error": "内置通用适配器不可卸载"}

        with self._lock:
            safe_slug = _adapter_file_slug(clean_aid)
            catalog_dir = self._catalog_dir().resolve()
            removed = False
            for ext in (".yml", ".yaml"):
                candidate = (catalog_dir / f"{safe_slug}{ext}").resolve()
                if candidate.parent == catalog_dir and candidate.is_file():
                    os.remove(candidate)
                    removed = True

            manifest = self._read_manifest()
            if clean_aid in manifest.get("adapters", {}):
                manifest["adapters"].pop(clean_aid, None)
                self._write_manifest(manifest)
                removed = True

            if not removed:
                return {"success": False, "error": f"目录中未安装适配器: {clean_aid}"}

            self._registry.reload()
            return {
                "success": True,
                "adapter_id": clean_aid,
                "message": f"已卸载在线目录适配器 [{clean_aid}]",
            }


def build_adapter_catalog_index(
    adapters_dir: Path,
    *,
    path_prefix: str = "adapters",
    generated_at: str = "",
) -> Dict[str, Any]:
    """校验目录内全部适配器 YAML 并构建静态目录索引 index.json（Single Source of Truth）"""
    if not adapters_dir.is_dir():
        raise ValueError(f"适配器目录不存在: {adapters_dir}")

    yaml_files = sorted(
        list(adapters_dir.glob("*.yml")) + list(adapters_dir.glob("*.yaml")),
        key=lambda p: p.name.lower(),
    )
    entries: List[Dict[str, Any]] = []
    seen_ids: Dict[str, str] = {}
    seen_slugs: Dict[str, str] = {}

    for yml_path in yaml_files:
        if yml_path.name.lower() == TEMPLATE_FILENAME.lower():
            continue
        raw_text = yml_path.read_text(encoding="utf-8")
        parsed = yaml.safe_load(raw_text)
        if not isinstance(parsed, dict):
            raise ValueError(f"{yml_path.name}: YAML 顶层必须是字典映射")

        spec = AdapterSpec(**parsed)
        if spec.adapter_id == "generic":
            raise ValueError(f"{yml_path.name}: 禁止使用保留 adapter_id 'generic'")
        if spec.adapter_id in seen_ids:
            raise ValueError(
                f"{yml_path.name}: 重复的 adapter_id '{spec.adapter_id}'（已存在于 {seen_ids[spec.adapter_id]}）"
            )
        seen_ids[spec.adapter_id] = yml_path.name

        slug = _adapter_file_slug(spec.adapter_id)
        if not _SAFE_ADAPTER_FILE_SLUG_RE.fullmatch(slug):
            raise ValueError(f"{yml_path.name}: adapter_id '{spec.adapter_id}' 无法生成合法文件名")
        if slug in seen_slugs:
            raise ValueError(f"{yml_path.name}: 文件名 slug '{slug}' 与 {seen_slugs[slug]} 冲突")
        seen_slugs[slug] = yml_path.name

        sha256_hex = hashlib.sha256(raw_text.encode("utf-8")).hexdigest().lower()
        clean_prefix = path_prefix.strip().strip("/")
        rel_path = f"{clean_prefix}/{yml_path.name}" if clean_prefix else yml_path.name

        entries.append({
            "adapter_id": spec.adapter_id,
            "name": spec.name,
            "version": spec.version,
            "author": spec.author,
            "description": spec.description,
            "min_gab_version": spec.min_gab_version,
            "tags": list(spec.tags or []),
            "github_repo": spec.versioning.github_repo,
            "update_method": spec.versioning.update_method,
            "installable": bool(spec.versioning.installable and spec.versioning.github_repo.strip()),
            "default_install_folder": spec.versioning.default_install_folder,
            "install_notes": spec.versioning.install_notes,
            "execution_mode": spec.runtime.execution_mode,
            "takeover_mode": spec.runtime.takeover_mode,
            "path": rel_path,
            "sha256": sha256_hex,
        })

    entries.sort(key=lambda item: (item["adapter_id"].lower(), item["name"].lower()))
    timestamp = generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "catalog_version": 1,
        "generated_at": timestamp,
        "adapters": entries,
    }


adapter_catalog_service = AdapterCatalogService()
