# -*- coding: utf-8 -*-
"""
PC 游戏启动与窗口校准流 (PC Game Launcher)
负责：
1. 本地可执行文件 / 快捷方式 (.lnk / .exe / .url / .bat) 拉起、参数合并与 UAC 提权兜底
2. PC 游戏启动方案解析、窗口控制测试及异步拉起与 Win32 窗口校准
"""

import ctypes
import os
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import psutil

from gab.core.models import GameEntry, ResolvedProcess, WindowControlConfig
from gab.core.win_utils import (
    allow_set_foreground_any,
    launch_detached_process,
    resolve_shortcut_target,
    resolve_show_cmd_for_post_state,
    split_safe_command,
)
from gab.services.pc_launch_inspector import (
    build_pc_window_cli_args,
    detect_pc_engine_fingerprint,
    format_windows_cmdline_args,
    resolve_pc_launch_target,
    should_apply_window_control,
)
from gab.services.window_manager import window_manager

IMAGE_EXTS = {".ico", ".png", ".jpg", ".jpeg", ".webp", ".bmp"}
SHORTCUT_EXTS = {".lnk", ".bat", ".cmd", ".url"}


class GameLaunchError(Exception):
    """游戏或模拟器启动失败异常（携带建议 HTTP 状态码）"""

    def __init__(self, detail: str, status_code: int = 400):
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


def find_running_exe_pid(exec_path: str) -> Optional[int]:
    """检测指定绝对路径的可执行文件是否已在运行"""
    if not exec_path or Path(exec_path).suffix.lower() != ".exe":
        return None
    try:
        target_norm = os.path.normcase(os.path.abspath(exec_path))
        for proc in psutil.process_iter(["pid", "exe"]):
            exe = proc.info.get("exe")
            if exe and os.path.normcase(os.path.abspath(exe)) == target_norm:
                return int(proc.info["pid"])
    except Exception:
        pass
    return None


def resolve_pc_launch_plan(
    exec_path: str,
    win_cfg: Optional[WindowControlConfig],
    is_automation: bool,
) -> Dict[str, Any]:
    """解析 PC 游戏启动目标、原有快捷方式参数及按策略生成的窗口 CLI 参数"""
    target_info = resolve_pc_launch_target(exec_path)
    apply_win = should_apply_window_control(win_cfg, is_automation=is_automation)
    fingerprint = detect_pc_engine_fingerprint(exec_path) if apply_win else {"engine": "unknown"}
    injected_args = (
        build_pc_window_cli_args(win_cfg, detected_engine=str(fingerprint.get("engine") or "unknown"))
        if apply_win
        else []
    )
    return {
        **target_info,
        "apply_window_control": apply_win,
        "engine": str(fingerprint.get("engine") or "unknown"),
        "injected_args": injected_args,
    }


def _needs_win32_calibration(win_cfg: Optional[WindowControlConfig], apply_control: bool) -> bool:
    return (
        apply_control
        and win_cfg is not None
        and (win_cfg.win32_enforce or win_cfg.post_launch_state != "normal")
    )


def _format_window_calibration_note(
    game_name: str,
    cal: Dict[str, Any],
    *,
    degraded_prefix: str = "窗口校准降级",
    applied_prefix: str = "已校准游戏窗口",
) -> Optional[str]:
    if not cal.get("found"):
        return None
    after = cal.get("after") or {}
    if cal.get("degraded"):
        return f"[{game_name}] {degraded_prefix}: {cal.get('reason')}"
    if cal.get("applied"):
        suffix = " (无边框)" if after.get("borderless") else ""
        return f"[{game_name}] {applied_prefix}: {after.get('client_w', 0)}×{after.get('client_h', 0)}{suffix}"
    return None


def launch_local_executable(
    exec_path: str,
    label: str,
    emit_log: Optional[Callable[[str], None]] = None,
    extra_args: Optional[List[str]] = None,
    skip_if_running: bool = True,
    show_cmd: int = 1,
    find_pid_fn: Callable[[str], Optional[int]] = find_running_exe_pid,
) -> Dict[str, Any]:
    """统一启动本地游戏可执行文件或快捷方式（支持参数注入、显式显示状态与 UAC 提权兜底）"""
    raw_path = (exec_path or "").strip()
    ext = Path(raw_path).suffix.lower()
    injected = [a for a in (extra_args or []) if a.strip()]

    target_exe = raw_path
    sc_args: List[str] = []
    work_dir: Optional[str] = os.path.dirname(raw_path) or None

    if ext == ".lnk" and os.path.isfile(raw_path):
        sc_target, sc_raw_args, sc_dir = resolve_shortcut_target(raw_path)
        if sc_target and os.path.exists(sc_target):
            target_exe = sc_target
            sc_args = split_safe_command(sc_raw_args)
            work_dir = sc_dir or os.path.dirname(sc_target) or work_dir
        elif not injected and os.name == "nt" and hasattr(os, "startfile"):
            os.startfile(raw_path)
            if emit_log:
                emit_log(f"已通过快捷方式启动游戏 [{label}]: {raw_path}")
            return {
                "success": True,
                "already_running": False,
                "target_exe": raw_path,
                "merged_args": [],
                "message": f"已启动游戏【{label}】",
            }

    target_ext = Path(target_exe).suffix.lower()
    merged_args = [*sc_args, *injected]

    if target_ext == ".exe":
        if skip_if_running:
            running_pid = find_pid_fn(target_exe)
            if running_pid:
                return {
                    "success": True,
                    "already_running": True,
                    "pid": running_pid,
                    "target_exe": target_exe,
                    "merged_args": merged_args,
                    "message": f"【{label}】已在运行中 (PID: {running_pid})",
                }
        try:
            proc = launch_detached_process(
                [target_exe, *merged_args],
                cwd=work_dir,
                show_cmd=show_cmd,
            )
            if emit_log:
                arg_note = f" 参数: {' '.join(merged_args)}" if merged_args else ""
                emit_log(f"已启动游戏 [{label}]: {target_exe} (PID: {proc.pid}){arg_note}")
            return {
                "success": True,
                "already_running": False,
                "pid": proc.pid,
                "target_exe": target_exe,
                "merged_args": merged_args,
                "message": f"已启动游戏【{label}】",
            }
        except OSError as e:
            if getattr(e, "winerror", None) == 740 and os.name == "nt":
                allow_set_foreground_any()
                lp_params = format_windows_cmdline_args(merged_args) or None
                ret = ctypes.windll.shell32.ShellExecuteW(None, "runas", target_exe, lp_params, work_dir, show_cmd)
                if ret > 32:
                    if emit_log:
                        emit_log(f"已通过系统提权启动游戏 [{label}]: {target_exe}")
                    return {
                        "success": True,
                        "already_running": False,
                        "target_exe": target_exe,
                        "merged_args": merged_args,
                        "message": f"已请求启动游戏【{label}】",
                    }
            raise

    if os.name == "nt" and hasattr(os, "startfile") and not merged_args:
        allow_set_foreground_any()
        os.startfile(target_exe)
        if emit_log:
            emit_log(f"已通过系统关联启动游戏 [{label}]: {target_exe}")
        return {
            "success": True,
            "already_running": False,
            "target_exe": target_exe,
            "merged_args": [],
            "message": f"已启动游戏【{label}】",
        }

    proc = launch_detached_process([target_exe, *merged_args], cwd=work_dir, show_cmd=show_cmd)
    return {
        "success": True,
        "already_running": False,
        "pid": proc.pid,
        "target_exe": target_exe,
        "merged_args": merged_args,
        "message": f"已启动游戏【{label}】",
    }


def _validate_pc_exec_path(exec_path: str, empty_msg: str, image_msg: str) -> str:
    ext = Path(exec_path).suffix.lower() if exec_path else ""
    if not exec_path:
        raise GameLaunchError(empty_msg, status_code=400)
    if ext in IMAGE_EXTS:
        raise GameLaunchError(image_msg, status_code=400)
    if not os.path.exists(exec_path):
        raise GameLaunchError(f"未找到游戏程序文件: {exec_path}", status_code=400)
    return ext


def launch_pc_game_entry(
    game: GameEntry,
    *,
    launch_exec_fn: Callable[..., Dict[str, Any]],
    emit_log: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    """从游戏一级条目直接拉起 PC 游戏客户端并按需异步校准窗口"""
    exec_path = (game.game_exec_path or "").strip()
    _validate_pc_exec_path(
        exec_path,
        "请先点击「编辑游戏」配置游戏可执行文件路径 (.exe / .lnk)",
        "当前「游戏路径」仅为图标文件，请在「编辑游戏」中填写 .exe 或 .lnk 启动路径",
    )

    try:
        win_cfg = getattr(game, "window_control", None)
        plan = resolve_pc_launch_plan(exec_path, win_cfg, is_automation=False)
        show_cmd = resolve_show_cmd_for_post_state(
            getattr(win_cfg, "post_launch_state", "normal") if win_cfg else "normal",
            apply_control=bool(plan["apply_window_control"]),
        )
        res = launch_exec_fn(
            exec_path,
            game.name,
            emit_log=emit_log,
            extra_args=plan["injected_args"],
            show_cmd=show_cmd,
        )
        if _needs_win32_calibration(win_cfg, bool(plan["apply_window_control"])) and win_cfg is not None:
            launched_pid = res.get("pid")
            proc_names = list(getattr(game, "game_process_names", []) or [])
            cal_wait_sec = 2.0 if res.get("already_running") else 25.0

            def _calibrate_async() -> None:
                cal = window_manager.apply_window_profile(
                    seed_pids=[int(launched_pid)] if launched_pid else None,
                    process_names=proc_names,
                    win_cfg=win_cfg,
                    title_hints=[game.name],
                    wait_sec=cal_wait_sec,
                )
                msg = _format_window_calibration_note(game.name, cal)
                if emit_log and msg:
                    emit_log(msg)

            threading.Thread(target=_calibrate_async, daemon=True).start()
        return res
    except Exception as e:
        raise GameLaunchError(f"启动游戏失败: {e}", status_code=500)


def test_pc_window_launch(
    game: GameEntry,
    *,
    launch_exec_fn: Callable[..., Dict[str, Any]],
    emit_log: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    """测试使用当前 PC 启动参数与窗口控制配置拉起游戏并实测返回真实 HWND 尺寸"""
    exec_path = (game.game_exec_path or "").strip()
    _validate_pc_exec_path(
        exec_path,
        "请先填写游戏可执行文件路径 (.exe / .lnk)",
        "当前路径仅为图标文件，无法执行启动测试",
    )

    win_cfg = getattr(game, "window_control", None)
    plan = resolve_pc_launch_plan(exec_path, win_cfg, is_automation=True)
    show_cmd = resolve_show_cmd_for_post_state(
        getattr(win_cfg, "post_launch_state", "normal") if win_cfg else "normal",
        apply_control=bool(plan["apply_window_control"]),
    )
    try:
        launch_res = launch_exec_fn(
            exec_path,
            game.name or "PC测试",
            emit_log=emit_log,
            extra_args=plan["injected_args"],
            show_cmd=show_cmd,
        )
    except Exception as e:
        raise GameLaunchError(f"测试启动游戏失败: {e}", status_code=500)

    launched_pid = launch_res.get("pid")
    proc_names = list(getattr(game, "game_process_names", []) or [])
    target_bname = os.path.basename(plan.get("target_exe") or "").strip()
    if target_bname and target_bname not in proc_names:
        proc_names.append(target_bname)

    effective_cfg = win_cfg if plan["apply_window_control"] else None
    cal = window_manager.apply_window_profile(
        seed_pids=[int(launched_pid)] if launched_pid else None,
        process_names=proc_names,
        win_cfg=effective_cfg,
        title_hints=[game.name] if game.name else None,
        wait_sec=2.0 if launch_res.get("already_running") else 8.0,
    )
    after = cal.get("after") or cal.get("inspect") or {}
    found = bool(cal.get("found"))
    cw = int(after.get("client_w", 0) or 0)
    ch = int(after.get("client_h", 0) or 0)

    if found:
        mode_txt = "无边框" if after.get("borderless") else "带边框窗口"
        note = f"实测客户区 {cw}×{ch} ({mode_txt})"
        if cal.get("degraded") and cal.get("reason"):
            note += f" · {cal.get('reason')}"
        elif cal.get("applied"):
            note += " · 已应用 Win32 校准"
    else:
        note = "已发起启动，暂未捕获到游戏主窗口（可能仍在加载或由启动器托管）"

    return {
        "success": True,
        "already_running": bool(launch_res.get("already_running")),
        "pid": cal.get("pid") or launched_pid,
        "engine": plan.get("engine", "unknown"),
        "cli_args": launch_res.get("merged_args") or [],
        "found": found,
        "hwnd": cal.get("hwnd"),
        "title": after.get("title") or cal.get("title") or "",
        "client_w": cw,
        "client_h": ch,
        "borderless": bool(after.get("borderless")),
        "applied": bool(cal.get("applied")),
        "degraded": bool(cal.get("degraded")),
        "reason": cal.get("reason", ""),
        "message": note,
    }


def launch_pc_game_client(
    game: GameEntry,
    tool: ResolvedProcess,
    wait_sec: int,
    ctx: Any,
    *,
    emit_log: Callable[[str, str], None],
    interruptible_sleep: Callable[[Any, float], bool],
    check_alive_fn: Callable[[Optional[GameEntry], ResolvedProcess], Optional[bool]],
    launch_exec_fn: Callable[..., Dict[str, Any]],
    window_control: Optional[WindowControlConfig] = None,
) -> None:
    """PC 桌面客户端自动前置启动、注入自启动参数并等待主进程/窗口就绪"""
    already_alive = check_alive_fn(game, tool) is True
    win_cfg = window_control if window_control is not None else getattr(game, "window_control", None)
    apply_win = should_apply_window_control(win_cfg, is_automation=True)
    proc_names = list(getattr(game, "game_process_names", []) or [])

    if already_alive:
        emit_log(f"[{game.name}] 检测到 PC 客户端已在运行中。", tool.id)
        if _needs_win32_calibration(win_cfg, apply_win) and win_cfg is not None:
            cal = window_manager.apply_window_profile(
                process_names=proc_names,
                win_cfg=win_cfg,
                title_hints=[game.name],
                wait_sec=2.0,
            )
            if cal.get("found") and cal.get("degraded"):
                emit_log(f"[{game.name}] 窗口校准降级: {cal.get('reason')}", tool.id)
        return

    exec_path = (getattr(game, "game_exec_path", "") or "").strip()
    if not exec_path or not os.path.exists(exec_path):
        return
    if Path(exec_path).suffix.lower() in IMAGE_EXTS:
        return

    try:
        plan = resolve_pc_launch_plan(exec_path, win_cfg, is_automation=True)
        injected_args = plan["injected_args"]
        if injected_args:
            emit_log(
                f"[{game.name}] 正在自动启动 PC 客户端 ({plan.get('engine', 'unknown')}): "
                f"{os.path.basename(exec_path)}，注入参数: {' '.join(injected_args)}",
                tool.id,
            )
        else:
            emit_log(f"[{game.name}] 正在自动启动 PC 游戏客户端: {os.path.basename(exec_path)} ...", tool.id)

        show_cmd = resolve_show_cmd_for_post_state(
            getattr(win_cfg, "post_launch_state", "normal") if win_cfg else "normal",
            apply_control=bool(plan["apply_window_control"]),
        )
        launch_res = launch_exec_fn(
            exec_path,
            game.name,
            extra_args=injected_args,
            show_cmd=show_cmd,
        )
        launched_pid = launch_res.get("pid")
        target_exe = str(plan.get("target_exe") or exec_path)

        buf_sec = max(3, min(120, wait_sec or 8))
        deadline = time.time() + max(15, buf_sec)
        while time.time() < deadline:
            if ctx and ctx.stop_requested:
                return
            alive_flag = check_alive_fn(game, tool)
            if alive_flag is True or (alive_flag is None and find_running_exe_pid(target_exe)):
                emit_log(f"[{game.name}] 客户端进程已就绪，缓冲等待 {min(buf_sec, 8)} 秒...", tool.id)
                if not interruptible_sleep(ctx, min(buf_sec, 8)):
                    return
                if _needs_win32_calibration(win_cfg, apply_win) and win_cfg is not None:
                    cal = window_manager.apply_window_profile(
                        seed_pids=[int(launched_pid)] if launched_pid else None,
                        process_names=proc_names,
                        win_cfg=win_cfg,
                        title_hints=[game.name],
                        wait_sec=12.0,
                    )
                    msg = _format_window_calibration_note(
                        game.name,
                        cal,
                        degraded_prefix="Win32 窗口校准受限已降级放行",
                        applied_prefix="已完成 Win32 窗口校准",
                    )
                    if msg:
                        emit_log(msg, tool.id)
                return
            if not interruptible_sleep(ctx, 1.5):
                return
    except Exception as e:
        emit_log(f"[{game.name}] 自动拉起 PC 游戏客户端失败: {e}", tool.id)
