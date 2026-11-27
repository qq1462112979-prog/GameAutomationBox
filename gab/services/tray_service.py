# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - Windows 系统托盘后台保活服务 (System Tray Service)
负责：
1. 随 Python 后端常驻系统托盘，前端桌面窗口可随时关闭释放 WebView2 内存，按需双击秒唤起
2. 订阅 runner_service 内部事件总线，实时刷新托盘状态图标（待命 / 运行中 / 告警）与悬停摘要
3. 将可静默执行的动作直接绑定到托盘右键菜单（执行/停止序列、触发/停止计划、单脚本运行、
   取消自动关机倒计时、清理游戏残留、静默检测更新、复制手机端链接、平滑重启、安全退出）
4. 内置 Windows 工程稳定性防护：TaskbarCreated 自动重建图标、SetForegroundWindow 防菜单粘滞、
   退出必删 NIM_DELETE 防幽灵图标、测试与非 Windows 环境安全降级
"""

import ctypes
import os
import shutil
import subprocess
import tempfile
import threading
import time
from collections import deque
from pathlib import Path
from typing import Any, Deque, Dict, List, Optional, Tuple, cast

from gab.core.config import LOGS_DIR, config_manager
from gab.core.win_utils import (
    DETACHED_FLAGS,
    NO_WINDOW_FLAGS,
    build_self_launch_command,
    get_app_base_dir,
    get_resource_root,
    is_user_admin,
    request_graceful_shutdown,
)

win32con: Any = None
win32gui: Any = None
try:
    import win32con as _win32con
    import win32gui as _win32gui

    win32con = cast(Any, _win32con)
    win32gui = cast(Any, _win32gui)
    HAS_WIN32_TRAY = True
except ImportError:
    HAS_WIN32_TRAY = False


WM_TRAY_CALLBACK: int = (win32con.WM_USER + 20) if HAS_WIN32_TRAY else 0x0414
WM_TRAY_REFRESH: int = (win32con.WM_USER + 21) if HAS_WIN32_TRAY else 0x0415
WM_TRAY_NOTIFY: int = (win32con.WM_USER + 22) if HAS_WIN32_TRAY else 0x0416

_NIIF_INFO = 0x00000001
_NIIF_WARNING = 0x00000002
_NIIF_ERROR = 0x00000003


def _copy_text_to_clipboard(text: str) -> bool:
    """通过 Win32 ctypes 将文本写入 Windows 剪贴板（UTF-16 Unicode，64 位句柄安全）"""
    if os.name != "nt" or not text:
        return False
    try:
        user32 = ctypes.windll.user32
        kernel32 = ctypes.windll.kernel32
        data = text.encode("utf-16-le") + b"\x00\x00"
        if not user32.OpenClipboard(0):
            return False
        try:
            user32.EmptyClipboard()
            kernel32.GlobalAlloc.argtypes = [ctypes.c_uint, ctypes.c_size_t]
            kernel32.GlobalAlloc.restype = ctypes.c_void_p
            kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
            kernel32.GlobalLock.restype = ctypes.c_void_p
            kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
            kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
            kernel32.GlobalFree.restype = ctypes.c_void_p
            user32.SetClipboardData.argtypes = [ctypes.c_uint, ctypes.c_void_p]
            user32.SetClipboardData.restype = ctypes.c_void_p

            h_mem = kernel32.GlobalAlloc(0x0042, len(data))  # GHND
            if not h_mem:
                return False
            ptr = kernel32.GlobalLock(h_mem)
            if not ptr:
                kernel32.GlobalFree(h_mem)
                return False
            try:
                ctypes.memmove(ptr, data, len(data))
            finally:
                kernel32.GlobalUnlock(h_mem)
            if not user32.SetClipboardData(13, h_mem):  # CF_UNICODETEXT
                kernel32.GlobalFree(h_mem)
                return False
            return True
        finally:
            user32.CloseClipboard()
    except Exception:
        return False


def _get_module_handle() -> int:
    """获取当前进程实例句柄 (HMODULE)，替代 win32api.GetModuleHandle"""
    kernel32 = ctypes.windll.kernel32
    kernel32.GetModuleHandleW.argtypes = [ctypes.c_wchar_p]
    kernel32.GetModuleHandleW.restype = ctypes.c_void_p
    return int(kernel32.GetModuleHandleW(None) or 0)


def _enable_native_dpi_and_dark_menu(hwnd: int = 0) -> None:
    """启用 Per-Monitor v2 高清 DPI 缩放与 Windows 10/11 原生暗色托盘菜单"""
    if os.name != "nt":
        return
    try:
        user32 = ctypes.windll.user32
        dpi_ctx = ctypes.c_void_p(-4)  # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
        if hasattr(user32, "SetProcessDpiAwarenessContext"):
            user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            user32.SetProcessDpiAwarenessContext.restype = ctypes.c_bool
            user32.SetProcessDpiAwarenessContext(dpi_ctx)
        if hasattr(user32, "SetThreadDpiAwarenessContext"):
            user32.SetThreadDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            user32.SetThreadDpiAwarenessContext.restype = ctypes.c_void_p
            user32.SetThreadDpiAwarenessContext(dpi_ctx)
    except Exception:
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            try:
                ctypes.windll.user32.SetProcessDPIAware()
            except Exception:
                pass

    try:
        uxtheme = cast(Any, ctypes.WinDLL("uxtheme.dll"))
        set_mode = uxtheme[135]  # SetPreferredAppMode
        set_mode.argtypes = [ctypes.c_int]
        set_mode.restype = ctypes.c_int
        set_mode(2)  # ForceDark，与 GAB 暗色主题统一
        if hwnd:
            allow_win = uxtheme[133]  # AllowDarkModeForWindow
            allow_win.argtypes = [ctypes.c_void_p, ctypes.c_bool]
            allow_win.restype = ctypes.c_bool
            allow_win(ctypes.c_void_p(hwnd), True)
        flush = uxtheme[136]  # FlushMenuThemes
        flush.argtypes = []
        flush.restype = None
        flush()
    except Exception:
        pass


def _resolve_base_icon_path() -> Optional[Path]:
    """按打包态与源码态统一查找 GAB 主图标 (.ico)"""
    res_root = get_resource_root()
    app_root = get_app_base_dir()
    for path in (
        res_root / "gab" / "web" / "assets" / "icon.ico",
        app_root / "gab" / "web" / "assets" / "icon.ico",
        res_root / "src-tauri" / "icons" / "icon.ico",
        app_root / "src-tauri" / "icons" / "icon.ico",
    ):
        if path.is_file():
            return path
    return None


def _build_status_ico_files(temp_dir: Path, base_icon: Optional[Path]) -> Dict[str, Path]:
    """使用 Pillow 为待命 / 运行中 / 告警三种状态预生成带状态角标的 .ico 文件"""
    result: Dict[str, Path] = {}
    if not base_icon or not base_icon.is_file():
        return result

    result["idle"] = base_icon
    try:
        from PIL import Image, ImageDraw

        with Image.open(base_icon) as img:
            base_rgba = img.convert("RGBA").resize((32, 32), Image.Resampling.LANCZOS)

        for state_key, fill_rgba in (("running", (16, 185, 129, 255)), ("alert", (239, 68, 68, 255))):
            canvas = base_rgba.copy()
            draw = ImageDraw.Draw(canvas)
            draw.ellipse((19, 19, 31, 31), fill=(15, 23, 42, 255))
            draw.ellipse((21, 21, 29, 29), fill=fill_rgba)
            out_path = temp_dir / f"gab_tray_{state_key}.ico"
            canvas.save(out_path, format="ICO", sizes=[(32, 32), (16, 16)])
            result[state_key] = out_path
    except Exception:
        result.setdefault("running", base_icon)
        result.setdefault("alert", base_icon)
    return result


class SystemTrayService:
    """GAB 后端宿主系统托盘与静默快捷控制服务"""

    def __init__(self):
        self._lock = threading.RLock()
        self._thread: Optional[threading.Thread] = None
        self._ready_event = threading.Event()
        self._stop_event = threading.Event()
        self._hwnd: int = 0
        self._active: bool = False
        self._class_atom = None
        self._taskbar_created_msg: int = 0
        self._icon_handles: Dict[str, int] = {}
        self._icon_temp_dir: Optional[Path] = None
        self._current_icon_state: str = "idle"
        self._current_tooltip: str = "GameAutomationBox (GAB)"
        self._pending_notifications: Deque[Tuple[str, str, int]] = deque(maxlen=16)
        self._last_refresh_ts: float = 0.0
        self._refresh_timer: Optional[threading.Timer] = None
        self._was_queue_running: bool = False
        self._has_session_alert: bool = False
        self._hide_hint_sent: bool = False
        self._listener_registered: bool = False
        self._update_check_busy: bool = False
        self._countdown_timer: Optional[threading.Thread] = None

    @property
    def is_supported(self) -> bool:
        return os.name == "nt" and HAS_WIN32_TRAY

    @property
    def is_active(self) -> bool:
        return bool(self._active and self._thread and self._thread.is_alive())

    def get_status(self) -> Dict[str, Any]:
        """返回供前端设置页与状态 API 展示的托盘运行态摘要"""
        snap = self.compute_tray_snapshot()
        return {
            "supported": self.is_supported,
            "active": self.is_active,
            "state": snap["state"],
            "tooltip": snap["tooltip"],
            "is_admin": is_user_admin(),
            "running_count": snap["running_count"],
            "queue_running": snap["queue_running"],
            "shutdown_remaining_seconds": snap["shutdown_remaining_seconds"],
        }

    # ------------------------------------------------------------------
    # 纯状态计算与动态菜单模型 (无 Win32 GUI 依赖，可完整单元测试)
    # ------------------------------------------------------------------
    def compute_tray_snapshot(self) -> Dict[str, Any]:
        """聚合当前后端执行态、队列进度、关机倒计时与远程状态，生成托盘状态与 Tooltip"""
        from gab.services.remote_access import remote_auth_manager
        from gab.services.runner import runner_service
        from gab.services.scheduler import scheduler_service

        running_map = runner_service.get_running_tools_summary() or {}
        task_items = [it for it in running_map.values() if it.get("run_kind") != "service"]
        service_items = [it for it in running_map.values() if it.get("run_kind") == "service"]
        q_state = scheduler_service.get_queue_state() or {}
        sched_states = scheduler_service.get_schedule_states() or {}
        shutdown_rem = scheduler_service.get_shutdown_remaining_seconds() or 0
        port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
        remote_open = remote_auth_manager.runtime_listen_host == "0.0.0.0"

        queue_running = bool(q_state.get("running"))
        running_count = len(task_items)

        if shutdown_rem > 0:
            state, tooltip = "alert", f"GAB · 即将自动关机 ({shutdown_rem}s) - 右键可取消"
        elif queue_running:
            step_idx = int(q_state.get("current_step_index", 0) or 0) + 1
            total_steps = max(1, int(q_state.get("total_steps", 0) or 0))
            curr_name = q_state.get("current_tool_name") or q_state.get("next_tool_name") or "步间等待"
            state, tooltip = "running", f"GAB 运行中 · 序列 {step_idx}/{total_steps} · {curr_name}"
        elif running_count > 0:
            first_name = task_items[0].get("tool_name") or "任务"
            suffix = f" 等 {running_count} 项" if running_count > 1 else ""
            state, tooltip = "running", f"GAB 运行中 · {first_name}{suffix}"
        elif sched_states:
            first_sched = next(iter(sched_states.values()))
            state, tooltip = "running", f"GAB 计划执行中 · {first_sched.get('schedule_name') or '定时任务'}"
        elif self._has_session_alert:
            state, tooltip = "alert", f"GAB 待命 (有新异常报告) · 端口 {port}"
        elif service_items:
            state, tooltip = "idle", f"GAB 待命 · {len(service_items)} 项 WebUI 托管中 (:{port})"
        else:
            net_tag = f"远程已开 :{port}" if remote_open else f"本机 :{port}"
            state, tooltip = "idle", f"GAB 后台运行中 · 待命 ({net_tag})"

        return {
            "state": state,
            "tooltip": tooltip[:126],
            "running_count": running_count,
            "service_count": len(service_items),
            "queue_running": queue_running,
            "queue_name": q_state.get("queue_name") or "",
            "schedule_running_count": len(sched_states),
            "shutdown_remaining_seconds": shutdown_rem,
            "remote_open": remote_open,
            "port": port,
        }

    def build_menu_spec(self) -> List[Dict[str, Any]]:
        """生成精简高信噪比的托盘右键菜单结构描述（高频操作在顶层，维护项收拢至二级子菜单）"""
        from gab.services.remote_access import remote_auth_manager
        from gab.services.runner import runner_service
        from gab.services.scheduler import scheduler_service

        snap = self.compute_tray_snapshot()
        cfg = config_manager.config
        q_state = scheduler_service.get_queue_state() or {}
        sched_states = scheduler_service.get_schedule_states() or {}
        running_map = runner_service.get_running_tools_summary() or {}
        has_active = bool(snap["queue_running"] or snap["running_count"] > 0 or snap["schedule_running_count"] > 0)

        items: List[Dict[str, Any]] = [
            {"kind": "item", "label": "打开控制台", "action": "open_console", "default": True, "enabled": True},
        ]
        if snap["shutdown_remaining_seconds"] > 0:
            items.append({
                "kind": "item",
                "label": f"取消自动关机 (剩余 {snap['shutdown_remaining_seconds']}s)",
                "action": "cancel_shutdown",
                "enabled": True,
            })

        items.append({"kind": "separator"})
        main_queue = next((q for q in cfg.queues if q.id == "queue_daily_main"), None) or (cfg.queues[0] if cfg.queues else None)
        if snap["queue_running"]:
            q_label = q_state.get("queue_name") or "当前序列"
            items.append({"kind": "item", "label": f"停止当前序列 ({q_label})", "action": "stop_active_queue", "enabled": True})
        elif main_queue:
            enabled_steps = [s for s in main_queue.steps if s.enabled]
            q_txt = f"静默执行主序列 ({len(enabled_steps)} 步)" if enabled_steps else "静默执行主序列 (未配置步骤)"
            items.append({"kind": "item", "label": q_txt, "action": "start_main_queue", "payload": main_queue.id, "enabled": bool(enabled_steps)})

        sched_children: List[Dict[str, Any]] = []
        for s in cfg.schedules:
            if s.id in sched_states:
                sched_children.append({"kind": "item", "label": f"停止计划: {s.name}", "action": "stop_schedule", "payload": s.id, "enabled": True})
            else:
                tag = "已启用" if s.enabled else "已停用"
                sched_children.append({"kind": "item", "label": f"立即执行: {s.name} ({tag})", "action": "trigger_schedule", "payload": s.id, "enabled": True})
        if not sched_children:
            sched_children.append({"kind": "item", "label": "暂无已配置定时计划", "enabled": False})
        items.append({"kind": "submenu", "label": "定时计划", "children": sched_children})

        tool_children: List[Dict[str, Any]] = []
        for t in [t for t in cfg.tools if t.enabled][:20]:
            is_run = t.id in running_map and running_map[t.id].get("run_kind") != "service"
            prefix = f"[{t.game_name}] " if t.game_name else ""
            if is_run:
                tool_children.append({"kind": "item", "label": f"停止: {prefix}{t.name}", "action": "stop_tool", "payload": t.id, "enabled": True})
            else:
                tool_children.append({"kind": "item", "label": f"运行: {prefix}{t.name}", "action": "run_tool", "payload": t.id, "enabled": True})
        if not tool_children:
            tool_children.append({"kind": "item", "label": "暂无已纳管脚本", "enabled": False})
        items.append({"kind": "submenu", "label": "快捷运行脚本", "children": tool_children})

        if has_active:
            items.append({"kind": "item", "label": "停止全部运行中任务", "action": "stop_all_tasks", "enabled": True})

        more_children: List[Dict[str, Any]] = [
            {"kind": "item", "label": "清理游戏与模拟器进程", "action": "kill_all_games", "enabled": True},
            {"kind": "item", "label": "静默检测脚本更新..." if self._update_check_busy else "静默检测脚本更新", "action": "check_updates", "enabled": not self._update_check_busy},
            {"kind": "item", "label": "打开本地日志目录", "action": "open_logs_dir", "enabled": True},
        ]
        if remote_auth_manager.runtime_listen_host == "0.0.0.0" or cfg.remote.enabled:
            more_children.append({"kind": "item", "label": "复制移动端访问链接 (/m)", "action": "copy_mobile_url", "enabled": True})
        more_children.extend([
            {"kind": "separator"},
            {"kind": "item", "label": "平滑重启后台服务", "action": "restart_backend", "enabled": True},
        ])

        items.extend([
            {"kind": "separator"},
            {"kind": "submenu", "label": "更多维护", "children": more_children},
            {"kind": "item", "label": "退出 GAB", "action": "exit_gab", "enabled": True},
        ])
        return items

    # ------------------------------------------------------------------
    # 静默动作执行分发器 (后端直接执行，不唤起前端窗口)
    # ------------------------------------------------------------------
    def _resolve_preferred_mobile_url(self) -> str:
        from gab.services.remote_access import get_lan_addresses, remote_auth_manager

        port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
        custom_raw = (config_manager.config.remote.custom_remote_url or "").strip().rstrip("/")
        if custom_raw:
            if not custom_raw.startswith(("http://", "https://")):
                custom_raw = f"http://{custom_raw}"
            return custom_raw if custom_raw.endswith(("/m", "/mobile")) else f"{custom_raw}/m"
        addrs = get_lan_addresses()
        return f"http://{addrs[0]['ip']}:{port}/m" if addrs else f"http://127.0.0.1:{port}/m"

    def execute_action(self, action_id: str, payload: Any = None, interactive: bool = True) -> Dict[str, Any]:
        """执行指定托盘/静默快捷动作，不唤起前端（仅 open_console 例外）"""
        from gab.services.process_monitor import process_monitor_service
        from gab.services.runner import runner_service
        from gab.services.scheduler import scheduler_service
        from gab.services.updater import updater_service
        from gab.services.window_manager import window_manager

        if action_id == "open_console":
            self._has_session_alert = False
            self.request_refresh()
            return window_manager.open_or_focus_desktop_window(wait_ready=False)

        if action_id == "cancel_shutdown":
            scheduler_service.clear_shutdown_pending()
            if os.name == "nt":
                subprocess.run(["shutdown", "/a"], shell=False, creationflags=NO_WINDOW_FLAGS)
            runner_service.emit_system_log("[系统托盘] 已取消 Windows 自动关机倒计时 (shutdown /a)")
            self.notify("已取消自动关机", "Windows 定时关机倒计时已中止。", level="info", force=True)
            self.request_refresh()
            return {"success": True, "message": "已取消自动关机"}

        if action_id == "start_main_queue":
            res = scheduler_service.start_queue_async(str(payload or "queue_daily_main"), dry_run=False)
            self.notify(
                "已静默启动任务序列" if res.get("success") else "启动序列失败",
                res.get("message") or res.get("error") or "",
                level="info" if res.get("success") else "warning",
                force=not res.get("success"),
            )
            self.request_refresh()
            return res

        if action_id == "stop_active_queue":
            res = scheduler_service.stop_active_queue()
            self.notify("已中止任务序列", res.get("message") or "序列已停止", level="info")
            self.request_refresh()
            return res

        if action_id == "trigger_schedule":
            sched = config_manager.get_schedule(str(payload or ""))
            if not sched:
                return {"success": False, "error": "未找到对应定时计划"}
            res = scheduler_service.trigger_schedule_now(sched)
            self.notify(
                "已静默触发计划" if res.get("success") else "触发计划失败",
                f"正在后台执行：{sched.name}" if res.get("success") else (res.get("error") or sched.name),
                level="info" if res.get("success") else "warning",
                force=not res.get("success"),
            )
            self.request_refresh()
            return res

        if action_id == "stop_schedule":
            res = scheduler_service.stop_schedule(str(payload or ""))
            self.request_refresh()
            return res

        if action_id == "run_tool":
            tool = config_manager.get_tool(str(payload or ""))
            if not tool:
                return {"success": False, "error": "未找到对应脚本"}
            res = runner_service.start_tool_async(
                tool, override_args="", use_gui=False, dry_run=False, trigger_source="tray", source_label="托盘快捷"
            )
            self.notify(
                "已静默启动脚本" if res.get("success") else "启动脚本失败",
                f"正在后台执行：{tool.name}" if res.get("success") else (res.get("error") or tool.name),
                level="info" if res.get("success") else "warning",
                force=not res.get("success"),
            )
            self.request_refresh()
            return res

        if action_id == "stop_tool":
            res = runner_service.stop_tool(str(payload or ""), reason="用户从系统托盘中止", kill_game=True)
            self.request_refresh()
            return res

        if action_id == "stop_all_tasks":
            stopped_any = False
            if scheduler_service.get_queue_state().get("running"):
                scheduler_service.stop_active_queue()
                stopped_any = True
            for sid in list(scheduler_service.get_schedule_states().keys()):
                scheduler_service.stop_schedule(sid)
                stopped_any = True
            for tid in list(runner_service.active_contexts.keys()):
                runner_service.stop_tool(tid, reason="用户从系统托盘全部停止", kill_game=True)
                stopped_any = True
            if stopped_any:
                self.notify("已停止全部运行中任务", "所有自动化脚本与任务序列均已中止。", level="info")
            self.request_refresh()
            return {"success": True, "stopped": stopped_any}

        if action_id == "kill_all_games":
            res = process_monitor_service.kill_all_game_and_emulator_processes()
            runner_service.emit_system_log(f"[系统托盘] 一键清理游戏与模拟器进程: {res.get('message')}")
            self.notify("进程清理完成", res.get("message") or "已清理关联游戏与模拟器进程", level="info")
            return res

        if action_id == "check_updates":
            if self._update_check_busy:
                return {"success": False, "error": "正在检测更新中"}
            self._update_check_busy = True
            try:
                summary = updater_service.check_all_tools_updates_silent(source_label="系统托盘")
                upd_list = summary.get("updated_tools") or []
                if upd_list:
                    names = "、".join(item["tool_name"] for item in upd_list[:4])
                    extra = f" 等 {len(upd_list)} 项" if len(upd_list) > 4 else ""
                    self.notify(f"发现 {len(upd_list)} 项脚本更新", f"可更新：{names}{extra}（双击托盘打开控制台升级）", level="info", force=True)
                else:
                    self.notify("脚本版本已是最新", f"已静默巡检 {summary.get('checked_count', 0)} 项脚本，暂未发现新版本。", level="info", force=True)
                return summary
            finally:
                self._update_check_busy = False
                self.request_refresh()

        if action_id == "open_logs_dir":
            try:
                LOGS_DIR.mkdir(parents=True, exist_ok=True)
                if os.name == "nt":
                    os.startfile(str(LOGS_DIR))
                return {"success": True, "path": str(LOGS_DIR)}
            except Exception as e:
                return {"success": False, "error": str(e)}

        if action_id == "copy_mobile_url":
            url = self._resolve_preferred_mobile_url()
            copied = _copy_text_to_clipboard(url)
            if copied:
                self.notify("已复制移动端链接", url, level="info", force=True)
            return {"success": copied, "url": url}

        if action_id == "restart_backend":
            return self.restart_backend_silent(source_label="系统托盘")

        if action_id == "exit_gab":
            return self.exit_gab_safely(interactive=interactive)

        return {"success": False, "error": f"未知托盘动作: {action_id}"}

    def restart_backend_silent(self, source_label: str = "后台服务") -> Dict[str, Any]:
        """平滑重启 GAB 后端服务（保持静默驻留托盘，不额外弹出前端窗口）"""
        from gab.services.remote_access import remote_auth_manager
        from gab.services.runner import runner_service

        base_dir = get_app_base_dir()
        port = remote_auth_manager.runtime_port or config_manager.config.port or 8765
        launch_args = ["--port", str(port), "--tray", "--silent", "--wait-pid", str(os.getpid())]
        if not is_user_admin():
            launch_args.append("--no-elevate")

        target_exe, cmd_args = build_self_launch_command(launch_args, prefer_windowless=True)
        try:
            runner_service.emit_system_log(f"[{source_label}] 正在平滑重启 GAB 后台服务...")
            subprocess.Popen([target_exe, *cmd_args], cwd=str(base_dir), creationflags=DETACHED_FLAGS, close_fds=True)
            self.stop()
            request_graceful_shutdown(delay_sec=0.25, force_fallback_sec=2.0)
            return {"success": True, "message": "后台服务正在平滑重启..."}
        except Exception as e:
            return {"success": False, "error": f"重启服务失败: {e}"}

    def exit_gab_safely(self, interactive: bool = True, stop_running_tools: bool = False) -> Dict[str, Any]:
        """彻底退出 GAB（运行中任务存在时弹出原生确认保护防误杀）"""
        from gab.services.runner import runner_service
        from gab.services.scheduler import scheduler_service
        from gab.services.window_manager import window_manager

        running_tasks = [it for it in (runner_service.get_running_tools_summary() or {}).values() if it.get("run_kind") != "service"]
        queue_active = bool(scheduler_service.get_queue_state().get("running"))
        should_stop_tools = stop_running_tools

        if (running_tasks or queue_active) and interactive and os.name == "nt":
            ret = ctypes.windll.user32.MessageBoxW(
                0,
                "当前仍有自动化任务或队列正在运行。\n\n确定要中止运行中的任务并彻底退出 GameAutomationBox 吗？",
                "确认退出 GameAutomationBox",
                0x04 | 0x30 | 0x10000 | 0x40000,
            )
            if ret != 6:  # IDYES
                return {"success": False, "cancelled": True, "message": "已取消退出"}
            should_stop_tools = True

        runner_service.emit_system_log("[系统托盘] 收到彻底退出指令，正在优雅关闭 GAB 服务...")
        if should_stop_tools:
            try:
                if queue_active:
                    scheduler_service.stop_active_queue()
                for tid in list(runner_service.active_contexts.keys()):
                    runner_service.stop_tool(tid, reason="GAB 彻底退出", kill_game=False)
            except Exception:
                pass

        try:
            window_manager.close()
        except Exception:
            pass

        self.stop()
        request_graceful_shutdown(delay_sec=0.3, force_fallback_sec=3.0)
        return {"success": True, "message": "GAB 正在彻底退出"}

    # ------------------------------------------------------------------
    # 事件监听与通知节流
    # ------------------------------------------------------------------
    def _on_runner_event(self, msg: Dict[str, Any]) -> None:
        if not self._active:
            return
        ev_type = msg.get("type") or ""
        data = msg.get("data")

        if ev_type == "anomaly" and isinstance(data, dict):
            self._has_session_alert = True
            self.notify(f"异常拦截 · {data.get('tool_name') or '自动化脚本'}", data.get("summary") or "检测到异常状态", level="warning")
            self.request_refresh(immediate=True)
        elif ev_type == "shutdown_countdown" and isinstance(data, dict):
            rem = int(data.get("remaining_seconds") or 0)
            if rem > 0:
                src = data.get("source_label") or "定时任务"
                self.notify(f"即将自动关机 ({rem}s)", f"{src}已完成，系统将在 {rem} 秒后关机。右键托盘图标可立即取消。", level="warning", force=True)
                self._ensure_countdown_refresher()
            self.request_refresh(immediate=True)
        elif ev_type == "queue_update" and isinstance(data, dict):
            is_running = bool(data.get("running"))
            if self._was_queue_running and not is_running and not data.get("stop_requested") and not data.get("dry_run"):
                results = data.get("step_results") or []
                total = len(results)
                ok_cnt = sum(1 for r in results if r.get("status") == "completed")
                q_name = data.get("queue_name") or "任务序列"
                if total > 0:
                    if ok_cnt == total:
                        self.notify("任务序列已完成", f"{q_name} 全部 {total} 项任务执行成功。", level="info")
                    else:
                        self.notify("任务序列已结束（含异常）", f"{q_name} 完成 {ok_cnt}/{total} 项，请查看异常报告。", level="warning")
            self._was_queue_running = is_running
            self.request_refresh()
        elif ev_type in ("monitor_tick", "status_change", "schedule_update"):
            self.request_refresh()

    def _ensure_countdown_refresher(self) -> None:
        if self._countdown_timer and self._countdown_timer.is_alive():
            return

        def _tick_loop():
            from gab.services.scheduler import scheduler_service

            while self._active and not self._stop_event.is_set():
                rem = scheduler_service.get_shutdown_remaining_seconds()
                self.request_refresh(immediate=True)
                if rem <= 0:
                    break
                time.sleep(2.0)

        self._countdown_timer = threading.Thread(target=_tick_loop, daemon=True, name="GAB-TrayCountdown")
        self._countdown_timer.start()

    def notify(self, title: str, message: str, level: str = "info", force: bool = False) -> bool:
        """发送 Windows 系统托盘气泡通知（受 tray_notifications_enabled 控制）"""
        if not self.is_active or not self._hwnd:
            return False
        if not force and not getattr(config_manager.config.settings, "tray_notifications_enabled", True):
            return False

        info_flag = {"info": _NIIF_INFO, "warning": _NIIF_WARNING, "error": _NIIF_ERROR}.get((level or "info").lower(), _NIIF_INFO)
        with self._lock:
            self._pending_notifications.append(((title or "GameAutomationBox")[:62], (message or "")[:240], info_flag))
        try:
            win32gui.PostMessage(self._hwnd, WM_TRAY_NOTIFY, 0, 0)
            return True
        except Exception:
            return False

    def notify_minimized_to_tray_once(self) -> bool:
        """前端窗口首次收起至托盘时发出一次性轻量气泡提示"""
        if self._hide_hint_sent:
            return False
        self._hide_hint_sent = True
        return self.notify(
            "GAB 已转入后台托盘运行",
            "前端窗口已关闭以释放内存。双击托盘图标可随时恢复控制台，右键可直接操作任务。",
            level="info",
            force=False,
        )

    def request_refresh(self, immediate: bool = False) -> None:
        """线程安全地通知托盘消息窗口刷新图标与 Tooltip（450ms 节流 + 尾沿补偿防丢末态）"""
        with self._lock:
            if not self._active or not self._hwnd:
                return
            hwnd = self._hwnd
            now = time.time()
            elapsed = now - self._last_refresh_ts
            if not immediate and elapsed < 0.45:
                if self._refresh_timer is None:
                    delay = max(0.05, 0.45 - elapsed)

                    def _trailing_fire() -> None:
                        with self._lock:
                            self._refresh_timer = None
                        self.request_refresh(immediate=True)

                    timer = threading.Timer(delay, _trailing_fire)
                    timer.daemon = True
                    self._refresh_timer = timer
                    timer.start()
                return
            if self._refresh_timer is not None:
                self._refresh_timer.cancel()
                self._refresh_timer = None
            self._last_refresh_ts = now
        try:
            win32gui.PostMessage(hwnd, WM_TRAY_REFRESH, 0, 0)
        except Exception:
            pass

    # ------------------------------------------------------------------
    # Win32 托盘消息泵生命周期管理
    # ------------------------------------------------------------------
    def start(self) -> bool:
        """启动系统托盘守护线程（幂等，非 Windows 或禁测环境变量下安全跳过）"""
        if os.environ.get("GAB_DISABLE_TRAY", "").strip().lower() in ("1", "true", "yes") or not self.is_supported:
            return False
        with self._lock:
            if self.is_active:
                return True
            self._stop_event.clear()
            self._ready_event.clear()
            self._thread = threading.Thread(target=self._run_message_loop, daemon=True, name="GAB-SystemTray")
            self._thread.start()

        self._ready_event.wait(timeout=3.0)
        if self._active and not self._listener_registered:
            from gab.services.runner import runner_service

            runner_service.add_ws_listener(self._on_runner_event)
            self._listener_registered = True
        return self._active

    def stop(self) -> None:
        """优雅关闭系统托盘并彻底删除托盘图标，杜绝残留幽灵图标"""
        with self._lock:
            if self._listener_registered:
                try:
                    from gab.services.runner import runner_service

                    runner_service.remove_ws_listener(self._on_runner_event)
                except Exception:
                    pass
                self._listener_registered = False
            if self._refresh_timer is not None:
                self._refresh_timer.cancel()
                self._refresh_timer = None
            self._stop_event.set()
            hwnd = self._hwnd
            self._active = False

        if hwnd and HAS_WIN32_TRAY:
            try:
                win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
            except Exception:
                pass
        t = self._thread
        if t and t.is_alive() and t is not threading.current_thread():
            t.join(timeout=2.0)
        if not (t and t.is_alive() and t is not threading.current_thread()):
            self._cleanup_icons()

    def _load_icon_handles(self) -> None:
        self._cleanup_icons()
        base_ico = _resolve_base_icon_path()
        try:
            self._icon_temp_dir = Path(tempfile.mkdtemp(prefix="gab_tray_icons_"))
        except Exception:
            self._icon_temp_dir = None

        ico_files = _build_status_ico_files(self._icon_temp_dir, base_ico) if self._icon_temp_dir else {}
        fallback_hicon = win32gui.LoadIcon(0, win32con.IDI_APPLICATION)
        for key in ("idle", "running", "alert"):
            ico_path = ico_files.get(key)
            handle = 0
            if ico_path and ico_path.is_file():
                try:
                    handle = int(win32gui.LoadImage(0, str(ico_path), win32con.IMAGE_ICON, 32, 32, win32con.LR_LOADFROMFILE) or 0)
                except Exception:
                    handle = 0
            self._icon_handles[key] = handle or fallback_hicon

    def _cleanup_icons(self) -> None:
        if HAS_WIN32_TRAY:
            try:
                default_icon = int(win32gui.LoadIcon(0, win32con.IDI_APPLICATION) or 0)
            except Exception:
                default_icon = 0
            for handle in set(self._icon_handles.values()):
                if handle and handle != default_icon:
                    try:
                        win32gui.DestroyIcon(handle)
                    except Exception:
                        pass
        self._icon_handles.clear()
        if self._icon_temp_dir and self._icon_temp_dir.exists():
            shutil.rmtree(self._icon_temp_dir, ignore_errors=True)
        self._icon_temp_dir = None

    def _sync_notify_icon(self, add: bool = False) -> None:
        if not self._hwnd:
            return
        snap = self.compute_tray_snapshot()
        self._current_icon_state = snap["state"]
        self._current_tooltip = snap["tooltip"]
        hicon = self._icon_handles.get(self._current_icon_state) or win32gui.LoadIcon(0, win32con.IDI_APPLICATION)
        flags = win32gui.NIF_ICON | win32gui.NIF_MESSAGE | win32gui.NIF_TIP
        nid = (self._hwnd, 0, flags, WM_TRAY_CALLBACK, hicon, self._current_tooltip)
        primary = win32gui.NIM_ADD if add else win32gui.NIM_MODIFY
        fallback = win32gui.NIM_MODIFY if add else win32gui.NIM_ADD
        try:
            win32gui.Shell_NotifyIcon(primary, nid)
        except Exception:
            try:
                win32gui.Shell_NotifyIcon(fallback, nid)
            except Exception:
                pass

    def _flush_pending_notification(self) -> None:
        if not self._hwnd:
            return
        with self._lock:
            payload = self._pending_notifications.popleft() if self._pending_notifications else None
            has_more = bool(self._pending_notifications)
        if not payload:
            return
        title, message, info_flag = payload
        hicon = self._icon_handles.get(self._current_icon_state) or win32gui.LoadIcon(0, win32con.IDI_APPLICATION)
        flags = win32gui.NIF_ICON | win32gui.NIF_MESSAGE | win32gui.NIF_TIP | win32gui.NIF_INFO
        nid = (self._hwnd, 0, flags, WM_TRAY_CALLBACK, hicon, self._current_tooltip, message, 5000, title, info_flag)
        try:
            win32gui.Shell_NotifyIcon(win32gui.NIM_MODIFY, nid)
        except Exception:
            pass
        if has_more:
            try:
                win32gui.PostMessage(self._hwnd, WM_TRAY_NOTIFY, 0, 0)
            except Exception:
                pass

    def _remove_notify_icon(self) -> None:
        if not self._hwnd:
            return
        try:
            win32gui.Shell_NotifyIcon(win32gui.NIM_DELETE, (self._hwnd, 0))
        except Exception:
            pass

    def _populate_hmenu(self, hmenu: int, spec_items: List[Dict[str, Any]], cmd_map: Dict[int, Tuple[str, Any]], next_id: List[int]) -> Optional[int]:
        default_cmd_id: Optional[int] = None
        for item in spec_items:
            kind = item.get("kind")
            if kind == "separator":
                win32gui.AppendMenu(hmenu, win32con.MF_SEPARATOR, 0, "")
            elif kind == "submenu":
                sub_menu = win32gui.CreatePopupMenu()
                try:
                    self._populate_hmenu(sub_menu, item.get("children") or [], cmd_map, next_id)
                    win32gui.AppendMenu(hmenu, win32con.MF_POPUP, sub_menu, str(item.get("label") or ""))
                except Exception:
                    try:
                        win32gui.DestroyMenu(sub_menu)
                    except Exception:
                        pass
                    raise
            else:
                cmd_id = next_id[0]
                next_id[0] += 1
                flags = win32con.MF_STRING | (0 if item.get("enabled", True) else win32con.MF_GRAYED)
                win32gui.AppendMenu(hmenu, flags, cmd_id, str(item.get("label") or ""))
                if item.get("action"):
                    cmd_map[cmd_id] = (str(item["action"]), item.get("payload"))
                if item.get("default"):
                    default_cmd_id = cmd_id
        return default_cmd_id

    def _show_context_menu(self) -> None:
        if not self._hwnd:
            return
        root_menu = win32gui.CreatePopupMenu()
        cmd_map: Dict[int, Tuple[str, Any]] = {}
        try:
            default_cmd_id = self._populate_hmenu(root_menu, self.build_menu_spec(), cmd_map, [1001])
            if default_cmd_id is not None:
                try:
                    win32gui.SetMenuDefaultItem(root_menu, default_cmd_id, False)
                except Exception:
                    pass
            pos = win32gui.GetCursorPos()
            try:
                win32gui.SetForegroundWindow(self._hwnd)
            except Exception:
                pass
            selected = win32gui.TrackPopupMenu(
                root_menu,
                win32con.TPM_LEFTALIGN | win32con.TPM_BOTTOMALIGN | win32con.TPM_RETURNCMD | win32con.TPM_RIGHTBUTTON,
                pos[0], pos[1], 0, self._hwnd, None,
            )
            win32gui.PostMessage(self._hwnd, win32con.WM_NULL, 0, 0)
            if selected and selected in cmd_map:
                act_id, payload = cmd_map[selected]
                threading.Thread(target=self._safe_dispatch_action, args=(act_id, payload), daemon=True, name=f"GAB-TrayAct-{act_id}").start()
        finally:
            try:
                win32gui.DestroyMenu(root_menu)
            except Exception:
                pass

    def _safe_dispatch_action(self, action_id: str, payload: Any) -> None:
        try:
            self.execute_action(action_id, payload=payload, interactive=True)
        except Exception as e:
            print(f"[GAB Tray] 执行托盘动作 ({action_id}) 异常: {e}")

    def _wnd_proc(self, hwnd: int, msg: int, wparam: int, lparam: int) -> int:
        if msg == self._taskbar_created_msg and self._taskbar_created_msg:
            self._sync_notify_icon(add=True)
            return 0
        if msg == WM_TRAY_REFRESH:
            self._sync_notify_icon(add=False)
            return 0
        if msg == WM_TRAY_NOTIFY:
            self._flush_pending_notification()
            return 0
        if msg == WM_TRAY_CALLBACK:
            if lparam == win32con.WM_LBUTTONDBLCLK:
                threading.Thread(target=self._safe_dispatch_action, args=("open_console", None), daemon=True, name="GAB-TrayOpen").start()
            elif lparam == win32con.WM_RBUTTONUP:
                self._show_context_menu()
            return 0
        if msg == win32con.WM_CLOSE:
            self._remove_notify_icon()
            win32gui.DestroyWindow(hwnd)
            return 0
        if msg == win32con.WM_DESTROY:
            self._remove_notify_icon()
            win32gui.PostQuitMessage(0)
            return 0
        return win32gui.DefWindowProc(hwnd, msg, wparam, lparam)

    def _run_message_loop(self) -> None:
        _enable_native_dpi_and_dark_menu()
        hinst = _get_module_handle()
        class_name = f"GAB_SystemTray_Wnd_{os.getpid()}_{id(self)}"
        self._taskbar_created_msg = win32gui.RegisterWindowMessage("TaskbarCreated")

        wc = win32gui.WNDCLASS()
        wc.hInstance = hinst
        wc.lpszClassName = class_name
        wc.lpfnWndProc = self._wnd_proc
        try:
            self._class_atom = win32gui.RegisterClass(wc)
            self._load_icon_handles()
            self._hwnd = win32gui.CreateWindow(self._class_atom, "GAB Tray Host", 0, 0, 0, 0, 0, 0, 0, hinst, None)
            _enable_native_dpi_and_dark_menu(self._hwnd)
            self._sync_notify_icon(add=True)
            self._active = True
            self._ready_event.set()
            win32gui.PumpMessages()
        except Exception as e:
            print(f"[GAB Tray] 系统托盘初始化或消息循环异常: {e}")
            self._active = False
            self._ready_event.set()
        finally:
            self._remove_notify_icon()
            self._active = False
            self._hwnd = 0
            try:
                if self._class_atom:
                    win32gui.UnregisterClass(class_name, hinst)
            except Exception:
                pass
            self._class_atom = None


tray_service = SystemTrayService()
