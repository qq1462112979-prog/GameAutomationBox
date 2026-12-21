# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 自身版本检测与便携版平滑升级服务 (Self Updater)
负责：
1. 复用 github_release_client 检测 GAB GitHub Release 最新版本与更新日志摘要
2. 便携安装态下安全下载并校验 Release .zip（防 Zip Slip、剥离单层目录、剔除压缩包内空 data/）
3. 生成纯 ASCII 延迟覆盖跳板脚本（robocopy 严格排除 data/）并在优雅退出主进程后无缝覆盖重启
"""

import hashlib
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from gab.core.io_utils import read_app_package_version, safe_extract_zip, write_text_atomic
from gab.core.win_utils import (
    DETACHED_FLAGS,
    NO_WINDOW_FLAGS,
    build_self_launch_command,
    get_app_base_dir,
    get_resource_root,
    get_runtime_dir,
    is_frozen_app,
    request_graceful_shutdown,
)
from gab.services.git_source_updater import (
    apply_git_source_pull,
    check_git_source_update,
    is_git_source_repo,
    is_git_working_tree_dirty,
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
MAX_RETAINED_VERSIONS = 1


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
        return read_app_package_version(get_resource_root(), fallback="0.0.0")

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

    @classmethod
    def is_git_source_install(cls) -> bool:
        """判断当前是否运行在可直接通过 Git 拉取更新的源码仓库模式"""
        if cls.is_portable_install():
            return False
        return is_git_source_repo(get_app_base_dir())

    @classmethod
    def get_install_mode(cls) -> str:
        """返回安装形态标识: portable | git_source | source"""
        if cls.is_portable_install():
            return "portable"
        if cls.is_git_source_install():
            return "git_source"
        return "source"

    def get_cached_check(self) -> Optional[Dict[str, Any]]:
        with self._lock:
            return dict(self._last_check) if self._last_check else None

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            task_copy = dict(self._task)
            check_copy = dict(self._last_check) if self._last_check else None
        is_portable = self.is_portable_install()
        is_git_source = (not is_portable) and self.is_git_source_install()
        install_mode = "portable" if is_portable else ("git_source" if is_git_source else "source")
        return {
            "success": True,
            "current_version": self.get_current_version(),
            "is_portable": is_portable,
            "is_git_source": is_git_source,
            "install_mode": install_mode,
            "can_self_update": is_portable or is_git_source,
            "last_check": check_copy,
            "task": task_copy,
        }

    def check_self_update(self, force: bool = True) -> Dict[str, Any]:
        """检查 GAB 最新版本（便携版查 GitHub Release，Git 源码模式查远端分支提交）"""
        if not force:
            cached = self.get_cached_check()
            if cached is not None:
                return cached

        current_ver = self.get_current_version()
        is_portable = self.is_portable_install()
        net_cfg = get_network_config()

        if not is_portable and self.is_git_source_install():
            result = check_git_source_update(get_app_base_dir(), current_ver, net_cfg, GAB_GITHUB_REPO)
            with self._lock:
                self._last_check = dict(result)
            return result

        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        rel = fetch_latest_github_release(GAB_GITHUB_REPO, net_cfg)
        result: Dict[str, Any] = {
            "success": bool(rel.get("found") or rel.get("no_releases")),
            "current_version": current_ver,
            "latest_version": "",
            "has_update": False,
            "is_portable": is_portable,
            "is_git_source": False,
            "install_mode": "portable" if is_portable else "source",
            "can_self_update": is_portable,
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
            result["error"] = "未获取到公开发布的 Release（若仓库为私有，请设为公开或配置 GITHUB_TOKEN）"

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
        safe_extract_zip(zip_path, extract_dir, verify_crc=True)

        top_items = list(extract_dir.iterdir())
        src_dir = top_items[0] if len(top_items) == 1 and top_items[0].is_dir() else extract_dir
        if not any(src_dir.iterdir()):
            raise RuntimeError("解压后的更新包目录为空")

        for protected_dir in ("data", "tools"):
            bundled = src_dir / protected_dir
            if bundled.exists():
                shutil.rmtree(bundled, ignore_errors=True)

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

    @staticmethod
    def _read_current_version_file(base_dir: Path) -> Optional[str]:
        cur_file = base_dir / CURRENT_VERSION_FILE
        if not cur_file.is_file():
            return None
        try:
            return cur_file.read_text(encoding="utf-8")
        except Exception:
            return None

    @classmethod
    def restore_current_version_file(cls, base_dir: Path, previous_text: Optional[str]) -> None:
        """回滚 current.txt 到切换前的内容（原文件不存在时删除它）"""
        cur_file = base_dir / CURRENT_VERSION_FILE
        if previous_text is None:
            try:
                cur_file.unlink(missing_ok=True)
            except OSError:
                pass
            return
        write_text_atomic(cur_file, previous_text)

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
        current_file = base_dir / CURRENT_VERSION_FILE
        previous_current = cls._read_current_version_file(base_dir)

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
        try:
            cls._sync_root_launcher(new_launcher, base_dir)
            write_text_atomic(current_file, f"{target_dir.name}\n")
        except Exception:
            cls.restore_current_version_file(base_dir, previous_current)
            raise

        relaunch_exe = base_dir / ROOT_LAUNCHER_EXE_NAME
        if not relaunch_exe.is_file():
            relaunch_exe = target_dir / APP_SERVER_EXE_NAME
        return target_dir, relaunch_exe

    @classmethod
    def _collect_cleanup_targets(cls, max_keep: int = MAX_RETAINED_VERSIONS) -> Tuple[List[Path], List[Path]]:
        """返回 (临时暂存目录列表, 超出保留上限的过期版本目录列表)"""
        if not cls.is_versioned_install():
            return [], []
        base_dir = get_app_base_dir()
        runtime_dir = get_runtime_dir()
        versions_root = base_dir / VERSIONS_DIR_NAME
        if not versions_root.is_dir():
            return [], []

        protected_names = {runtime_dir.name}
        cur_file = base_dir / CURRENT_VERSION_FILE
        if cur_file.is_file():
            try:
                cur_name = cur_file.read_text(encoding="utf-8").strip().lstrip("\ufeff")
                if cur_name:
                    protected_names.add(cur_name)
            except Exception:
                pass

        temp_dirs: List[Path] = []
        valid_others: List[Path] = []
        for entry in list(versions_root.iterdir()):
            if not entry.is_dir():
                continue
            if entry.name.startswith(".") or entry.name.endswith(".tmp"):
                temp_dirs.append(entry)
                continue
            if entry.name in protected_names:
                continue
            valid_others.append(entry)

        valid_others.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        keep_extra = max(0, max_keep - len(protected_names))
        return temp_dirs, valid_others[keep_extra:]

    @classmethod
    def has_stale_versions(cls, max_keep: int = MAX_RETAINED_VERSIONS) -> bool:
        temp_dirs, stale_dirs = cls._collect_cleanup_targets(max_keep=max_keep)
        return bool(temp_dirs or stale_dirs)

    @classmethod
    def cleanup_old_versions(cls, max_keep: int = MAX_RETAINED_VERSIONS) -> int:
        """启动后清理残留暂存目录与过期旧版本目录（默认仅保留当前激活版本）"""
        temp_dirs, stale_dirs = cls._collect_cleanup_targets(max_keep=max_keep)
        removed = 0
        for target_dir in temp_dirs + stale_dirs:
            shutil.rmtree(target_dir, ignore_errors=True)
            if not target_dir.exists():
                removed += 1
        return removed

    def _has_active_tasks(self) -> bool:
        from gab.services.runner import runner_service
        from gab.services.scheduler import scheduler_service

        return (
            runner_service.get_running_tasks_count() > 0
            or bool(scheduler_service.get_queue_state().get("running"))
        )

    def _begin_checking_task(self, checking_message: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            if self._task.get("status") in ("checking", "downloading", "extracting", "applying"):
                return {"success": False, "error": "GAB 自身升级任务已在后台进行中，请勿重复触发。"}
            self._task = {
                "status": "checking", "percent": 0, "message": checking_message,
                "error": "", "target_version": "",
            }

    def _abort_pre_download(self, error_msg: str) -> Dict[str, Any]:
        with self._lock:
            self._task = {
                "status": "idle",
                "percent": 0,
                "message": "",
                "error": error_msg,
                "target_version": "",
            }
        return {"success": False, "error": error_msg}

    def start_self_upgrade(
        self,
        popen_fn: Callable[..., Any] = subprocess.Popen,
        shutdown_fn: Callable[..., None] = request_graceful_shutdown,
    ) -> Dict[str, Any]:
        """校验环境并启动后台线程执行 GAB 升级（支持便携版与 Git 源码模式）"""
        if self._has_active_tasks():
            return {"success": False, "error": "当前仍有自动化任务或队列正在运行，请先停止任务后再升级 GAB。"}

        is_portable = self.is_portable_install()
        if not is_portable:
            if self.is_git_source_install():
                return self._start_git_source_upgrade(popen_fn=popen_fn, shutdown_fn=shutdown_fn)
            return {
                "success": False,
                "portable_required": True,
                "error": "当前为源码开发运行模式，请使用 git pull 更新代码，或前往 GitHub Releases 下载便携包。",
            }

        busy_error = self._begin_checking_task("正在检查 GAB 最新版本...")
        if busy_error:
            return busy_error

        try:
            check_res = self.get_cached_check() or self.check_self_update(force=True)
        except Exception as exc:
            return self._abort_pre_download(f"检查更新失败: {exc}")
        if not check_res.get("has_update"):
            return self._abort_pre_download(str(check_res.get("error") or "当前已是最新版本，无需升级。"))

        asset = check_res.get("recommended_asset") or {}
        download_url = str(asset.get("url") or "").strip()
        api_asset_url = str(asset.get("api_url") or "").strip()
        sha256_url = str(asset.get("sha256_url") or "").strip()
        sha256_api_url = str(asset.get("sha256_api_url") or "").strip()
        release_source = str(check_res.get("source") or "").strip()
        expected_size = int(asset.get("size") or 0)
        asset_name = str(asset.get("name") or "").strip()
        if not download_url and not api_asset_url:
            return self._abort_pre_download("最新版本未提供可用的 Windows 便携压缩包资产，请前往 Release 页面手动下载。")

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
        previous_current_text: Optional[str] = None
        staging_applied = False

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
            if not (self.is_versioned_install() or payload_is_versioned):
                raise RuntimeError("当前仅支持版本化便携包 (versions/<ver>/) 平滑切换，请重新下载完整便携发行包")

            # 无锁版本子目录切换，零 .cmd / 零 robocopy / 零闪黑框
            previous_current_text = self._read_current_version_file(base_dir)
            target_dir, relaunch_exe = self.apply_versioned_staging(
                payload_dir=payload_dir,
                new_launcher=new_launcher,
                target_ver=target_ver or asset_name,
                base_dir=base_dir,
                current_runtime_dir=runtime_dir,
            )
            staging_applied = True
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

            self._close_frontend_gracefully(window_manager)
            tray_service.stop()
            shutdown_fn(delay_sec=0.3, force_fallback_sec=2.5)
        except Exception as exc:
            if staging_applied:
                try:
                    self.restore_current_version_file(base_dir, previous_current_text)
                except Exception:
                    pass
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

    def _start_git_source_upgrade(
        self,
        popen_fn: Callable[..., Any] = subprocess.Popen,
        shutdown_fn: Callable[..., None] = request_graceful_shutdown,
    ) -> Dict[str, Any]:
        """校验 Git 源码仓库状态并在后台拉取最新提交后平滑重启。"""
        base_dir = get_app_base_dir()
        if is_git_working_tree_dirty(base_dir):
            return {
                "success": False,
                "error": "当前 Git 工作区存在未提交改动，请先提交或暂存后再执行源码自动更新。",
            }

        busy_error = self._begin_checking_task("正在检查 GAB 最新源码版本...")
        if busy_error:
            return busy_error

        try:
            check_res = self.get_cached_check() or self.check_self_update(force=True)
        except Exception as exc:
            return self._abort_pre_download(f"检查更新失败: {exc}")
        if not check_res.get("has_update"):
            return self._abort_pre_download(str(check_res.get("error") or "当前源码已是最新提交，无需更新。"))

        target_ver = str(check_res.get("latest_version") or "latest")
        with self._lock:
            self._task = {
                "status": "downloading",
                "percent": 20,
                "message": f"正在从远端拉取最新源码 ({target_ver})...",
                "error": "",
                "target_version": target_ver,
            }

        threading.Thread(
            target=self._git_source_upgrade_worker,
            args=(target_ver, popen_fn, shutdown_fn),
            daemon=True,
            name="GAB-GitSelfUpgrade",
        ).start()
        return {"success": True, "message": f"已启动 GAB Git 源码更新 ({target_ver})", "target_version": target_ver}

    def _git_source_upgrade_worker(
        self,
        target_ver: str,
        popen_fn: Callable[..., Any],
        shutdown_fn: Callable[..., None],
    ) -> None:
        import sys
        from gab.services.runner import runner_service
        from gab.services.tray_service import tray_service
        from gab.services.window_manager import window_manager

        base_dir = get_app_base_dir()
        net_cfg = get_network_config()

        try:
            with self._lock:
                self._task["status"] = "extracting"
                self._task["percent"] = 60
                self._task["message"] = "正在执行 git pull --ff-only 同步源码..."

            pull_info = apply_git_source_pull(base_dir, net_cfg)
            req_changed = bool(pull_info.get("requirements_changed"))
            desktop_changed = bool(pull_info.get("desktop_changed"))
            new_commit = str(pull_info.get("new_commit") or target_ver)

            relaunch_args = ["--wait-pid", str(os.getpid()), "--delay-start", "0.3"]
            if "--console" in sys.argv[1:]:
                relaunch_args.append("--console")
            else:
                relaunch_args.append("--silent")
            if req_changed:
                relaunch_args.append("--sync-deps")

            relaunch_exe, cmd_args = build_self_launch_command(
                relaunch_args,
                prefer_windowless=("--console" not in sys.argv[1:]),
                prefer_launcher=False,
            )

            hints: List[str] = []
            if req_changed:
                hints.append("依赖清单有变更，重启时将自动同步 requirements.txt")
            if desktop_changed:
                hints.append("桌面壳源码有变更，可按需运行 py scripts/build_desktop.py")
            hint_suffix = f"（{'；'.join(hints)}）" if hints else ""

            with self._lock:
                self._task["status"] = "applying"
                self._task["percent"] = 100
                self._task["message"] = f"源码已同步至 {new_commit}，正在平滑重启{hint_suffix}..."

            runner_service.emit_system_log(
                f"[GAB 自更新] Git 源码已更新至 {new_commit}，正在平滑重启{hint_suffix}（已保留 data/ 与 tools/）。"
            )
            popen_fn(
                [relaunch_exe, *cmd_args],
                cwd=str(base_dir),
                creationflags=DETACHED_FLAGS if os.name == "nt" else 0,
                close_fds=True,
            )

            self._close_frontend_gracefully(window_manager)
            tray_service.stop()
            shutdown_fn(delay_sec=0.3, force_fallback_sec=2.5)
        except Exception as exc:
            err_msg = str(exc)
            runner_service.emit_system_log(f"[GAB 自更新] Git 源码更新失败: {err_msg}")
            with self._lock:
                self._task = {
                    "status": "failed",
                    "percent": 0,
                    "message": f"升级失败: {err_msg}",
                    "error": err_msg,
                    "target_version": target_ver,
                }


self_updater_service = SelfUpdaterService()

