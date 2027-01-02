# -*- coding: utf-8 -*-
"""
第三方脚本进程启动、预检、进程树清理与单轮执行器 (Process Launcher & Attempt Executor)
从 RunnerService 拆分，专注底层命令构造、独立环境解析、客户端拉起、进程树回收与单轮进程托管。
"""

import os
import time
import threading
import subprocess
from datetime import datetime
from typing import Any, Callable, Dict, List, Optional, Tuple
import psutil

from gab.core.config import LOGS_DIR, config_manager
from gab.core.models import GameEntry, ResolvedProcess, TaskRunRecord
from gab.core.win_process import (
    cleanup_descendant_snapshot,
    snapshot_descendant_processes,
)
from gab.core.win_utils import (
    DETACHED_FLAGS,
    NO_WINDOW_FLAGS,
    build_gui_startupinfo,
    is_user_admin,
    resolve_ahk_executable,
    resolve_shortcut_or_self,
    resolve_shortcut_target,
    resolve_tool_executable_path,
    resolve_tool_python,
    resolve_tool_root_dir,
    taskkill_by_image,
    taskkill_by_pid,
)
from gab.services.game_env import game_env_manager
from gab.services.log_watchdog import (
    ActiveProcessContext,
    external_log_tail_loop,
    finish_resident_process,
    monitor_active_context,
    run_post_log_self_check,
    stdout_reader_loop,
)
from gab.services.process_monitor import process_monitor_service
from gab.services.remote_inbox import remote_inbox_service
from gab.services.web_takeover import web_takeover_service


def resolve_execution_target(
    tool: ResolvedProcess,
    override_args: str = "",
    use_gui: bool = False,
    force_override_args: bool = False,
) -> Tuple[str, str, str, bool]:
    """按适配器执行模式解析实际入口程序、参数与是否保留 GUI 窗口"""
    from gab.adapters.registry import adapter_registry

    adapter = adapter_registry.get_adapter(tool.adapter_id)
    exec_mode = adapter.get_execution_mode(tool)
    effective_use_gui = use_gui or exec_mode == "gui_observe"
    raw_exec_path = (
        tool.gui_exec_path
        if (effective_use_gui and tool.gui_exec_path)
        else (tool.cli_exec_path or tool.gui_exec_path)
    )
    exec_path = resolve_tool_executable_path(
        raw_exec_path,
        tool.root_dir,
    )
    if force_override_args or override_args != "":
        args_str = override_args or ""
    elif use_gui or exec_mode == "gui_observe":
        args_str = tool.gui_args or tool.cli_args
    else:
        args_str = tool.cli_args
    return exec_path, args_str, exec_mode, effective_use_gui


def format_mode_label(exec_mode: str, use_gui: bool, run_kind: str) -> str:
    if run_kind == "service":
        return "Web 服务托管"
    if exec_mode == "gui_observe":
        return "GUI 观测"
    if exec_mode == "config_driven":
        return "配置驱动"
    return "GUI模式" if use_gui else "直连"


def preflight_check(tool: ResolvedProcess, exec_path: str) -> Optional[str]:
    """启动前体检：校验目标可执行程序路径与管理员权限"""
    if not exec_path:
        return "未配置可执行程序路径，请先绑定脚本路径"
    if not os.path.exists(exec_path):
        return f"目标可执行程序不存在，已阻止静默假跑: {exec_path}"
    if getattr(tool, "require_admin", False) and not is_user_admin():
        return f"工具 [{tool.name}] 要求以管理员权限运行，当前 GAB 为普通权限，请以管理员身份重启 GAB 后再试"
    return None


def _resolve_shortcut_target_and_cwd(
    exec_path: str,
    args_str: str,
    default_cwd: str,
) -> Tuple[str, str, str]:
    """若入口为 Windows 快捷方式 (.lnk)，解包为真实可执行目标、默认参数与工作目录"""
    target_path = exec_path
    final_args = args_str
    cwd = default_cwd
    if os.path.splitext(target_path)[1].lower() == ".lnk":
        sc_target, sc_args, sc_dir = resolve_shortcut_target(target_path)
        if not sc_target or not os.path.exists(sc_target):
            raise FileNotFoundError(f"无法解析快捷方式或目标不存在: {exec_path}")
        target_path = sc_target
        if not final_args and sc_args:
            final_args = sc_args
        if sc_dir and os.path.exists(sc_dir):
            cwd = sc_dir
    return target_path, final_args, cwd


def _build_adapter_env_and_cwd(
    adapter: Any,
    tool: ResolvedProcess,
    target_path: str,
) -> Tuple[Dict[str, str], str]:
    """构建工具独立运行环境变量并解析默认工作目录"""
    resolved_root = resolve_tool_root_dir(tool.root_dir)
    env = adapter.build_runtime_env(resolved_root, os.environ.copy())
    env.pop("__PYVENV_LAUNCHER__", None)
    cwd = resolved_root if (resolved_root and os.path.exists(resolved_root)) else os.path.dirname(target_path)
    return env, cwd


def build_launch_command(
    tool: ResolvedProcess,
    exec_path: str,
    args_str: str,
    default_cwd: str,
) -> Tuple[Any, Dict[str, str], str, str]:
    """按脚本类型解析独立环境解释器或宿主，注入无缓冲与适配器环境变量"""
    from gab.adapters.registry import adapter_registry

    adapter = adapter_registry.get_adapter(tool.adapter_id)
    if os.path.splitext(exec_path)[1].lower() == ".lnk":
        target_path, final_args, cwd = _resolve_shortcut_target_and_cwd(exec_path, args_str, default_cwd)
    else:
        target_path, final_args, cwd = exec_path, args_str, default_cwd
    env, resolved_cwd = _build_adapter_env_and_cwd(adapter, tool, target_path)
    if cwd != default_cwd:
        resolved_cwd = cwd
    env["PYTHONUNBUFFERED"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"

    ext = os.path.splitext(target_path)[1].lower()
    bname = os.path.basename(target_path).lower()

    if ext == ".py":
        py_runner = resolve_tool_python(tool.root_dir, prefer_windowless=False)
        full_cmd = f'"{py_runner}" -u "{target_path}" {final_args}'.strip()
    elif bname in ("python.exe", "pythonw.exe"):
        full_cmd = f'"{target_path}" {final_args}'.strip()
    elif ext in (".bat", ".cmd"):
        inner = f'"{target_path}" {final_args}'.strip()
        full_cmd = f'cmd.exe /d /c "{inner}"'
    elif ext == ".ahk":
        ahk_exe = resolve_ahk_executable()
        if not ahk_exe:
            raise FileNotFoundError("系统未找到 AutoHotkey 解释器 (AutoHotkey.exe / AutoHotkey64.exe)，无法托管 .ahk 脚本")
        full_cmd = f'"{ahk_exe}" "{target_path}" {final_args}'.strip()
    else:
        full_cmd = f'"{target_path}" {final_args}'.strip()

    return full_cmd, env, resolved_cwd, full_cmd


def terminate_process_tree(
    pid: int,
    also_kill_names: Optional[List[str]] = None,
    emit_log: Optional[Callable[[str], None]] = None,
) -> None:
    """强制递归清理进程树及其派生的所有子进程，以及关联的游戏/模拟器进程"""
    if pid and pid > 0:
        # 先快照子孙进程，防止 taskkill 先杀父进程后子进程断链成孤儿漏杀
        descendants = snapshot_descendant_processes(pid)
        taskkill_by_pid(pid, tree=True)
        try:
            parent = psutil.Process(pid)
            for child in parent.children(recursive=True):
                try:
                    child.kill()
                except Exception:
                    pass
            parent.kill()
        except psutil.NoSuchProcess:
            pass
        except Exception as e:
            if emit_log:
                emit_log(f"清理进程树 (PID={pid}) 时遇到异常: {e}")
        if descendants:
            cleanup_descendant_snapshot(descendants, emit_log=emit_log)

    if also_kill_names:
        target_clean = [n.strip() for n in also_kill_names if n and n.strip()]
        for name in target_clean:
            taskkill_by_image(name)

        target_lower = {n.lower() for n in target_clean}
        for proc in psutil.process_iter(["pid", "name"]):
            try:
                pname = (proc.info.get("name") or "").lower()
                if pname in target_lower:
                    if emit_log:
                        emit_log(f"已强制终止关联游戏/模拟器进程: {proc.info.get('name')} (PID={proc.info.get('pid')})")
                    proc.kill()
            except Exception:
                pass


def launch_tool_client(tool: ResolvedProcess, runner: Any, background: bool = False) -> Dict[str, Any]:
    """无参拉起第三方工具前端/客户端（供工具卡片桌面按钮与 GUI 型 Web 服务复用）"""
    from gab.adapters.registry import adapter_registry

    adapter = adapter_registry.get_adapter(tool.adapter_id)
    raw_gui_path = (tool.gui_exec_path or "").strip() or (tool.cli_exec_path or "").strip()

    gui_path = resolve_tool_executable_path(raw_gui_path, tool.root_dir)
    if not gui_path or not os.path.exists(gui_path):
        return {"success": False, "error": f"未找到可执行程序: {raw_gui_path or '未填写'}", "status_code": 400}

    launch_path = resolve_shortcut_or_self(gui_path)

    if launch_path.lower().endswith((".exe", ".py", ".ahk", ".bat", ".cmd")):
        existing_pid = process_monitor_service.find_existing_instance_pid(launch_path, tool=tool)
        if existing_pid:
            win_info = None
            msg = f"{tool.name} 客户端已在运行中"
            if not background:
                from gab.services.window_manager import window_manager

                expanded = process_monitor_service.expand_process_tree_pids([existing_pid])
                win_res = window_manager.takeover_process_window(
                    expanded,
                    action="focus",
                    title_hints=adapter.get_window_title_hints(),
                )
                if win_res.get("found") and win_res.get("success"):
                    win_info = win_res
                    msg = f"已前置唤起 {tool.name} 窗口 ({win_res.get('title', '')})"
            return {
                "success": True,
                "already_running": True,
                "pid": existing_pid,
                "window": win_info,
                "message": msg,
            }

    proc_env, cwd = _build_adapter_env_and_cwd(adapter, tool, launch_path)
    popen_kwargs: Dict[str, Any] = {
        "cwd": cwd,
        "env": proc_env,
        "creationflags": DETACHED_FLAGS,
        "close_fds": True,
    }
    if background:
        si = build_gui_startupinfo(7)  # SW_SHOWMINNOACTIVE
        if si is not None:
            popen_kwargs["startupinfo"] = si

    try:
        ext = os.path.splitext(launch_path)[1].lower()
        if ext == ".py":
            cmd: Any = [resolve_tool_python(tool.root_dir, prefer_windowless=True), launch_path]
        elif ext in (".bat", ".cmd"):
            cmd = ["cmd.exe", "/d", "/c", launch_path]
        elif ext == ".ahk":
            ahk_exe = resolve_ahk_executable()
            if not ahk_exe:
                return {"success": False, "error": "未检测到 AutoHotkey.exe，无法运行 .ahk 客户端", "status_code": 400}
            cmd = [ahk_exe, launch_path]
        else:
            cmd = [launch_path]
        proc = subprocess.Popen(cmd, **popen_kwargs)
        mode_text = "后台最小化拉起" if background else "拉起"
        runner.emit_system_log(f"已{mode_text} [{tool.name}] 客户端程序 (PID: {proc.pid})", tool.id)
        runner.broadcast_event("process_refresh", {"tool_id": tool.id, "pid": proc.pid})
        return {
            "success": True,
            "already_running": False,
            "pid": proc.pid,
            "message": f"已{mode_text} {tool.name} 客户端",
        }
    except Exception as e:
        return {"success": False, "error": f"打开客户端失败: {e}", "status_code": 500}


def _adopt_existing_instance_if_needed(
    runner: Any,
    ctx: ActiveProcessContext,
    tool: ResolvedProcess,
    exec_path: str,
    proc_pid: int,
    exit_code: Optional[int],
    runtime_sec: float,
    game: Optional[GameEntry],
    on_tick: Callable[[], None],
    on_finish_resident: Callable[[ActiveProcessContext], None],
) -> Tuple[Optional[int], float]:
    """当启动器秒退并把工作转交给已运行主程序时，接管跟踪目标进程"""
    wd = tool.watchdog
    if (
        ctx.stop_requested
        or ctx.anomaly_triggered
        or ctx.completed_early_by_watchdog
        or exit_code != 0
        or runtime_sec >= max(3, wd.min_runtime_seconds)
    ):
        return exit_code, runtime_sec

    adopted_pid = process_monitor_service.find_existing_instance_pid(exec_path, exclude_pid=proc_pid, tool=tool)
    if not adopted_pid:
        return exit_code, runtime_sec
    try:
        existing_proc = psutil.Process(adopted_pid)
    except Exception:
        return exit_code, runtime_sec
    if not existing_proc.is_running():
        return exit_code, runtime_sec

    ctx.adopted_pid = adopted_pid
    ctx.mode_label = f"单实例接管 (PID={adopted_pid})"
    adopt_line = ctx.append_log(f"[单实例联动] 检测到同路径活跃主程序 (PID={adopted_pid})，已精确接管持续跟踪...")
    runner.broadcast_event("log", {"tool_id": tool.id, "line": adopt_line})
    runner.broadcast_event("monitor_tick", runner.get_running_tools_summary())

    monitor_active_context(
        ctx=ctx,
        is_proc_alive_fn=existing_proc.is_running,
        game=game,
        check_alive_fn=game_env_manager.check_game_alive,
        on_stuck_fn=runner._trigger_stuck_handling,
        on_finish_resident_fn=on_finish_resident,
        on_tick_fn=on_tick,
        broadcast_fn=runner.broadcast_event,
    )

    new_runtime = round(time.time() - ctx.start_ts, 2)
    try:
        rc = existing_proc.wait(timeout=0.2)
        new_exit = rc if isinstance(rc, int) else 0
    except Exception:
        new_exit = 0
    return new_exit, new_runtime


def _finalize_attempt_record(
    runner: Any,
    ctx: ActiveProcessContext,
    tool: ResolvedProcess,
    record: TaskRunRecord,
    exit_code: Optional[int],
    runtime_sec: float,
    own_ctx: bool,
    attempt: int,
    max_attempts: int,
) -> None:
    """结算单轮执行的终态、日志尾注、历史记录与异常报告"""
    record.end_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    record.duration_seconds = runtime_sec
    record.exit_code = exit_code

    from gab.adapters.registry import adapter_registry

    contract = adapter_registry.get_adapter(tool.adapter_id).get_log_contract()
    wd = tool.watchdog
    success_codes = set(getattr(wd, "success_exit_codes", None) or [0]) | set(contract.get("success_exit_codes") or [0])

    if ctx.run_kind == "service":
        if ctx.stop_requested:
            record.status, tool.last_status = "terminated", "idle"
            msg = f"[Web服务] 服务已停止 (运行时长 {runtime_sec}s)"
        elif exit_code is not None and exit_code not in success_codes:
            record.status, tool.last_status = "failed", "error"
            msg = f"[Web服务] 服务进程退出 (ExitCode={exit_code}, 运行时长 {runtime_sec}s)"
        else:
            record.status, tool.last_status = "completed", "idle"
            msg = f"[Web服务] 服务已正常结束 (ExitCode={exit_code if exit_code is not None else 0}, 运行时长 {runtime_sec}s)"
        runner.broadcast_event("log", {"tool_id": tool.id, "line": ctx.append_log(msg)})
    elif ctx.stop_requested:
        record.status, tool.last_status = "terminated", "idle"
        runner.broadcast_event("log", {"tool_id": tool.id, "line": ctx.append_log(f"任务已手动停止 (耗时 {runtime_sec}s)")})
    elif ctx.completed_early_by_watchdog:
        record.status, tool.last_status = "completed", "success"
        done_line = ctx.append_log(
            f"任务已确认完成并安全收尾 (原因: {ctx.done_detected_reason or '完成信号'}, 耗时 {runtime_sec}s)"
        )
        runner.broadcast_event("log", {"tool_id": tool.id, "line": done_line})
    elif ctx.anomaly_triggered:
        record.status = "stuck"
        record.anomaly_id = ctx.anomaly_triggered.id
        tool.last_status = "stuck"
    else:
        is_bad_exit = exit_code is not None and exit_code not in success_codes
        is_flash_crash = (
            wd.enabled
            and wd.min_runtime_seconds > 0
            and runtime_sec < wd.min_runtime_seconds
            and ctx.log_event != "semantic_done"
        )
        if is_bad_exit or is_flash_crash:
            record.status, tool.last_status = "failed", "error"
            reason = (
                f"进程异常退出 (ExitCode={exit_code}, 耗时={runtime_sec}s)"
                if is_bad_exit
                else f"进程启动后仅 {runtime_sec}s 即闪退退出 (低于最小正常运行时长 {wd.min_runtime_seconds}s)"
            )
            runner.broadcast_event("log", {"tool_id": tool.id, "line": ctx.append_log(f"[Watchdog 闪退检测] {reason}")})
            report = runner._handle_anomaly(
                tool=tool,
                record=record,
                anomaly_type="crash_exit",
                summary=reason,
                runtime_sec=runtime_sec,
                exit_code=exit_code,
                tail_logs=ctx.log_lines[-50:],
            )
            record.anomaly_id = report.id
        else:
            record.status, tool.last_status = "completed", "success"
            ok_line = ctx.append_log(
                f"任务执行顺利完成 (ExitCode={exit_code if exit_code is not None else 0}, 耗时 {runtime_sec}s)"
            )
            runner.broadcast_event("log", {"tool_id": tool.id, "line": ok_line})
            run_post_log_self_check(ctx, exit_code, runner.broadcast_event)

    if record.log_file:
        ctx.write_raw_log_line("\n" + "=" * 64)
        ctx.write_raw_log_line(
            f"[{datetime.now().strftime('%H:%M:%S')}] 任务结算: 状态={record.status} | 耗时={runtime_sec}s | 退出码={exit_code}"
        )
        ctx.write_raw_log_line("=" * 64)
        ctx.close_log_file()

    config_manager.add_history_record(record)
    will_retry = (
        (not own_ctx)
        and (attempt < max_attempts)
        and (record.status not in ("completed", "terminated"))
        and (not ctx.stop_requested)
    )
    if will_retry:
        tool.last_status = "running"
    config_manager.update_process_status(tool.id, tool.last_status)
    runner.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": record.model_dump()})
    if own_ctx:
        runner.broadcast_event("process_refresh", {"tool_id": tool.id, "status": tool.last_status})
        runner.broadcast_event("monitor_tick", runner.get_running_tools_summary())

    if (not will_retry) and record.status in ("failed", "stuck"):
        try:
            status_label = "任务执行失败" if record.status == "failed" else "任务卡死异常"
            payload = record.model_dump()
            payload["game_name"] = tool.game_name or ""
            remote_inbox_service.append_event(
                kind="run_failed",
                severity="error",
                title=f"{status_label}：{tool.name}",
                summary=(
                    f"流程 [{tool.name}] 最终状态: {record.status}，"
                    f"耗时 {record.duration_seconds}s，退出码 {exit_code if exit_code is not None else '-'}"
                ),
                item_id=f"run_failed:{record.run_id}",
                date=(record.start_time or "")[:10],
                dedupe_key=f"run_failed:{record.run_id}",
                payload=payload,
            )
        except Exception:
            pass


def execute_single_attempt(
    runner: Any,
    tool: ResolvedProcess,
    override_args: str,
    use_gui: bool,
    attempt: int = 1,
    max_attempts: int = 1,
    game: Optional[GameEntry] = None,
    ctx: Optional[ActiveProcessContext] = None,
    force_override_args: bool = False,
) -> Tuple[TaskRunRecord, Dict[str, Any]]:
    """执行单轮子进程托管、双通道日志采流、单实例接管与终态结算"""
    start_dt = datetime.now()
    exec_path, args_str, exec_mode, effective_use_gui = resolve_execution_target(
        tool, override_args=override_args, use_gui=use_gui, force_override_args=force_override_args
    )

    log_filepath = str(LOGS_DIR / f"{start_dt.strftime('%Y%m%d_%H%M%S')}_{tool.id}.log")
    cmd_display = f'"{exec_path}" {args_str}'.strip()

    record = TaskRunRecord(
        tool_id=tool.id,
        tool_name=tool.name,
        game_id=tool.game_id or None,
        game_name=tool.game_name or None,
        managed_tool_id=tool.tool_id or None,
        start_time=start_dt.strftime("%Y-%m-%d %H:%M:%S"),
        status="running",
        command_line=cmd_display,
        log_file=log_filepath,
    )
    config_manager.add_history_record(record)

    tool.last_run_time = record.start_time
    tool.last_status = "running"
    config_manager.update_process_status(tool.id, "running", last_run_time=record.start_time)
    runner.broadcast_event("status_change", {"tool_id": tool.id, "status": "running", "record": record.model_dump()})

    def _mark_launch_aborted() -> Tuple[TaskRunRecord, Dict[str, Any]]:
        record.end_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        record.status = "terminated"
        tool.last_status = "idle"
        config_manager.add_history_record(record)
        config_manager.update_process_status(tool.id, "idle")
        runner.emit_system_log(f"[{tool.name}] 在启动进程阶段已收到停止指令，已取消本次启动。", tool.id)
        runner.broadcast_event("status_change", {"tool_id": tool.id, "status": "idle", "record": record.model_dump()})
        runner.broadcast_event("process_refresh", {"tool_id": tool.id, "status": "idle"})
        return record, {"game_crashed": False}

    if game is None and tool.game_id and (not ctx or ctx.run_kind != "service"):
        game = config_manager.get_game(tool.game_id)

    resolved_root = resolve_tool_root_dir(tool.root_dir)
    default_cwd = resolved_root if (resolved_root and os.path.exists(resolved_root)) else os.path.dirname(exec_path)
    try:
        resolved_exec_path, resolved_args, resolved_cwd = _resolve_shortcut_target_and_cwd(exec_path, args_str, default_cwd)
        full_cmd, proc_env, cwd, cmd_text = build_launch_command(tool, resolved_exec_path, resolved_args, resolved_cwd)
        pre_existing_pid = process_monitor_service.find_existing_instance_pid(resolved_exec_path, tool=tool)
        if pre_existing_pid:
            runner.emit_system_log(
                f"[{tool.name}] 启动前检测到残留同路径运行实例 (PID={pre_existing_pid})，正在强制终止以防多开冲突与端口占用...",
                tool.id,
            )
            runner.terminate_process_tree(pre_existing_pid, emit_log=runner.make_tool_logger(tool.id))
            time.sleep(0.5)

        web_takeover_service.reclaim_tool_web_ports(tool, runner)
        if ctx is not None and ctx.stop_requested:
            return _mark_launch_aborted()
        proc = subprocess.Popen(
            full_cmd,
            cwd=cwd,
            env=proc_env,
            shell=False,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            bufsize=0,
            creationflags=(0 if effective_use_gui else NO_WINDOW_FLAGS),
        )
    except Exception as e:
        runner._record_start_failure(
            tool,
            summary=f"进程启动失败: {e}",
            cmd_display=cmd_display,
            record=record,
            tail_logs=[f"Command: {cmd_display}", f"Error: {e}"],
        )
        return record, {"game_crashed": False}

    own_ctx = ctx is None
    if ctx is None:
        ctx = ActiveProcessContext(
            tool=tool,
            run_record=record,
            process=proc,
            use_gui=effective_use_gui,
            attempt=attempt,
            max_attempts=max_attempts,
        )
        ctx.phase = "running"
        ctx.mode_label = format_mode_label(exec_mode, effective_use_gui, ctx.run_kind)
        with runner._lock:
            runner.active_contexts[tool.id] = ctx
    else:
        runner._reset_context_for_attempt(ctx, record, proc, effective_use_gui, attempt, max_attempts, exec_mode=exec_mode)

    if ctx.stop_requested:
        # 停止指令在 Popen 竞态窗口内到达：立即回收刚拉起的进程树，杜绝孤儿进程泄漏
        try:
            runner.terminate_process_tree(proc.pid, tool_id=tool.id)
        except Exception:
            pass
        ctx.phase = "finishing"
        ctx.mode_label = "正在停止..."
        for stream in (proc.stdin, proc.stdout):
            if stream:
                try:
                    stream.close()
                except Exception:
                    pass
        return _mark_launch_aborted()

    attempt_prefix = f" [重试 {attempt - 1}/{max_attempts - 1}]" if attempt > 1 else ""
    init_line = ctx.append_log(f"已启动任务{attempt_prefix} (PID={proc.pid}, 模式={exec_mode})，命令: {cmd_text}")
    runner.broadcast_event("log", {"tool_id": tool.id, "line": init_line})
    runner.broadcast_event("process_refresh", {"tool_id": tool.id, "pid": proc.pid})
    runner.broadcast_event("monitor_tick", runner.get_running_tools_summary())

    attempt_stop = threading.Event()
    stdout_stop = threading.Event()
    stdout_thread = threading.Thread(
        target=stdout_reader_loop,
        args=(ctx, runner.broadcast_event, stdout_stop),
        daemon=True,
    )
    stdout_thread.start()
    ext_log_thread = threading.Thread(
        target=external_log_tail_loop,
        args=(ctx, runner.broadcast_event, attempt_stop),
        daemon=True,
    )
    ext_log_thread.start()

    on_tick = lambda: runner.broadcast_event("monitor_tick", runner.get_running_tools_summary())
    on_finish_resident = lambda c: finish_resident_process(
        c, runner.broadcast_event, lambda pid, also=None: runner.terminate_process_tree(pid, also_kill_names=also, tool_id=tool.id)
    )

    monitor_active_context(
        ctx=ctx,
        is_proc_alive_fn=lambda: proc.poll() is None,
        game=game,
        check_alive_fn=game_env_manager.check_game_alive,
        on_stuck_fn=runner._trigger_stuck_handling,
        on_finish_resident_fn=on_finish_resident,
        on_tick_fn=on_tick,
        broadcast_fn=runner.broadcast_event,
    )

    # 先留出短窗口排空已缓冲输出，再置位停止信号退出读取线程，避免孙进程持有写端导致 close() 死锁
    stdout_thread.join(timeout=0.3)
    stdout_stop.set()
    stdout_thread.join(timeout=1.5)
    exit_code = proc.poll()
    runtime_sec = round(time.time() - ctx.start_ts, 2)
    exit_code, runtime_sec = _adopt_existing_instance_if_needed(
        runner, ctx, tool, resolved_exec_path, proc.pid, exit_code, runtime_sec, game, on_tick, on_finish_resident
    )

    ctx.phase = "finishing"
    attempt_stop.set()
    if own_ctx:
        ctx.is_active = False
    ext_log_thread.join(timeout=2.0)
    if proc.stdin:
        try:
            proc.stdin.close()
        except Exception:
            pass
    # 仅在读取线程已确认退出时关闭 stdout，杜绝 Windows 下挂起同步 ReadFile + CloseHandle 内核死锁
    if proc.stdout and not stdout_thread.is_alive():
        try:
            proc.stdout.close()
        except Exception:
            pass

    if own_ctx:
        with runner._lock:
            if runner.active_contexts.get(tool.id) is ctx:
                runner.active_contexts.pop(tool.id, None)

    _finalize_attempt_record(runner, ctx, tool, record, exit_code, runtime_sec, own_ctx, attempt, max_attempts)
    return record, {"game_crashed": ctx.game_crashed}
