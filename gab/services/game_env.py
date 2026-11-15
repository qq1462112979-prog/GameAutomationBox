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
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import psutil

from gab.core.models import GameEntry, ToolConfig
from gab.core.win_utils import (
    DETACHED_FLAGS,
    NO_WINDOW_FLAGS,
    decode_console_bytes,
    resolve_shortcut_target,
)
from gab.services.process_monitor import KNOWN_EMULATOR_EXES, process_monitor_service

IMAGE_EXTS = {".ico", ".png", ".jpg", ".jpeg", ".webp", ".bmp"}
SHORTCUT_EXTS = {".lnk", ".bat", ".cmd", ".url"}
GENERIC_EMULATOR_EXES = (
    "MuMuPlayer.exe",
    "MuMuNxDevice.exe",
    "NemuPlayer.exe",
    "dnplayer.exe",
    "HD-Player.exe",
    "Nox.exe",
    "MEmu.exe",
)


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
                "pre_start": bool(tool.auto_start_emulator),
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

        success_map = {"close_emulator": "close_all", "close_game": "close_game_only"}
        fail_map = {"terminate_all": "kill_all"}

        if policy_key == "pipeline":
            def_pre_start, def_success, def_fail = True, "close_game_only", "kill_all"
        elif policy_key == "keep_alive":
            def_pre_start, def_success, def_fail = False, "keep_alive", "keep_alive"
        else:
            def_pre_start, def_success, def_fail = True, "close_all", "kill_all"

        raw_success = custom.get("post_on_success") or custom.get("post_action_success")
        post_on_success = success_map.get(raw_success, raw_success) or def_success

        raw_fail = custom.get("post_on_failure") or custom.get("post_action_failure")
        post_on_failure = fail_map.get(raw_fail, raw_fail) or def_fail

        emu_dir = (getattr(game, "emulator_dir", "") or "") or (tool.emulator_dir or "")
        emu_index = getattr(game, "emulator_index", 0) if getattr(game, "emulator_dir", "") else (tool.emulator_index or 0)
        game_procs = list(set(
            (getattr(game, "game_process_names", []) or [])
            + (custom.get("extra_kill_processes", []) or [])
        ))

        return {
            "platform": getattr(game, "platform", "emulator") or "emulator",
            "emu_dir": emu_dir,
            "emu_index": int(emu_index or 0),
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
        """轻量检测所属游戏或模拟器进程是否存活；若未配置进程名则返回 None"""
        policy = self.resolve_game_policy(game, tool)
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

    def launch_local_executable(
        self,
        exec_path: str,
        label: str,
        emit_log: Optional[Callable[[str], None]] = None,
    ) -> Dict[str, Any]:
        """直接启动本地游戏可执行文件或快捷方式"""
        ext = Path(exec_path).suffix.lower()
        work_dir = os.path.dirname(exec_path) or None

        if ext == ".exe":
            running_pid = self.find_running_exe_pid(exec_path)
            if running_pid:
                return {
                    "success": True,
                    "already_running": True,
                    "pid": running_pid,
                    "message": f"【{label}】已在运行中 (PID: {running_pid})",
                }
            try:
                proc = subprocess.Popen(
                    [exec_path],
                    cwd=work_dir,
                    creationflags=DETACHED_FLAGS,
                    close_fds=True,
                )
                if emit_log:
                    emit_log(f"已启动游戏 [{label}]: {exec_path} (PID: {proc.pid})")
                return {
                    "success": True,
                    "already_running": False,
                    "pid": proc.pid,
                    "message": f"已启动游戏【{label}】",
                }
            except OSError as e:
                if getattr(e, "winerror", None) == 740 and os.name == "nt":
                    ret = ctypes.windll.shell32.ShellExecuteW(None, "runas", exec_path, None, work_dir, 1)
                    if ret > 32:
                        if emit_log:
                            emit_log(f"已通过系统提权启动游戏 [{label}]: {exec_path}")
                        return {
                            "success": True,
                            "already_running": False,
                            "message": f"已请求启动游戏【{label}】",
                        }
                raise

        if os.name == "nt" and hasattr(os, "startfile"):
            os.startfile(exec_path)
            if emit_log:
                emit_log(f"已通过快捷方式启动游戏 [{label}]: {exec_path}")
            return {
                "success": True,
                "already_running": False,
                "message": f"已启动游戏【{label}】",
            }

        proc = subprocess.Popen([exec_path], cwd=work_dir, creationflags=DETACHED_FLAGS, close_fds=True)
        return {
            "success": True,
            "already_running": False,
            "pid": proc.pid,
            "message": f"已启动游戏【{label}】",
        }

    def launch_game_entry(
        self,
        game: GameEntry,
        emit_log: Optional[Callable[[str], None]] = None,
    ) -> Dict[str, Any]:
        """从游戏一级条目直接拉起游戏或模拟器"""
        exec_path = (game.game_exec_path or "").strip()
        emu_dir = (game.emulator_dir or "").strip()
        emu_idx = int(getattr(game, "emulator_index", 0) or 0)
        platform = (getattr(game, "platform", "emulator") or "emulator").lower()
        ext = Path(exec_path).suffix.lower() if exec_path else ""

        if platform == "emulator":
            ldconsole = os.path.join(emu_dir, "ldconsole.exe") if emu_dir else ""

            if exec_path and ext in SHORTCUT_EXTS and os.path.exists(exec_path):
                try:
                    return self.launch_local_executable(exec_path, game.name, emit_log=emit_log)
                except Exception as e:
                    raise GameLaunchError(f"启动快捷方式失败: {e}", status_code=500)

            if ldconsole and os.path.exists(ldconsole):
                idx_str = str(emu_idx)
                try:
                    out = subprocess.check_output(
                        [ldconsole, "isrunning", "--index", idx_str],
                        timeout=4,
                        creationflags=NO_WINDOW_FLAGS,
                    )
                    if out.decode("utf-8", errors="ignore").strip().lower() == "running":
                        return {
                            "success": True,
                            "already_running": True,
                            "mode": "emulator",
                            "message": f"【{game.name}】关联模拟器 (实例 #{emu_idx}) 已在运行中",
                        }
                except Exception:
                    pass
                try:
                    subprocess.Popen(
                        [ldconsole, "launch", "--index", idx_str],
                        cwd=emu_dir,
                        creationflags=DETACHED_FLAGS,
                        close_fds=True,
                    )
                    if emit_log:
                        emit_log(f"[{game.name}] 已手动启动模拟器 (实例 #{emu_idx})")
                    return {
                        "success": True,
                        "already_running": False,
                        "mode": "emulator",
                        "message": f"正在启动【{game.name}】关联模拟器 (实例 #{emu_idx})",
                    }
                except Exception as e:
                    raise GameLaunchError(f"启动模拟器失败: {e}", status_code=500)

            if exec_path and ext not in IMAGE_EXTS and os.path.exists(exec_path):
                try:
                    return self.launch_local_executable(exec_path, game.name, emit_log=emit_log)
                except Exception as e:
                    raise GameLaunchError(f"启动游戏失败: {e}", status_code=500)

            if emu_dir and os.path.exists(emu_dir):
                for cand in ("dnplayer.exe", "MuMuPlayer.exe", "MuMuNxDevice.exe", "HD-Player.exe", "Nox.exe", "MEmu.exe"):
                    cand_path = os.path.join(emu_dir, cand)
                    if os.path.exists(cand_path):
                        try:
                            return self.launch_local_executable(cand_path, game.name, emit_log=emit_log)
                        except Exception as e:
                            raise GameLaunchError(f"启动模拟器失败: {e}", status_code=500)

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
            return self.launch_local_executable(exec_path, game.name, emit_log=emit_log)
        except Exception as e:
            raise GameLaunchError(f"启动游戏失败: {e}", status_code=500)

    def launch_pc_game_client(
        self,
        game: GameEntry,
        tool: ToolConfig,
        wait_sec: int,
        ctx: Any,
        emit_log: Callable[[str, str], None],
        interruptible_sleep: Callable[[Any, float], bool],
    ):
        """PC 桌面客户端自动前置启动并等待主进程出现"""
        if self.check_game_alive(game, tool) is True:
            emit_log(f"[{game.name}] 检测到 PC 客户端已在运行中。", tool.id)
            return

        exec_path = (getattr(game, "game_exec_path", "") or "").strip()
        if not exec_path or not os.path.exists(exec_path):
            return
        ext = Path(exec_path).suffix.lower()
        if ext in IMAGE_EXTS:
            return

        work_dir = os.path.dirname(exec_path) or None
        try:
            emit_log(f"[{game.name}] 正在自动启动 PC 游戏客户端: {os.path.basename(exec_path)} ...", tool.id)
            if ext == ".lnk":
                sc_target, sc_args, sc_dir = resolve_shortcut_target(exec_path)
                if sc_target and os.path.exists(sc_target):
                    cmd = f'"{sc_target}" {sc_args}'.strip()
                    subprocess.Popen(cmd, cwd=sc_dir or work_dir, shell=False, creationflags=DETACHED_FLAGS, close_fds=True)
                elif os.name == "nt" and hasattr(os, "startfile"):
                    os.startfile(exec_path)
            else:
                subprocess.Popen([exec_path], cwd=work_dir, creationflags=DETACHED_FLAGS, close_fds=True)

            buf_sec = max(3, min(120, int(wait_sec or 8)))
            deadline = time.time() + max(15, buf_sec)
            while time.time() < deadline:
                if ctx and ctx.stop_requested:
                    return
                if self.check_game_alive(game, tool) is True:
                    emit_log(f"[{game.name}] 客户端进程已就绪，缓冲等待 {min(buf_sec, 8)} 秒...", tool.id)
                    interruptible_sleep(ctx, min(buf_sec, 8))
                    return
                if not interruptible_sleep(ctx, 1.5):
                    return
        except Exception as e:
            emit_log(f"[{game.name}] 自动拉起 PC 游戏客户端失败: {e}", tool.id)

    def ensure_emulator_ready(
        self,
        tool: ToolConfig,
        wait_sec: int,
        game: Optional[GameEntry],
        ctx: Any,
        emit_log: Callable[[str, str], None],
        interruptible_sleep: Callable[[Any, float], bool],
    ):
        """检测并拉起关联模拟器（优先雷电 ldconsole，兼容 MuMu/夜神/BlueStacks 主程序）"""
        emu_dir = (game.emulator_dir if game and game.emulator_dir else "") or tool.emulator_dir
        emu_idx = game.emulator_index if (game and game.emulator_dir) else tool.emulator_index
        if not emu_dir or not os.path.exists(emu_dir):
            return

        buf_sec = max(3, min(180, int(wait_sec or 8)))
        ldconsole = os.path.join(emu_dir, "ldconsole.exe")
        if os.path.exists(ldconsole):
            idx = str(emu_idx)
            try:
                out = subprocess.check_output([ldconsole, "isrunning", "--index", idx], timeout=5, creationflags=NO_WINDOW_FLAGS)
                state_str = decode_console_bytes(out).strip().lower()
                if state_str == "running":
                    emit_log(f"检测到模拟器 (Index={idx}) 已在运行中。", tool.id)
                    return

                emit_log(f"正在自动启动关联模拟器: {ldconsole} launch --index {idx} ...", tool.id)
                subprocess.Popen([ldconsole, "launch", "--index", idx], cwd=emu_dir, creationflags=NO_WINDOW_FLAGS)

                for _ in range(22):
                    if not interruptible_sleep(ctx, 2.0):
                        return
                    out_chk = subprocess.check_output([ldconsole, "isrunning", "--index", idx], timeout=5, creationflags=NO_WINDOW_FLAGS)
                    if decode_console_bytes(out_chk).strip().lower() == "running":
                        emit_log(f"模拟器已启动，等待系统引导与 ADB 端口就绪 ({buf_sec}秒)...", tool.id)
                        interruptible_sleep(ctx, float(buf_sec))
                        return
                return
            except Exception as e:
                emit_log(f"自动启动模拟器检测异常: {e}", tool.id)
                return

        for cand in GENERIC_EMULATOR_EXES:
            cand_path = os.path.join(emu_dir, cand)
            if not os.path.isfile(cand_path):
                continue
            try:
                if process_monitor_service.find_existing_instance_pid(cand_path):
                    emit_log(f"检测到模拟器 {cand} 已在运行中。", tool.id)
                    return
                emit_log(f"正在自动启动关联模拟器: {cand} ...", tool.id)
                subprocess.Popen([cand_path], cwd=emu_dir, creationflags=DETACHED_FLAGS, close_fds=True)
                interruptible_sleep(ctx, float(buf_sec))
                return
            except Exception as e:
                emit_log(f"自动启动模拟器 ({cand}) 失败: {e}", tool.id)
                return

    @staticmethod
    def close_emulator_dir(
        emulator_dir: str,
        index: int = 0,
        emit_log: Optional[Callable[[str], None]] = None,
    ):
        """通过 ldconsole.exe 自动退出指定索引的雷电模拟器"""
        if not emulator_dir or not os.path.exists(emulator_dir):
            return
        ldconsole = os.path.join(emulator_dir, "ldconsole.exe")
        if not os.path.exists(ldconsole):
            return
        idx = str(index)
        try:
            if emit_log:
                emit_log(f"正在关闭模拟器 (Index={idx}) 以释放内存与显存资源...")
            subprocess.run([ldconsole, "quit", "--index", idx], cwd=emulator_dir, timeout=8, creationflags=NO_WINDOW_FLAGS)
        except Exception as e:
            if emit_log:
                emit_log(f"关闭模拟器异常: {e}")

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
            if stale_procs:
                emit_log(f"[{game_label}] 清理残留进程: {', '.join(stale_procs)}", tool.id)
                terminate_fn(0, stale_procs)
            if policy["platform"] == "emulator" and policy["emu_dir"]:
                self.close_emulator_dir(policy["emu_dir"], policy["emu_index"], emit_log=lambda m: emit_log(m, tool.id))
                if not interruptible_sleep(ctx, 2.0):
                    return False

        if policy["pre_launch_cmd"] and not force_restart:
            try:
                emit_log(f"[{game_label}] 执行前置命令: {policy['pre_launch_cmd']}", tool.id)
                pre_proc = subprocess.Popen(policy["pre_launch_cmd"], shell=True, creationflags=NO_WINDOW_FLAGS)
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
                if game_procs:
                    terminate_fn(0, game_procs)
                if is_emu and emu_dir:
                    self.close_emulator_dir(emu_dir, emu_idx, emit_log=emit_log)
            elif action == "close_game_only":
                emit_log(f"[{game.name}] 任务完成，执行流水线策略: 仅关闭游戏客户端，保持模拟器待命")
                if is_emu:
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
                if game_procs:
                    terminate_fn(0, game_procs)
                if is_emu and emu_dir:
                    self.close_emulator_dir(emu_dir, emu_idx, emit_log=emit_log)
            else:
                emit_log(f"[{game.name}] 脚本最终异常/卡死，执行策略: 保持现场供人工排查")


game_env_manager = GameEnvironmentManager()

