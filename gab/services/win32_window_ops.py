# -*- coding: utf-8 -*-
"""
Windows 通用 Win32 窗口枚举、前置聚焦、多显示器读取与尺寸样式校准操作 (Win32 Window Ops)
从 window_manager.py 拆出，专注底层 Win32 / 多显示器 / 进程窗口控制；
允许传入 win32_env 命名空间以兼容测试中对 window_manager 模块符号的 monkeypatch。
"""

import ctypes
import os
import time
from ctypes import wintypes
from typing import Any, Callable, Dict, List, Optional, Tuple, cast

from gab.core.win_utils import allow_set_foreground_any

win32gui: Any = None
win32con: Any = None
try:
    import win32gui as _win32gui
    import win32con as _win32con
    win32gui = _win32gui
    win32con = _win32con
    HAS_WIN32 = True
except ImportError:
    HAS_WIN32 = False

_IGNORED_WINDOW_TITLES = {"default ime", "msctfime ui", "gdi+ window"}


def get_window_thread_pid(hwnd: int) -> Tuple[int, int]:
    """通过 Win32 user32.GetWindowThreadProcessId 获取窗口所属线程 ID 与进程 PID"""
    pid = wintypes.DWORD(0)
    tid = ctypes.windll.user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return int(tid or 0), (pid.value or 0)


def _env_attr(win32_env: Any, name: str, default: Any) -> Any:
    return getattr(win32_env, name, default) if win32_env is not None else default


def _is_win32_available(win32_env: Any) -> bool:
    has_win32 = bool(_env_attr(win32_env, "HAS_WIN32", HAS_WIN32))
    os_mod = _env_attr(win32_env, "os", os)
    return has_win32 and getattr(os_mod, "name", os.name) == "nt"


def _win32_bindings(win32_env: Any) -> Tuple[Any, Any, Any, Any, Callable[[int], Tuple[int, int]]]:
    ct_mod = _env_attr(win32_env, "ctypes", ctypes)
    user32 = ct_mod.windll.user32
    w32_gui = cast(Any, _env_attr(win32_env, "win32gui", win32gui))
    w32_con = cast(Any, _env_attr(win32_env, "win32con", win32con))
    get_tid_pid = _env_attr(win32_env, "_get_window_thread_pid", get_window_thread_pid)
    return ct_mod, user32, w32_gui, w32_con, get_tid_pid


def _apply_style_frame(w32_gui: Any, w32_con: Any, hwnd: int, new_style: int) -> None:
    w32_gui.SetWindowLong(hwnd, w32_con.GWL_STYLE, new_style)
    w32_gui.SetWindowPos(
        hwnd,
        0,
        0,
        0,
        0,
        0,
        w32_con.SWP_FRAMECHANGED | w32_con.SWP_NOMOVE | w32_con.SWP_NOSIZE | w32_con.SWP_NOZORDER | w32_con.SWP_NOACTIVATE,
    )


def find_windows_for_pids(
    pids: List[int],
    title_hints: Optional[List[str]] = None,
    *,
    win32_env: Any = None,
) -> List[Dict[str, Any]]:
    """按进程 PID 列表探测并排序对应的可见桌面窗口句柄 (HWND)"""
    if not _is_win32_available(win32_env) or not pids:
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
    _, user32, w32_gui, w32_con, get_tid_pid = _win32_bindings(win32_env)
    fg_hwnd = 0
    try:
        fg_hwnd = w32_gui.GetForegroundWindow() or 0
    except Exception:
        pass

    candidates: List[Dict[str, Any]] = []

    def _enum_cb(hwnd: Any, _: Any) -> bool:
        try:
            if not w32_gui.IsWindow(hwnd) or not w32_gui.IsWindowVisible(hwnd):
                return True
            _, win_pid = get_tid_pid(hwnd)
            if win_pid not in pid_set:
                return True

            title = (w32_gui.GetWindowText(hwnd) or "").strip()
            title_low = title.lower()
            if title_low in _IGNORED_WINDOW_TITLES:
                return True

            is_minimized = bool(user32.IsIconic(hwnd))
            if not is_minimized:
                left, top, right, bottom = w32_gui.GetWindowRect(hwnd)
                if (right - left) <= 0 or (bottom - top) <= 0:
                    return True

            score = 0
            if w32_gui.GetWindow(hwnd, w32_con.GW_OWNER) == 0:
                score += 50
            if title:
                score += 40
            ex_style = w32_gui.GetWindowLong(hwnd, w32_con.GWL_EXSTYLE)
            if (ex_style & w32_con.WS_EX_TOOLWINDOW) == 0:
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
        w32_gui.EnumWindows(_enum_cb, None)
    except Exception:
        pass

    candidates.sort(key=lambda item: item["score"], reverse=True)
    return candidates


def bring_hwnd_to_front(hwnd: int, *, win32_env: Any = None) -> None:
    """安全恢复、提升 Z 序并前置聚焦目标窗口，兼容 Windows 前台锁限制"""
    if not _is_win32_available(win32_env) or not hwnd:
        return
    ct_mod, user32, w32_gui, w32_con, get_tid_pid = _win32_bindings(win32_env)

    if not w32_gui.IsWindow(hwnd):
        return

    if user32.IsIconic(hwnd):
        w32_gui.ShowWindow(hwnd, w32_con.SW_RESTORE)
    elif not w32_gui.IsWindowVisible(hwnd):
        w32_gui.ShowWindow(hwnd, w32_con.SW_SHOW)

    allow_set_foreground_any()

    # 先通过 TOPMOST -> NOTOPMOST 物理提升桌面 Z 序，杜绝进程在后台锁下被压在桌面最底层
    try:
        ex_style = int(w32_gui.GetWindowLong(hwnd, w32_con.GWL_EXSTYLE))
        was_topmost = bool(ex_style & w32_con.WS_EX_TOPMOST)
        top_flags = w32_con.SWP_NOMOVE | w32_con.SWP_NOSIZE | w32_con.SWP_SHOWWINDOW
        w32_gui.SetWindowPos(hwnd, w32_con.HWND_TOPMOST, 0, 0, 0, 0, top_flags)
        if not was_topmost:
            w32_gui.SetWindowPos(hwnd, w32_con.HWND_NOTOPMOST, 0, 0, 0, 0, top_flags)
    except Exception:
        pass

    try:
        w32_gui.BringWindowToTop(hwnd)
    except Exception:
        pass

    try:
        w32_gui.SetForegroundWindow(hwnd)
        if int(w32_gui.GetForegroundWindow() or 0) == hwnd:
            return
    except Exception:
        pass

    # 确保无消息队列的后台工作线程先初始化 Win32 输入队列，再执行 AttachThreadInput
    try:
        msg = wintypes.MSG()
        user32.PeekMessageW(ct_mod.byref(msg), 0, 0, 0, 0)
    except Exception:
        pass

    fg_hwnd = int(w32_gui.GetForegroundWindow() or 0)
    fg_tid, _ = get_tid_pid(fg_hwnd) if fg_hwnd else (0, 0)
    target_tid, _ = get_tid_pid(hwnd)
    cur_tid = int(ct_mod.windll.kernel32.GetCurrentThreadId() or 0)
    attached_tids: List[int] = []
    try:
        for tid in (fg_tid, target_tid):
            if tid and tid != cur_tid and tid not in attached_tids:
                if user32.AttachThreadInput(cur_tid, tid, True):
                    attached_tids.append(tid)
        for fn in (w32_gui.BringWindowToTop, w32_gui.SetForegroundWindow, user32.SetActiveWindow):
            try:
                fn(hwnd)
            except Exception:
                pass
        if int(w32_gui.GetForegroundWindow() or 0) != hwnd:
            try:
                user32.SwitchToThisWindow(hwnd, True)
            except Exception:
                pass
    except Exception:
        pass
    finally:
        for tid in attached_tids:
            try:
                user32.AttachThreadInput(cur_tid, tid, False)
            except Exception:
                pass


def takeover_process_window(
    pids: List[int],
    action: str = "focus",
    title_hints: Optional[List[str]] = None,
    *,
    win32_env: Any = None,
    find_windows_fn: Optional[Callable[..., List[Dict[str, Any]]]] = None,
    bring_to_front_fn: Optional[Callable[[int], None]] = None,
) -> Dict[str, Any]:
    """对指定进程树的原生 GUI 窗口执行探测、前置唤起、最小化、恢复或关闭控制"""
    act = (action or "focus").strip().lower()
    if act not in ("probe", "focus", "minimize", "restore", "close"):
        return {"success": False, "supported": True, "found": False, "error": f"不支持的窗口控制动作: {action}"}

    if not _is_win32_available(win32_env):
        return {"success": False, "supported": False, "found": False, "action": act, "error": "当前环境不支持 Windows 原生窗口接管"}

    find_fn = find_windows_fn or (lambda p, title_hints=None: find_windows_for_pids(p, title_hints=title_hints, win32_env=win32_env))
    windows = find_fn(pids, title_hints=title_hints)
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
    _, user32, w32_gui, w32_con, _ = _win32_bindings(win32_env)
    front_fn = bring_to_front_fn or (lambda h: bring_hwnd_to_front(h, win32_env=win32_env))

    try:
        if act in ("focus", "restore"):
            front_fn(hwnd)
        elif act == "minimize":
            w32_gui.ShowWindow(hwnd, w32_con.SW_MINIMIZE)
        elif act == "close":
            w32_gui.PostMessage(hwnd, w32_con.WM_CLOSE, 0, 0)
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
    is_foreground = ((w32_gui.GetForegroundWindow() or 0) == hwnd) if act != "close" else False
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


def list_monitors(*, win32_env: Any = None) -> List[Dict[str, Any]]:
    """枚举当前 Windows 全部可用显示器及其工作区坐标（主屏优先，1-based 索引）"""
    os_mod = _env_attr(win32_env, "os", os)
    if getattr(os_mod, "name", os.name) != "nt":
        return []
    try:
        class _MONITORINFOEXW(ctypes.Structure):
            _fields_ = [
                ("cbSize", wintypes.DWORD),
                ("rcMonitor", wintypes.RECT),
                ("rcWork", wintypes.RECT),
                ("dwFlags", wintypes.DWORD),
                ("szDevice", wintypes.WCHAR * 32),
            ]

        raw_monitors: List[Dict[str, Any]] = []
        ct_mod = _env_attr(win32_env, "ctypes", ctypes)
        user32 = ct_mod.windll.user32
        enum_proc_type = ctypes.WINFUNCTYPE(
            wintypes.BOOL,
            wintypes.HMONITOR,
            wintypes.HDC,
            ctypes.POINTER(wintypes.RECT),
            wintypes.LPARAM,
        )

        def _cb(hmon: Any, _hdc: Any, _lprc: Any, _lparam: Any) -> bool:
            info = _MONITORINFOEXW()
            info.cbSize = ctypes.sizeof(_MONITORINFOEXW)
            if user32.GetMonitorInfoW(hmon, ctypes.byref(info)):
                mon = info.rcMonitor
                wrk = info.rcWork
                raw_monitors.append({
                    "device": str(info.szDevice or ""),
                    "is_primary": bool(info.dwFlags & 1),
                    "left": int(mon.left),
                    "top": int(mon.top),
                    "width": max(0, int(mon.right - mon.left)),
                    "height": max(0, int(mon.bottom - mon.top)),
                    "work_left": int(wrk.left),
                    "work_top": int(wrk.top),
                    "work_w": max(0, int(wrk.right - wrk.left)),
                    "work_h": max(0, int(wrk.bottom - wrk.top)),
                })
            return True

        cb_fn = enum_proc_type(_cb)
        user32.EnumDisplayMonitors(None, None, cb_fn, 0)
        raw_monitors.sort(key=lambda m: (0 if m["is_primary"] else 1, m["left"], m["top"]))
        result: List[Dict[str, Any]] = []
        for idx, item in enumerate(raw_monitors, start=1):
            prefix = "主屏 · " if item["is_primary"] else ""
            result.append({
                "index": idx,
                **item,
                "label": f"显示器 {idx} ({prefix}{item['width']}×{item['height']})",
            })
        return result
    except Exception:
        return []


def inspect_window(hwnd: int, *, win32_env: Any = None) -> Dict[str, Any]:
    """读取指定窗口句柄的物理外框、客户区渲染尺寸及无边框样式状态"""
    if not _is_win32_available(win32_env) or not hwnd:
        return {}
    try:
        _, user32, w32_gui, w32_con, _ = _win32_bindings(win32_env)
        left, top, right, bottom = w32_gui.GetWindowRect(hwnd)
        c_left, c_top, c_right, c_bottom = w32_gui.GetClientRect(hwnd)
        style = int(w32_gui.GetWindowLong(hwnd, w32_con.GWL_STYLE))
        title = (w32_gui.GetWindowText(hwnd) or "").strip()
        has_frame = bool(style & (w32_con.WS_CAPTION | w32_con.WS_THICKFRAME))
        return {
            "hwnd": hwnd,
            "title": title,
            "window_x": int(left),
            "window_y": int(top),
            "window_w": max(0, int(right - left)),
            "window_h": max(0, int(bottom - top)),
            "client_w": max(0, int(c_right - c_left)),
            "client_h": max(0, int(c_bottom - c_top)),
            "borderless": not has_frame,
            "is_minimized": bool(user32.IsIconic(hwnd)),
            "is_maximized": bool(user32.IsZoomed(hwnd)),
        }
    except Exception:
        return {}


def collect_pids_for_game(
    seed_pids: Optional[List[int]] = None,
    process_names: Optional[List[str]] = None,
) -> List[int]:
    """汇总种子 PID、进程名匹配 PID 及其派生子进程树，用于跨 Launcher 捕获游戏主窗口"""
    from gab.services.process_monitor import process_monitor_service

    base_pids: List[int] = []
    for sp in seed_pids or []:
        if sp > 0 and sp not in base_pids:
            base_pids.append(sp)

    wanted = {os.path.basename(n.strip()).lower() for n in (process_names or []) if n and n.strip()}
    if wanted:
        try:
            import psutil

            for proc in psutil.process_iter(["pid", "name"]):
                pname = (proc.info.get("name") or "").lower()
                pid = int(proc.info.get("pid") or 0)
                if pid > 0 and pname in wanted and pid not in base_pids:
                    base_pids.append(pid)
        except Exception:
            pass

    if not base_pids:
        return []
    return process_monitor_service.expand_process_tree_pids(base_pids)


def find_best_game_window(
    seed_pids: Optional[List[int]],
    process_names: Optional[List[str]],
    title_hints: Optional[List[str]],
    wait_sec: float,
    *,
    collect_pids_fn: Callable[..., List[int]] = collect_pids_for_game,
    find_windows_fn: Optional[Callable[..., List[Dict[str, Any]]]] = None,
    inspect_window_fn: Optional[Callable[[int], Dict[str, Any]]] = None,
    win32_env: Any = None,
) -> Optional[Dict[str, Any]]:
    """等待并筛选最可能的游戏主窗口，跳过启动期极小 Splash 窗口"""
    deadline = time.time() + max(0.0, float(wait_sec or 0.0))
    best_fallback: Optional[Dict[str, Any]] = None
    find_fn = find_windows_fn or (lambda p, title_hints=None: find_windows_for_pids(p, title_hints=title_hints, win32_env=win32_env))
    inspect_fn = inspect_window_fn or (lambda h: inspect_window(h, win32_env=win32_env))

    while True:
        pids = collect_pids_fn(seed_pids=seed_pids, process_names=process_names)
        if pids:
            windows = find_fn(pids, title_hints=title_hints)
            for cand in windows:
                info = inspect_fn(int(cand["hwnd"]))
                if not info:
                    continue
                merged = {**cand, **info}
                best_fallback = best_fallback or merged
                if merged.get("is_minimized") or (
                    merged.get("client_w", 0) >= 240 and merged.get("client_h", 0) >= 180
                ):
                    return merged
        if time.time() >= deadline:
            break
        time.sleep(0.35)

    return best_fallback


def apply_window_profile(
    seed_pids: Optional[List[int]] = None,
    process_names: Optional[List[str]] = None,
    win_cfg: Optional[Any] = None,
    title_hints: Optional[List[str]] = None,
    wait_sec: float = 0.0,
    *,
    win32_env: Any = None,
    find_best_fn: Optional[Callable[..., Optional[Dict[str, Any]]]] = None,
    inspect_window_fn: Optional[Callable[[int], Dict[str, Any]]] = None,
    list_monitors_fn: Optional[Callable[[], List[Dict[str, Any]]]] = None,
    bring_to_front_fn: Optional[Callable[[int], None]] = None,
) -> Dict[str, Any]:
    """探测并在必要时通过 Win32 API 校准 PC 游戏窗口尺寸、样式与桌面状态（支持反作弊权限降级）"""
    if not _is_win32_available(win32_env):
        return {"success": False, "supported": False, "found": False, "applied": False, "reason": "非 Windows 环境不支持 Win32 窗口校准"}

    best = (
        find_best_fn(seed_pids, process_names, title_hints, wait_sec)
        if find_best_fn is not None
        else find_best_game_window(seed_pids, process_names, title_hints, wait_sec, win32_env=win32_env)
    )
    if not best:
        return {"success": True, "supported": True, "found": False, "applied": False, "reason": "未探测到游戏可见主窗口"}

    hwnd = int(best["hwnd"])
    _, _, w32_gui, w32_con, _ = _win32_bindings(win32_env)
    inspect_fn = inspect_window_fn or (lambda h: inspect_window(h, win32_env=win32_env))
    mon_fn = list_monitors_fn or (lambda: list_monitors(win32_env=win32_env))
    front_fn = bring_to_front_fn or (lambda h: bring_hwnd_to_front(h, win32_env=win32_env))
    before = inspect_fn(hwnd) or dict(best)

    win32_enforce = bool(getattr(win_cfg, "win32_enforce", False)) if win_cfg else False
    window_mode = str(getattr(win_cfg, "window_mode", "keep") or "keep").strip().lower() if win_cfg else "keep"
    target_w = int(getattr(win_cfg, "target_width", 0) or 0) if win_cfg else 0
    target_h = int(getattr(win_cfg, "target_height", 0) or 0) if win_cfg else 0
    target_monitor = int(getattr(win_cfg, "target_monitor", 0) or 0) if win_cfg else 0
    pos_x = getattr(win_cfg, "pos_x", None) if win_cfg else None
    pos_y = getattr(win_cfg, "pos_y", None) if win_cfg else None
    post_state = str(getattr(win_cfg, "post_launch_state", "normal") or "normal").strip().lower() if win_cfg else "normal"

    applied = False
    try:
        if win32_enforce:
            if before.get("is_minimized") or before.get("is_maximized"):
                w32_gui.ShowWindow(hwnd, w32_con.SW_RESTORE)

            if window_mode == "borderless":
                style = int(w32_gui.GetWindowLong(hwnd, w32_con.GWL_STYLE))
                new_style = style & ~(
                    w32_con.WS_CAPTION
                    | w32_con.WS_THICKFRAME
                    | w32_con.WS_MINIMIZEBOX
                    | w32_con.WS_MAXIMIZEBOX
                )
                if new_style != style:
                    _apply_style_frame(w32_gui, w32_con, hwnd, new_style)
                    applied = True
            elif window_mode == "windowed" and before.get("borderless"):
                style = int(w32_gui.GetWindowLong(hwnd, w32_con.GWL_STYLE))
                new_style = style | w32_con.WS_CAPTION | w32_con.WS_THICKFRAME | w32_con.WS_SYSMENU | w32_con.WS_MINIMIZEBOX
                _apply_style_frame(w32_gui, w32_con, hwnd, new_style)
                applied = True

            # 重新测量边框差值，确保调整后的客户区严格等于目标分辨率，并按需定位至目标显示器
            has_size = target_w > 0 and target_h > 0
            has_pos = pos_x is not None or pos_y is not None
            target_mon_info: Optional[Dict[str, Any]] = None
            if target_monitor > 0:
                monitors = mon_fn()
                target_mon_info = next((m for m in monitors if int(m.get("index") or 0) == target_monitor), None)

            if has_size or has_pos or target_mon_info is not None:
                cur = inspect_fn(hwnd) or before
                border_w = max(0, int(cur.get("window_w", 0)) - int(cur.get("client_w", 0)))
                border_h = max(0, int(cur.get("window_h", 0)) - int(cur.get("client_h", 0)))
                dst_w = (target_w + border_w) if has_size else int(cur.get("window_w", 0))
                dst_h = (target_h + border_h) if has_size else int(cur.get("window_h", 0))

                if target_mon_info is not None:
                    base_x = int(target_mon_info["left"] if window_mode == "fullscreen" else target_mon_info["work_left"])
                    base_y = int(target_mon_info["top"] if window_mode == "fullscreen" else target_mon_info["work_top"])
                    area_w = int(target_mon_info["width"] if window_mode == "fullscreen" else target_mon_info["work_w"])
                    area_h = int(target_mon_info["height"] if window_mode == "fullscreen" else target_mon_info["work_h"])
                    if has_pos:
                        dst_x = base_x + (int(pos_x) if pos_x is not None else 0)
                        dst_y = base_y + (int(pos_y) if pos_y is not None else 0)
                    else:
                        dst_x = base_x + max(0, (area_w - dst_w) // 2)
                        dst_y = base_y + max(0, (area_h - dst_h) // 2)
                    move_needed = True
                else:
                    dst_x = int(pos_x) if pos_x is not None else int(cur.get("window_x", 0))
                    dst_y = int(pos_y) if pos_y is not None else int(cur.get("window_y", 0))
                    move_needed = has_pos

                flags = w32_con.SWP_NOZORDER | w32_con.SWP_NOACTIVATE
                if not move_needed:
                    flags |= w32_con.SWP_NOMOVE
                if not has_size:
                    flags |= w32_con.SWP_NOSIZE
                w32_gui.SetWindowPos(hwnd, 0, dst_x, dst_y, dst_w, dst_h, flags)
                applied = True

        if post_state == "minimize":
            w32_gui.ShowWindow(hwnd, w32_con.SW_MINIMIZE)
            applied = True
        elif post_state == "focus":
            front_fn(hwnd)
            applied = True
        elif post_state == "no_activate" and before.get("is_minimized"):
            w32_gui.ShowWindow(hwnd, w32_con.SW_SHOWNOACTIVATE)
            applied = True
    except Exception as e:
        return {
            "success": True,
            "supported": True,
            "found": True,
            "applied": False,
            "degraded": True,
            "hwnd": hwnd,
            "pid": best.get("pid"),
            "title": before.get("title") or best.get("title"),
            "before": before,
            "after": inspect_fn(hwnd) or before,
            "reason": f"Win32 窗口修改受限（可能受反作弊保护）: {e}",
        }

    after = inspect_fn(hwnd) or before
    return {
        "success": True,
        "supported": True,
        "found": True,
        "applied": applied,
        "degraded": False,
        "hwnd": hwnd,
        "pid": best.get("pid"),
        "title": after.get("title") or best.get("title"),
        "before": before,
        "after": after,
    }
