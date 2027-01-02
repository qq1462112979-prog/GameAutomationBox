# -*- coding: utf-8 -*-
"""
第三方脚本工具自动更新服务 (Auto-Update Service)
基于统一适配器框架探测本地版本，并支持：
1. GitHub Releases API 检测最新版本与资产分析
2. 一键全自动下载 GitHub Release 资产 (支持代理与国内高速镜像加速)
3. 进程防占用排查与优雅退出
4. 用户配置文件安全隔离保护 (更新绝不冲掉已有设置)
5. Git 仓库状态检测与 git pull 更新
6. 调用第三方工具配置的内置更新命令 (builtin_updater_cmd)
"""

import os
import re
import time
import uuid
import shutil
import tempfile
import threading
import subprocess
from datetime import datetime
from typing import Dict, Any, Optional, List, Tuple
import psutil

from gab.core.config import config_manager
from gab.core.io_utils import safe_extract_zip
from gab.core.models import ResolvedProcess, ToolEntry, UpdateMethod
from gab.core.win_utils import (
    NO_WINDOW_FLAGS,
    decode_console_bytes,
    resolve_tool_root_dir,
    split_safe_command,
)
from gab.services.github_release_client import (
    DownloadCancelledError,
    download_github_release_asset,
    extract_commit_sha,
    fetch_latest_github_commit,
    fetch_latest_github_release,
    get_network_config,
    is_newer_version,
    is_same_commit,
    select_best_windows_asset,
)
from gab.services.runner import runner_service
from gab.services.tool_manager import normalize_tool_root


# 受保护的用户配置目录名称 (在覆盖更新时若本地已有文件坚决保留，不予覆盖)
PRESERVED_DIR_NAMES = {"config", "options", "custom", "user", "cache", "debug", "logs", "saved"}

ACTIVE_UPDATE_STATUSES = frozenset({"preparing", "downloading", "extracting", "cancelling"})
TERMINAL_UPDATE_STATUSES = frozenset({"completed", "failed", "cancelled"})


class UpdaterService:
    """第三方自动化工具版本检测与自动更新服务"""

    def __init__(self):
        self._lock = threading.Lock()
        # 跟踪当前进行中的更新任务: tool_id -> task_status_dict
        self._tasks: Dict[str, Dict[str, Any]] = {}
        # 跟踪每个更新任务的取消信号与运行中子进程（支持即时中止下载 / git pull / builtin）
        self._cancel_events: Dict[str, threading.Event] = {}
        self._active_procs: Dict[str, subprocess.Popen[Any]] = {}

    @staticmethod
    def _sibling_tool_ids(tool: Optional[ToolEntry]) -> List[str]:
        if tool is None:
            return []
        ids: List[str] = [tool.id]
        root_key = normalize_tool_root(getattr(tool, "root_dir", "") or "")
        if not root_key:
            return ids
        for item in config_manager.list_tools():
            if normalize_tool_root(item.root_dir) == root_key and item.id not in ids:
                ids.append(item.id)
        return ids

    @staticmethod
    def _broadcast_task_snapshot(snapshot: Dict[str, Any]) -> None:
        try:
            runner_service.broadcast_event("tool_update_progress", dict(snapshot))
        except Exception:
            pass

    def _set_task_state(
        self,
        tool_id: str,
        state: Dict[str, Any],
        *,
        tool: Optional[ToolEntry] = None,
        broadcast: bool = True,
    ) -> Dict[str, Any]:
        sibling_ids = self._sibling_tool_ids(tool) if tool is not None else [tool_id]
        if tool_id not in sibling_ids:
            sibling_ids.insert(0, tool_id)
        root_key = normalize_tool_root(getattr(tool, "root_dir", "") or "") if tool is not None else ""
        enriched: Dict[str, Any] = {
            "tool_id": tool_id,
            "sibling_tool_ids": sibling_ids,
            "root_key": root_key,
            "cancellable": bool(state.get("cancellable", state.get("status") in ("preparing", "downloading"))),
            **state,
            "updated_at": round(time.time(), 3),
        }
        with self._lock:
            self._tasks[tool_id] = enriched
            snapshot = dict(enriched)
        if broadcast:
            self._broadcast_task_snapshot(snapshot)
        return snapshot

    def _update_task_fields(
        self,
        tool_id: str,
        patch: Dict[str, Any],
        *,
        broadcast: bool = True,
    ) -> Optional[Dict[str, Any]]:
        with self._lock:
            cur = self._tasks.get(tool_id)
            if cur is None:
                return None
            cur.update(patch)
            cur["updated_at"] = round(time.time(), 3)
            snapshot = dict(cur)
        if broadcast:
            self._broadcast_task_snapshot(snapshot)
        return snapshot

    def _find_active_task_owner_locked(self, tool: ToolEntry) -> Optional[Tuple[str, Dict[str, Any]]]:
        """在已持锁状态下查找当前工具或同规范化 root_dir 兄弟工具上正在进行的更新任务"""
        existing = self._tasks.get(tool.id)
        if existing and existing.get("status") in ACTIVE_UPDATE_STATUSES:
            return tool.id, existing
        root_key = normalize_tool_root(getattr(tool, "root_dir", "") or "")
        if not root_key:
            return None
        for other in config_manager.list_tools():
            if other.id == tool.id:
                continue
            if normalize_tool_root(other.root_dir) != root_key:
                continue
            candidate = self._tasks.get(other.id)
            if candidate and candidate.get("status") in ACTIVE_UPDATE_STATUSES:
                return other.id, candidate
        return None

    @staticmethod
    def _sync_sibling_versions(tool: ToolEntry) -> None:
        """将更新后的版本元数据同步到同规范化 root_dir 的兄弟工具本体，保留各自身份字段"""
        config_manager.save_tool(tool)
        root_key = normalize_tool_root(getattr(tool, "root_dir", "") or "")
        if not root_key:
            return
        for other in config_manager.list_tools():
            if other.id == tool.id:
                continue
            if normalize_tool_root(other.root_dir) != root_key:
                continue
            new_update = other.update.model_copy(update={
                "current_version": tool.update.current_version,
                "latest_version": tool.update.latest_version,
                "last_check_time": tool.update.last_check_time,
            })
            if (
                other.update.current_version != new_update.current_version
                or other.update.latest_version != new_update.latest_version
                or other.update.last_check_time != new_update.last_check_time
            ):
                other.update = new_update
                config_manager.save_tool(other)

    def _cleanup_task_controls(self, tool_id: str) -> None:
        with self._lock:
            self._cancel_events.pop(tool_id, None)
            self._active_procs.pop(tool_id, None)

    @staticmethod
    def _terminate_subproc(proc: subprocess.Popen[Any]) -> None:
        try:
            if proc.poll() is not None:
                return
            proc.terminate()
            try:
                proc.wait(timeout=2.5)
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=1.5)
                except Exception:
                    pass
        except Exception:
            pass

    @staticmethod
    def release_dir_occupations(root_dir: str, tool_name: str) -> None:
        """扫描并尝试终止占用目标根目录的所有运行中子进程，避免文件锁导致覆盖失败"""
        root_dir = resolve_tool_root_dir(root_dir)
        if not root_dir or not os.path.exists(root_dir):
            return

        norm_root = os.path.normcase(os.path.abspath(root_dir)).rstrip("\\/")
        root_prefix = norm_root + os.sep
        for p in psutil.process_iter(['pid', 'name', 'exe']):
            try:
                exe = p.info.get('exe')
                if exe:
                    norm_exe = os.path.normcase(os.path.abspath(exe))
                    if norm_exe == norm_root or norm_exe.startswith(root_prefix):
                        pid = p.info.get('pid')
                        pname = p.info.get('name')
                        runner_service.emit_system_log(
                            f"[{tool_name}] 正在安全终止占用目录的旧进程: {pname} (PID={pid})..."
                        )
                        p.terminate()
                        try:
                            p.wait(timeout=3)
                        except psutil.TimeoutExpired:
                            p.kill()
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue

    @staticmethod
    def safe_extract_and_merge(extracted_src_dir: str, target_dir: str, tool_name: str) -> None:
        """
        将解压出的源目录文件同步/覆盖至工具安装目录，严格保护用户现有配置；
        写入过程中若发生异常自动从暂存备份回滚已覆盖文件。
        """
        os.makedirs(target_dir, exist_ok=True)
        backup_dir = tempfile.mkdtemp(prefix="gab_upd_bak_")
        backed_up: List[Tuple[str, str, bool]] = []

        try:
            for root, _dirs, files in os.walk(extracted_src_dir):
                rel_path = os.path.relpath(root, extracted_src_dir)
                target_root = os.path.join(target_dir, rel_path) if rel_path != "." else target_dir
                os.makedirs(target_root, exist_ok=True)

                first_segment = rel_path.split(os.sep)[0].lower() if rel_path != "." else ""
                is_protected_dir = first_segment in PRESERVED_DIR_NAMES

                for f in files:
                    src_file = os.path.join(root, f)
                    dst_file = os.path.join(target_root, f)

                    if is_protected_dir and os.path.exists(dst_file):
                        continue

                    existed_before = os.path.exists(dst_file)
                    bak_file = ""
                    if existed_before:
                        bak_file = os.path.join(backup_dir, f"bak_{len(backed_up)}")
                        shutil.copy2(dst_file, bak_file)
                    # 先登记备份再删除/覆盖原文件，确保后续 copy2 失败时仍可完整回滚
                    backed_up.append((dst_file, bak_file, existed_before))
                    if existed_before:
                        try:
                            os.chmod(dst_file, 0o777)
                        except Exception:
                            pass
                        os.remove(dst_file)
                    shutil.copy2(src_file, dst_file)
        except Exception as e:
            for dst_file, bak_file, existed_before in reversed(backed_up):
                try:
                    if os.path.exists(dst_file):
                        os.chmod(dst_file, 0o777)
                        os.remove(dst_file)
                    if existed_before and bak_file and os.path.exists(bak_file):
                        shutil.copy2(bak_file, dst_file)
                except Exception:
                    pass
            runner_service.emit_system_log(f"[{tool_name}] 覆盖安装失败并已尝试回滚: {e}")
            raise RuntimeError(f"覆盖文件失败: {e}") from e
        finally:
            shutil.rmtree(backup_dir, ignore_errors=True)

    # -------------------------------------------------------------------------
    # 版本检测接口
    # -------------------------------------------------------------------------
    def check_tool_update(self, tool: ToolEntry) -> Dict[str, Any]:
        """检测指定工具本体的本地版本与远端最新版本"""
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        tool.update.last_check_time = now_str

        # 1. 通过统一适配器探测本地版本号
        resolved_root = resolve_tool_root_dir(tool.root_dir)
        if resolved_root and os.path.exists(resolved_root):
            try:
                from gab.adapters.registry import adapter_registry
                ad = adapter_registry.get_adapter(tool.adapter_id)
                detected_ver = ad.probe_version(
                    root_dir=resolved_root,
                    exec_path=tool.cli_exec_path or tool.gui_exec_path,
                )
                if detected_ver:
                    tool.update.current_version = detected_ver
            except Exception:
                pass

        # 2. 尝试通过 GitHub (API 优先 + 网页端回退) 查询远端最新版本
        repo = (tool.update.github_repo or "").strip().strip("/")
        release_info: Dict[str, Any] = {
            "has_update": False,
            "current_version": tool.update.current_version,
            "latest_version": tool.update.latest_version,
            "release_url": f"https://github.com/{repo}/releases" if repo else "",
            "release_notes": "",
            "download_assets": [],
            "recommended_asset": None
        }

        if repo:
            net_cfg = get_network_config()
            prefer_commit = (tool.update.method == UpdateMethod.GIT_PULL)

            if not prefer_commit:
                rel = fetch_latest_github_release(repo, net_cfg)
                if rel.get("found"):
                    tag_name = rel["tag_name"]
                    assets = rel.get("assets", [])
                    tool.update.latest_version = tag_name
                    release_info["latest_version"] = tag_name
                    release_info["release_url"] = rel.get("release_url") or release_info["release_url"]
                    release_info["release_notes"] = rel.get("release_notes", "")
                    for asset in assets:
                        release_info["download_assets"].append({
                            "name": asset.get("name"),
                            "url": asset.get("browser_download_url"),
                            "size_mb": round((asset.get("size") or 0) / (1024 * 1024), 2)
                        })

                    best_asset = select_best_windows_asset(assets, tool.name)
                    if best_asset:
                        release_info["recommended_asset"] = {
                            "name": best_asset.get("name"),
                            "url": best_asset.get("browser_download_url"),
                            "size_mb": round((best_asset.get("size") or 0) / (1024 * 1024), 2)
                        }

                    if is_newer_version(tool.update.current_version, tag_name):
                        release_info["has_update"] = True
                elif rel.get("no_releases"):
                    # 仓库确实没有发布过 Release，回退检测最新 Commit
                    prefer_commit = True
                elif rel.get("error"):
                    release_info["error"] = f"连接 GitHub 检测更新失败: {rel['error']}"

            if prefer_commit and not release_info.get("error"):
                cm = fetch_latest_github_commit(repo, net_cfg, branch=getattr(tool.update, "branch", "") or "")
                if cm.get("found"):
                    sha = cm["sha"]
                    msg = cm.get("message", "")
                    git_ver = f"git@{sha}"
                    tool.update.latest_version = git_ver
                    release_info["latest_version"] = f"{git_ver} ({msg[:30]})" if msg else git_ver
                    local_sha = extract_commit_sha(tool.update.current_version)
                    if local_sha:
                        release_info["has_update"] = not is_same_commit(local_sha, sha)
                    elif tool.update.current_version not in ("未知", "待导入目录检测"):
                        release_info["has_update"] = (tool.update.current_version != git_ver)
                elif cm.get("error"):
                    release_info["error"] = f"连接 GitHub 检测更新失败: {cm['error']}"

        config_manager.save_tool(tool)
        return {
            "success": True,
            "tool_id": tool.id,
            "tool_name": tool.name,
            **release_info
        }

    # -------------------------------------------------------------------------
    # 实时更新进度查询
    # -------------------------------------------------------------------------
    def get_tool_update_progress(self, tool_id: str) -> Dict[str, Any]:
        """获取指定工具的实时更新进度状态（同 root_dir 工具本体共享进度）"""
        with self._lock:
            task = self._tasks.get(tool_id)
            if task:
                return dict(task)

        tool = config_manager.get_tool(tool_id)
        if tool is None:
            proc = config_manager.get_process(tool_id)
            if proc is not None:
                tool = config_manager.get_tool(proc.tool_id)
        root_key = normalize_tool_root(getattr(tool, "root_dir", "") or "") if tool else ""
        if not root_key:
            return {"status": "idle", "percent": 0, "message": "无更新任务进行中"}

        sibling_ids: List[str] = []
        for item in config_manager.list_tools():
            if normalize_tool_root(item.root_dir) == root_key and item.id not in sibling_ids:
                sibling_ids.append(item.id)

        with self._lock:
            fallback_task: Optional[Dict[str, Any]] = None
            for sid in sibling_ids:
                candidate = self._tasks.get(sid)
                if not candidate:
                    continue
                if candidate.get("status") in ACTIVE_UPDATE_STATUSES:
                    return dict(candidate)
                if fallback_task is None:
                    fallback_task = candidate
            if fallback_task is not None:
                return dict(fallback_task)
        return {"status": "idle", "percent": 0, "message": "无更新任务进行中"}

    def list_active_update_tasks(self) -> Dict[str, Dict[str, Any]]:
        """返回全部处于进行中的工具更新任务快照，用于页面初始化/刷新恢复与轮询兜底"""
        with self._lock:
            return {
                tid: dict(task)
                for tid, task in self._tasks.items()
                if task.get("status") in ACTIVE_UPDATE_STATUSES
            }

    def cancel_tool_update(self, tool_id: str) -> Dict[str, Any]:
        """请求中止指定工具（或同 root_dir 兄弟工具）正在进行的更新任务"""
        tool = config_manager.get_tool(tool_id)
        if tool is None:
            proc = config_manager.get_process(tool_id)
            if proc is not None:
                tool = config_manager.get_tool(proc.tool_id)

        candidate_ids: List[str] = [tool_id]
        if tool is not None:
            for sid in self._sibling_tool_ids(tool):
                if sid not in candidate_ids:
                    candidate_ids.append(sid)

        active_owner_id: Optional[str] = None
        proc_to_stop: Optional[subprocess.Popen[Any]] = None
        snapshot_to_broadcast: Optional[Dict[str, Any]] = None

        with self._lock:
            for cid in candidate_ids:
                task = self._tasks.get(cid)
                if task and task.get("status") in ACTIVE_UPDATE_STATUSES:
                    active_owner_id = cid
                    break

            if active_owner_id is None:
                return {"success": False, "error": "当前没有进行中的更新任务"}

            current_task = self._tasks[active_owner_id]
            if current_task.get("status") == "cancelling":
                return {
                    "success": True,
                    "status": "cancelling",
                    "tool_id": active_owner_id,
                    "message": "正在中止更新任务，请稍候...",
                }
            if not current_task.get("cancellable", True):
                return {
                    "success": False,
                    "error": "更新已进入覆盖安装阶段，无法中止，请稍候完成",
                }

            cancel_ev = self._cancel_events.get(active_owner_id)
            if cancel_ev is None:
                cancel_ev = threading.Event()
                self._cancel_events[active_owner_id] = cancel_ev
            cancel_ev.set()

            proc_to_stop = self._active_procs.get(active_owner_id)
            current_task["status"] = "cancelling"
            current_task["cancellable"] = False
            current_task["speed_str"] = ""
            current_task["message"] = "正在中止更新并清理临时文件..."
            current_task["updated_at"] = round(time.time(), 3)
            snapshot_to_broadcast = dict(current_task)

        if snapshot_to_broadcast is not None:
            self._broadcast_task_snapshot(snapshot_to_broadcast)

        if proc_to_stop is not None:
            threading.Thread(target=self._terminate_subproc, args=(proc_to_stop,), daemon=True).start()

        tool_label = tool.name if tool is not None else active_owner_id
        runner_service.emit_system_log(f"[{tool_label}] 已收到用户中止更新请求，正在取消...", active_owner_id)
        return {
            "success": True,
            "status": "cancelling",
            "tool_id": active_owner_id,
            "message": "正在中止更新任务...",
        }

    # -------------------------------------------------------------------------
    # 更新执行调度入口
    # -------------------------------------------------------------------------
    def _resolve_execution_strategy(self, tool: ToolEntry, resolved_root: str) -> str:
        """按 tool.update.method 显式意图优先分派更新策略，同时兼容缺省配置自动探测"""
        method = getattr(tool.update, "method", UpdateMethod.GITHUB_RELEASE)
        has_builtin = bool((tool.update.builtin_updater_cmd or "").strip())
        has_git = bool(resolved_root and os.path.exists(os.path.join(resolved_root, ".git")))
        has_repo = bool((tool.update.github_repo or "").strip())

        if method == UpdateMethod.BUILTIN:
            return "builtin"
        if method == UpdateMethod.GIT_PULL:
            return "git_pull"
        # method == GITHUB_RELEASE：显式内置命令但未填 github_repo 时保持旧版兜底行为
        if has_builtin and not has_repo:
            return "builtin"
        if has_repo:
            return "github_release"
        if has_git:
            return "git_pull"
        if has_builtin:
            return "builtin"
        return "github_release"

    def execute_tool_update(self, tool: ToolEntry) -> Dict[str, Any]:
        """
        触发工具的实际更新操作（严格遵守同目录运行与更新双重互斥）：
        - 按 UpdateMethod 显式配置分派：builtin / git_pull / github_release
        - 所有异步模式均支持实时进度广播与取消中止
        """
        for proc in config_manager.list_processes(tool_id=tool.id):
            if runner_service.is_tool_running(proc.id):
                return {"success": False, "error": f"[{tool.name}] 当前正在运行中，请先停止后再执行更新"}
        conflict_probe = ResolvedProcess(
            id=f"__tool_update_probe__{tool.id}",
            tool_id=tool.id,
            name=tool.name,
            adapter_id=tool.adapter_id,
            root_dir=tool.root_dir,
        )
        conflict = runner_service.find_root_conflict(conflict_probe)
        if conflict:
            return {"success": False, "error": f"同工具目录的流程 [{conflict['tool_name']}] 正在运行中，禁止并发更新"}

        resolved_root = resolve_tool_root_dir(tool.root_dir)
        strategy = self._resolve_execution_strategy(tool, resolved_root)

        # 1. 第三方自带更新程序 (builtin)
        if strategy == "builtin":
            cmd = (tool.update.builtin_updater_cmd or "").strip()
            if not cmd:
                return {"success": False, "error": "已选择内置更新程序，但未配置更新命令"}
            cmd_parts = split_safe_command(cmd)
            if not cmd_parts:
                return {"success": False, "error": "内置更新命令为空"}

            cwd = resolved_root if (resolved_root and os.path.exists(resolved_root)) else None
            cancel_ev = threading.Event()
            with self._lock:
                active = self._find_active_task_owner_locked(tool)
                if active is not None:
                    _, existing = active
                    return {"success": False, "error": f"当前工具或同目录工具已在更新中 ({existing.get('message', '')})"}
                self._cancel_events[tool.id] = cancel_ev
            try:
                proc = subprocess.Popen(cmd_parts, cwd=cwd, shell=False, creationflags=NO_WINDOW_FLAGS)
            except Exception as e:
                self._cleanup_task_controls(tool.id)
                return {"success": False, "error": f"调用内置更新程序失败: {e}"}

            with self._lock:
                self._active_procs[tool.id] = proc
            self._set_task_state(
                tool.id,
                {
                    "status": "downloading",
                    "percent": 0,
                    "speed_str": "",
                    "message": f"正在运行内置更新程序 (PID={proc.pid})...",
                    "cancellable": True,
                    "error": None,
                },
                tool=tool,
            )
            runner_service.emit_system_log(f"已启动 [{tool.name}] 内置更新程序 (PID={proc.pid}): {cmd}", tool.id)
            threading.Thread(
                target=self._watch_builtin_updater,
                args=(tool, proc, cancel_ev),
                daemon=True,
            ).start()
            return {
                "success": True,
                "status": "started",
                "message": f"已启动第三方内置更新程序: {cmd}",
            }

        # 2. Git Pull 更新
        if strategy == "git_pull":
            if not resolved_root or not os.path.exists(os.path.join(resolved_root, ".git")):
                return {"success": False, "error": "当前工具根目录不是有效的 Git 仓库，无法执行 git pull"}
            cancel_ev = threading.Event()
            with self._lock:
                active = self._find_active_task_owner_locked(tool)
                if active is not None:
                    _, existing = active
                    return {"success": False, "error": f"当前工具或同目录工具已在更新中 ({existing.get('message', '')})"}
                self._cancel_events[tool.id] = cancel_ev
            self._set_task_state(
                tool.id,
                {
                    "status": "downloading",
                    "percent": 15,
                    "speed_str": "",
                    "message": "正在执行 git pull 拉取最新代码...",
                    "cancellable": True,
                    "error": None,
                },
                tool=tool,
            )
            t = threading.Thread(target=self._run_git_pull_update, args=(tool, cancel_ev), daemon=True)
            t.start()
            return {
                "success": True,
                "status": "started",
                "message": f"已在后台启动 [{tool.name}] Git Pull 更新...",
            }

        # 3. GitHub Release 发行版自动下载解压更新
        repo = (tool.update.github_repo or "").strip().strip("/")
        if not repo or not re.match(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$", repo):
            return {
                "success": False,
                "error": "未配置合法的 GitHub 仓库路径 (owner/repo) 或更新方式，无法执行自动更新"
            }

        cancel_ev = threading.Event()
        with self._lock:
            active = self._find_active_task_owner_locked(tool)
            if active is not None:
                _, existing = active
                return {"success": False, "error": f"当前工具或同目录工具已在更新中 ({existing.get('message', '')})"}
            self._cancel_events[tool.id] = cancel_ev
        self._set_task_state(
            tool.id,
            {
                "status": "preparing",
                "percent": 0,
                "speed_str": "",
                "message": "正在获取最新 Release 详情...",
                "cancellable": True,
                "error": None,
            },
            tool=tool,
        )

        t = threading.Thread(target=self._run_github_release_update, args=(tool, cancel_ev), daemon=True)
        t.start()
        return {
            "success": True,
            "status": "started",
            "message": f"已在后台启动 [{tool.name}] 的 Release 安装包下载与更新...",
        }

    # -------------------------------------------------------------------------
    # 后台线程：内置更新程序守护
    # -------------------------------------------------------------------------
    def _watch_builtin_updater(
        self,
        tool: ToolEntry,
        proc: subprocess.Popen[Any],
        cancel_ev: threading.Event,
    ) -> None:
        tool_id = tool.id
        try:
            while True:
                rc = proc.poll()
                if rc is not None:
                    break
                if cancel_ev.is_set():
                    self._terminate_subproc(proc)
                    break
                time.sleep(0.25)

            if cancel_ev.is_set():
                runner_service.emit_system_log(f"[{tool.name}] 内置更新程序已被用户中止", tool_id)
                self._set_task_state(
                    tool_id,
                    {
                        "status": "cancelled",
                        "percent": 0,
                        "speed_str": "",
                        "message": "更新已取消",
                        "cancellable": False,
                        "error": None,
                    },
                    tool=tool,
                )
                return

            rc = proc.returncode
            if rc == 0:
                try:
                    self.check_tool_update(tool)
                    self._sync_sibling_versions(tool)
                except Exception:
                    pass
                self._set_task_state(
                    tool_id,
                    {
                        "status": "completed",
                        "percent": 100,
                        "speed_str": "",
                        "message": f"[{tool.name}] 内置更新程序已执行完成",
                        "new_version": tool.update.current_version,
                        "cancellable": False,
                        "error": None,
                    },
                    tool=tool,
                )
            else:
                err_msg = f"内置更新程序异常退出 (exit={rc})"
                runner_service.emit_system_log(f"[{tool.name}] {err_msg}", tool_id)
                self._set_task_state(
                    tool_id,
                    {
                        "status": "failed",
                        "percent": 0,
                        "speed_str": "",
                        "message": err_msg,
                        "cancellable": False,
                        "error": err_msg,
                    },
                    tool=tool,
                )
        except Exception as e:
            err_msg = f"监控内置更新程序失败: {e}"
            self._set_task_state(
                tool_id,
                {
                    "status": "failed",
                    "percent": 0,
                    "speed_str": "",
                    "message": err_msg,
                    "cancellable": False,
                    "error": err_msg,
                },
                tool=tool,
            )
        finally:
            self._cleanup_task_controls(tool_id)

    # -------------------------------------------------------------------------
    # 后台线程：Git Pull 更新执行
    # -------------------------------------------------------------------------
    def _run_git_pull_update(
        self,
        tool: ToolEntry,
        cancel_ev: Optional[threading.Event] = None,
    ) -> None:
        tool_id = tool.id
        ev = cancel_ev or threading.Event()
        self._set_task_state(
            tool_id,
            {
                "status": "downloading",
                "percent": 25,
                "speed_str": "",
                "message": "正在执行 git pull 拉取最新代码...",
                "cancellable": True,
                "error": None,
            },
            tool=tool,
        )
        runner_service.emit_system_log(f"[{tool.name}] 正在执行 git pull 同步最新代码...", tool_id)
        try:
            resolved_root = resolve_tool_root_dir(tool.root_dir)
            branch = (getattr(tool.update, "branch", "") or "").strip()
            cmd = ["git", "pull", "origin", branch] if branch else ["git", "pull"]
            proc = subprocess.Popen(
                cmd,
                cwd=resolved_root,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                shell=False,
                creationflags=NO_WINDOW_FLAGS,
            )
            with self._lock:
                self._active_procs[tool_id] = proc

            deadline = time.monotonic() + 120.0
            timed_out = False
            while proc.poll() is None:
                if ev.is_set():
                    self._terminate_subproc(proc)
                    break
                if time.monotonic() >= deadline:
                    timed_out = True
                    self._terminate_subproc(proc)
                    break
                time.sleep(0.2)

            raw_out = b""
            if proc.stdout is not None:
                try:
                    raw_out = proc.stdout.read() or b""
                except Exception:
                    raw_out = b""
                try:
                    proc.stdout.close()
                except Exception:
                    pass

            if ev.is_set():
                runner_service.emit_system_log(f"[{tool.name}] Git Pull 更新已被用户中止", tool_id)
                self._set_task_state(
                    tool_id,
                    {
                        "status": "cancelled",
                        "percent": 0,
                        "speed_str": "",
                        "message": "更新已取消",
                        "cancellable": False,
                        "error": None,
                    },
                    tool=tool,
                )
                return

            if timed_out:
                raise RuntimeError("Git Pull 执行超时 (120s)")

            output_text = decode_console_bytes(raw_out).strip()
            if proc.returncode != 0:
                detail = output_text.splitlines()[-1] if output_text else f"exit={proc.returncode}"
                raise RuntimeError(f"git pull 返回非零状态 ({proc.returncode}): {detail}")

            runner_service.emit_system_log(f"[{tool.name}] Git 更新输出:\n{output_text}", tool_id)
            self.check_tool_update(tool)
            self._sync_sibling_versions(tool)
            self._set_task_state(
                tool_id,
                {
                    "status": "completed",
                    "percent": 100,
                    "speed_str": "",
                    "message": "Git Pull 更新完成",
                    "new_version": tool.update.current_version,
                    "cancellable": False,
                    "error": None,
                },
                tool=tool,
            )
        except Exception as e:
            err_msg = f"Git Pull 执行失败: {e}"
            runner_service.emit_system_log(f"[{tool.name}] {err_msg}", tool_id)
            self._set_task_state(
                tool_id,
                {
                    "status": "failed",
                    "percent": 0,
                    "speed_str": "",
                    "message": err_msg,
                    "cancellable": False,
                    "error": err_msg,
                },
                tool=tool,
            )
        finally:
            self._cleanup_task_controls(tool_id)

    # -------------------------------------------------------------------------
    # 后台线程：GitHub Release 自动下载并解压覆盖
    # -------------------------------------------------------------------------
    def _run_github_release_update(
        self,
        tool: ToolEntry,
        cancel_ev: Optional[threading.Event] = None,
    ) -> None:
        tool_id = tool.id
        tool_name = tool.name
        ev = cancel_ev or threading.Event()
        temp_zip_path = None
        temp_extract_dir = None

        self._set_task_state(
            tool_id,
            {
                "status": "preparing",
                "percent": 0,
                "speed_str": "",
                "message": "正在获取最新 Release 详情...",
                "cancellable": True,
                "error": None,
            },
            tool=tool,
        )

        runner_service.emit_system_log(f"正在为 [{tool_name}] 准备自动更新...", tool_id)

        try:
            if ev.is_set():
                raise DownloadCancelledError("更新已取消")

            # 步骤 1: 查询最新 Release 信息并挑选最佳 Windows 压缩包 (API 限流时自动回退网页端)
            repo = tool.update.github_repo.strip().strip("/")
            net_cfg = get_network_config()
            rel = fetch_latest_github_release(repo, net_cfg)
            if ev.is_set():
                raise DownloadCancelledError("更新已取消")
            if not rel.get("found"):
                err_detail = rel.get("error") or "仓库未发布任何 Release"
                raise RuntimeError(f"获取 GitHub Release 失败: {err_detail}")

            tag_name = rel.get("tag_name") or "latest"
            assets = rel.get("assets", [])

            from gab.adapters.registry import adapter_registry

            adapter = adapter_registry.get_adapter(getattr(tool, "adapter_id", "generic"))
            ver_spec = getattr(adapter.spec, "versioning", None)
            best_asset = select_best_windows_asset(
                assets,
                tool_name,
                include_patterns=getattr(ver_spec, "asset_include_patterns", None),
                exclude_patterns=getattr(ver_spec, "asset_exclude_patterns", None),
            )
            if not best_asset:
                raise RuntimeError("未在 Release 中找到适用于 Windows 系统的 .zip 压缩包资产")

            asset_name = best_asset.get("name")
            download_url = str(best_asset.get("browser_download_url") or "").strip()
            api_asset_url = str(best_asset.get("url") or "").strip()
            release_source = str(rel.get("source") or "").strip()
            if not download_url and not api_asset_url:
                raise RuntimeError("Release 资产缺少有效的下载地址 (browser_download_url)")
            asset_size = best_asset.get("size") or 0
            size_mb = round(asset_size / (1024 * 1024), 2)
            size_label = f"{size_mb} MB" if asset_size > 0 else "未知大小"

            runner_service.emit_system_log(
                f"[{tool_name}] 匹配到更新安装包: {asset_name} ({size_label})，版本: {tag_name}", tool_id
            )

            # 准备临时存储文件
            run_nonce = uuid.uuid4().hex[:6]
            temp_zip_path = os.path.join(tempfile.gettempdir(), f"gab_upd_{tool_id}_{run_nonce}.zip")

            self._set_task_state(
                tool_id,
                {
                    "status": "downloading",
                    "percent": 0,
                    "downloaded_bytes": 0,
                    "total_bytes": asset_size,
                    "speed_str": "连接中...",
                    "message": f"正在下载 {asset_name} ({size_mb} MB)...",
                    "asset_name": asset_name,
                    "new_version": tag_name,
                    "cancellable": True,
                    "error": None,
                },
                tool=tool,
            )

            # 步骤 2-3: 执行流式下载（自动兼容加速镜像、私有仓库 API 鉴权与实时取消中断）
            progress_state = {
                "last_log_time": time.time(),
                "last_log_bytes": 0,
                "last_logged_bucket": -1,
            }

            def _on_attempt(_mode: str, target_url: str) -> None:
                progress_state["last_log_time"] = time.time()
                progress_state["last_log_bytes"] = 0
                runner_service.emit_system_log(f"[{tool_name}] 正在连接下载源: {target_url[:60]}...", tool_id)

            def _on_attempt_error(_mode: str, exc: Exception) -> None:
                runner_service.emit_system_log(f"[{tool_name}] 下载源连接失败，尝试备用线路: {exc}", tool_id)

            def _on_progress(downloaded: int, total_length: int) -> None:
                if ev.is_set():
                    return
                now = time.time()
                duration = now - progress_state["last_log_time"]
                if duration < 0.4:
                    return
                speed_mb = (downloaded - progress_state["last_log_bytes"]) / (1024 * 1024) / duration
                pct = int((downloaded / total_length) * 100) if total_length > 0 else 0
                pct = min(99, max(0, pct))
                speed_str = f"{speed_mb:.1f} MB/s"

                self._update_task_fields(
                    tool_id,
                    {
                        "percent": pct,
                        "downloaded_bytes": downloaded,
                        "total_bytes": total_length,
                        "speed_str": speed_str,
                        "message": f"下载中 {pct}% ({speed_str})",
                    },
                )

                bucket = pct // 20
                if bucket > progress_state["last_logged_bucket"] and pct > 0:
                    progress_state["last_logged_bucket"] = bucket
                    runner_service.emit_system_log(
                        f"[{tool_name}] 下载进度: {pct}% ({round(downloaded/(1024*1024), 1)}/{round(total_length/(1024*1024), 1)} MB, {speed_str})",
                        tool_id,
                    )

                progress_state["last_log_time"] = now
                progress_state["last_log_bytes"] = downloaded

            try:
                dl_res = download_github_release_asset(
                    browser_download_url=download_url,
                    dest_path=temp_zip_path,
                    net_cfg=net_cfg,
                    api_asset_url=api_asset_url,
                    release_source=release_source,
                    expected_size=int(asset_size),
                    timeout=20,
                    on_progress=_on_progress,
                    on_attempt=_on_attempt,
                    on_attempt_error=_on_attempt_error,
                    cancel_event=ev,
                )
            except DownloadCancelledError:
                raise
            except Exception as e:
                raise RuntimeError(f"下载失败: {e}") from e

            if ev.is_set():
                raise DownloadCancelledError("更新已取消")

            downloaded_bytes = int(dl_res.get("downloaded_bytes") or 0)
            if asset_size and downloaded_bytes != int(asset_size):
                raise RuntimeError(
                    f"下载内容不完整: 期望 {int(asset_size)} 字节，实际 {downloaded_bytes} 字节"
                )

            # 步骤 4: 解压缩并校验 CRC 到临时目录（仍未改动目标目录，仍可安全取消）
            self._update_task_fields(
                tool_id,
                {
                    "status": "extracting",
                    "percent": 99,
                    "speed_str": "",
                    "message": "正在校验并解压更新包...",
                    "cancellable": True,
                },
            )

            runner_service.emit_system_log(f"[{tool_name}] 下载完成，正在解压更新包并保留用户配置...", tool_id)

            temp_extract_dir = os.path.join(tempfile.gettempdir(), f"gab_ext_{tool_id}_{uuid.uuid4().hex[:6]}")
            os.makedirs(temp_extract_dir, exist_ok=True)
            safe_extract_zip(temp_zip_path, temp_extract_dir, verify_crc=True)

            if ev.is_set():
                raise DownloadCancelledError("更新已取消")

            # 检查解压根层级：若解压目录只包含一个单文件夹且无平级文件，自动下沉一级
            extracted_items = os.listdir(temp_extract_dir)
            actual_src_dir = temp_extract_dir
            if len(extracted_items) == 1:
                single_sub = os.path.join(temp_extract_dir, extracted_items[0])
                if os.path.isdir(single_sub):
                    actual_src_dir = single_sub

            # 步骤 5: 进入覆盖安装临界区——锁定取消、延迟至此再释放目录占用进程并合并覆盖
            self._update_task_fields(
                tool_id,
                {
                    "status": "extracting",
                    "percent": 99,
                    "cancellable": False,
                    "message": "正在覆盖安装并保留用户配置...",
                },
            )
            self.release_dir_occupations(tool.root_dir, tool_name)

            resolved_root = resolve_tool_root_dir(tool.root_dir)
            self.safe_extract_and_merge(actual_src_dir, resolved_root, tool_name)

            # 步骤 6: 刷新探测本地版本并同步同目录兄弟工具配置
            tool.update.current_version = tag_name
            tool.update.latest_version = tag_name
            tool.update.last_check_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

            try:
                from gab.adapters.registry import adapter_registry
                ad = adapter_registry.get_adapter(tool.adapter_id)
                detected = ad.probe_version(
                    root_dir=resolved_root,
                    exec_path=tool.cli_exec_path or tool.gui_exec_path,
                )
                if detected:
                    tool.update.current_version = detected
            except Exception:
                pass

            self._sync_sibling_versions(tool)

            success_msg = f"[{tool_name}] 自动更新安装完成！当前版本已成功升级至: {tool.update.current_version}"
            runner_service.emit_system_log(success_msg, tool_id)

            self._set_task_state(
                tool_id,
                {
                    "status": "completed",
                    "percent": 100,
                    "speed_str": "",
                    "message": success_msg,
                    "new_version": tool.update.current_version,
                    "cancellable": False,
                    "error": None,
                },
                tool=tool,
            )

        except DownloadCancelledError:
            cancel_msg = f"[{tool_name}] 工具更新已取消，已清理临时文件"
            runner_service.emit_system_log(cancel_msg, tool_id)
            self._set_task_state(
                tool_id,
                {
                    "status": "cancelled",
                    "percent": 0,
                    "speed_str": "",
                    "message": "更新已取消",
                    "cancellable": False,
                    "error": None,
                },
                tool=tool,
            )
        except Exception as e:
            err_msg = f"更新失败: {e}"
            runner_service.emit_system_log(f"[{tool_name}] {err_msg}", tool_id)
            self._set_task_state(
                tool_id,
                {
                    "status": "failed",
                    "percent": 0,
                    "speed_str": "",
                    "message": err_msg,
                    "cancellable": False,
                    "error": err_msg,
                },
                tool=tool,
            )
        finally:
            self._cleanup_task_controls(tool_id)
            # 清理临时文件
            if temp_zip_path and os.path.exists(temp_zip_path):
                try:
                    os.remove(temp_zip_path)
                except Exception:
                    pass
            if temp_extract_dir and os.path.exists(temp_extract_dir):
                try:
                    shutil.rmtree(temp_extract_dir, ignore_errors=True)
                except Exception:
                    pass

    def check_all_tools_update(self, source_label: str = "后台静默") -> Dict[str, Any]:
        """批量巡检所有工具本体的远端版本；同规范化 root_dir 复用单次远端查询并安全同步版本状态"""
        tools = list(config_manager.list_tools())
        grouped: Dict[str, List[ToolEntry]] = {}
        for tool in tools:
            root_key = normalize_tool_root(tool.root_dir)
            group_key = root_key or f"standalone:{tool.id}"
            grouped.setdefault(group_key, []).append(tool)

        checked = 0
        updated_tools: List[Dict[str, Any]] = []
        errors: List[Dict[str, str]] = []

        for group in grouped.values():
            target_tool: Optional[ToolEntry] = None
            for candidate in group:
                repo = (candidate.update.github_repo or "").strip()
                resolved_root = resolve_tool_root_dir(candidate.root_dir)
                has_git = bool(resolved_root and os.path.exists(os.path.join(resolved_root, ".git")))
                if repo or has_git:
                    target_tool = candidate
                    break
            if target_tool is None:
                continue

            checked += 1
            try:
                res = self.check_tool_update(target_tool)
                # 若批量回调被外部替换/未直接写回版本号，则从返回结果回填到主工具本体
                res_current = str(res.get("current_version") or "")
                res_latest = str(res.get("latest_version") or "")
                target_patch: Dict[str, Any] = {}
                if res_current and target_tool.update.current_version in ("", "未知"):
                    target_patch["current_version"] = res_current
                if res_latest and target_tool.update.latest_version in ("", "未知"):
                    target_patch["latest_version"] = res_latest
                if target_patch:
                    target_tool.update = target_tool.update.model_copy(update=target_patch)
                    config_manager.save_tool(target_tool)
                # 同 root_dir 的其他工具本体仅复用版本状态，严格保留彼此 name/game_id/adapter_id 等身份字段
                for other in group:
                    if other.id == target_tool.id:
                        continue
                    new_update = other.update.model_copy(update={
                        "current_version": target_tool.update.current_version,
                        "latest_version": target_tool.update.latest_version,
                        "last_check_time": target_tool.update.last_check_time,
                    })
                    if (
                        other.update.current_version != new_update.current_version
                        or other.update.latest_version != new_update.latest_version
                        or other.update.last_check_time != new_update.last_check_time
                    ):
                        other.update = new_update
                        config_manager.save_tool(other)
                if res.get("has_update"):
                    updated_tools.append({
                        "tool_id": target_tool.id,
                        "tool_name": target_tool.name,
                        "current_version": res.get("current_version", ""),
                        "latest_version": res.get("latest_version", ""),
                    })
                elif res.get("error"):
                    errors.append({"tool_id": target_tool.id, "tool_name": target_tool.name, "error": str(res["error"])})
            except Exception as e:
                errors.append({"tool_id": target_tool.id, "tool_name": target_tool.name, "error": str(e)})

        if checked > 0:
            if updated_tools:
                names = "、".join(f"{u['tool_name']}({u['latest_version']})" for u in updated_tools[:5])
                runner_service.emit_system_log(
                    f"[{source_label}版本巡检] 已检查 {checked} 项脚本，发现 {len(updated_tools)} 项可更新: {names}"
                )
            else:
                runner_service.emit_system_log(
                    f"[{source_label}版本巡检] 已检查 {checked} 项脚本，全部为最新版本。"
                )

        return {
            "success": True,
            "checked_count": checked,
            "updated_tools": updated_tools,
            "errors": errors,
        }

    def check_all_tools_updates_silent(self, source_label: str = "后台静默") -> Dict[str, Any]:
        """后台静默批量巡检兼容入口"""
        return self.check_all_tools_update(source_label=source_label)


updater_service = UpdaterService()
