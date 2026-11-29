# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 自身版本检测与便携版平滑升级服务 (Self Updater)
负责：
1. 复用 github_release_client 检测 GAB GitHub Release 最新版本与更新日志摘要
2. 便携安装态下安全下载并校验 Release .zip（防 Zip Slip、剥离单层目录、剔除压缩包内空 data/）
3. 生成纯 ASCII 延迟覆盖跳板脚本（robocopy 严格排除 data/）并在优雅退出主进程后无缝覆盖重启
"""

import json
import os
import shutil
import subprocess
import tempfile
import threading
import uuid
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import requests

from gab.core.win_utils import (
    DETACHED_FLAGS,
    NO_WINDOW_FLAGS,
    get_app_base_dir,
    get_resource_root,
    is_frozen_app,
    request_graceful_shutdown,
)
from gab.services.github_release_client import (
    fetch_latest_github_release,
    get_network_config,
    is_newer_version,
    select_best_windows_asset,
)

GAB_GITHUB_REPO = "qq1462112979-prog/GameAutomationBox"
APP_SERVER_EXE_NAME = "GameAutomationBox_Server.exe"


class SelfUpdaterService:
    """GAB 自身版本检查与便携版平滑更新服务"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._last_check: Optional[Dict[str, Any]] = None
        self._task: Dict[str, Any] = {
            "status": "idle",
            "percent": 0,
            "message": "",
            "error": "",
            "target_version": "",
        }

    @staticmethod
    def get_current_version() -> str:
        """从内置 package.json 读取当前 GAB 版本号"""
        pkg_path = get_resource_root() / "package.json"
        if pkg_path.is_file():
            try:
                data = json.loads(pkg_path.read_text(encoding="utf-8"))
                ver = str(data.get("version") or "").strip()
                if ver:
                    return ver
            except Exception:
                pass
        return "0.0.0"

    @staticmethod
    def is_portable_install() -> bool:
        """判断当前是否运行在 PyInstaller 便携/打包安装目录下"""
        if is_frozen_app():
            return True
        return (get_app_base_dir() / APP_SERVER_EXE_NAME).is_file()

    def get_cached_check(self) -> Optional[Dict[str, Any]]:
        with self._lock:
            return dict(self._last_check) if self._last_check else None

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            task_copy = dict(self._task)
            check_copy = dict(self._last_check) if self._last_check else None
        return {
            "success": True,
            "current_version": self.get_current_version(),
            "is_portable": self.is_portable_install(),
            "last_check": check_copy,
            "task": task_copy,
        }

    def check_self_update(self, force: bool = True) -> Dict[str, Any]:
        """检查 GAB 自身在 GitHub Releases 上的最新版本"""
        if not force:
            cached = self.get_cached_check()
            if cached is not None:
                return cached

        current_ver = self.get_current_version()
        is_portable = self.is_portable_install()
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        net_cfg = get_network_config()

        rel = fetch_latest_github_release(GAB_GITHUB_REPO, net_cfg)
        result: Dict[str, Any] = {
            "success": bool(rel.get("found") or rel.get("no_releases")),
            "current_version": current_ver,
            "latest_version": "",
            "has_update": False,
            "is_portable": is_portable,
            "release_url": f"https://github.com/{GAB_GITHUB_REPO}/releases",
            "release_notes": "",
            "published_at": "",
            "recommended_asset": None,
            "last_check_time": now_str,
            "error": str(rel.get("error") or ""),
        }

        if rel.get("found"):
            tag_name = str(rel.get("tag_name") or "").strip()
            assets = rel.get("assets") or []
            best_asset = select_best_windows_asset(assets, "GameAutomationBox")
            result["latest_version"] = tag_name
            result["has_update"] = is_newer_version(current_ver, tag_name)
            result["release_url"] = str(rel.get("release_url") or result["release_url"])
            result["release_notes"] = str(rel.get("release_notes") or "")
            result["published_at"] = str(rel.get("published_at") or "")
            if best_asset:
                result["recommended_asset"] = {
                    "name": best_asset.get("name") or "",
                    "url": best_asset.get("browser_download_url") or "",
                    "size_mb": round((best_asset.get("size") or 0) / (1024 * 1024), 2),
                }
        elif rel.get("no_releases"):
            result["error"] = "未获取到公开发布的 Release（若仓库为私有，请设为公开、配置 GITHUB_TOKEN 或登录 gh CLI）"

        with self._lock:
            self._last_check = dict(result)
        return result

    @staticmethod
    def prepare_portable_payload(zip_path: str, extract_root: str) -> str:
        """
        安全校验并解压 GAB 便携包，剥离单层根目录并强制移除包内 data/ 目录，
        确保平滑替换时绝不覆盖用户现有 data/gab_config.json 与 data/adapters/。
        """
        extract_dir = Path(extract_root).resolve()
        extract_dir.mkdir(parents=True, exist_ok=True)
        extract_real = os.path.realpath(str(extract_dir))

        with zipfile.ZipFile(zip_path, "r") as zf:
            for member in zf.infolist():
                dest_real = os.path.realpath(os.path.join(extract_real, member.filename))
                if os.path.commonpath([extract_real, dest_real]) != extract_real:
                    raise RuntimeError(f"压缩包包含非法越界路径: {member.filename}")
            zf.extractall(extract_dir)

        top_items = list(extract_dir.iterdir())
        src_dir = top_items[0] if len(top_items) == 1 and top_items[0].is_dir() else extract_dir
        if not any(src_dir.iterdir()):
            raise RuntimeError("解压后的更新包目录为空")

        bundled_data = src_dir / "data"
        if bundled_data.exists():
            shutil.rmtree(bundled_data, ignore_errors=True)

        return str(src_dir)

    @staticmethod
    def build_windows_apply_script(
        src_dir: str,
        target_dir: str,
        current_pid: int,
        relaunch_exe: str,
        temp_root: str,
    ) -> str:
        """生成纯 ASCII Windows 批处理跳板脚本（退出后安全覆盖并保留 data/）"""
        lines = [
            "@echo off",
            "setlocal",
            f"set \"SRC={src_dir}\"",
            f"set \"DST={target_dir}\"",
            f"set \"TMP={temp_root}\"",
            f"set \"EXE={relaunch_exe}\"",
            "set /a WAIT_COUNT=0",
            ":wait_loop",
            f"tasklist /FI \"PID eq {current_pid}\" 2>NUL | find /I \"{current_pid}\" >NUL",
            "if not errorlevel 1 (",
            "  set /a WAIT_COUNT+=1",
            "  if %WAIT_COUNT% GEQ 20 goto do_copy",
            "  ping 127.0.0.1 -n 2 >NUL",
            "  goto wait_loop",
            ")",
            ":do_copy",
            "robocopy \"%SRC%\" \"%DST%\" /E /XD data /IS /IT /R:5 /W:1 >NUL",
            "if exist \"%EXE%\" (",
            "  start \"\" \"%EXE%\"",
            ")",
            "if exist \"%TMP%\" rmdir /S /Q \"%TMP%\" >NUL 2>&1",
            "del /F /Q \"%~f0\" >NUL 2>&1",
        ]
        return "\r\n".join(lines) + "\r\n"

    def _has_active_tasks(self) -> bool:
        from gab.services.runner import runner_service
        from gab.services.scheduler import scheduler_service

        running = [
            it
            for it in (runner_service.get_running_tools_summary() or {}).values()
            if it and it.get("run_kind") != "service"
        ]
        return bool(running) or bool(scheduler_service.get_queue_state().get("running"))

    def start_self_upgrade(
        self,
        popen_fn: Callable[..., Any] = subprocess.Popen,
        shutdown_fn: Callable[..., None] = request_graceful_shutdown,
    ) -> Dict[str, Any]:
        """校验环境并启动后台线程下载、校验并应用 GAB 便携版升级"""
        if self._has_active_tasks():
            return {"success": False, "error": "当前仍有自动化任务或队列正在运行，请先停止任务后再升级 GAB。"}

        if not self.is_portable_install():
            return {
                "success": False,
                "portable_required": True,
                "error": "当前为源码开发运行模式，请使用 git pull 更新代码，或前往 GitHub Releases 下载便携包。",
            }

        with self._lock:
            if self._task.get("status") in ("downloading", "extracting", "applying"):
                return {"success": False, "error": "GAB 自身升级任务已在后台进行中，请勿重复触发。"}

        check_res = self.get_cached_check() or self.check_self_update(force=True)
        if not check_res.get("has_update"):
            return {"success": False, "error": check_res.get("error") or "当前已是最新版本，无需升级。"}

        asset = check_res.get("recommended_asset") or {}
        download_url = str(asset.get("url") or "").strip()
        asset_name = str(asset.get("name") or "").strip()
        if not download_url:
            return {"success": False, "error": "最新版本未提供可用的 Windows 便携压缩包资产，请前往 Release 页面手动下载。"}

        target_ver = str(check_res.get("latest_version") or "")
        with self._lock:
            self._task = {
                "status": "downloading",
                "percent": 0,
                "message": f"准备下载 {asset_name}...",
                "error": "",
                "target_version": target_ver,
            }

        threading.Thread(
            target=self._download_and_apply_worker,
            args=(download_url, asset_name, target_ver, popen_fn, shutdown_fn),
            daemon=True,
            name="GAB-SelfUpgrade",
        ).start()
        return {"success": True, "message": f"已启动 GAB {target_ver} 后台下载与升级流程", "target_version": target_ver}

    def _download_and_apply_worker(
        self,
        download_url: str,
        asset_name: str,
        target_ver: str,
        popen_fn: Callable[..., Any],
        shutdown_fn: Callable[..., None],
    ) -> None:
        from gab.services.runner import runner_service
        from gab.services.tray_service import tray_service
        from gab.services.window_manager import window_manager

        net_cfg = get_network_config()
        targets: List[str] = []
        if net_cfg.get("mirror_prefix"):
            targets.append(f"{net_cfg['mirror_prefix']}{download_url}")
        targets.append(download_url)

        work_root = Path(tempfile.mkdtemp(prefix=f"gab_self_upd_{uuid.uuid4().hex[:6]}_"))
        zip_path = work_root / (asset_name or "gab_update.zip")
        extract_root = work_root / "extracted"

        try:
            downloaded_ok = False
            last_err: Optional[Exception] = None
            for url in targets:
                try:
                    with requests.get(url, stream=True, timeout=20, proxies=net_cfg.get("proxies") or {}) as resp:
                        if resp.status_code not in (200, 206):
                            raise RuntimeError(f"HTTP 状态码异常: {resp.status_code}")
                        total = int(resp.headers.get("content-length") or 0)
                        got = 0
                        with open(zip_path, "wb") as f:
                            for chunk in resp.iter_content(chunk_size=128 * 1024):
                                if not chunk:
                                    continue
                                f.write(chunk)
                                got += len(chunk)
                                pct = min(95, int((got / total) * 95)) if total > 0 else 50
                                with self._lock:
                                    self._task["percent"] = pct
                                    self._task["message"] = f"正在下载 {asset_name} ({pct}%)..."
                    downloaded_ok = True
                    break
                except Exception as exc:
                    last_err = exc
                    if zip_path.exists():
                        zip_path.unlink(missing_ok=True)

            if not downloaded_ok:
                raise RuntimeError(f"下载更新包失败: {last_err}")

            with self._lock:
                self._task["status"] = "extracting"
                self._task["percent"] = 96
                self._task["message"] = "正在校验更新包并保护 data/ 目录..."

            src_dir = self.prepare_portable_payload(str(zip_path), str(extract_root))
            zip_path.unlink(missing_ok=True)

            base_dir = get_app_base_dir()
            relaunch_exe = str(base_dir / APP_SERVER_EXE_NAME)
            if os.name != "nt":
                raise RuntimeError("自动覆盖重启仅支持 Windows 平台")

            script_path = Path(tempfile.gettempdir()) / f"gab_apply_upd_{uuid.uuid4().hex[:8]}.cmd"
            script_text = self.build_windows_apply_script(
                src_dir=src_dir,
                target_dir=str(base_dir),
                current_pid=os.getpid(),
                relaunch_exe=relaunch_exe,
                temp_root=str(work_root),
            )
            script_path.write_text(script_text, encoding="ascii")

            with self._lock:
                self._task["status"] = "applying"
                self._task["percent"] = 100
                self._task["message"] = f"更新包就绪，正在退出主程序以应用 {target_ver} 并保留 data/ 配置..."

            runner_service.emit_system_log(
                f"[GAB 自更新] 更新包 {target_ver} 已校验完成，即将退出并平滑覆盖升级（已锁定保留 data/ 目录）。"
            )
            popen_fn(
                ["cmd.exe", "/c", str(script_path)],
                cwd=tempfile.gettempdir(),
                creationflags=DETACHED_FLAGS | NO_WINDOW_FLAGS,
                close_fds=True,
            )
            try:
                window_manager.close()
            except Exception:
                pass
            tray_service.stop()
            shutdown_fn(delay_sec=0.5, force_fallback_sec=3.0)
        except Exception as exc:
            shutil.rmtree(work_root, ignore_errors=True)
            err_msg = str(exc)
            runner_service.emit_system_log(f"[GAB 自更新] 升级失败: {err_msg}")
            with self._lock:
                self._task = {
                    "status": "failed",
                    "percent": 0,
                    "message": f"升级失败: {err_msg}",
                    "error": err_msg,
                    "target_version": target_ver,
                }


self_updater_service = SelfUpdaterService()

