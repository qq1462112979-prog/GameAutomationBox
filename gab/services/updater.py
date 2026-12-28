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


class UpdaterService:
    """第三方自动化工具版本检测与自动更新服务"""

    def __init__(self):
        self._lock = threading.Lock()
        # 跟踪当前进行中的更新任务: tool_id -> task_status_dict
        self._tasks: Dict[str, Dict[str, Any]] = {}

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
                cm = fetch_latest_github_commit(repo, net_cfg)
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
                if candidate.get("status") in ("preparing", "downloading", "extracting"):
                    return dict(candidate)
                if fallback_task is None:
                    fallback_task = candidate
            if fallback_task is not None:
                return dict(fallback_task)
        return {"status": "idle", "percent": 0, "message": "无更新任务进行中"}

    # -------------------------------------------------------------------------
    # 更新执行调度入口
    # -------------------------------------------------------------------------
    def execute_tool_update(self, tool: ToolEntry) -> Dict[str, Any]:
        """
        触发工具的实际更新操作：
        1. 优先调用第三方自带更新器 (builtin_updater_cmd)
        2. 若为 Git 仓库部署，异步执行 git pull
        3. 若为 GitHub Release 发行版，异步下载 Asset 并安全解压覆盖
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

        # 1. 优先检查是否有配置内置更新程序
        if tool.update.builtin_updater_cmd:
            cmd = tool.update.builtin_updater_cmd
            cwd = resolved_root if (resolved_root and os.path.exists(resolved_root)) else None
            try:
                cmd_parts = split_safe_command(cmd)
                if not cmd_parts:
                    return {"success": False, "error": "内置更新命令为空"}
                proc = subprocess.Popen(cmd_parts, cwd=cwd, shell=False, creationflags=NO_WINDOW_FLAGS)
                runner_service.emit_system_log(f"已启动 [{tool.name}] 内置更新程序 (PID={proc.pid}): {cmd}", tool.id)
                return {"success": True, "message": f"已启动第三方内置更新程序: {cmd}"}
            except Exception as e:
                return {"success": False, "error": f"调用内置更新程序失败: {e}"}

        # 2. 检查是否可以通过 Git Pull 自动更新
        if resolved_root and os.path.exists(os.path.join(resolved_root, ".git")):
            with self._lock:
                existing = self._tasks.get(tool.id)
                if existing and existing.get("status") in ("downloading", "extracting", "preparing"):
                    return {"success": False, "error": f"当前工具已在更新中 ({existing.get('message', '')})"}
                self._tasks[tool.id] = {
                    "status": "downloading",
                    "percent": 30,
                    "speed_str": "",
                    "message": "正在执行 git pull 拉取最新代码...",
                    "error": None,
                }
            t = threading.Thread(target=self._run_git_pull_update, args=(tool,), daemon=True)
            t.start()
            return {
                "success": True,
                "status": "started",
                "message": f"已在后台启动 [{tool.name}] Git Pull 更新..."
            }

        # 3. GitHub Release 发行版自动下载解压更新
        repo = (tool.update.github_repo or "").strip().strip("/")
        if not repo or not re.match(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$", repo):
            return {
                "success": False,
                "error": "未配置合法的 GitHub 仓库路径 (owner/repo) 或更新方式，无法执行自动更新"
            }

        with self._lock:
            existing = self._tasks.get(tool.id)
            if existing and existing.get("status") in ("downloading", "extracting", "preparing"):
                return {"success": False, "error": f"当前工具已在更新中 ({existing.get('message', '')})"}
            self._tasks[tool.id] = {
                "status": "preparing",
                "percent": 0,
                "speed_str": "",
                "message": "正在获取最新 Release 详情并排查进程占用...",
                "error": None,
            }

        t = threading.Thread(target=self._run_github_release_update, args=(tool,), daemon=True)
        t.start()
        return {
            "success": True,
            "status": "started",
            "message": f"已在后台启动 [{tool.name}] 的 Release 安装包下载与更新..."
        }

    # -------------------------------------------------------------------------
    # 后台线程：Git Pull 更新执行
    # -------------------------------------------------------------------------
    def _run_git_pull_update(self, tool: ToolEntry) -> None:
        tool_id = tool.id
        with self._lock:
            self._tasks[tool_id] = {
                "status": "downloading",
                "percent": 30,
                "speed_str": "",
                "message": "正在执行 git pull 拉取最新代码...",
                "error": None
            }
        runner_service.emit_system_log(f"[{tool.name}] 正在执行 git pull 同步最新代码...", tool_id)
        try:
            resolved_root = resolve_tool_root_dir(tool.root_dir)
            out = subprocess.check_output(
                ["git", "pull"],
                cwd=resolved_root,
                stderr=subprocess.STDOUT,
                timeout=60,
                creationflags=NO_WINDOW_FLAGS
            )
            output_text = decode_console_bytes(out).strip()
            runner_service.emit_system_log(f"[{tool.name}] Git 更新输出:\n{output_text}", tool_id)
            self.check_tool_update(tool)
            with self._lock:
                self._tasks[tool_id] = {
                    "status": "completed",
                    "percent": 100,
                    "speed_str": "",
                    "message": "Git Pull 更新完成",
                    "error": None
                }
        except Exception as e:
            err_msg = f"Git Pull 执行失败: {e}"
            runner_service.emit_system_log(f"[{tool.name}] {err_msg}", tool_id)
            with self._lock:
                self._tasks[tool_id] = {
                    "status": "failed",
                    "percent": 0,
                    "speed_str": "",
                    "message": err_msg,
                    "error": err_msg
                }

    # -------------------------------------------------------------------------
    # 后台线程：GitHub Release 自动下载并解压覆盖
    # -------------------------------------------------------------------------
    def _run_github_release_update(self, tool: ToolEntry) -> None:
        tool_id = tool.id
        tool_name = tool.name
        temp_zip_path = None
        temp_extract_dir = None

        with self._lock:
            self._tasks[tool_id] = {
                "status": "preparing",
                "percent": 0,
                "speed_str": "",
                "message": "正在获取最新 Release 详情并排查进程占用...",
                "error": None
            }

        runner_service.emit_system_log(f"正在为 [{tool_name}] 准备自动更新...", tool_id)

        try:
            # 步骤 1: 扫描并清理可能占用目录的进程
            self.release_dir_occupations(tool.root_dir, tool_name)

            # 步骤 2: 查询最新 Release 信息并挑选最佳 Windows 压缩包 (API 限流时自动回退网页端)
            repo = tool.update.github_repo.strip().strip("/")
            net_cfg = get_network_config()
            rel = fetch_latest_github_release(repo, net_cfg)
            if not rel.get("found"):
                err_detail = rel.get("error") or "仓库未发布任何 Release"
                raise RuntimeError(f"获取 GitHub Release 失败: {err_detail}")

            tag_name = rel.get("tag_name") or "latest"
            assets = rel.get("assets", [])

            best_asset = select_best_windows_asset(assets, tool_name)
            if not best_asset:
                raise RuntimeError("未在 Release 中找到适用于 Windows 系统的压缩包资产")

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

            with self._lock:
                self._tasks[tool_id] = {
                    "status": "downloading",
                    "percent": 0,
                    "downloaded_bytes": 0,
                    "total_bytes": asset_size,
                    "speed_str": "连接中...",
                    "message": f"正在下载 {asset_name} ({size_mb} MB)...",
                    "asset_name": asset_name,
                    "new_version": tag_name,
                    "error": None
                }

            # 步骤 3-4: 执行流式下载（自动兼容加速镜像与私有仓库 API 鉴权通道）
            progress_state = {
                "last_log_time": time.time(),
                "last_log_bytes": 0,
            }

            def _on_attempt(_mode: str, target_url: str) -> None:
                progress_state["last_log_time"] = time.time()
                progress_state["last_log_bytes"] = 0
                runner_service.emit_system_log(f"[{tool_name}] 正在连接下载源: {target_url[:60]}...", tool_id)

            def _on_attempt_error(_mode: str, exc: Exception) -> None:
                runner_service.emit_system_log(f"[{tool_name}] 下载源连接失败，尝试备用线路: {exc}", tool_id)

            def _on_progress(downloaded: int, total_length: int) -> None:
                now = time.time()
                duration = now - progress_state["last_log_time"]
                if duration < 0.8:
                    return
                speed_mb = (downloaded - progress_state["last_log_bytes"]) / (1024 * 1024) / duration
                pct = int((downloaded / total_length) * 100) if total_length > 0 else 0
                pct = min(99, max(0, pct))
                speed_str = f"{speed_mb:.1f} MB/s"

                with self._lock:
                    self._tasks[tool_id]["percent"] = pct
                    self._tasks[tool_id]["downloaded_bytes"] = downloaded
                    self._tasks[tool_id]["total_bytes"] = total_length
                    self._tasks[tool_id]["speed_str"] = speed_str
                    self._tasks[tool_id]["message"] = f"下载中 {pct}% ({speed_str})"

                if pct % 20 == 0:
                    runner_service.emit_system_log(
                        f"[{tool_name}] 下载进度: {pct}% ({round(downloaded/(1024*1024), 1)}/{round(total_length/(1024*1024), 1)} MB, {speed_str})",
                        tool_id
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
                )
            except Exception as e:
                raise RuntimeError(f"下载失败: {e}") from e

            downloaded_bytes = int(dl_res.get("downloaded_bytes") or 0)
            if asset_size and downloaded_bytes != int(asset_size):
                raise RuntimeError(
                    f"下载内容不完整: 期望 {int(asset_size)} 字节，实际 {downloaded_bytes} 字节"
                )

            # 步骤 5: 解压缩到临时解压目录
            with self._lock:
                self._tasks[tool_id]["status"] = "extracting"
                self._tasks[tool_id]["percent"] = 99
                self._tasks[tool_id]["message"] = "正在安全解压并覆盖安装..."

            runner_service.emit_system_log(f"[{tool_name}] 下载完成，正在解压更新包并保留用户配置...", tool_id)

            temp_extract_dir = os.path.join(tempfile.gettempdir(), f"gab_ext_{tool_id}_{uuid.uuid4().hex[:6]}")
            os.makedirs(temp_extract_dir, exist_ok=True)
            safe_extract_zip(temp_zip_path, temp_extract_dir, verify_crc=True)

            # 检查解压根层级：若解压目录只包含一个单文件夹且无平级文件，自动下沉一级
            extracted_items = os.listdir(temp_extract_dir)
            actual_src_dir = temp_extract_dir
            if len(extracted_items) == 1:
                single_sub = os.path.join(temp_extract_dir, extracted_items[0])
                if os.path.isdir(single_sub):
                    actual_src_dir = single_sub

            # 步骤 6: 保护用户配置，安全合并覆盖到 tool.root_dir
            resolved_root = resolve_tool_root_dir(tool.root_dir)
            self.safe_extract_and_merge(actual_src_dir, resolved_root, tool_name)

            # 步骤 7: 刷新探测本地版本并落盘配置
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

            config_manager.save_tool(tool)

            success_msg = f"[{tool_name}] 自动更新安装完成！当前版本已成功升级至: {tool.update.current_version}"
            runner_service.emit_system_log(success_msg, tool_id)

            with self._lock:
                self._tasks[tool_id] = {
                    "status": "completed",
                    "percent": 100,
                    "speed_str": "",
                    "message": success_msg,
                    "new_version": tool.update.current_version,
                    "error": None
                }

        except Exception as e:
            err_msg = f"更新失败: {e}"
            runner_service.emit_system_log(f"[{tool_name}] {err_msg}", tool_id)
            with self._lock:
                self._tasks[tool_id] = {
                    "status": "failed",
                    "percent": 0,
                    "speed_str": "",
                    "message": err_msg,
                    "error": err_msg
                }
        finally:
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
