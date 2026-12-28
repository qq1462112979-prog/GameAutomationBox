# -*- coding: utf-8 -*-
"""
游戏与模拟器环境生命周期管理门面 (Game & Emulator Environment Facade)
负责：
1. 解析游戏级进程管控策略 (ProcessControlPolicy)
2. 探测游戏/模拟器进程存活性
3. 编排任务前置环境准备与后置收尾策略，并将 PC / 模拟器细分流程委派至专用子模块
"""

import subprocess
import time
from typing import Any, Callable, Dict, List, Optional

import psutil

from gab.core.models import GameEntry, ResolvedProcess, WindowControlConfig
from gab.core.win_utils import NO_WINDOW_FLAGS, split_safe_command
from gab.services.adb_helper import AdbHelper
from gab.services.emulator_driver import emulator_driver_manager
from gab.services.emulator_env_lifecycle import (
    apply_emulator_host_calibration,
    close_emulator_dir,
    ensure_emulator_ready,
    ensure_package_launched,
    filter_non_emulator_procs,
    launch_emulator_game_entry,
    stop_android_package_via_adb,
    terminate_emulator_and_procs,
)
from gab.services.pc_game_launcher import (
    IMAGE_EXTS,
    SHORTCUT_EXTS,
    GameLaunchError,
    find_running_exe_pid,
    launch_local_executable,
    launch_pc_game_client,
    launch_pc_game_entry,
    resolve_pc_launch_plan,
    test_pc_window_launch,
)

__all__ = [
    "IMAGE_EXTS",
    "SHORTCUT_EXTS",
    "AdbHelper",
    "GameLaunchError",
    "GameEnvironmentManager",
    "game_env_manager",
    "resolve_effective_window_control",
    "resolve_game_policy",
]


def resolve_effective_window_control(
    game: Optional[GameEntry],
    tool: Optional[ResolvedProcess] = None,
) -> WindowControlConfig:
    """解析生效窗口控制配置：流程卡级覆盖 > 所属游戏默认"""
    if tool is not None:
        override = tool.window_control_override
        if override is not None:
            return override
    if game is not None:
        return game.window_control
    return WindowControlConfig()


def _read_int_setting(custom: Dict[str, Any], key: str, default: int) -> int:
    """读取整型配置；仅 None / 空串回落默认值，显式 0 必须保留"""
    raw = custom.get(key)
    if raw is None or (isinstance(raw, str) and raw.strip() == ""):
        return default
    try:
        return int(raw)
    except (TypeError, ValueError):
        return default


class GameEnvironmentManager:
    """统一管理游戏客户端与模拟器的策略解析、启动与清理"""

    @staticmethod
    def resolve_game_policy(
        game: Optional[GameEntry],
        tool: Optional[ResolvedProcess] = None,
    ) -> Dict[str, Any]:
        """解析生效的进程管控策略：流程卡级覆盖 > 所属游戏默认（预设与自定义互不污染）"""
        policy_override = tool.process_policy_override if tool is not None else None
        if not game and policy_override is None:
            return {
                "platform": "pc",
                "emu_dir": "",
                "emu_index": 0,
                "android_package": "",
                "adb_address": "",
                "pre_start": False,
                "pre_kill_stale": False,
                "pre_wait_sec": 8,
                "pre_launch_cmd": "",
                "post_on_success": "keep_alive",
                "post_on_failure": "keep_alive",
                "post_delay_sec": 0,
                "game_procs": [],
            }

        if policy_override is not None:
            policy_key = policy_override.value if hasattr(policy_override, "value") else str(policy_override)
        else:
            raw_game_policy = getattr(game, "process_policy", "standard")
            policy_key = raw_game_policy.value if hasattr(raw_game_policy, "value") else str(raw_game_policy)
        policy_key = str(policy_key or "standard").strip().lower() or "standard"

        if policy_key == "custom":
            if policy_override is not None and tool is not None and getattr(tool, "policy_custom_config_override", None):
                custom = dict(tool.policy_custom_config_override or {})
            else:
                custom = (getattr(game, "policy_custom_config", {}) or {}) if game is not None else {}
        else:
            custom = {}

        if policy_key == "pipeline":
            def_pre_start, def_success, def_fail = True, "close_game_only", "kill_all"
        elif policy_key == "keep_alive":
            def_pre_start, def_success, def_fail = False, "keep_alive", "keep_alive"
        else:
            def_pre_start, def_success, def_fail = True, "close_all", "kill_all"

        post_on_success = str(custom.get("post_on_success") or "") or def_success
        post_on_failure = str(custom.get("post_on_failure") or "") or def_fail

        emu_dir = getattr(game, "emulator_dir", "") or ""
        emu_index_override = getattr(tool, "emulator_index_override", None) if tool is not None else None
        emu_index = emu_index_override if emu_index_override is not None else (getattr(game, "emulator_index", 0) or 0)
        android_package = (getattr(game, "android_package", "") or "").strip()
        adb_address = (getattr(game, "adb_address", "") or "").strip()
        game_procs = list(set(
            (getattr(game, "game_process_names", []) or [])
            + (custom.get("extra_kill_processes", []) or [])
        ))

        platform = getattr(game, "platform", None) if game is not None else "pc"
        return {
            "platform": platform or ("emulator" if game is not None else "pc"),
            "emu_dir": emu_dir,
            "emu_index": emu_index or 0,
            "android_package": android_package,
            "adb_address": adb_address,
            "pre_start": bool(custom.get("pre_start_emulator", def_pre_start)),
            "pre_kill_stale": bool(custom.get("pre_kill_stale", False)),
            "pre_wait_sec": _read_int_setting(custom, "pre_wait_sec", 8),
            "pre_launch_cmd": (custom.get("pre_launch_cmd") or "").strip(),
            "post_on_success": post_on_success,
            "post_on_failure": post_on_failure,
            "post_delay_sec": _read_int_setting(custom, "post_delay_sec", 0),
            "game_procs": game_procs,
        }

    def check_game_alive(self, game: Optional[GameEntry], tool: ResolvedProcess) -> Optional[bool]:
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
        return find_running_exe_pid(exec_path)

    @staticmethod
    def _resolve_pc_launch_plan(
        exec_path: str,
        win_cfg: Optional[WindowControlConfig],
        is_automation: bool,
    ) -> Dict[str, Any]:
        return resolve_pc_launch_plan(exec_path, win_cfg, is_automation)

    def launch_local_executable(
        self,
        exec_path: str,
        label: str,
        emit_log: Optional[Callable[[str], None]] = None,
        extra_args: Optional[List[str]] = None,
        skip_if_running: bool = True,
        show_cmd: int = 1,
    ) -> Dict[str, Any]:
        return launch_local_executable(
            exec_path,
            label,
            emit_log=emit_log,
            extra_args=extra_args,
            skip_if_running=skip_if_running,
            show_cmd=show_cmd,
            find_pid_fn=self.find_running_exe_pid,
        )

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
        return ensure_package_launched(
            emu_dir, emu_idx, adb_addr, pkg, label, emit_log=emit_log, max_attempts=max_attempts
        )

    def launch_game_entry(
        self,
        game: GameEntry,
        emit_log: Optional[Callable[[str], None]] = None,
    ) -> Dict[str, Any]:
        """从游戏一级条目直接拉起游戏或模拟器"""
        platform = (getattr(game, "platform", "emulator") or "emulator").lower()
        if platform == "emulator":
            return launch_emulator_game_entry(
                game, launch_exec_fn=self.launch_local_executable, emit_log=emit_log
            )
        return launch_pc_game_entry(
            game, launch_exec_fn=self.launch_local_executable, emit_log=emit_log
        )

    def test_pc_window_launch(
        self,
        game: GameEntry,
        emit_log: Optional[Callable[[str], None]] = None,
    ) -> Dict[str, Any]:
        """测试使用当前 PC 启动参数与窗口控制配置拉起游戏并实测返回真实 HWND 尺寸"""
        return test_pc_window_launch(
            game, launch_exec_fn=self.launch_local_executable, emit_log=emit_log
        )

    def launch_pc_game_client(
        self,
        game: GameEntry,
        tool: ResolvedProcess,
        wait_sec: int,
        ctx: Any,
        emit_log: Callable[[str, str], None],
        interruptible_sleep: Callable[[Any, float], bool],
        window_control: Optional[WindowControlConfig] = None,
    ) -> None:
        launch_pc_game_client(
            game,
            tool,
            wait_sec,
            ctx,
            emit_log=emit_log,
            interruptible_sleep=interruptible_sleep,
            check_alive_fn=self.check_game_alive,
            launch_exec_fn=self.launch_local_executable,
            window_control=window_control,
        )

    @staticmethod
    def _apply_emulator_host_calibration(
        game: Optional[GameEntry],
        emu_dir: str,
        emu_idx: int,
        is_automation: bool,
        wait_sec: float,
        emit_log: Optional[Callable[[str], None]] = None,
        window_control: Optional[WindowControlConfig] = None,
    ) -> None:
        apply_emulator_host_calibration(
            game,
            emu_dir,
            emu_idx,
            is_automation=is_automation,
            wait_sec=wait_sec,
            emit_log=emit_log,
            window_control=window_control,
        )

    def ensure_emulator_ready(
        self,
        tool: ResolvedProcess,
        wait_sec: int,
        game: Optional[GameEntry],
        ctx: Any,
        emit_log: Callable[[str, str], None],
        interruptible_sleep: Callable[[Any, float], bool],
        window_control: Optional[WindowControlConfig] = None,
    ) -> None:
        policy = self.resolve_game_policy(game, tool)
        ensure_emulator_ready(
            policy,
            tool,
            wait_sec,
            game,
            ctx,
            emit_log=emit_log,
            interruptible_sleep=interruptible_sleep,
            window_control=window_control,
        )

    @staticmethod
    def close_emulator_dir(
        emulator_dir: str,
        index: int = 0,
        emit_log: Optional[Callable[[str], None]] = None,
    ) -> None:
        close_emulator_dir(emulator_dir, index=index, emit_log=emit_log)

    def prepare_game_environment(
        self,
        game: Optional[GameEntry],
        tool: ResolvedProcess,
        force_restart: bool,
        ctx: Any,
        emit_log: Callable[[str, str], None],
        interruptible_sleep: Callable[[Any, float], bool],
        terminate_fn: Callable[[int, Optional[List[str]]], None],
    ) -> bool:
        """任务启动前或重启游戏时准备模拟器与客户端环境；若被中途终止返回 False"""
        policy = self.resolve_game_policy(game, tool)
        effective_window_control = resolve_effective_window_control(game, tool)
        game_label = game.name if game else tool.name

        if ctx and ctx.stop_requested:
            return False

        if force_restart or policy["pre_kill_stale"]:
            stale_procs = policy.get("game_procs", [])
            if policy["platform"] == "emulator" and policy["emu_dir"]:
                pkg = policy.get("android_package", "")
                if stop_android_package_via_adb(
                    policy["emu_dir"], policy["emu_index"], pkg, policy.get("adb_address", "")
                ):
                    emit_log(f"[{game_label}] 已通过 ADB 清理模拟器内游戏残留: {pkg}", tool.id)
                non_emu_procs = filter_non_emulator_procs(stale_procs)
                if non_emu_procs:
                    emit_log(f"[{game_label}] 清理残留进程: {', '.join(non_emu_procs)}", tool.id)
                    terminate_fn(0, non_emu_procs)
                self.close_emulator_dir(
                    policy["emu_dir"], policy["emu_index"], emit_log=lambda m: emit_log(m, tool.id)
                )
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
            if policy["platform"] == "emulator" and policy["emu_dir"]:
                import os

                if os.path.exists(policy["emu_dir"]):
                    self.ensure_emulator_ready(
                        tool,
                        policy["pre_wait_sec"],
                        game,
                        ctx,
                        emit_log,
                        interruptible_sleep,
                        window_control=effective_window_control,
                    )
            elif policy["platform"] == "pc" and game:
                self.launch_pc_game_client(
                    game,
                    tool,
                    policy["pre_wait_sec"],
                    ctx,
                    emit_log,
                    interruptible_sleep,
                    window_control=effective_window_control,
                )

        return not (ctx and ctx.stop_requested)

    def apply_game_post_policy(
        self,
        game: GameEntry,
        final_status: str,
        tool: Optional[ResolvedProcess],
        emit_log: Callable[[str], None],
        terminate_fn: Callable[[int, Optional[List[str]]], None],
    ) -> None:
        """根据脚本最终终态由游戏层统一执行进程管控策略"""
        dummy_tool = tool or ResolvedProcess(name=game.name)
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
                terminate_emulator_and_procs(
                    is_emu,
                    emu_dir,
                    emu_idx,
                    game_procs,
                    terminate_fn=terminate_fn,
                    emit_log=emit_log,
                    close_emu_fn=self.close_emulator_dir,
                )
            elif action == "close_game_only":
                emit_log(f"[{game.name}] 任务完成，执行流水线策略: 仅关闭游戏客户端，保持模拟器待命")
                if is_emu:
                    pkg = policy.get("android_package", "")
                    if stop_android_package_via_adb(emu_dir, emu_idx, pkg, policy.get("adb_address", "")):
                        emit_log(f"[{game.name}] 已通过 ADB 终止模拟器内游戏 {pkg} (保留模拟器待命)")
                    non_emu_procs = filter_non_emulator_procs(game_procs)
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
                terminate_emulator_and_procs(
                    is_emu,
                    emu_dir,
                    emu_idx,
                    game_procs,
                    terminate_fn=terminate_fn,
                    emit_log=emit_log,
                    close_emu_fn=self.close_emulator_dir,
                )
            else:
                emit_log(f"[{game.name}] 脚本最终异常/卡死，执行策略: 保持现场供人工排查")


game_env_manager = GameEnvironmentManager()


def resolve_game_policy(
    game: Optional[GameEntry],
    tool: Optional[ResolvedProcess] = None,
) -> Dict[str, Any]:
    """模块级便捷入口：解析生效的进程管控策略"""
    return GameEnvironmentManager.resolve_game_policy(game, tool)
