# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 上游 GitHub Release 事务化安装与自动纳管服务 (Tool Installer Service)

核心职责：
1. 基于已加载适配器的 versioning 声明按需预览上游最新 Release（仅原生 .zip 资产，不做 .7z 解压）；
2. 严格校验便携目录 tools/<folder> 或自定义路径安全性（禁止静默覆盖非空目录与系统目录）；
3. 同盘临时目录下载（支持镜像/直连、实时 WS 进度与取消中止）-> CRC 校验与 Zip Slip 安全解压 -> 原子落盘；
4. 安装完成后自动经 ToolInspector 探测入口，并经 tool_manager 纳管为 ToolEntry（可选同时创建默认 ProcessConfig）。
"""

from __future__ import annotations

import os
import re
import shutil
import threading
import time
import uuid
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from gab.adapters.registry import adapter_registry
from gab.adapters.tool_inspector import ToolInspector
from gab.core.config import config_manager
from gab.core.io_utils import safe_extract_zip
from gab.core.models import (
    OnStuckPolicy,
    ProcessConfig,
    ToolEntry,
    UpdateConfig,
    UpdateMethod,
    WatchdogConfig,
)
from gab.core.win_utils import (
    get_app_base_dir,
    get_local_tools_dir,
    to_portable_tool_root_dir,
    to_portable_tool_subpath,
)
from gab.services.github_release_client import (
    DownloadCancelledError,
    classify_windows_release_assets,
    download_github_release_asset,
    fetch_latest_github_release,
    get_github_rate_limit_status,
    get_network_config,
)
from gab.services.runner import runner_service
from gab.services.tool_manager import normalize_tool_root, tool_manager

ACTIVE_INSTALL_STATUSES = frozenset({"preparing", "downloading", "extracting", "registering", "cancelling"})
TERMINAL_INSTALL_STATUSES = frozenset({"completed", "failed", "cancelled"})
_IGNORED_FOLDER_NAMES = frozenset({"__pycache__", "node_modules", ".git", ".venv", "venv"})
_INVALID_FOLDER_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def _sanitize_default_folder(raw: str, fallback: str = "tool") -> str:
    cleaned = _INVALID_FOLDER_CHARS_RE.sub("_", (raw or "").strip()).strip(". ")
    if not cleaned or cleaned in (".", "..") or cleaned.lower() in _IGNORED_FOLDER_NAMES:
        cleaned = _INVALID_FOLDER_CHARS_RE.sub("_", fallback.strip()).strip(". ") or "tool"
    return cleaned[:64]


def _normalize_target_key(path: Path) -> str:
    try:
        return os.path.normcase(os.path.realpath(str(path))).rstrip("\\/")
    except Exception:
        return os.path.normcase(os.path.normpath(str(path))).rstrip("\\/")


def _is_forbidden_system_dir(target: Path) -> bool:
    resolved = target.resolve(strict=False)
    if resolved.parent == resolved:
        return True

    norm_target = _normalize_target_key(resolved)
    forbidden: List[str] = []
    for env_key in ("SystemRoot", "WINDIR", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"):
        val = (os.environ.get(env_key) or "").strip()
        if val:
            forbidden.append(_normalize_target_key(Path(val)))
    app_root = _normalize_target_key(get_app_base_dir())
    forbidden.append(app_root)

    for base in forbidden:
        if not base:
            continue
        if norm_target == base:
            return True
        if base != app_root and norm_target.startswith(base + os.sep):
            # 禁止写入 Windows 系统目录内部
            win_root = _normalize_target_key(Path(os.environ.get("SystemRoot") or r"C:\Windows"))
            if base == win_root:
                return True
    return False


def _format_asset_summary(asset: Dict[str, Any]) -> Dict[str, Any]:
    size_bytes = int(asset.get("size") or 0)
    return {
        "name": str(asset.get("name") or ""),
        "size": size_bytes,
        "size_mb": round(size_bytes / (1024 * 1024), 2) if size_bytes > 0 else 0.0,
        "browser_download_url": str(asset.get("browser_download_url") or "").strip(),
        "api_url": str(asset.get("url") or "").strip(),
    }


def _resolve_extracted_payload_dir(extract_dir: Path, strip_top_dir: str) -> Path:
    """根据 strip_top_dir 策略决定最终落盘的源目录"""
    mode = (strip_top_dir or "auto").strip().lower()
    if mode == "never":
        return extract_dir
    entries = [p for p in extract_dir.iterdir() if p.name != "__MACOSX"]
    if len(entries) == 1 and entries[0].is_dir():
        return entries[0]
    return extract_dir


class ToolInstallerService:
    """基于适配器契约的上游 GitHub Release .zip 一键安装与纳管服务"""

    def __init__(self):
        self._lock = threading.Lock()
        self._tasks: Dict[str, Dict[str, Any]] = {}
        self._cancel_events: Dict[str, threading.Event] = {}

    @staticmethod
    def _broadcast(snapshot: Dict[str, Any]) -> None:
        try:
            runner_service.broadcast_event("tool_install_progress", dict(snapshot))
        except Exception:
            pass

    def _set_task(self, install_id: str, state: Dict[str, Any], *, broadcast: bool = True) -> Dict[str, Any]:
        enriched: Dict[str, Any] = {
            "install_id": install_id,
            "cancellable": bool(state.get("cancellable", state.get("status") in ("preparing", "downloading"))),
            **state,
            "updated_at": round(time.time(), 3),
        }
        with self._lock:
            self._tasks[install_id] = enriched
            snapshot = dict(enriched)
        if broadcast:
            self._broadcast(snapshot)
        return snapshot

    def _patch_task(self, install_id: str, patch: Dict[str, Any], *, broadcast: bool = True) -> Optional[Dict[str, Any]]:
        with self._lock:
            cur = self._tasks.get(install_id)
            if cur is None:
                return None
            cur.update(patch)
            cur["updated_at"] = round(time.time(), 3)
            snapshot = dict(cur)
        if broadcast:
            self._broadcast(snapshot)
        return snapshot

    def get_install_status(self, install_id: str) -> Dict[str, Any]:
        with self._lock:
            task = self._tasks.get(install_id)
            if task is None:
                return {"install_id": install_id, "status": "idle", "percent": 0, "message": ""}
            return dict(task)

    def list_active_install_tasks(self) -> Dict[str, Dict[str, Any]]:
        with self._lock:
            return {
                iid: dict(task)
                for iid, task in self._tasks.items()
                if str(task.get("status") or "") in ACTIVE_INSTALL_STATUSES
            }

    def preview_install(self, adapter_id: str, *, force_refresh: bool = False) -> Dict[str, Any]:
        """按需单次拉取指定适配器对应的最新 GitHub Release 资产预览（仅 .zip 可安装）"""
        clean_aid = (adapter_id or "").strip()
        adapter = adapter_registry.get_adapter_exact(clean_aid)
        if adapter is None:
            return {"success": False, "error": f"尚未加载适配器 [{clean_aid}]，请先在适配器中心从在线目录加载"}

        ver = adapter.spec.versioning
        repo = (ver.github_repo or "").strip().strip("/")
        if not repo:
            return {"success": False, "error": f"适配器 [{adapter.name}] 未声明上游 GitHub 仓库 (versioning.github_repo)"}

        net_cfg = get_network_config()
        rel = fetch_latest_github_release(repo, net_cfg, force_refresh=force_refresh)
        if not rel.get("found"):
            err_detail = str(rel.get("error") or "仓库尚未发布任何 Release")
            return {"success": False, "error": f"获取 [{repo}] 最新 Release 失败: {err_detail}"}

        classified = classify_windows_release_assets(
            rel.get("assets", []),
            tool_name=adapter.name,
            include_patterns=ver.asset_include_patterns,
            exclude_patterns=ver.asset_exclude_patterns,
        )
        zip_assets = [_format_asset_summary(a) for a in classified["zip_assets"]]
        non_zip_assets = [_format_asset_summary(a) for a in classified["non_zip_assets"]]
        recommended = zip_assets[0] if zip_assets else None

        unsupported_reason = ""
        if not zip_assets:
            if non_zip_assets:
                unsupported_reason = (
                    "该仓库最新 Release 仅提供非 .zip 资产（如 .7z / 安装程序）；"
                    "GAB 仅支持原生 .zip 便携包自动安装，请前往 Release 页面手动下载。"
                )
            else:
                unsupported_reason = "该仓库最新 Release 未找到适用于 Windows 的 .zip 压缩包资产。"

        default_folder = _sanitize_default_folder(
            ver.default_install_folder or adapter.name,
            fallback=adapter.adapter_id,
        )
        return {
            "success": True,
            "adapter_id": adapter.adapter_id,
            "adapter_name": adapter.name,
            "github_repo": repo,
            "installable_declared": ver.installable,
            "tag_name": str(rel.get("tag_name") or ""),
            "release_url": str(rel.get("release_url") or f"https://github.com/{repo}/releases"),
            "published_at": str(rel.get("published_at") or ""),
            "release_notes": str(rel.get("release_notes") or ""),
            "source": str(rel.get("source") or "api"),
            "cached": bool(rel.get("cached", False)),
            "rate_limit": get_github_rate_limit_status(),
            "recommended_asset": recommended,
            "zip_assets": zip_assets,
            "non_zip_assets": non_zip_assets,
            "has_supported_zip": bool(zip_assets),
            "unsupported_reason": unsupported_reason,
            "default_install_folder": default_folder,
            "default_portable_dir": f"tools/{default_folder}",
            "strip_top_dir": ver.strip_top_dir,
            "install_notes": ver.install_notes,
        }

    def _validate_target_path(
        self,
        *,
        install_mode: str,
        folder_name: str,
        custom_dir: str,
        default_folder: str,
    ) -> Tuple[Path, str]:
        mode = (install_mode or "portable").strip().lower()
        if mode == "custom":
            raw_custom = (custom_dir or "").strip()
            if not raw_custom:
                raise ValueError("自定义安装模式下必须填写目标安装路径")
            target = Path(raw_custom).expanduser()
            if not target.is_absolute():
                raise ValueError("自定义安装路径必须为绝对路径")
            target = target.resolve(strict=False)
            if _is_forbidden_system_dir(target):
                raise ValueError("禁止安装到盘符根目录、系统敏感目录或 GAB 程序根目录")
            if target.exists():
                if not target.is_dir():
                    raise ValueError(f"目标路径已存在且不是目录: {target}")
                if any(target.iterdir()):
                    raise ValueError("目标目录已存在且非空，请指定新的空目录，或使用「扫描本地目录」纳管已有工具")
            return target, _normalize_target_key(target)

        clean_folder = (folder_name or default_folder).strip()
        if (
            not clean_folder
            or clean_folder in (".", "..")
            or clean_folder.startswith(".")
            or "/" in clean_folder
            or "\\" in clean_folder
            or ":" in clean_folder
            or _INVALID_FOLDER_CHARS_RE.search(clean_folder)
            or clean_folder.lower() in _IGNORED_FOLDER_NAMES
        ):
            raise ValueError(f"非法的便携目录名: {clean_folder}")

        tools_root = get_local_tools_dir().resolve(strict=False)
        tools_root.mkdir(parents=True, exist_ok=True)
        target = (tools_root / clean_folder).resolve(strict=False)
        if target.parent != tools_root:
            raise ValueError("目标目录越界 tools/ 目录")
        if target.exists():
            if not target.is_dir():
                raise ValueError(f"目标路径已存在且不是目录: {target}")
            if any(target.iterdir()):
                raise ValueError(f"tools/{clean_folder} 已存在且非空，请更换目录名或使用「扫描本地 tools/」纳管")
        return target, _normalize_target_key(target)

    def start_install(
        self,
        *,
        adapter_id: str,
        game_id: str = "",
        tool_name: str = "",
        install_mode: str = "portable",
        folder_name: str = "",
        custom_dir: str = "",
        asset_name: str = "",
        create_default_process: bool = True,
    ) -> Dict[str, Any]:
        """校验参数并在后台线程启动事务化 .zip 下载安装与自动纳管任务"""
        clean_aid = (adapter_id or "").strip()
        adapter = adapter_registry.get_adapter_exact(clean_aid)
        if adapter is None:
            return {"success": False, "error": f"未找到已加载的适配器: {clean_aid}"}

        ver = adapter.spec.versioning
        repo = (ver.github_repo or "").strip().strip("/")
        if not repo:
            return {"success": False, "error": f"适配器 [{adapter.name}] 未声明上游 GitHub 仓库"}

        clean_game_id = (game_id or "").strip()
        if clean_game_id and not config_manager.get_game(clean_game_id):
            return {"success": False, "error": f"指定的所属游戏不存在: {clean_game_id}"}

        default_folder = _sanitize_default_folder(
            ver.default_install_folder or adapter.name,
            fallback=adapter.adapter_id,
        )
        try:
            target_path, target_key = self._validate_target_path(
                install_mode=install_mode,
                folder_name=folder_name,
                custom_dir=custom_dir,
                default_folder=default_folder,
            )
        except ValueError as exc:
            return {"success": False, "error": str(exc)}

        # 检查目标路径是否已被已有工具占用
        for existing_tool in config_manager.list_tools():
            if normalize_tool_root(existing_tool.root_dir) == target_key:
                return {
                    "success": False,
                    "error": f"目标目录已被现有工具 [{existing_tool.name}] 占用，请更换安装目录",
                }

        install_id = f"inst_{uuid.uuid4().hex[:8]}"
        cancel_ev = threading.Event()
        display_name = (tool_name or "").strip() or adapter.name

        with self._lock:
            for active_task in self._tasks.values():
                if (
                    str(active_task.get("status") or "") in ACTIVE_INSTALL_STATUSES
                    and str(active_task.get("target_key") or "") == target_key
                ):
                    return {"success": False, "error": "该目标目录已有进行中的安装任务，请等待完成或先取消"}
            self._cancel_events[install_id] = cancel_ev

        initial = self._set_task(
            install_id,
            {
                "adapter_id": adapter.adapter_id,
                "adapter_name": adapter.name,
                "tool_name": display_name,
                "game_id": clean_game_id,
                "github_repo": repo,
                "target_dir": str(target_path),
                "target_key": target_key,
                "status": "preparing",
                "percent": 0,
                "downloaded_bytes": 0,
                "total_bytes": 0,
                "speed_str": "",
                "source_mode": "",
                "asset_name": (asset_name or "").strip(),
                "tag_name": "",
                "message": f"正在获取 [{repo}] 最新 Release...",
                "cancellable": True,
                "error": None,
                "install_notes": ver.install_notes,
            },
        )

        threading.Thread(
            target=self._run_install_worker,
            kwargs={
                "install_id": install_id,
                "adapter_id": adapter.adapter_id,
                "game_id": clean_game_id,
                "display_name": display_name,
                "target_path": target_path,
                "requested_asset_name": (asset_name or "").strip(),
                "create_default_process": create_default_process,
                "cancel_ev": cancel_ev,
            },
            daemon=True,
        ).start()

        return {
            "success": True,
            "install_id": install_id,
            "task": initial,
            "message": f"已启动 [{display_name}] 安装任务",
        }

    def cancel_install(self, install_id: str) -> Dict[str, Any]:
        """请求中止进行中的上游安装任务并清理临时文件"""
        clean_id = (install_id or "").strip()
        snapshot_to_broadcast: Optional[Dict[str, Any]] = None
        with self._lock:
            task = self._tasks.get(clean_id)
            if task is None or str(task.get("status") or "") not in ACTIVE_INSTALL_STATUSES:
                return {"success": False, "error": "当前没有进行中的安装任务可中止"}
            if task.get("cancellable") is False:
                return {"success": False, "error": "当前已进入最终写入阶段，不可中止，请稍候完成"}
            ev = self._cancel_events.get(clean_id)
            if ev is not None:
                ev.set()
            task["status"] = "cancelling"
            task["cancellable"] = False
            task["speed_str"] = ""
            task["message"] = "正在中止安装并清理临时文件..."
            task["updated_at"] = round(time.time(), 3)
            snapshot_to_broadcast = dict(task)

        if snapshot_to_broadcast is not None:
            self._broadcast(snapshot_to_broadcast)
        runner_service.emit_system_log(f"[上游安装] 已收到中止安装请求 ({clean_id})", clean_id)
        return {"success": True, "install_id": clean_id, "status": "cancelling", "message": "正在中止安装任务..."}

    def _cleanup_controls(self, install_id: str) -> None:
        with self._lock:
            self._cancel_events.pop(install_id, None)

    def _run_install_worker(
        self,
        *,
        install_id: str,
        adapter_id: str,
        game_id: str,
        display_name: str,
        target_path: Path,
        requested_asset_name: str,
        create_default_process: bool,
        cancel_ev: threading.Event,
    ) -> None:
        staging_root: Optional[Path] = None
        moved_to_target = False
        try:
            adapter = adapter_registry.get_adapter_exact(adapter_id)
            if adapter is None:
                raise RuntimeError(f"适配器 [{adapter_id}] 已被移除")
            ver = adapter.spec.versioning
            repo = (ver.github_repo or "").strip().strip("/")
            net_cfg = get_network_config()

            if cancel_ev.is_set():
                raise DownloadCancelledError("安装已取消")

            rel = fetch_latest_github_release(repo, net_cfg)
            if cancel_ev.is_set():
                raise DownloadCancelledError("安装已取消")
            if not rel.get("found"):
                raise RuntimeError(f"获取 Release 失败: {rel.get('error') or '仓库未发布任何 Release'}")

            classified = classify_windows_release_assets(
                rel.get("assets", []),
                tool_name=adapter.name,
                include_patterns=ver.asset_include_patterns,
                exclude_patterns=ver.asset_exclude_patterns,
            )
            zip_assets: List[Dict[str, Any]] = classified["zip_assets"]
            if not zip_assets:
                raise RuntimeError("最新 Release 中未找到可安装的 Windows .zip 压缩包资产")

            picked = None
            if requested_asset_name:
                picked = next(
                    (a for a in zip_assets if str(a.get("name") or "") == requested_asset_name),
                    None,
                )
                if picked is None:
                    raise RuntimeError(f"未在最新 Release 中找到指定的 .zip 资产: {requested_asset_name}")
            else:
                picked = zip_assets[0]

            tag_name = str(rel.get("tag_name") or "latest")
            asset_name = str(picked.get("name") or "package.zip")
            download_url = str(picked.get("browser_download_url") or "").strip()
            api_asset_url = str(picked.get("url") or "").strip()
            asset_size = int(picked.get("size") or 0)
            release_source = str(rel.get("source") or "")

            # 在目标同盘父目录下创建隔离临时目录，保证最终落盘可同盘原子移动
            target_path.parent.mkdir(parents=True, exist_ok=True)
            staging_root = target_path.parent / f".gab_install_{install_id}"
            staging_root.mkdir(parents=True, exist_ok=True)
            temp_zip = staging_root / "package.zip"
            temp_extract = staging_root / "extracted"
            temp_extract.mkdir(parents=True, exist_ok=True)

            size_mb = round(asset_size / (1024 * 1024), 2) if asset_size > 0 else 0.0
            self._patch_task(
                install_id,
                {
                    "status": "downloading",
                    "percent": 0,
                    "downloaded_bytes": 0,
                    "total_bytes": asset_size,
                    "speed_str": "连接中...",
                    "asset_name": asset_name,
                    "tag_name": tag_name,
                    "message": (
                        f"正在下载 {asset_name} ({size_mb} MB)..."
                        if size_mb > 0
                        else f"正在下载 {asset_name}..."
                    ),
                    "cancellable": True,
                },
            )
            runner_service.emit_system_log(
                f"[上游安装] 开始为 [{display_name}] 下载 {repo}@{tag_name} -> {asset_name}",
                install_id,
            )

            progress_state = {"last_time": time.time(), "last_bytes": 0}

            def _on_attempt(mode: str, _url: str) -> None:
                progress_state["last_time"] = time.time()
                progress_state["last_bytes"] = 0
                mode_label = "镜像加速" if mode == "mirror" else ("GitHub API" if mode == "api" else "GitHub 直连")
                self._patch_task(
                    install_id,
                    {
                        "source_mode": mode,
                        "message": f"正在通过{mode_label}下载 {asset_name}...",
                    },
                )

            def _on_progress(downloaded: int, total_length: int) -> None:
                if cancel_ev.is_set():
                    return
                now = time.time()
                elapsed = now - progress_state["last_time"]
                if elapsed < 0.35:
                    return
                speed_mb = (downloaded - progress_state["last_bytes"]) / (1024 * 1024) / elapsed
                pct = min(99, max(0, int((downloaded / total_length) * 100))) if total_length > 0 else 0
                speed_str = f"{speed_mb:.1f} MB/s"
                self._patch_task(
                    install_id,
                    {
                        "percent": pct,
                        "downloaded_bytes": downloaded,
                        "total_bytes": total_length,
                        "speed_str": speed_str,
                        "message": f"下载中 {pct}% ({speed_str})" if total_length > 0 else f"已下载 {round(downloaded / (1024 * 1024), 1)} MB ({speed_str})",
                    },
                )
                progress_state["last_time"] = now
                progress_state["last_bytes"] = downloaded

            dl_res = download_github_release_asset(
                browser_download_url=download_url,
                dest_path=str(temp_zip),
                net_cfg=net_cfg,
                api_asset_url=api_asset_url,
                release_source=release_source,
                expected_size=asset_size,
                timeout=25,
                on_progress=_on_progress,
                on_attempt=_on_attempt,
                cancel_event=cancel_ev,
            )

            if cancel_ev.is_set():
                raise DownloadCancelledError("安装已取消")

            self._patch_task(
                install_id,
                {
                    "status": "extracting",
                    "percent": 99,
                    "speed_str": "",
                    "source_mode": str(dl_res.get("source_mode") or ""),
                    "message": "正在校验压缩包并安全解压...",
                    "cancellable": True,
                },
            )

            try:
                with zipfile.ZipFile(temp_zip, "r") as zf:
                    bad_file = zf.testzip()
                    if bad_file is not None:
                        raise RuntimeError(f"压缩包 CRC 校验失败，损坏文件: {bad_file}")
                safe_extract_zip(str(temp_zip), str(temp_extract))
            except zipfile.BadZipFile as exc:
                raise RuntimeError(f"下载的文件不是有效的 .zip 压缩包: {exc}") from exc

            if cancel_ev.is_set():
                raise DownloadCancelledError("安装已取消")

            payload_dir = _resolve_extracted_payload_dir(temp_extract, ver.strip_top_dir)
            if not any(payload_dir.iterdir()):
                raise RuntimeError("解压后的压缩包内容为空")

            # 进入原子落盘临界区：禁止中止
            self._patch_task(
                install_id,
                {
                    "status": "registering",
                    "percent": 99,
                    "message": "正在落盘并自动探测入口程序...",
                    "cancellable": False,
                },
            )

            if target_path.exists():
                if any(target_path.iterdir()):
                    raise RuntimeError("安装落盘前检测到目标目录已变为非空，已中止写入以保护原有数据")
                target_path.rmdir()

            shutil.move(str(payload_dir), str(target_path))
            moved_to_target = True

            # 调用 ToolInspector 探测入口并纳管 ToolEntry
            inspect_res = ToolInspector.inspect_directory(str(target_path), adapter_id=adapter.adapter_id)
            portable_root = to_portable_tool_root_dir(str(target_path))
            cli_exec = to_portable_tool_subpath(str(inspect_res.get("cli_exec_path") or ""), str(target_path))
            gui_exec = to_portable_tool_subpath(str(inspect_res.get("gui_exec_path") or ""), str(target_path))
            web_url = str(inspect_res.get("web_ui_url") or "").strip()
            require_admin = bool(inspect_res.get("require_admin"))

            new_tool = ToolEntry(
                game_id=game_id,
                name=display_name,
                adapter_id=adapter.adapter_id,
                root_dir=portable_root,
                cli_exec_path=cli_exec,
                gui_exec_path=gui_exec,
                web_ui_url=web_url,
                require_admin=require_admin,
                update=UpdateConfig(
                    method=UpdateMethod.GITHUB_RELEASE,
                    github_repo=repo,
                    branch=ver.branch or "main",
                    current_version=tag_name,
                    latest_version=tag_name,
                    last_check_time=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
                ),
            )
            tool_summary = tool_manager.save_tool(new_tool)

            created_proc_dict: Optional[Dict[str, Any]] = None
            if create_default_process:
                wd_defaults = adapter.spec.observation.default_watchdog
                try:
                    on_stuck = OnStuckPolicy((wd_defaults.on_stuck_policy or "terminate_and_next").strip().lower())
                except ValueError:
                    on_stuck = OnStuckPolicy.TERMINATE_AND_NEXT
                default_proc = ProcessConfig(
                    tool_id=new_tool.id,
                    name=f"{new_tool.name} 默认流程",
                    cli_args=str(inspect_res.get("default_args") or adapter.spec.cli_parameters.default_args or ""),
                    gui_args=adapter.spec.cli_parameters.gui_default_args or "",
                    external_log_path=adapter.spec.observation.default_external_log_path or "",
                    watchdog=WatchdogConfig(
                        max_duration_minutes=wd_defaults.max_duration_minutes,
                        log_idle_minutes=wd_defaults.log_idle_minutes,
                        min_runtime_seconds=wd_defaults.min_runtime_seconds,
                        on_stuck_policy=on_stuck,
                        max_retries=wd_defaults.max_retries,
                    ),
                )
                config_manager.save_process(default_proc)
                created_proc_dict = default_proc.model_dump()
                tool_summary = tool_manager.build_tool_summary(new_tool, [default_proc])

            runner_service.emit_system_log(
                f"[上游安装] [{new_tool.name}] ({tag_name}) 安装并纳管完成 -> {portable_root}",
                install_id,
            )
            self._patch_task(
                install_id,
                {
                    "status": "completed",
                    "percent": 100,
                    "speed_str": "",
                    "tag_name": tag_name,
                    "root_dir": portable_root,
                    "tool": tool_summary,
                    "process": created_proc_dict,
                    "message": f"安装完成 ({tag_name})，已自动纳管到脚本库",
                    "cancellable": False,
                    "error": None,
                },
            )
        except DownloadCancelledError:
            runner_service.emit_system_log(f"[上游安装] [{display_name}] 安装已被用户取消并清理临时文件", install_id)
            self._patch_task(
                install_id,
                {
                    "status": "cancelled",
                    "percent": 0,
                    "speed_str": "",
                    "message": "安装已取消",
                    "cancellable": False,
                    "error": None,
                },
            )
        except Exception as exc:
            err_msg = str(exc)
            runner_service.emit_system_log(f"[上游安装] [{display_name}] 安装失败: {err_msg}", install_id)
            if moved_to_target and target_path.exists():
                # 仅在注册纳管阶段异常时尽量提示而不盲删已完整落盘目录
                pass
            self._patch_task(
                install_id,
                {
                    "status": "failed",
                    "percent": 0,
                    "speed_str": "",
                    "message": f"安装失败: {err_msg}",
                    "cancellable": False,
                    "error": err_msg,
                },
            )
        finally:
            if staging_root is not None and staging_root.exists():
                shutil.rmtree(staging_root, ignore_errors=True)
            self._cleanup_controls(install_id)


tool_installer_service = ToolInstallerService()
