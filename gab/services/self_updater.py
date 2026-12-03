# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 自身版本检测与便携版平滑升级服务 (Self Updater)
负责：
1. 复用 github_release_client 检测 GAB GitHub Release 最新版本与更新日志摘要
2. 便携安装态下安全下载并校验 Release .zip（防 Zip Slip、剥离单层目录、剔除压缩包内空 data/）
3. 生成纯 ASCII 延迟覆盖跳板脚本（robocopy 严格排除 data/）并在优雅退出主进程后无缝覆盖重启
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from gab.core.config import _write_text_atomic
from gab.core.win_utils import (
    DETACHED_FLAGS,
    NO_WINDOW_FLAGS,
    get_app_base_dir,
    get_resource_root,
    get_runtime_dir,
    is_frozen_app,
    request_graceful_shutdown,
)
from gab.services.github_release_client import (
    download_github_release_asset,
    fetch_latest_github_release,
    get_network_config,
    is_newer_version,
    select_best_windows_asset,
)

GAB_GITHUB_REPO = "qq1462112979-prog/GameAutomationBox"
APP_SERVER_EXE_NAME = "GameAutomationBox_Server.exe"
ROOT_LAUNCHER_EXE_NAME = "GameAutomationBox.exe"
CURRENT_VERSION_FILE = "current.txt"
VERSIONS_DIR_NAME = "versions"
MAX_RETAINED_VERSIONS = 2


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
        base_dir = get_app_base_dir()
        if (base_dir / APP_SERVER_EXE_NAME).is_file():
            return True
        return (base_dir / ROOT_LAUNCHER_EXE_NAME).is_file() and (base_dir / VERSIONS_DIR_NAME).is_dir()

    @staticmethod
    def is_versioned_install() -> bool:
        """判断当前是否处于『versions/<ver>/ + 根启动器』版本子目录架构"""
        runtime_dir = get_runtime_dir()
        base_dir = get_app_base_dir()
        return (
            is_frozen_app()
            and runtime_dir.parent.name.lower() == VERSIONS_DIR_NAME
            and (base_dir / ROOT_LAUNCHER_EXE_NAME).is_file()
        )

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
            result["source"] = str(rel.get("source") or "")
            if best_asset:
                asset_name = best_asset.get("name") or ""
                asset_size = int(best_asset.get("size") or 0)
                sha_asset = self._find_sha256_asset(assets, asset_name)
                result["recommended_asset"] = {
                    "name": asset_name,
                    "url": best_asset.get("browser_download_url") or "",
                    "api_url": best_asset.get("url") or "",
                    "size": asset_size,
                    "size_mb": round(asset_size / (1024 * 1024), 2),
                    "sha256_url": (sha_asset.get("browser_download_url") or "") if sha_asset else "",
                    "sha256_api_url": (sha_asset.get("url") or "") if sha_asset else "",
                }
        elif rel.get("no_releases"):
            result["error"] = "未获取到公开发布的 Release（若仓库为私有，请设为公开、配置 GITHUB_TOKEN 或登录 gh CLI）"

        with self._lock:
            self._last_check = dict(result)
        return result

    @staticmethod
    def _find_sha256_asset(assets: List[Dict[str, Any]], asset_name: str) -> Optional[Dict[str, Any]]:
        """查找与主压缩包匹配的 .sha256 校验文件资产"""
        target_name = f"{asset_name}.sha256".lower() if asset_name else ""
        for a in assets:
            name = str(a.get("name") or "").strip().lower()
            if target_name and name == target_name:
                return a
        for a in assets:
            name = str(a.get("name") or "").strip().lower()
            if name in ("sha256sums.txt", "sha256sums"):
                return a
        return None

    @staticmethod
    def verify_zip_sha256(zip_path: Path, sha_text: str, asset_name: str = "") -> None:
        """解析 SHA256SUM 文本并严格核验更新包摘要"""
        expected_hex = ""
        target_lower = asset_name.strip().lower()
        for raw_line in (sha_text or "").splitlines():
            line = raw_line.strip()
            if not line:
                continue
            m = re.match(r"^([0-9a-fA-F]{64})(?:\s+\*?(.+))?$", line)
            if not m:
                continue
            digest_hex = m.group(1).lower()
            fname = (m.group(2) or "").strip().lower()
            if not fname or not target_lower or Path(fname).name == target_lower:
                expected_hex = digest_hex
                break

        if not expected_hex:
            raise RuntimeError("SHA256 校验文件格式无效或未包含目标更新包摘要")

        h = hashlib.sha256()
        with open(zip_path, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                h.update(chunk)
        actual_hex = h.hexdigest().lower()
        if actual_hex != expected_hex:
            raise RuntimeError(f"更新包 SHA256 校验不匹配（预期 {expected_hex[:12]}...，实际 {actual_hex[:12]}...）")

    @staticmethod
    def prepare_portable_payload(zip_path: str, extract_root: str) -> str:
        """
        安全校验并解压 GAB 便携包，校验 CRC、剥离单层根目录并强制移除包内 data/ 目录，
        确保平滑替换时绝不覆盖用户现有 data/gab_config.json 与 data/adapters/。
        """
        extract_dir = Path(extract_root).resolve()
        extract_dir.mkdir(parents=True, exist_ok=True)
        extract_real = os.path.realpath(str(extract_dir))

        with zipfile.ZipFile(zip_path, "r") as zf:
            bad_member = zf.testzip()
            if bad_member is not None:
                raise RuntimeError(f"压缩包损坏或 CRC 校验失败: {bad_member}")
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
    def _sanitize_version_folder_name(target_ver: str) -> str:
        cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", (target_ver or "").strip()).strip("._-")
        if not cleaned or cleaned in (".", ".."):
            return "latest"
        return cleaned

    @staticmethod
    def resolve_versioned_payload(src_dir: Path) -> Tuple[Path, Optional[Path], bool]:
        """
        识别解压载荷形态（版本化布局 vs 传统平铺布局）：
        返回 (程序负载目录, 可选新根启动器路径, 是否来自版本化压缩包)
        """
        versions_sub = src_dir / VERSIONS_DIR_NAME
        launcher_cand = src_dir / ROOT_LAUNCHER_EXE_NAME
        new_launcher = launcher_cand if launcher_cand.is_file() else None

        if versions_sub.is_dir():
            for child in sorted(versions_sub.iterdir(), key=lambda p: p.name, reverse=True):
                if child.is_dir() and (child / APP_SERVER_EXE_NAME).is_file():
                    return child, new_launcher, True

        if (src_dir / APP_SERVER_EXE_NAME).is_file():
            return src_dir, new_launcher, False

        raise RuntimeError(f"更新包缺少主程序入口 {APP_SERVER_EXE_NAME}")

    @staticmethod
    def _sync_root_launcher(new_launcher: Optional[Path], base_dir: Path) -> None:
        """若新包附带了更新版根启动器，则在无文件锁状态下原子更新之"""
        if new_launcher is None or not new_launcher.is_file():
            return
        dest = base_dir / ROOT_LAUNCHER_EXE_NAME
        try:
            new_bytes = new_launcher.read_bytes()
            if dest.is_file() and dest.read_bytes() == new_bytes:
                return
            tmp_dest = base_dir / f".{ROOT_LAUNCHER_EXE_NAME}.{uuid.uuid4().hex[:6]}.tmp"
            tmp_dest.write_bytes(new_bytes)
            os.replace(tmp_dest, dest)
        except Exception:
            # 根启动器通常保持向后兼容，偶发占用时不影响版本目录切换
            pass

    @classmethod
    def apply_versioned_staging(
        cls,
        payload_dir: Path,
        new_launcher: Optional[Path],
        target_ver: str,
        base_dir: Path,
        current_runtime_dir: Path,
    ) -> Tuple[Path, Path]:
        """将校验通过的新版本载荷原子落盘至 versions/<ver>/ 并切换 current.txt"""
        versions_root = base_dir / VERSIONS_DIR_NAME
        versions_root.mkdir(parents=True, exist_ok=True)

        folder_name = cls._sanitize_version_folder_name(target_ver)
        target_dir = versions_root / folder_name
        try:
            same_as_running = target_dir.resolve() == current_runtime_dir.resolve()
        except OSError:
            same_as_running = False

        if same_as_running:
            target_dir = versions_root / f"{folder_name}_{uuid.uuid4().hex[:4]}"
        elif target_dir.exists():
            shutil.rmtree(target_dir, ignore_errors=True)
            if target_dir.exists():
                target_dir = versions_root / f"{folder_name}_{uuid.uuid4().hex[:4]}"

        shutil.move(str(payload_dir), str(target_dir))
        cls._sync_root_launcher(new_launcher, base_dir)
        _write_text_atomic(base_dir / CURRENT_VERSION_FILE, f"{target_dir.name}\n")

        relaunch_exe = base_dir / ROOT_LAUNCHER_EXE_NAME
        if not relaunch_exe.is_file():
            relaunch_exe = target_dir / APP_SERVER_EXE_NAME
        return target_dir, relaunch_exe

    @classmethod
    def cleanup_old_versions(cls, max_keep: int = MAX_RETAINED_VERSIONS) -> int:
        """启动后后台清理残留暂存目录与过期旧版本目录，保留当前版本及最近一个回退版本"""
        if not cls.is_versioned_install():
            return 0
        base_dir = get_app_base_dir()
        runtime_dir = get_runtime_dir()
        versions_root = base_dir / VERSIONS_DIR_NAME
        if not versions_root.is_dir():
            return 0

        removed = 0
        protected_names = {runtime_dir.name}
        cur_file = base_dir / CURRENT_VERSION_FILE
        if cur_file.is_file():
            try:
                cur_name = cur_file.read_text(encoding="utf-8").strip().lstrip("\ufeff")
                if cur_name:
                    protected_names.add(cur_name)
            except Exception:
                pass

        valid_others: List[Path] = []
        for entry in list(versions_root.iterdir()):
            if not entry.is_dir():
                continue
            if entry.name.startswith(".") or entry.name.endswith(".tmp"):
                shutil.rmtree(entry, ignore_errors=True)
                if not entry.exists():
                    removed += 1
                continue
            if entry.name in protected_names:
                continue
            valid_others.append(entry)

        valid_others.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        keep_extra = max(0, max_keep - len(protected_names))
        for stale_dir in valid_others[keep_extra:]:
            shutil.rmtree(stale_dir, ignore_errors=True)
            if not stale_dir.exists():
                removed += 1
        return removed

    @staticmethod
    def build_windows_apply_script(
        src_dir: str,
        target_dir: str,
        current_pid: int,
        relaunch_exe: str,
        temp_root: str,
    ) -> str:
        """生成纯 ASCII Windows 批处理兜底跳板脚本（仅用于旧平铺目录升级，带日志与错误守卫）"""
        log_file = f"{target_dir}\\data\\logs\\self_update.log"
        lines = [
            "@echo off",
            "setlocal",
            f"set \"SRC={src_dir}\"",
            f"set \"DST={target_dir}\"",
            f"set \"TMP={temp_root}\"",
            f"set \"EXE={relaunch_exe}\"",
            f"set \"LOG={log_file}\"",
            "if not exist \"%DST%\\data\\logs\" mkdir \"%DST%\\data\\logs\" >NUL 2>&1",
            f"echo [GAB-Updater] waiting pid={current_pid} >> \"%LOG%\"",
            "set /a WAIT_COUNT=0",
            ":wait_loop",
            f"tasklist /FI \"PID eq {current_pid}\" 2>NUL | find /I \"{current_pid}\" >NUL",
            "if not errorlevel 1 (",
            "  set /a WAIT_COUNT+=1",
            "  if %WAIT_COUNT% GEQ 30 goto wait_ui",
            "  ping 127.0.0.1 -n 2 >NUL",
            "  goto wait_loop",
            ")",
            ":wait_ui",
            "taskkill /F /IM GameAutomationBox.exe >NUL 2>&1",
            "ping 127.0.0.1 -n 2 >NUL",
            "robocopy \"%SRC%\" \"%DST%\" /E /XD data /IS /IT /R:5 /W:1 >> \"%LOG%\" 2>&1",
            "if errorlevel 8 (",
            "  echo [GAB-Updater] robocopy failed errorlevel=%ERRORLEVEL% >> \"%LOG%\"",
            "  goto cleanup",
            ")",
            "if exist \"%EXE%\" (",
            f"  start \"\" \"%EXE%\" --wait-pid {current_pid} --delay-start 0.3",
            ")",
            ":cleanup",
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
        api_asset_url = str(asset.get("api_url") or "").strip()
        sha256_url = str(asset.get("sha256_url") or "").strip()
        sha256_api_url = str(asset.get("sha256_api_url") or "").strip()
        release_source = str(check_res.get("source") or "").strip()
        expected_size = int(asset.get("size") or 0)
        asset_name = str(asset.get("name") or "").strip()
        if not download_url and not api_asset_url:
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
            args=(
                download_url,
                asset_name,
                target_ver,
                popen_fn,
                shutdown_fn,
                api_asset_url,
                release_source,
                expected_size,
                sha256_url,
                sha256_api_url,
            ),
            daemon=True,
            name="GAB-SelfUpgrade",
        ).start()
        return {"success": True, "message": f"已启动 GAB {target_ver} 后台下载与升级流程", "target_version": target_ver}

    @staticmethod
    def _close_frontend_gracefully(window_manager: Any) -> None:
        try:
            window_manager.close()
        except Exception:
            pass
        proc = getattr(window_manager, "_frontend_proc", None)
        if proc is not None and proc.poll() is None:
            deadline = time.time() + 1.0
            while time.time() < deadline and proc.poll() is None:
                time.sleep(0.05)
            if proc.poll() is None:
                try:
                    proc.terminate()
                except Exception:
                    pass

    def _download_and_apply_worker(
        self,
        download_url: str,
        asset_name: str,
        target_ver: str,
        popen_fn: Callable[..., Any],
        shutdown_fn: Callable[..., None],
        api_asset_url: str = "",
        release_source: str = "",
        expected_size: int = 0,
        sha256_url: str = "",
        sha256_api_url: str = "",
    ) -> None:
        from gab.services.runner import runner_service
        from gab.services.tray_service import tray_service
        from gab.services.window_manager import window_manager

        net_cfg = get_network_config()
        base_dir = get_app_base_dir()
        runtime_dir = get_runtime_dir()

        # 版本化安装或存在 versions 目录时优先把暂存解压放到同盘 versions/.staging_*，确保跨目录原子重命名
        if self.is_versioned_install() or (base_dir / VERSIONS_DIR_NAME).is_dir():
            staging_parent = base_dir / VERSIONS_DIR_NAME
            staging_parent.mkdir(parents=True, exist_ok=True)
            work_root = Path(tempfile.mkdtemp(prefix=f".staging_{uuid.uuid4().hex[:6]}_", dir=str(staging_parent)))
        else:
            work_root = Path(tempfile.mkdtemp(prefix=f"gab_self_upd_{uuid.uuid4().hex[:6]}_"))

        zip_path = work_root / (asset_name or "gab_update.zip")
        sha_path = work_root / "asset.sha256"
        extract_root = work_root / "extracted"

        def _on_progress(got: int, total: int) -> None:
            pct = min(95, int((got / total) * 95)) if total > 0 else 50
            with self._lock:
                self._task["percent"] = pct
                self._task["message"] = f"正在下载 {asset_name} ({pct}%)..."

        try:
            try:
                download_github_release_asset(
                    browser_download_url=download_url,
                    dest_path=str(zip_path),
                    net_cfg=net_cfg,
                    api_asset_url=api_asset_url,
                    release_source=release_source,
                    expected_size=expected_size,
                    timeout=20,
                    on_progress=_on_progress,
                )
            except Exception as exc:
                raise RuntimeError(f"下载更新包失败: {exc}") from exc

            with self._lock:
                self._task["status"] = "extracting"
                self._task["percent"] = 96
                self._task["message"] = "正在校验更新包签名/CRC 并保护 data/ 目录..."

            if sha256_url or sha256_api_url:
                try:
                    download_github_release_asset(
                        browser_download_url=sha256_url,
                        dest_path=str(sha_path),
                        net_cfg=net_cfg,
                        api_asset_url=sha256_api_url,
                        release_source=release_source,
                        timeout=15,
                    )
                    self.verify_zip_sha256(zip_path, sha_path.read_text(encoding="utf-8", errors="replace"), asset_name)
                except Exception as exc:
                    raise RuntimeError(f"更新包完整性校验失败: {exc}") from exc
                finally:
                    sha_path.unlink(missing_ok=True)

            src_dir = Path(self.prepare_portable_payload(str(zip_path), str(extract_root)))
            zip_path.unlink(missing_ok=True)

            if os.name != "nt":
                raise RuntimeError("自动升级重启仅支持 Windows 平台")

            payload_dir, new_launcher, payload_is_versioned = self.resolve_versioned_payload(src_dir)
            use_versioned_switch = self.is_versioned_install() or payload_is_versioned

            if use_versioned_switch:
                # 方案 1：无锁版本子目录切换，零 .cmd / 零 robocopy / 零闪黑框
                target_dir, relaunch_exe = self.apply_versioned_staging(
                    payload_dir=payload_dir,
                    new_launcher=new_launcher,
                    target_ver=target_ver or asset_name,
                    base_dir=base_dir,
                    current_runtime_dir=runtime_dir,
                )
                shutil.rmtree(work_root, ignore_errors=True)

                with self._lock:
                    self._task["status"] = "applying"
                    self._task["percent"] = 100
                    self._task["message"] = f"新版本已就绪 ({target_dir.name})，正在平滑重启切换..."

                runner_service.emit_system_log(
                    f"[GAB 自更新] 新版本 {target_ver} 已就绪 (versions/{target_dir.name})，正在平滑重启切换（已锁定保留 data/ 目录）。"
                )
                popen_fn(
                    [str(relaunch_exe), "--wait-pid", str(os.getpid()), "--delay-start", "0.3"],
                    cwd=str(relaunch_exe.parent),
                    creationflags=DETACHED_FLAGS,
                    close_fds=True,
                )
            else:
                # 兼容旧平铺包回退路径：仅使用 NO_WINDOW_FLAGS，禁用矛盾的 DETACHED|NO_WINDOW 标志
                relaunch_exe = base_dir / APP_SERVER_EXE_NAME
                script_path = Path(tempfile.gettempdir()) / f"gab_apply_upd_{uuid.uuid4().hex[:8]}.cmd"
                script_text = self.build_windows_apply_script(
                    src_dir=str(payload_dir),
                    target_dir=str(base_dir),
                    current_pid=os.getpid(),
                    relaunch_exe=str(relaunch_exe),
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
                    creationflags=NO_WINDOW_FLAGS,
                    close_fds=True,
                )

            self._close_frontend_gracefully(window_manager)
            tray_service.stop()
            shutdown_fn(delay_sec=0.3, force_fallback_sec=2.5)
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

