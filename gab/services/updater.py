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
import shutil
import zipfile
import tempfile
import threading
import subprocess
from datetime import datetime
from typing import Dict, Any, Optional, List
import requests
import psutil

from gab.core.models import ToolConfig, UpdateMethod
from gab.core.config import config_manager
from gab.core.win_utils import NO_WINDOW_FLAGS
from gab.services.runner import runner_service, decode_console_bytes


# 受保护的用户配置目录名称 (在覆盖更新时若本地已有文件坚决保留，不予覆盖)
PRESERVED_DIR_NAMES = {"config", "options", "custom", "user", "cache", "debug", "logs", "saved"}


class UpdaterService:
    """第三方自动化工具版本检测与自动更新服务"""

    def __init__(self):
        self._lock = threading.Lock()
        # 跟踪当前进行中的更新任务: tool_id -> task_status_dict
        self._tasks: Dict[str, Dict[str, Any]] = {}

    # -------------------------------------------------------------------------
    # 网络代理与下载镜像辅助
    # -------------------------------------------------------------------------
    @staticmethod
    def get_network_config() -> Dict[str, Any]:
        """获取当前配置的网络代理与 GitHub 加速镜像前缀"""
        settings = config_manager.config.settings
        http_proxy = getattr(settings, "http_proxy", "").strip()
        mirror_prefix = getattr(settings, "github_proxy_prefix", "https://ghfast.top/").strip()
        if mirror_prefix and not mirror_prefix.endswith("/"):
            mirror_prefix += "/"
        proxies = {}
        if http_proxy:
            proxies = {"http": http_proxy, "https": http_proxy}
        return {
            "proxies": proxies,
            "mirror_prefix": mirror_prefix
        }

    # -------------------------------------------------------------------------
    # 资产匹配算法 (Windows 桌面平台优化)
    # -------------------------------------------------------------------------
    @staticmethod
    def select_best_windows_asset(assets: List[Dict[str, Any]], tool_name: str = "") -> Optional[Dict[str, Any]]:
        """从 Release 资源列表中智能匹配最适合 Windows 系统的压缩包资产"""
        if not assets:
            return None

        # 严格排除非 Windows 平台/架构
        exclude_kw = [
            ".apk", "android", "arm64", "armv7", "aarch64", 
            "linux", "macos", "darwin", ".deb", ".rpm", ".dmg", ".pkg", ".appimage"
        ]

        candidates = []
        for a in assets:
            name = (a.get("name") or "").lower()
            if any(ex in name for ex in exclude_kw):
                continue
            if name.endswith((".zip", ".7z", ".rar", ".tar.gz")):
                candidates.append(a)

        if not candidates:
            return None

        # 评分模型
        def score_asset(asset: Dict[str, Any]) -> int:
            score = 0
            name = (asset.get("name") or "").lower()
            clean_tool = re.sub(r"[^a-zA-Z0-9]", "", tool_name.lower())
            clean_name = re.sub(r"[^a-zA-Z0-9]", "", name)

            if "win" in name or "windows" in name:
                score += 50
            if "x86_64" in name or "x64" in name:
                score += 30
            if name.endswith(".zip"):
                score += 20
            elif name.endswith(".7z"):
                score += 10

            if clean_tool and clean_tool in clean_name:
                score += 40

            # 排除带 debug / symbols 符号包
            if "debug" in name or "symbols" in name:
                score -= 100

            return score

        candidates.sort(key=score_asset, reverse=True)
        return candidates[0]

    # -------------------------------------------------------------------------
    # 进程占用排查与清理
    # -------------------------------------------------------------------------
    @staticmethod
    def release_dir_occupations(root_dir: str, tool_name: str) -> None:
        """扫描并尝试终止占用目标根目录的所有运行中子进程，避免文件锁导致覆盖失败"""
        if not root_dir or not os.path.exists(root_dir):
            return

        norm_root = os.path.normcase(os.path.abspath(root_dir))
        for p in psutil.process_iter(['pid', 'name', 'exe']):
            try:
                exe = p.info.get('exe')
                if exe:
                    norm_exe = os.path.normcase(os.path.abspath(exe))
                    if norm_exe.startswith(norm_root):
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

    # -------------------------------------------------------------------------
    # 用户个性化配置保护与安全覆盖
    # -------------------------------------------------------------------------
    @staticmethod
    def safe_extract_and_merge(extracted_src_dir: str, target_dir: str, tool_name: str) -> None:
        """
        将解压出的源目录文件同步/覆盖至工具安装目录，严格保护用户现有配置
        """
        os.makedirs(target_dir, exist_ok=True)

        for root, dirs, files in os.walk(extracted_src_dir):
            rel_path = os.path.relpath(root, extracted_src_dir)
            target_root = os.path.join(target_dir, rel_path) if rel_path != "." else target_dir
            os.makedirs(target_root, exist_ok=True)

            first_segment = rel_path.split(os.sep)[0].lower() if rel_path != "." else ""
            is_protected_dir = first_segment in PRESERVED_DIR_NAMES

            for f in files:
                src_file = os.path.join(root, f)
                dst_file = os.path.join(target_root, f)

                # 核心保护逻辑：如果处于配置目录下，且本地已存在该文件，则跳过覆盖！
                if is_protected_dir and os.path.exists(dst_file):
                    continue

                try:
                    if os.path.exists(dst_file):
                        # 尝试解除只读属性
                        try:
                            os.chmod(dst_file, 0o777)
                        except Exception:
                            pass
                        os.remove(dst_file)
                    shutil.copy2(src_file, dst_file)
                except Exception as e:
                    runner_service.emit_system_log(f"[{tool_name}] 写入文件 {f} 出现警告: {e}")

    # -------------------------------------------------------------------------
    # 版本检测接口
    # -------------------------------------------------------------------------
    def check_tool_update(self, tool: ToolConfig) -> Dict[str, Any]:
        """检测指定工具的本地版本与远端最新版本"""
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        tool.update.last_check_time = now_str

        # 1. 通过统一适配器探测本地版本号
        if tool.root_dir and os.path.exists(tool.root_dir):
            try:
                from gab.adapters.registry import adapter_registry
                ad = adapter_registry.get_adapter(tool.adapter_id)
                detected_ver = ad.probe_version(
                    root_dir=tool.root_dir,
                    exec_path=tool.cli_exec_path or tool.gui_exec_path,
                )
                if detected_ver:
                    tool.update.current_version = detected_ver
            except Exception:
                pass

        # 2. 尝试通过 GitHub API 查询远端最新 Release 或 Commit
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
            net_cfg = self.get_network_config()
            headers = {"Accept": "application/vnd.github.v3+json", "User-Agent": "GameAutomationBox/1.0"}
            api_url = f"https://api.github.com/repos/{repo}/releases/latest"
            try:
                resp = requests.get(api_url, headers=headers, timeout=10, proxies=net_cfg["proxies"])
                if resp.status_code == 200:
                    data = resp.json()
                    tag_name = data.get("tag_name") or data.get("name") or "未知"
                    tool.update.latest_version = tag_name
                    release_info["latest_version"] = tag_name
                    release_info["release_url"] = data.get("html_url", release_info["release_url"])
                    release_info["release_notes"] = (data.get("body") or "")[:600]
                    for asset in data.get("assets", []):
                        release_info["download_assets"].append({
                            "name": asset.get("name"),
                            "url": asset.get("browser_download_url"),
                            "size_mb": round((asset.get("size") or 0) / (1024 * 1024), 2)
                        })
                    
                    # 匹配推荐的 Windows 资产
                    best_asset = self.select_best_windows_asset(data.get("assets", []), tool.name)
                    if best_asset:
                        release_info["recommended_asset"] = {
                            "name": best_asset.get("name"),
                            "url": best_asset.get("browser_download_url"),
                            "size_mb": round((best_asset.get("size") or 0) / (1024 * 1024), 2)
                        }

                    if tool.update.current_version not in ("未知", "待导入目录检测") and tag_name != tool.update.current_version:
                        release_info["has_update"] = True
                else:
                    # 分支维护项目检测 Commit
                    commits_url = f"https://api.github.com/repos/{repo}/commits?per_page=1"
                    c_resp = requests.get(commits_url, headers=headers, timeout=10, proxies=net_cfg["proxies"])
                    if c_resp.status_code == 200 and isinstance(c_resp.json(), list) and c_resp.json():
                        latest_c = c_resp.json()[0]
                        sha = (latest_c.get("sha") or "")[:7]
                        msg = latest_c.get("commit", {}).get("message", "").splitlines()[0]
                        tool.update.latest_version = f"git@{sha}"
                        release_info["latest_version"] = f"git@{sha} ({msg[:30]})"
                        if tool.update.current_version != f"git@{sha}":
                            release_info["has_update"] = True
            except Exception as e:
                release_info["error"] = f"连接 GitHub 检测更新超时或受限: {e}"

        config_manager.upsert_tool(tool)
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
        """获取指定工具的实时更新进度状态"""
        with self._lock:
            task = self._tasks.get(tool_id)
            if not task:
                return {"status": "idle", "percent": 0, "message": "无更新任务进行中"}
            return dict(task)

    # -------------------------------------------------------------------------
    # 更新执行调度入口
    # -------------------------------------------------------------------------
    def execute_tool_update(self, tool: ToolConfig) -> Dict[str, Any]:
        """
        触发工具的实际更新操作：
        1. 优先调用第三方自带更新器 (builtin_updater_cmd)
        2. 若为 Git 仓库部署，异步执行 git pull
        3. 若为 GitHub Release 发行版，异步下载 Asset 并安全解压覆盖
        """
        with self._lock:
            existing = self._tasks.get(tool.id)
            if existing and existing.get("status") in ("downloading", "extracting", "preparing"):
                return {
                    "success": False,
                    "error": f"当前工具已在更新中 ({existing.get('message', '')})"
                }

        # 1. 优先检查是否有配置内置更新程序
        if tool.update.builtin_updater_cmd:
            cmd = tool.update.builtin_updater_cmd
            cwd = tool.root_dir if (tool.root_dir and os.path.exists(tool.root_dir)) else None
            try:
                proc = subprocess.Popen(cmd, cwd=cwd, shell=True)
                runner_service.emit_system_log(f"已启动 [{tool.name}] 内置更新程序 (PID={proc.pid}): {cmd}", tool.id)
                return {"success": True, "message": f"已启动第三方内置更新程序: {cmd}"}
            except Exception as e:
                return {"success": False, "error": f"调用内置更新程序失败: {e}"}

        # 2. 检查是否可以通过 Git Pull 自动更新
        if tool.root_dir and os.path.exists(os.path.join(tool.root_dir, ".git")):
            t = threading.Thread(target=self._run_git_pull_update, args=(tool,), daemon=True)
            t.start()
            return {
                "success": True,
                "status": "started",
                "message": f"已在后台启动 [{tool.name}] Git Pull 更新..."
            }

        # 3. GitHub Release 发行版自动下载解压更新
        repo = (tool.update.github_repo or "").strip().strip("/")
        if not repo:
            return {
                "success": False,
                "error": "未配置 GitHub 仓库路径或更新方式，无法执行自动更新"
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
    def _run_git_pull_update(self, tool: ToolConfig) -> None:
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
            out = subprocess.check_output(
                ["git", "pull"],
                cwd=tool.root_dir,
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
    def _run_github_release_update(self, tool: ToolConfig) -> None:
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

            # 步骤 2: 查询最新 Release 信息并挑选最佳 Windows 压缩包
            repo = tool.update.github_repo.strip().strip("/")
            net_cfg = self.get_network_config()
            headers = {"Accept": "application/vnd.github.v3+json", "User-Agent": "GameAutomationBox/1.0"}
            api_url = f"https://api.github.com/repos/{repo}/releases/latest"

            resp = requests.get(api_url, headers=headers, timeout=12, proxies=net_cfg["proxies"])
            if resp.status_code != 200:
                raise RuntimeError(f"获取 GitHub Release 失败 (HTTP {resp.status_code})")

            release_data = resp.json()
            tag_name = release_data.get("tag_name") or release_data.get("name") or "latest"
            assets = release_data.get("assets", [])

            best_asset = self.select_best_windows_asset(assets, tool_name)
            if not best_asset:
                raise RuntimeError("未在 Release 中找到适用于 Windows 系统的 .zip 压缩包资产")

            asset_name = best_asset.get("name")
            download_url = best_asset.get("browser_download_url")
            asset_size = best_asset.get("size") or 0
            size_mb = round(asset_size / (1024 * 1024), 2)

            runner_service.emit_system_log(
                f"[{tool_name}] 匹配到更新安装包: {asset_name} ({size_mb} MB)，版本: {tag_name}", tool_id
            )

            # 步骤 3: 确定下载 URL (优先应用加速镜像)
            download_targets = []
            if net_cfg["mirror_prefix"]:
                download_targets.append(f"{net_cfg['mirror_prefix']}{download_url}")
            download_targets.append(download_url)

            # 准备临时存储文件
            temp_zip_path = os.path.join(tempfile.gettempdir(), f"gab_upd_{tool_id}_{int(time.time())}.zip")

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

            # 步骤 4: 执行流式下载
            download_success = False
            last_err = None

            for target_url in download_targets:
                runner_service.emit_system_log(f"[{tool_name}] 正在连接下载源: {target_url[:60]}...", tool_id)
                try:
                    with requests.get(target_url, stream=True, timeout=20, proxies=net_cfg["proxies"]) as r:
                        if r.status_code not in (200, 206):
                            raise RuntimeError(f"HTTP 状态码异常: {r.status_code}")

                        total_length = int(r.headers.get("content-length") or asset_size)
                        downloaded = 0
                        start_time = time.time()
                        last_log_time = start_time
                        last_log_bytes = 0

                        with open(temp_zip_path, "wb") as f:
                            for chunk in r.iter_content(chunk_size=128 * 1024):
                                if chunk:
                                    f.write(chunk)
                                    downloaded += len(chunk)
                                    now = time.time()
                                    duration = now - last_log_time
                                    
                                    # 每 0.8 秒更新一次速度与前端进度
                                    if duration >= 0.8:
                                        speed_mb = (downloaded - last_log_bytes) / (1024 * 1024) / duration
                                        pct = int((downloaded / total_length) * 100) if total_length > 0 else 0
                                        pct = min(99, max(0, pct))
                                        speed_str = f"{speed_mb:.1f} MB/s"
                                        
                                        with self._lock:
                                            self._tasks[tool_id]["percent"] = pct
                                            self._tasks[tool_id]["downloaded_bytes"] = downloaded
                                            self._tasks[tool_id]["total_bytes"] = total_length
                                            self._tasks[tool_id]["speed_str"] = speed_str
                                            self._tasks[tool_id]["message"] = f"下载中 {pct}% ({speed_str})"

                                        # 每 20% 在控制台输出一次阶段日志
                                        if int(pct) % 20 == 0:
                                            runner_service.emit_system_log(
                                                f"[{tool_name}] 下载进度: {pct}% ({round(downloaded/(1024*1024), 1)}/{round(total_length/(1024*1024), 1)} MB, {speed_str})",
                                                tool_id
                                            )

                                        last_log_time = now
                                        last_log_bytes = downloaded

                        download_success = True
                        break
                except Exception as e:
                    last_err = e
                    runner_service.emit_system_log(f"[{tool_name}] 下载源连接失败，尝试备用线路: {e}", tool_id)
                    if os.path.exists(temp_zip_path):
                        try:
                            os.remove(temp_zip_path)
                        except Exception:
                            pass

            if not download_success:
                raise RuntimeError(f"下载失败: {last_err}")

            # 步骤 5: 解压缩到临时解压目录
            with self._lock:
                self._tasks[tool_id]["status"] = "extracting"
                self._tasks[tool_id]["percent"] = 99
                self._tasks[tool_id]["message"] = "正在安全解压并覆盖安装..."

            runner_service.emit_system_log(f"[{tool_name}] 下载完成，正在解压更新包并保留用户配置...", tool_id)

            temp_extract_dir = os.path.join(tempfile.gettempdir(), f"gab_ext_{tool_id}_{int(time.time())}")
            os.makedirs(temp_extract_dir, exist_ok=True)

            with zipfile.ZipFile(temp_zip_path, 'r') as zip_ref:
                zip_ref.extractall(temp_extract_dir)

            # 检查解压根层级：若解压目录只包含一个单文件夹且无平级文件，自动下沉一级
            extracted_items = os.listdir(temp_extract_dir)
            actual_src_dir = temp_extract_dir
            if len(extracted_items) == 1:
                single_sub = os.path.join(temp_extract_dir, extracted_items[0])
                if os.path.isdir(single_sub):
                    actual_src_dir = single_sub

            # 步骤 6: 保护用户配置，安全合并覆盖到 tool.root_dir
            self.safe_extract_and_merge(actual_src_dir, tool.root_dir, tool_name)

            # 步骤 7: 刷新探测本地版本并落盘配置
            tool.update.current_version = tag_name
            tool.update.latest_version = tag_name
            tool.update.last_check_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

            try:
                from gab.adapters.registry import adapter_registry
                ad = adapter_registry.get_adapter(tool.adapter_id)
                detected = ad.probe_version(
                    root_dir=tool.root_dir,
                    exec_path=tool.cli_exec_path or tool.gui_exec_path,
                )
                if detected:
                    tool.update.current_version = detected
            except Exception:
                pass

            config_manager.upsert_tool(tool)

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


updater_service = UpdaterService()
