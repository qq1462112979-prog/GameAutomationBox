# -*- coding: utf-8 -*-
"""
游戏与模拟器环境生命周期管理服务 (Game & Emulator Environment Manager)
负责：
1. 解析游戏级进程管控策略 (ProcessControlPolicy)
2. 探测游戏/模拟器进程存活性
3. 拉起 PC 客户端或雷电/MuMu/夜神等模拟器
4. 执行任务前置环境准备与后置收尾策略
"""

import os
import time
import ctypes
import subprocess
import threading
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

import psutil

from gab.core.models import GameEntry, ToolConfig, WindowControlConfig
from gab.core.win_utils import (
    NO_WINDOW_FLAGS,
    allow_set_foreground_any,
    decode_console_bytes,
    launch_detached_process,
    resolve_shortcut_target,
    resolve_show_cmd_for_post_state,
    split_safe_command,
)
from gab.services.emulator_driver import (
    GENERIC_EMULATOR_EXES,
    AdbHelper,
    emulator_driver_manager,
)
from gab.services.pc_launch_inspector import (
    build_pc_window_cli_args,
    detect_pc_engine_fingerprint,
    format_windows_cmdline_args,
    resolve_pc_launch_target,
    should_apply_window_control,
)
from gab.services.process_monitor import KNOWN_EMULATOR_EXES, process_monitor_service
from gab.services.window_manager import window_manager

IMAGE_EXTS = {".ico", ".png", ".jpg", ".jpeg", ".webp", ".bmp"}
SHORTCUT_EXTS = {".lnk", ".bat", ".cmd", ".url"}


class GameLaunchError(Exception):
    """游戏或模拟器启动失败异常（携带建议 HTTP 状态码）"""

    def __init__(self, detail: str, status_code: int = 400):
        super().__init__(detail)
        self.detail = detail
        self.status_code = status_code


class GameEnvironmentManager:
    """统一管理游戏客户端与模拟器的策略解析、启动与清理"""

    @staticmethod
    def resolve_game_policy(game: Optional[GameEntry], tool: ToolConfig) -> Dict[str, Any]:
        """解析所属游戏条目生效的进程管控策略（预设与自定义互不污染）"""
        if not game:
            return {
                "platform": "emulator" if tool.emulator_dir else "pc",
                "emu_dir": tool.emulator_dir or "",
                "emu_index": tool.emulator_index or 0,
                "android_package": "",
                "adb_address": "",
                "pre_start": tool.auto_start_emulator,
                "pre_kill_stale": False,
                "pre_wait_sec": 8,
                "pre_launch_cmd": "",
                "post_on_success": "close_all" if tool.close_emulator_after else "keep_alive",
                "post_on_failure": "kill_all" if tool.close_emulator_after else "keep_alive",
                "post_delay_sec": 0,
                "game_procs": list(tool.watchdog.game_process_names or []),
            }

        policy_key = getattr(game, "process_policy", "standard")
        policy_key = policy_key.value if hasattr(policy_key, "value") else str(policy_key)
        custom = (getattr(game, "policy_custom_config", {}) or {}) if policy_key == "custom" else {}

        if policy_key == "pipeline":
            def_pre_start, def_success, def_fail = True, "close_game_only", "kill_all"
        elif policy_key == "keep_alive":
            def_pre_start, def_success, def_fail = False, "keep_alive", "keep_alive"
        else:
            def_pre_start, def_success, def_fail = True, "close_all", "kill_all"

        post_on_success = str(custom.get("post_on_success") or "") or def_success
        post_on_failure = str(custom.get("post_on_failure") or "") or def_fail

        emu_dir = getattr(game, "emulator_dir", "") or ""
        emu_index_override = getattr(tool, "emulator_index_override", None)
        emu_index = emu_index_override if emu_index_override is not None else (getattr(game, "emulator_index", 0) or 0)
        android_package = (getattr(game, "android_package", "") or "").strip()
        adb_address = (getattr(game, "adb_address", "") or "").strip()
        game_procs = list(set(
            (getattr(game, "game_process_names", []) or [])
            + (custom.get("extra_kill_processes", []) or [])
        ))

        return {
            "platform": getattr(game, "platform", "emulator") or "emulator",
            "emu_dir": emu_dir,
            "emu_index": emu_index or 0,
            "android_package": android_package,
            "adb_address": adb_address,
            "pre_start": bool(custom.get("pre_start_emulator", def_pre_start)),
            "pre_kill_stale": bool(custom.get("pre_kill_stale", False)),
            "pre_wait_sec": int(custom.get("pre_wait_sec", 8) or 8),
            "pre_launch_cmd": (custom.get("pre_launch_cmd") or "").strip(),
            "post_on_success": post_on_success,
            "post_on_failure": post_on_failure,
            "post_delay_sec": int(custom.get("post_delay_sec", 0) or 0),
            "game_procs": game_procs,
        }

    def check_game_alive(self, game: Optional[GameEntry], tool: ToolConfig) -> Optional[bool]:
        """探测所属游戏或模拟器进程是否存活；支持模拟器多开实例与 ADB 内部包名精准探测"""
        policy = self.resolve_game_policy(game, tool)
        platform = policy.get("platform", "emulator")
        emu_dir = policy.get("emu_dir", "")
        emu_idx = policy.get("emu_index", 0)
        pkg = policy.get("android_package", "")

        if platform == "emulator" and emu_dir:
            inst_alive = emulator_driver_manager.is_instance_running(emu_dir, emu_idx)
            if inst_alive is False:
                return False
            if inst_alive is True:
                if pkg:
                    adb_addr = emulator_driver_manager.resolve_adb_address(
                        emu_dir, emu_idx, policy.get("adb_address", "")
                    )
                    if adb_addr and AdbHelper.ensure_connected(adb_addr, emu_dir):
                        return AdbHelper.is_package_running(adb_addr, pkg, emu_dir)
                return True

        targets = {n.strip().lower() for n in policy.get("game_procs", []) if n and n.strip()}
        if not targets:
            return None
        try:
            for proc in psutil.process_iter(["name"]):
                pname = (proc.info.get("name") or "").lower()
                if pname in targets:
                    return True
            return False
        except Exception:
            return None

    @staticmethod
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

    @staticmethod
    def _resolve_pc_launch_plan(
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

    def launch_local_executable(
        self,
        exec_path: str,
        label: str,
        emit_log: Optional[Callable[[str], None]] = None,
        extra_args: Optional[List[str]] = None,
        skip_if_running: bool = True,
        show_cmd: int = 1,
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
                running_pid = self.find_running_exe_pid(target_exe)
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

    @staticmethod
    def _ensure_package_launched(
        emu_dir: str,
        emu_idx: int,
        adb_addr: str,
        pkg: str,
        label: str,
        emit_log: Optional[Callable[[str], None]] = None,
        max_attempts: int = 3,
    ) -> bool:
        """统一拉起模拟器内部游戏包名并复核进程存活（带重试与驱动原生 CLI 兜底）"""
        if not pkg:
            return False
        driver = emulator_driver_manager.get_driver(emu_dir) if emu_dir else None

        for attempt in range(1, max_attempts + 1):
            if adb_addr and AdbHelper.ensure_connected(adb_addr, emu_dir):
                if AdbHelper.is_package_running(adb_addr, pkg, emu_dir):
                    return True
                launched = AdbHelper.launch_package(adb_addr, pkg, emu_dir)
                if not launched and driver:
                    launched = driver.launch_app(emu_idx, pkg)
            elif driver:
                launched = driver.launch_app(emu_idx, pkg)
            else:
                launched = False

            if launched:
                process_monitor_service.invalidate_adb_cache(pkg)
                for _ in range(3):
                    time.sleep(1.5)
                    if adb_addr and AdbHelper.is_package_running(adb_addr, pkg, emu_dir):
                        if emit_log:
                            emit_log(f"[{label}] 已确认模拟器内游戏 {pkg} 成功启动 (实例 #{emu_idx})")
                        return True
            if attempt < max_attempts:
                time.sleep(2.0)

        if emit_log:
            emit_log(f"[{label}] 尝试拉起模拟器内游戏 {pkg} 未检测到存活进程，请检查包名或 ADB 连接 ({adb_addr})")
        return False

    def launch_game_entry(
        self,
        game: GameEntry,
        emit_log: Optional[Callable[[str], None]] = None,
    ) -> Dict[str, Any]:
        """从游戏一级条目直接拉起游戏或模拟器"""
        exec_path = (game.game_exec_path or "").strip()
        emu_dir = (game.emulator_dir or "").strip()
        emu_idx = getattr(game, "emulator_index", 0) or 0
        platform = (getattr(game, "platform", "emulator") or "emulator").lower()
        ext = Path(exec_path).suffix.lower() if exec_path else ""

        if platform == "emulator":
            win_cfg = getattr(game, "window_control", None)
            driver = emulator_driver_manager.get_driver(emu_dir) if emu_dir else None
            if driver:
                running = driver.is_running(emu_idx)
                pkg = (getattr(game, "android_package", "") or "").strip()
                adb_addr = emulator_driver_manager.resolve_adb_address(
                    emu_dir, emu_idx, getattr(game, "adb_address", "")
                )
                if running:
                    self._apply_emulator_host_calibration(
                        game, emu_dir, emu_idx, is_automation=False, wait_sec=1.5, emit_log=emit_log
                    )
                    if pkg:
                        if adb_addr and AdbHelper.ensure_connected(adb_addr, emu_dir) and AdbHelper.is_package_running(adb_addr, pkg, emu_dir):
                            return {
                                "success": True,
                                "already_running": True,
                                "mode": "emulator",
                                "message": f"【{game.name}】模拟器实例 #{emu_idx} 与游戏 {pkg} 已在运行中",
                            }
                        ok_pkg = self._ensure_package_launched(
                            emu_dir, emu_idx, adb_addr, pkg, game.name, emit_log=emit_log, max_attempts=2
                        )
                        if ok_pkg:
                            return {
                                "success": True,
                                "already_running": False,
                                "mode": "emulator",
                                "message": f"已在【{game.name}】模拟器实例 #{emu_idx} 中启动游戏",
                            }
                        raise GameLaunchError(
                            f"模拟器实例 #{emu_idx} 已运行，但未能拉起游戏 {pkg}，请检查 ADB 连接或包名是否正确",
                            status_code=500,
                        )
                    return {
                        "success": True,
                        "already_running": True,
                        "mode": "emulator",
                        "message": f"【{game.name}】关联模拟器 ({driver.driver_name} 实例 #{emu_idx}) 已在运行中",
                    }

                from gab.services.emulator_window_inspector import apply_emulator_prelaunch_config

                apply_emulator_prelaunch_config(
                    emu_dir, emu_idx, win_cfg, is_automation=False, emit_log=emit_log
                )
                if emulator_driver_manager.launch_instance(emu_dir, emu_idx):
                    if emit_log:
                        emit_log(f"[{game.name}] 已通过 {driver.driver_name} 驱动启动模拟器 (实例 #{emu_idx})")

                    def _post_launch_emulator_work():
                        self._apply_emulator_host_calibration(
                            game, emu_dir, emu_idx, is_automation=False, wait_sec=12.0, emit_log=emit_log
                        )
                        if pkg and adb_addr:
                            deadline = time.time() + 75.0
                            while time.time() < deadline:
                                time.sleep(2.5)
                                if adb_addr and AdbHelper.is_boot_completed(adb_addr, emu_dir):
                                    # 引导完成后额外缓冲 2 秒并复核一次宿主窗口，防止引导期桌面框架回弹
                                    time.sleep(2.0)
                                    self._apply_emulator_host_calibration(
                                        game, emu_dir, emu_idx, is_automation=False, wait_sec=1.5, emit_log=None
                                    )
                                    self._ensure_package_launched(
                                        emu_dir, emu_idx, adb_addr, pkg, game.name, emit_log=emit_log, max_attempts=3
                                    )
                                    return
                            if emit_log:
                                emit_log(f"[{game.name}] 等待模拟器引导超时，未能自动拉起 {pkg}")

                    if (pkg and adb_addr) or (
                        should_apply_window_control(win_cfg, is_automation=False)
                        and win_cfg is not None
                        and (win_cfg.win32_enforce or win_cfg.post_launch_state != "normal")
                    ):
                        threading.Thread(target=_post_launch_emulator_work, daemon=True).start()
                    return {
                        "success": True,
                        "already_running": False,
                        "mode": "emulator",
                        "message": (
                            f"正在启动【{game.name}】模拟器 (实例 #{emu_idx})，就绪后将自动进入 {pkg}"
                            if pkg else f"正在启动【{game.name}】关联模拟器 (实例 #{emu_idx})"
                        ),
                    }
                raise GameLaunchError(f"通过 {driver.driver_name} 启动模拟器失败", status_code=500)

            if exec_path and ext in SHORTCUT_EXTS and os.path.exists(exec_path):
                try:
                    return self.launch_local_executable(exec_path, game.name, emit_log=emit_log)
                except Exception as e:
                    raise GameLaunchError(f"启动快捷方式失败: {e}", status_code=500)

            if exec_path and ext not in IMAGE_EXTS and os.path.exists(exec_path):
                try:
                    return self.launch_local_executable(exec_path, game.name, emit_log=emit_log)
                except Exception as e:
                    raise GameLaunchError(f"启动游戏失败: {e}", status_code=500)

            raise GameLaunchError(
                "未找到可启动的模拟器或游戏程序，请在「编辑游戏」中检查模拟器目录或游戏路径",
                status_code=400,
            )

        if not exec_path:
            raise GameLaunchError("请先点击「编辑游戏」配置游戏可执行文件路径 (.exe / .lnk)", status_code=400)
        if ext in IMAGE_EXTS:
            raise GameLaunchError("当前「游戏路径」仅为图标文件，请在「编辑游戏」中填写 .exe 或 .lnk 启动路径", status_code=400)
        if not os.path.exists(exec_path):
            raise GameLaunchError(f"未找到游戏程序文件: {exec_path}", status_code=400)

        try:
            win_cfg = getattr(game, "window_control", None)
            plan = self._resolve_pc_launch_plan(exec_path, win_cfg, is_automation=False)
            show_cmd = resolve_show_cmd_for_post_state(
                getattr(win_cfg, "post_launch_state", "normal") if win_cfg else "normal",
                apply_control=bool(plan["apply_window_control"]),
            )
            res = self.launch_local_executable(
                exec_path,
                game.name,
                emit_log=emit_log,
                extra_args=plan["injected_args"],
                show_cmd=show_cmd,
            )
            if (
                plan["apply_window_control"]
                and win_cfg is not None
                and (win_cfg.win32_enforce or win_cfg.post_launch_state != "normal")
            ):
                launched_pid = res.get("pid")
                proc_names = list(getattr(game, "game_process_names", []) or [])
                cal_wait_sec = 2.0 if res.get("already_running") else 25.0

                def _calibrate_async():
                    cal = window_manager.apply_window_profile(
                        seed_pids=[int(launched_pid)] if launched_pid else None,
                        process_names=proc_names,
                        win_cfg=win_cfg,
                        title_hints=[game.name],
                        wait_sec=cal_wait_sec,
                    )
                    if emit_log and cal.get("found"):
                        after = cal.get("after") or {}
                        if cal.get("degraded"):
                            emit_log(f"[{game.name}] 窗口校准降级: {cal.get('reason')}")
                        elif cal.get("applied"):
                            emit_log(
                                f"[{game.name}] 已校准游戏窗口: {after.get('client_w', 0)}×{after.get('client_h', 0)}"
                                + (" (无边框)" if after.get("borderless") else "")
                            )

                threading.Thread(target=_calibrate_async, daemon=True).start()
            return res
        except Exception as e:
            raise GameLaunchError(f"启动游戏失败: {e}", status_code=500)

    def test_pc_window_launch(
        self,
        game: GameEntry,
        emit_log: Optional[Callable[[str], None]] = None,
    ) -> Dict[str, Any]:
        """测试使用当前 PC 启动参数与窗口控制配置拉起游戏并实测返回真实 HWND 尺寸"""
        exec_path = (game.game_exec_path or "").strip()
        if not exec_path:
            raise GameLaunchError("请先填写游戏可执行文件路径 (.exe / .lnk)", status_code=400)
        ext = Path(exec_path).suffix.lower()
        if ext in IMAGE_EXTS:
            raise GameLaunchError("当前路径仅为图标文件，无法执行启动测试", status_code=400)
        if not os.path.exists(exec_path):
            raise GameLaunchError(f"未找到游戏程序文件: {exec_path}", status_code=400)

        win_cfg = getattr(game, "window_control", None)
        plan = self._resolve_pc_launch_plan(exec_path, win_cfg, is_automation=True)
        show_cmd = resolve_show_cmd_for_post_state(
            getattr(win_cfg, "post_launch_state", "normal") if win_cfg else "normal",
            apply_control=bool(plan["apply_window_control"]),
        )
        try:
            launch_res = self.launch_local_executable(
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
        self,
        game: GameEntry,
        tool: ToolConfig,
        wait_sec: int,
        ctx: Any,
        emit_log: Callable[[str, str], None],
        interruptible_sleep: Callable[[Any, float], bool],
    ):
        """PC 桌面客户端自动前置启动、注入自启动参数并等待主进程/窗口就绪"""
        already_alive = self.check_game_alive(game, tool) is True
        win_cfg = getattr(game, "window_control", None)
        apply_win = should_apply_window_control(win_cfg, is_automation=True)
        proc_names = list(getattr(game, "game_process_names", []) or [])

        if already_alive:
            emit_log(f"[{game.name}] 检测到 PC 客户端已在运行中。", tool.id)
            if apply_win and win_cfg is not None and (win_cfg.win32_enforce or win_cfg.post_launch_state != "normal"):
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
        ext = Path(exec_path).suffix.lower()
        if ext in IMAGE_EXTS:
            return

        try:
            plan = self._resolve_pc_launch_plan(exec_path, win_cfg, is_automation=True)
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
            launch_res = self.launch_local_executable(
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
                alive_flag = self.check_game_alive(game, tool)
                if alive_flag is True or (alive_flag is None and self.find_running_exe_pid(target_exe)):
                    emit_log(f"[{game.name}] 客户端进程已就绪，缓冲等待 {min(buf_sec, 8)} 秒...", tool.id)
                    if not interruptible_sleep(ctx, min(buf_sec, 8)):
                        return
                    if apply_win and win_cfg is not None and (win_cfg.win32_enforce or win_cfg.post_launch_state != "normal"):
                        cal = window_manager.apply_window_profile(
                            seed_pids=[int(launched_pid)] if launched_pid else None,
                            process_names=proc_names,
                            win_cfg=win_cfg,
                            title_hints=[game.name],
                            wait_sec=12.0,
                        )
                        if cal.get("found"):
                            after = cal.get("after") or {}
                            if cal.get("degraded"):
                                emit_log(f"[{game.name}] Win32 窗口校准受限已降级放行: {cal.get('reason')}", tool.id)
                            elif cal.get("applied"):
                                emit_log(
                                    f"[{game.name}] 已完成 Win32 窗口校准: {after.get('client_w', 0)}×{after.get('client_h', 0)}"
                                    + (" (无边框)" if after.get("borderless") else ""),
                                    tool.id,
                                )
                    return
                if not interruptible_sleep(ctx, 1.5):
                    return
        except Exception as e:
            emit_log(f"[{game.name}] 自动拉起 PC 游戏客户端失败: {e}", tool.id)

    @staticmethod
    def _apply_emulator_host_calibration(
        game: Optional[GameEntry],
        emu_dir: str,
        emu_idx: int,
        is_automation: bool,
        wait_sec: float,
        emit_log: Optional[Callable[[str], None]] = None,
    ) -> None:
        """按配置应用模拟器宿主桌面窗口的显示器、位置、尺寸与显示状态校准"""
        if game is None:
            return
        win_cfg = getattr(game, "window_control", None)
        if not should_apply_window_control(win_cfg, is_automation=is_automation) or win_cfg is None:
            return
        if not win_cfg.win32_enforce and win_cfg.post_launch_state == "normal":
            return

        from gab.services.emulator_window_inspector import apply_emulator_host_window

        cal = apply_emulator_host_window(
            emu_dir=emu_dir,
            index=emu_idx,
            win_cfg=win_cfg,
            game_name=game.name or "",
            process_names=list(getattr(game, "game_process_names", []) or []),
            is_automation=is_automation,
            wait_sec=wait_sec,
        )
        if emit_log and cal.get("found"):
            after = cal.get("after") or {}
            if cal.get("degraded"):
                emit_log(f"[{game.name}] 模拟器窗口校准降级: {cal.get('reason')}")
            elif cal.get("applied"):
                emit_log(
                    f"[{game.name}] 已校准模拟器宿主窗口: {after.get('window_w', 0)}×{after.get('window_h', 0)} "
                    f"@ ({after.get('window_x', 0)}, {after.get('window_y', 0)})"
                )

    def ensure_emulator_ready(
        self,
        tool: ToolConfig,
        wait_sec: int,
        game: Optional[GameEntry],
        ctx: Any,
        emit_log: Callable[[str, str], None],
        interruptible_sleep: Callable[[Any, float], bool],
    ):
        """检测并拉起关联模拟器 (统一通过多开驱动 + ADB sys.boot_completed 检测就绪)"""
        policy = self.resolve_game_policy(game, tool)
        emu_dir = policy.get("emu_dir", "")
        emu_idx = int(policy.get("emu_index", 0) or 0)
        if not emu_dir or not os.path.exists(emu_dir):
            return

        driver = emulator_driver_manager.get_driver(emu_dir)
        if not driver:
            emit_log(f"未在目录 {emu_dir} 识别到可启动的模拟器主程序或控制台。", tool.id)
            return

        buf_sec = max(3, min(180, wait_sec or 8))
        custom_adb = getattr(game, "adb_address", "") if game else ""
        adb_addr = emulator_driver_manager.resolve_adb_address(emu_dir, emu_idx, custom_adb)
        pkg = (getattr(game, "android_package", "") or "").strip() if game else ""
        win_cfg = getattr(game, "window_control", None) if game else None

        running = driver.is_running(emu_idx)
        if running:
            emit_log(f"检测到模拟器 ({driver.driver_name} Index={emu_idx}) 已在运行中。", tool.id)
            self._apply_emulator_host_calibration(
                game, emu_dir, emu_idx, is_automation=True, wait_sec=2.0, emit_log=lambda m: emit_log(m, tool.id)
            )
        else:
            from gab.services.emulator_window_inspector import apply_emulator_prelaunch_config

            apply_emulator_prelaunch_config(
                emu_dir,
                emu_idx,
                win_cfg,
                is_automation=True,
                emit_log=lambda m: emit_log(m, tool.id),
            )
            emit_log(f"正在自动启动关联模拟器: {driver.driver_name} (Index={emu_idx}) ...", tool.id)
            if not emulator_driver_manager.launch_instance(emu_dir, emu_idx):
                emit_log(f"自动启动模拟器 ({driver.driver_name}) 失败。", tool.id)
                return

            for _ in range(22):
                if not interruptible_sleep(ctx, 2.0):
                    return
                if driver.is_running(emu_idx):
                    break

            boot_ok = False
            if adb_addr and AdbHelper.resolve_adb_executable(emu_dir):
                emit_log(f"模拟器实例已拉起，正在探测系统引导与 ADB ({adb_addr})...", tool.id)
                boot_deadline = time.time() + max(25.0, float(buf_sec))
                while time.time() < boot_deadline:
                    if not interruptible_sleep(ctx, 2.0):
                        return
                    if AdbHelper.is_boot_completed(adb_addr, emu_dir):
                        boot_ok = True
                        emit_log(f"模拟器 Android 系统引导完成 (ADB: {adb_addr})。", tool.id)
                        break
            if not boot_ok:
                emit_log(f"等待模拟器与 ADB 端口稳定缓冲 ({buf_sec}秒)...", tool.id)
                if not interruptible_sleep(ctx, float(buf_sec)):
                    return

            self._apply_emulator_host_calibration(
                game, emu_dir, emu_idx, is_automation=True, wait_sec=4.0, emit_log=lambda m: emit_log(m, tool.id)
            )

        if pkg:
            label = game.name if game else tool.name
            self._ensure_package_launched(
                emu_dir,
                emu_idx,
                adb_addr,
                pkg,
                label,
                emit_log=lambda m: emit_log(m, tool.id),
                max_attempts=3,
            )

    @staticmethod
    def close_emulator_dir(
        emulator_dir: str,
        index: int = 0,
        emit_log: Optional[Callable[[str], None]] = None,
    ):
        """通过模拟器多开驱动优雅退出指定索引实例"""
        if not emulator_dir or not os.path.exists(emulator_dir):
            return
        driver = emulator_driver_manager.get_driver(emulator_dir)
        if not driver:
            return
        if emit_log:
            emit_log(f"正在关闭模拟器 ({driver.driver_name} Index={index}) 以释放内存与显存资源...")
        ok = emulator_driver_manager.quit_instance(emulator_dir, index)
        if not ok and emit_log:
            emit_log(f"关闭模拟器 ({driver.driver_name} Index={index}) 未成功响应")

    def prepare_game_environment(
        self,
        game: Optional[GameEntry],
        tool: ToolConfig,
        force_restart: bool,
        ctx: Any,
        emit_log: Callable[[str, str], None],
        interruptible_sleep: Callable[[Any, float], bool],
        terminate_fn: Callable[[int, Optional[List[str]]], None],
    ) -> bool:
        """任务启动前或重启游戏时准备模拟器与客户端环境；若被中途终止返回 False"""
        policy = self.resolve_game_policy(game, tool)
        game_label = game.name if game else tool.name

        if ctx and ctx.stop_requested:
            return False

        if force_restart or policy["pre_kill_stale"]:
            stale_procs = policy.get("game_procs", [])
            if policy["platform"] == "emulator" and policy["emu_dir"]:
                pkg = policy.get("android_package", "")
                if pkg:
                    adb_addr = emulator_driver_manager.resolve_adb_address(
                        policy["emu_dir"], policy["emu_index"], policy.get("adb_address", "")
                    )
                    if adb_addr and AdbHelper.force_stop_package(adb_addr, pkg, policy["emu_dir"]):
                        emit_log(f"[{game_label}] 已通过 ADB 清理模拟器内游戏残留: {pkg}", tool.id)
                non_emu_procs = [p for p in stale_procs if p.lower() not in KNOWN_EMULATOR_EXES]
                if non_emu_procs:
                    emit_log(f"[{game_label}] 清理残留进程: {', '.join(non_emu_procs)}", tool.id)
                    terminate_fn(0, non_emu_procs)
                self.close_emulator_dir(policy["emu_dir"], policy["emu_index"], emit_log=lambda m: emit_log(m, tool.id))
                if not interruptible_sleep(ctx, 2.0):
                    return False
            elif stale_procs:
                emit_log(f"[{game_label}] 清理残留进程: {', '.join(stale_procs)}", tool.id)
                terminate_fn(0, stale_procs)

        if policy["pre_launch_cmd"] and not force_restart:
            try:
                cmd_parts = split_safe_command(policy["pre_launch_cmd"])
                if cmd_parts:
                    emit_log(f"[{game_label}] 执行前置命令: {policy['pre_launch_cmd']}", tool.id)
                    pre_proc = subprocess.Popen(cmd_parts, shell=False, creationflags=NO_WINDOW_FLAGS)
                    wait_limit = time.time() + 15.0
                    while pre_proc.poll() is None and time.time() < wait_limit:
                        if not interruptible_sleep(ctx, 0.5):
                            return False
            except Exception as e:
                emit_log(f"执行前置命令失败: {e}", tool.id)

        if ctx and ctx.stop_requested:
            return False

        if force_restart or policy["pre_start"]:
            if policy["platform"] == "emulator" and policy["emu_dir"] and os.path.exists(policy["emu_dir"]):
                self.ensure_emulator_ready(tool, policy["pre_wait_sec"], game, ctx, emit_log, interruptible_sleep)
            elif policy["platform"] == "pc" and game:
                self.launch_pc_game_client(game, tool, policy["pre_wait_sec"], ctx, emit_log, interruptible_sleep)

        return not (ctx and ctx.stop_requested)

    def apply_game_post_policy(
        self,
        game: GameEntry,
        final_status: str,
        tool: Optional[ToolConfig],
        emit_log: Callable[[str], None],
        terminate_fn: Callable[[int, Optional[List[str]]], None],
    ):
        """根据脚本最终终态由游戏层统一执行进程管控策略"""
        dummy_tool = tool or ToolConfig(name=game.name)
        policy = self.resolve_game_policy(game, dummy_tool)
        game_procs = policy["game_procs"]
        delay_sec = policy["post_delay_sec"]
        emu_dir = policy["emu_dir"]
        emu_idx = policy["emu_index"]
        is_emu = policy["platform"] == "emulator"

        if final_status == "completed":
            action = policy["post_on_success"]
            if action in ("close_all", "close_game_only") and delay_sec > 0:
                emit_log(f"[{game.name}] 将在 {delay_sec} 秒后执行后置策略...")
                time.sleep(float(min(60, delay_sec)))

            if action == "close_all":
                emit_log(f"[{game.name}] 任务完成，执行闭环策略: 关闭客户端与模拟器")
                if is_emu and emu_dir:
                    self.close_emulator_dir(emu_dir, emu_idx, emit_log=emit_log)
                    non_emu_procs = [p for p in game_procs if p.lower() not in KNOWN_EMULATOR_EXES]
                    if non_emu_procs:
                        terminate_fn(0, non_emu_procs)
                elif game_procs:
                    terminate_fn(0, game_procs)
            elif action == "close_game_only":
                emit_log(f"[{game.name}] 任务完成，执行流水线策略: 仅关闭游戏客户端，保持模拟器待命")
                if is_emu:
                    pkg = policy.get("android_package", "")
                    if pkg and emu_dir:
                        adb_addr = emulator_driver_manager.resolve_adb_address(
                            emu_dir, emu_idx, policy.get("adb_address", "")
                        )
                        if adb_addr and AdbHelper.force_stop_package(adb_addr, pkg, emu_dir):
                            emit_log(f"[{game.name}] 已通过 ADB 终止模拟器内游戏 {pkg} (保留模拟器待命)")
                    non_emu_procs = [p for p in game_procs if p.lower() not in KNOWN_EMULATOR_EXES]
                    if non_emu_procs:
                        terminate_fn(0, non_emu_procs)
                elif game_procs:
                    terminate_fn(0, game_procs)
            else:
                emit_log(f"[{game.name}] 任务完成，按策略保持游戏现场运行")

        elif final_status in ("failed", "stuck"):
            action = policy["post_on_failure"]
            if action == "kill_all":
                if delay_sec > 0:
                    time.sleep(float(min(60, delay_sec)))
                emit_log(f"[{game.name}] 脚本最终异常/卡死，执行策略: 强杀关联游戏与模拟器进程")
                if is_emu and emu_dir:
                    self.close_emulator_dir(emu_dir, emu_idx, emit_log=emit_log)
                    non_emu_procs = [p for p in game_procs if p.lower() not in KNOWN_EMULATOR_EXES]
                    if non_emu_procs:
                        terminate_fn(0, non_emu_procs)
                elif game_procs:
                    terminate_fn(0, game_procs)
            else:
                emit_log(f"[{game.name}] 脚本最终异常/卡死，执行策略: 保持现场供人工排查")


game_env_manager = GameEnvironmentManager()

