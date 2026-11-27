# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 极简桌面窗口控制服务 (Window Manager)
负责：
提供原生桌面客户端与备选浏览器模式下的窗口基础控制（最小化、最大化/还原、关闭）。
"""

import os
import shutil
import subprocess
import time
import ctypes
import urllib.request
import webbrowser
from ctypes import wintypes
from pathlib import Path
from typing import Dict, Any, List, Optional
from urllib.parse import urlparse

from gab.core.win_utils import get_app_base_dir

try:
    import win32gui
    import win32con
    HAS_WIN32 = True
except ImportError:
    HAS_WIN32 = False


_IGNORED_WINDOW_TITLES = {"default ime", "msctfime ui", "gdi+ window"}


def _get_window_thread_pid(hwnd: int) -> tuple[int, int]:
    """通过 Win32 user32.GetWindowThreadProcessId 获取窗口所属线程 ID 与进程 PID"""
    pid = wintypes.DWORD(0)
    tid = ctypes.windll.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return int(tid or 0), (pid.value or 0)


class WindowManager:
    """Windows 桌面窗口极简控制服务"""

    def __init__(self):
        self._frontend_proc: Optional[subprocess.Popen] = None

    def find_gab_window_hwnd(self, base_dir: Optional[Path] = None) -> Optional[int]:
        """仅定位由后端拉起的前端进程或 GameAutomationBox.exe 的主窗口，不做全局标题盲扫"""
        if not HAS_WIN32 or os.name != "nt":
            return None

        pids: List[int] = []
        proc = self._frontend_proc
        if proc is not None and proc.poll() is None:
            pids.append(proc.pid)

        try:
            import psutil

            root_dir = Path(base_dir) if base_dir else get_app_base_dir()
            expected_exe = os.path.normcase(os.path.normpath(os.path.abspath(str(root_dir / "bin" / "GameAutomationBox.exe"))))
            for p in psutil.process_iter(["pid", "name", "exe"]):
                p_name = (p.info.get("name") or "").lower()
                p_exe = p.info.get("exe") or ""
                norm_exe = os.path.normcase(os.path.normpath(os.path.abspath(p_exe))) if p_exe else ""
                if p_name == "gameautomationbox.exe" or (norm_exe and norm_exe == expected_exe):
                    pid = int(p.info["pid"])
                    if pid not in pids:
                        pids.append(pid)
        except Exception:
            pass

        if not pids:
            return None
        windows = self.find_windows_for_pids(pids, title_hints=["GameAutomationBox"])
        return int(windows[0]["hwnd"]) if windows else None

    def get_display_metrics(self) -> Dict[str, Any]:
        """获取当前工作区与 DPI 缩放指标"""
        default_metrics = {
            "screen_w": 1920,
            "screen_h": 1080,
            "logical_work_w": 1920,
            "logical_work_h": 1080,
            "dpi": 96,
            "scale": 1.0,
        }
        if os.name != "nt":
            return default_metrics
        try:
            user32 = ctypes.windll.user32
            screen_w = int(user32.GetSystemMetrics(0) or 1920)
            screen_h = int(user32.GetSystemMetrics(1) or 1080)
            dpi = 96
            hwnd = self.find_gab_window_hwnd()
            if hwnd and hasattr(user32, "GetDpiForWindow"):
                dpi = int(user32.GetDpiForWindow(hwnd) or 96)
            elif hasattr(user32, "GetDpiForSystem"):
                dpi = int(user32.GetDpiForSystem() or 96)
            scale = round(dpi / 96.0, 2) if dpi > 0 else 1.0

            work_rect = wintypes.RECT()
            if user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(work_rect), 0):  # SPI_GETWORKAREA
                work_w = max(640, int((work_rect.right - work_rect.left) / scale))
                work_h = max(480, int((work_rect.bottom - work_rect.top) / scale))
            else:
                work_w = int(screen_w / scale)
                work_h = int(screen_h / scale)

            return {
                "screen_w": screen_w,
                "screen_h": screen_h,
                "logical_work_w": work_w,
                "logical_work_h": work_h,
                "dpi": dpi,
                "scale": scale,
            }
        except Exception:
            return default_metrics

    def set_window_geometry(self, width: int, height: int, center: bool = True) -> Dict[str, Any]:
        """按逻辑尺寸重设 GAB 桌面窗口并可选居中"""
        if not HAS_WIN32 or os.name != "nt":
            return {"success": False, "error": "当前环境不支持桌面窗口尺寸调整"}
        hwnd = self.find_gab_window_hwnd()
        if not hwnd:
            return {"success": False, "error": "未找到 GAB 桌面窗口句柄"}
        try:
            metrics = self.get_display_metrics()
            scale = float(metrics.get("scale", 1.0) or 1.0)
            phys_w = max(640, round(width * scale))
            phys_h = max(480, round(height * scale))
            if center:
                x = max(0, (int(metrics["screen_w"]) - phys_w) // 2)
                y = max(0, (int(metrics["screen_h"]) - phys_h) // 2)
                flags = win32con.SWP_NOZORDER | win32con.SWP_NOACTIVATE
            else:
                x, y = 0, 0
                flags = win32con.SWP_NOMOVE | win32con.SWP_NOZORDER | win32con.SWP_NOACTIVATE
            win32gui.SetWindowPos(hwnd, 0, x, y, phys_w, phys_h, flags)
            return {"success": True, "width": width, "height": height}
        except Exception as e:
            return {"success": False, "error": str(e)}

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

    def toggle_maximize(self) -> Dict[str, Any]:
        """切换 GAB 桌面窗口的最大化 / 还原状态"""
        if not HAS_WIN32 or os.name != "nt":
            return {"success": False, "error": "不支持"}
        hwnd = self.find_gab_window_hwnd()
        if not hwnd:
            return {"success": False, "error": "未找到窗口句柄"}
        try:
            user32 = ctypes.windll.user32
            if user32.IsZoomed(hwnd):
                win32gui.ShowWindow(hwnd, win32con.SW_RESTORE)
                state = "restored"
            else:
                win32gui.ShowWindow(hwnd, win32con.SW_MAXIMIZE)
                state = "maximized"
            return {"success": True, "state": state}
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
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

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
        """按需启动 GAB 前端窗口：优先原生 Tauri 桌面壳 (8765 端口)，次选 Chromium --app，最后系统默认浏览器"""
        if wait_ready and not self.wait_for_server_ready(url, timeout=15.0):
            print(f"[GAB] 提示：等待服务就绪超时，正在尝试通过默认通道打开: {url}")
            webbrowser.open(url)
            return True

        if os.name == "nt":
            try:
                ctypes.windll.user32.AllowSetForegroundWindow(0xFFFFFFFF)
            except Exception:
                pass

        root_dir = Path(base_dir) if base_dir else get_app_base_dir()
        parsed_port = urlparse(url).port or 8765

        # 1. 优先启动原生一体化无边框桌面壳 (仅当服务运行在 Tauri 约定的 8765 端口时启用)
        tauri_exe = root_dir / "bin" / "GameAutomationBox.exe"
        if tauri_exe.exists() and parsed_port == 8765:
            try:
                print(f"[GAB] 正在启动原生一体化无框桌面客户端: {tauri_exe} ...")
                self._frontend_proc = subprocess.Popen([str(tauri_exe)], cwd=str(tauri_exe.parent))
                return True
            except Exception as e:
                print(f"[GAB] 启动原生客户端失败: {e}，将回退至 Chromium 模式...")

        # 2. 备选：回退至 Chromium / Edge 独立 App 模式
        if os.name == "nt":
            browser_candidates = [
                os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
                os.path.expandvars(r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"),
                shutil.which("msedge"),
                os.path.expandvars(r"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
                os.path.expandvars(r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"),
                os.path.expandvars(r"%LocalAppData%\Google\Chrome\Application\chrome.exe"),
                shutil.which("chrome"),
            ]
            exe = next((cand for cand in browser_candidates if cand and os.path.exists(cand)), None)
            if exe:
                try:
                    from gab.core.config import config_manager

                    cfg_w = config_manager.config.settings.window_width or 1440
                    cfg_h = config_manager.config.settings.window_height or 960
                    profile_dir = str(root_dir / "data" / "gab_browser_profile")
                    os.makedirs(profile_dir, exist_ok=True)
                    self._frontend_proc = subprocess.Popen([
                        exe,
                        f"--app={url}",
                        f"--window-size={cfg_w},{cfg_h}",
                        f"--user-data-dir={profile_dir}",
                        "--proxy-bypass-list=<-loopback>;127.0.0.1;localhost;::1",
                        "--no-first-run",
                        "--no-default-browser-check",
                        "--disable-extensions",
                        "--disable-component-update",
                        "--disable-background-networking",
                    ])
                    return True
                except Exception as e:
                    print(f"[GAB] 启动独立桌面应用窗口失败: {e}，正在回退至系统默认浏览器...")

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
    # 第三方原生 GUI 工具窗口探测与接管 (Native Window Takeover)
    # ------------------------------------------------------------------
    def find_windows_for_pids(
        self,
        pids: List[int],
        title_hints: Optional[List[str]] = None,
    ) -> List[Dict[str, Any]]:
        """按进程 PID 列表探测并排序对应的可见桌面窗口句柄 (HWND)"""
        if not HAS_WIN32 or os.name != "nt" or not pids:
            return []

        ordered_pids: List[int] = []
        pid_set = set()
        for val in pids:
            if val > 0 and val not in pid_set:
                pid_set.add(val)
                ordered_pids.append(val)
        if not pid_set:
            return []

        primary_pid = ordered_pids[0]
        hints_lower = [h.strip().lower() for h in (title_hints or []) if h and h.strip()]
        user32 = ctypes.windll.user32
        fg_hwnd = 0
        try:
            fg_hwnd = win32gui.GetForegroundWindow() or 0
        except Exception:
            pass

        candidates: List[Dict[str, Any]] = []

        def _enum_cb(hwnd, _):
            try:
                if not win32gui.IsWindow(hwnd) or not win32gui.IsWindowVisible(hwnd):
                    return True
                _, win_pid = _get_window_thread_pid(hwnd)
                if win_pid not in pid_set:
                    return True

                title = (win32gui.GetWindowText(hwnd) or "").strip()
                title_low = title.lower()
                if title_low in _IGNORED_WINDOW_TITLES:
                    return True

                is_minimized = bool(user32.IsIconic(hwnd))
                if not is_minimized:
                    left, top, right, bottom = win32gui.GetWindowRect(hwnd)
                    if (right - left) <= 0 or (bottom - top) <= 0:
                        return True

                score = 0
                if win32gui.GetWindow(hwnd, win32con.GW_OWNER) == 0:
                    score += 50
                if title:
                    score += 40
                ex_style = win32gui.GetWindowLong(hwnd, win32con.GWL_EXSTYLE)
                if (ex_style & win32con.WS_EX_TOOLWINDOW) == 0:
                    score += 20
                if win_pid == primary_pid:
                    score += 10
                if hints_lower and title_low:
                    for h in hints_lower:
                        if h in title_low:
                            score += 60
                            break

                candidates.append({
                    "hwnd": int(hwnd),
                    "pid": win_pid,
                    "title": title or f"窗口 (PID={win_pid})",
                    "is_minimized": is_minimized,
                    "is_maximized": bool(user32.IsZoomed(hwnd)),
                    "is_foreground": int(hwnd) == fg_hwnd,
                    "score": score,
                })
            except Exception:
                pass
            return True

        try:
            win32gui.EnumWindows(_enum_cb, None)
        except Exception:
            pass

        candidates.sort(key=lambda item: item["score"], reverse=True)
        return candidates

    def _bring_hwnd_to_front(self, hwnd: int) -> None:
        """安全恢复并前置目标窗口，兼容 Windows 前台锁限制"""
        user32 = ctypes.windll.user32
        if user32.IsIconic(hwnd):
            win32gui.ShowWindow(hwnd, win32con.SW_RESTORE)
        else:
            win32gui.ShowWindow(hwnd, win32con.SW_SHOW)

        try:
            win32gui.BringWindowToTop(hwnd)
        except Exception:
            pass

        try:
            win32gui.SetForegroundWindow(hwnd)
            return
        except Exception:
            pass

        fg_hwnd = win32gui.GetForegroundWindow()
        if not fg_hwnd:
            return
        fg_tid, _ = _get_window_thread_pid(fg_hwnd)
        cur_tid = int(ctypes.windll.kernel32.GetCurrentThreadId() or 0)
        attached = False
        try:
            if fg_tid and fg_tid != cur_tid:
                user32.AttachThreadInput(cur_tid, fg_tid, True)
                attached = True
            win32gui.SetForegroundWindow(hwnd)
        except Exception:
            pass
        finally:
            if attached:
                try:
                    user32.AttachThreadInput(cur_tid, fg_tid, False)
                except Exception:
                    pass

    def takeover_process_window(
        self,
        pids: List[int],
        action: str = "focus",
        title_hints: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """对指定进程树的原生 GUI 窗口执行探测、前置唤起、最小化、恢复或关闭控制"""
        act = (action or "focus").strip().lower()
        if act not in ("probe", "focus", "minimize", "restore", "close"):
            return {"success": False, "supported": True, "found": False, "error": f"不支持的窗口控制动作: {action}"}

        if not HAS_WIN32 or os.name != "nt":
            return {"success": False, "supported": False, "found": False, "action": act, "error": "当前环境不支持 Windows 原生窗口接管"}

        windows = self.find_windows_for_pids(pids, title_hints=title_hints)
        if not windows:
            return {
                "success": act == "probe",
                "supported": True,
                "found": False,
                "action": act,
                "windows": [],
                "error": "" if act == "probe" else "未探测到可见的客户端原生窗口",
            }

        best = windows[0]
        hwnd = int(best["hwnd"])
        user32 = ctypes.windll.user32

        try:
            if act in ("focus", "restore"):
                self._bring_hwnd_to_front(hwnd)
            elif act == "minimize":
                win32gui.ShowWindow(hwnd, win32con.SW_MINIMIZE)
            elif act == "close":
                win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
        except Exception as e:
            return {
                "success": False,
                "supported": True,
                "found": True,
                "action": act,
                "hwnd": hwnd,
                "pid": best["pid"],
                "title": best["title"],
                "error": f"窗口控制失败: {e}",
            }

        is_minimized = bool(user32.IsIconic(hwnd)) if act != "close" else False
        is_maximized = bool(user32.IsZoomed(hwnd)) if act != "close" else False
        is_foreground = ((win32gui.GetForegroundWindow() or 0) == hwnd) if act != "close" else False
        action_labels = {
            "probe": "已探测到客户端窗口",
            "focus": "已前置唤起窗口",
            "restore": "已恢复并前置窗口",
            "minimize": "已最小化窗口",
            "close": "已发送关闭窗口指令",
        }
        return {
            "success": True,
            "supported": True,
            "found": True,
            "action": act,
            "hwnd": hwnd,
            "pid": best["pid"],
            "title": best["title"],
            "is_minimized": is_minimized,
            "is_maximized": is_maximized,
            "is_foreground": is_foreground,
            "windows_count": len(windows),
            "message": f"{action_labels.get(act, '操作成功')}: {best['title']}",
        }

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
                configured_tools=config_manager.config.tools,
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


window_manager = WindowManager()
