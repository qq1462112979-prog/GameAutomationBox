# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 桌面壳生命周期与窗口控制门面 (Window Manager Facade)
负责：
1. GAB 原生桌面客户端 / 浏览器兜底窗口的探测、就绪等待、前置、最小化与关闭
2. 第三方 GUI 工具客户端窗口接管与对 win32_window_ops 的统一门面委派
"""

import ctypes
import os
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

from gab.core.io_utils import build_no_proxy_opener
from gab.core.win_utils import allow_set_foreground_any, get_app_base_dir, get_runtime_dir
from gab.services import win32_window_ops

win32gui: Any = win32_window_ops.win32gui
win32con: Any = win32_window_ops.win32con
HAS_WIN32: bool = win32_window_ops.HAS_WIN32


def _get_window_thread_pid(hwnd: int) -> tuple[int, int]:
    """通过 Win32 user32.GetWindowThreadProcessId 获取窗口所属线程 ID 与进程 PID"""
    return win32_window_ops.get_window_thread_pid(hwnd)


class WindowManager:
    """Windows 桌面窗口极简控制服务与 Win32 窗口操作门面"""

    def __init__(self):
        self._frontend_proc: Optional[subprocess.Popen] = None

    def _module_env(self) -> Any:
        return sys.modules.get(__name__)

    @staticmethod
    def _resolve_tauri_exe(base_dir: Optional[Path] = None) -> Path:
        """定位原生 Tauri 桌面壳 bin/GameAutomationBox.exe（兼容版本化子目录与平铺布局）"""
        if base_dir is None:
            cand = get_runtime_dir() / "bin" / "GameAutomationBox.exe"
            if cand.is_file():
                return cand
            return get_app_base_dir() / "bin" / "GameAutomationBox.exe"

        base_path = Path(base_dir)
        try:
            if base_path.resolve() == get_app_base_dir().resolve():
                cand = get_runtime_dir() / "bin" / "GameAutomationBox.exe"
                if cand.is_file():
                    return cand
        except OSError:
            pass
        return base_path / "bin" / "GameAutomationBox.exe"

    def find_gab_window_hwnd(self, base_dir: Optional[Path] = None) -> Optional[int]:
        """仅定位由后端拉起的前端进程或 bin/GameAutomationBox.exe 的主窗口，不做全局标题盲扫"""
        if not HAS_WIN32 or os.name != "nt":
            return None

        pids: List[int] = []
        proc = self._frontend_proc
        if proc is not None and proc.poll() is None:
            pids.append(proc.pid)

        try:
            import psutil

            expected_exe = os.path.normcase(
                os.path.normpath(os.path.abspath(str(self._resolve_tauri_exe(base_dir))))
            )
            for p in psutil.process_iter(["pid", "name", "exe"]):
                p_name = (p.info.get("name") or "").lower()
                p_exe = p.info.get("exe") or ""
                norm_exe = os.path.normcase(os.path.normpath(os.path.abspath(p_exe))) if p_exe else ""
                if (norm_exe and norm_exe == expected_exe) or (not norm_exe and p_name == "gameautomationbox.exe"):
                    pid = int(p.info["pid"])
                    if pid not in pids:
                        pids.append(pid)
        except Exception:
            pass

        if not pids:
            return None
        windows = self.find_windows_for_pids(pids, title_hints=["GameAutomationBox"])
        return int(windows[0]["hwnd"]) if windows else None

    def minimize(self) -> Dict[str, Any]:
        """最小化 GAB 桌面窗口（若已处于最小化状态则幂等跳过）"""
        if not HAS_WIN32 or os.name != "nt":
            return {"success": False, "error": "不支持"}
        hwnd = self.find_gab_window_hwnd()
        if not hwnd:
            return {"success": False, "error": "未找到窗口句柄"}
        try:
            if ctypes.windll.user32.IsIconic(hwnd):
                return {"success": True, "already_minimized": True}
            win32gui.ShowWindow(hwnd, win32con.SW_MINIMIZE)
            return {"success": True, "already_minimized": False}
        except Exception as e:
            return {"success": False, "error": str(e)}

    def close(self) -> Dict[str, Any]:
        """关闭 GAB 桌面窗口"""
        if not HAS_WIN32 or os.name != "nt":
            return {"success": False, "error": "不支持"}
        hwnd = self.find_gab_window_hwnd()
        if not hwnd:
            return {"success": False, "error": "未找到窗口句柄"}
        try:
            win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
            return {"success": True}
        except Exception as e:
            return {"success": False, "error": str(e)}

    # ------------------------------------------------------------------
    # GAB 主桌面窗口就绪等待、聚焦与按需拉起 (Desktop Shell Launcher)
    # ------------------------------------------------------------------
    @staticmethod
    def wait_for_server_ready(url: str, timeout: float = 15.0) -> bool:
        """发起本地直连 HTTP 探活（绕过代理），确保后端就绪后再拉起前端窗口"""
        health_url = f"{url.rstrip('/')}/api/state"
        start = time.time()
        opener = build_no_proxy_opener()

        while time.time() - start < timeout:
            try:
                req = urllib.request.Request(
                    health_url,
                    headers={"User-Agent": "GAB-HealthCheck/1.0"},
                )
                with opener.open(req, timeout=1.0) as resp:
                    if resp.status == 200:
                        time.sleep(0.15)
                        return True
            except Exception:
                pass
            time.sleep(0.2)
        return False

    def focus_existing_gab_window(self, base_dir: Optional[Path] = None) -> bool:
        """前置已存在的 GAB 原生壳或由后端拉起的前端窗口"""
        hwnd = self.find_gab_window_hwnd(base_dir=base_dir)
        if not hwnd:
            return False
        try:
            self._bring_hwnd_to_front(hwnd)
            return True
        except Exception:
            return False

    def open_gab_desktop_window(
        self,
        url: str,
        wait_ready: bool = True,
        base_dir: Optional[Path] = None,
    ) -> bool:
        """按需启动 GAB 前端窗口：优先原生 Tauri 桌面壳 (8765 端口)，否则回退系统默认浏览器"""
        if wait_ready and not self.wait_for_server_ready(url, timeout=15.0):
            print(f"[GAB] 提示：等待服务就绪超时，正在尝试通过默认通道打开: {url}")
            webbrowser.open(url)
            return True

        allow_set_foreground_any()

        root_dir = Path(base_dir) if base_dir else get_app_base_dir()
        parsed_port = urlparse(url).port or 8765
        target_local_url = f"http://127.0.0.1:{parsed_port}"

        tauri_exe = self._resolve_tauri_exe(root_dir)
        if tauri_exe.exists():
            try:
                print(f"[GAB] 正在启动原生一体化无框桌面客户端: {tauri_exe} (目标: {target_local_url}) ...")
                launch_env = os.environ.copy()
                launch_env["GAB_TARGET_URL"] = target_local_url
                self._frontend_proc = subprocess.Popen(
                    [str(tauri_exe), "--url", target_local_url],
                    cwd=str(tauri_exe.parent),
                    env=launch_env,
                )
                return True
            except Exception as e:
                print(f"[GAB] 启动原生客户端失败: {e}，将回退至系统默认浏览器...")

        webbrowser.open(url)
        return True

    def open_or_focus_desktop_window(
        self,
        url: str = "",
        wait_ready: bool = False,
        base_dir: Optional[Path] = None,
    ) -> Dict[str, Any]:
        """先尝试前置已有 GAB 窗口；若当前处于纯托盘无前端态则按需拉起前端窗口"""
        target_url = (url or "").strip()
        if not target_url:
            from gab.core.config import config_manager
            from gab.services.remote_access import remote_auth_manager

            port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
            target_url = f"http://127.0.0.1:{port}"

        if self.focus_existing_gab_window(base_dir=base_dir):
            return {"success": True, "action": "focused", "url": target_url}

        self.open_gab_desktop_window(target_url, wait_ready=wait_ready, base_dir=base_dir)
        return {"success": True, "action": "opened", "url": target_url}

    # ------------------------------------------------------------------
    # Win32 窗口控制与多显示器校准门面（委派至 win32_window_ops）
    # ------------------------------------------------------------------
    def find_windows_for_pids(
        self,
        pids: List[int],
        title_hints: Optional[List[str]] = None,
    ) -> List[Dict[str, Any]]:
        return win32_window_ops.find_windows_for_pids(
            pids, title_hints=title_hints, win32_env=self._module_env()
        )

    def _bring_hwnd_to_front(self, hwnd: int) -> None:
        win32_window_ops.bring_hwnd_to_front(hwnd, win32_env=self._module_env())

    def takeover_process_window(
        self,
        pids: List[int],
        action: str = "focus",
        title_hints: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        return win32_window_ops.takeover_process_window(
            pids,
            action=action,
            title_hints=title_hints,
            win32_env=self._module_env(),
            find_windows_fn=self.find_windows_for_pids,
            bring_to_front_fn=self._bring_hwnd_to_front,
        )

    def takeover_tool_window(
        self,
        tool: Any,
        runner: Any,
        action: str = "focus",
        auto_start: bool = True,
    ) -> Dict[str, Any]:
        """探测、拉起并控制第三方工具的原生 GUI 窗口（前置唤起 / 最小化 / 恢复 / 关闭）"""
        from gab.adapters.registry import adapter_registry
        from gab.core.config import config_manager
        from gab.services.process_monitor import process_monitor_service

        act = (action or "focus").strip().lower()
        adapter = adapter_registry.get_adapter(tool.adapter_id)
        title_hints = adapter.get_window_title_hints()

        def _collect_pids() -> List[int]:
            base_pids: List[int] = []
            ctx = getattr(runner, "active_contexts", {}).get(tool.id) if runner else None
            if ctx:
                p_obj = getattr(ctx, "process", None)
                if p_obj and p_obj.poll() is None:
                    base_pids.append(int(p_obj.pid))
                elif getattr(ctx, "adopted_pid", None):
                    base_pids.append(int(ctx.adopted_pid))

            running_summary = runner.get_running_tools_summary() if runner and hasattr(runner, "get_running_tools_summary") else {}
            matched = process_monitor_service.find_tool_process_pids(
                configured_tools=config_manager.list_resolved_processes(),
                target_tool_id=tool.id,
                running_tools_summary=running_summary,
            )
            for mp in matched:
                if mp not in base_pids:
                    base_pids.append(mp)
            return process_monitor_service.expand_process_tree_pids(base_pids)

        pids = _collect_pids()
        if pids:
            res = self.takeover_process_window(pids, action=act, title_hints=title_hints)
            return {
                **res,
                "ready": bool(res.get("found")),
                "already_running": True,
                "pid": res.get("pid") or pids[0],
            }

        if not auto_start or act not in ("focus", "restore"):
            return {
                "success": act == "probe",
                "ready": False,
                "found": False,
                "already_running": False,
                "action": act,
                "message": f"{tool.name} 客户端尚未运行",
                "error": "" if act == "probe" else f"{tool.name} 客户端尚未运行",
            }

        launch_res = runner.launch_tool_client(tool, background=False)
        if not launch_res.get("success"):
            return {
                "success": False,
                "ready": False,
                "found": False,
                "action": act,
                "error": launch_res.get("error", "拉起客户端失败"),
                "status_code": launch_res.get("status_code", 400),
            }

        launched_pid = launch_res.get("pid")
        deadline = time.time() + 4.0
        while time.time() < deadline:
            time.sleep(0.25)
            probe_pids = _collect_pids()
            if launched_pid:
                for ep in process_monitor_service.expand_process_tree_pids([int(launched_pid)]):
                    if ep not in probe_pids:
                        probe_pids.append(ep)
            if not probe_pids:
                continue
            win_res = self.takeover_process_window(probe_pids, action=act, title_hints=title_hints)
            if win_res.get("found"):
                return {
                    **win_res,
                    "ready": True,
                    "already_running": bool(launch_res.get("already_running")),
                    "pid": win_res.get("pid") or launched_pid,
                }

        return {
            "success": True,
            "ready": False,
            "found": False,
            "already_running": bool(launch_res.get("already_running")),
            "action": act,
            "pid": launched_pid,
            "message": f"已启动 {tool.name} 客户端，窗口仍在初始化中",
        }

    def list_monitors(self) -> List[Dict[str, Any]]:
        return win32_window_ops.list_monitors(win32_env=self._module_env())

    def inspect_window(self, hwnd: int) -> Dict[str, Any]:
        return win32_window_ops.inspect_window(hwnd, win32_env=self._module_env())

    @staticmethod
    def collect_pids_for_game(
        seed_pids: Optional[List[int]] = None,
        process_names: Optional[List[str]] = None,
    ) -> List[int]:
        return win32_window_ops.collect_pids_for_game(seed_pids=seed_pids, process_names=process_names)

    def _find_best_game_window(
        self,
        seed_pids: Optional[List[int]],
        process_names: Optional[List[str]],
        title_hints: Optional[List[str]],
        wait_sec: float,
    ) -> Optional[Dict[str, Any]]:
        return win32_window_ops.find_best_game_window(
            seed_pids,
            process_names,
            title_hints,
            wait_sec,
            collect_pids_fn=self.collect_pids_for_game,
            find_windows_fn=self.find_windows_for_pids,
            inspect_window_fn=self.inspect_window,
            win32_env=self._module_env(),
        )

    def apply_window_profile(
        self,
        seed_pids: Optional[List[int]] = None,
        process_names: Optional[List[str]] = None,
        win_cfg: Optional[Any] = None,
        title_hints: Optional[List[str]] = None,
        wait_sec: float = 0.0,
    ) -> Dict[str, Any]:
        return win32_window_ops.apply_window_profile(
            seed_pids=seed_pids,
            process_names=process_names,
            win_cfg=win_cfg,
            title_hints=title_hints,
            wait_sec=wait_sec,
            win32_env=self._module_env(),
            find_best_fn=self._find_best_game_window,
            inspect_window_fn=self.inspect_window,
            list_monitors_fn=self.list_monitors,
            bring_to_front_fn=self._bring_hwnd_to_front,
        )


window_manager = WindowManager()
