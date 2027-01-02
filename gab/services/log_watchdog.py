# -*- coding: utf-8 -*-
"""
任务运行上下文、双通道日志采集与 Watchdog 三阶段监控引擎
(ActiveProcessContext, Dual-Channel Log Collector & Watchdog Engine)
"""

import os
import re
import time
import subprocess
import threading
from datetime import datetime
from typing import Any, Callable, Dict, List, Optional, Tuple

from gab.core.models import AnomalyReport, GameEntry, ResolvedProcess, TaskRunRecord
from gab.core.win_process import cleanup_descendant_snapshot, snapshot_descendant_processes
from gab.core.win_utils import decode_console_bytes

MAX_STDOUT_LINE_CHARS = 4096
MAX_EXTERNAL_LOG_READ_BYTES = 256 * 1024


def build_log_batch_message(
    items: List[Dict[str, Any]],
    timestamp: str = "",
) -> Dict[str, Any]:
    """构建 WebSocket 批量日志合并帧，统一后端 WS 日志批处理契约"""
    ts = (
        timestamp
        or (str(items[-1].get("timestamp") or "") if items else "")
        or datetime.now().strftime("%H:%M:%S")
    )
    return {
        "type": "log_batch",
        "timestamp": ts,
        "items": items,
    }


class ActiveProcessContext:
    """单个正在运行的第三方工具进程上下文（含线程安全缓冲日志句柄）"""

    def __init__(
        self,
        tool: ResolvedProcess,
        run_record: TaskRunRecord,
        process: Optional[subprocess.Popen],
        use_gui: bool = False,
        attempt: int = 1,
        max_attempts: int = 1,
        trigger_source: str = "manual",
        source_id: str = "",
        source_label: str = "",
        run_kind: str = "task",
    ):
        self.tool = tool
        self.run_record = run_record
        self.process = process
        self.use_gui = use_gui
        self.attempt = attempt
        self.max_attempts = max_attempts
        self.trigger_source = trigger_source or "manual"
        self.source_id = source_id or ""
        self.source_label = source_label or ""
        self.run_kind = run_kind if run_kind in ("task", "service") else "task"
        self.log_lines: List[str] = []
        self.stop_requested = False
        self.lock = threading.RLock()
        self._cached_log_contract: Optional[Tuple[List[str], List[str]]] = None
        self._log_fh = None
        self._log_fh_path: str = ""
        self._reset_attempt_fields(
            run_record=run_record,
            process=process,
            use_gui=use_gui,
            attempt=attempt,
            max_attempts=max_attempts,
            phase="preparing",
            mode_label="准备环境中",
        )

    def _reset_attempt_fields(
        self,
        run_record: TaskRunRecord,
        process: Optional[subprocess.Popen],
        use_gui: bool,
        attempt: int,
        max_attempts: int,
        phase: str,
        mode_label: str,
    ) -> None:
        self.run_record = run_record
        self.process = process
        self.use_gui = use_gui
        self.attempt = attempt
        self.max_attempts = max_attempts
        self.start_ts = time.time()
        self.last_output_ts = time.time()
        self.anomaly_triggered = None
        self.is_active = True
        self.phase = phase
        self.adopted_pid = None
        self.mode_label = mode_label
        self.log_channel_mode = "仅控制台"
        self.game_ever_alive = False
        self.game_alive: Optional[bool] = None
        self.game_status_label: str = ""
        self.game_missing_since: Optional[float] = None
        self.game_crashed = False
        self.log_event: Optional[str] = None
        self.log_event_reason: str = ""
        self.log_event_ts: float = 0.0
        self.done_detected_ts: Optional[float] = None
        self.done_detected_reason: str = ""
        self.blocked_candidate_ts: Optional[float] = None
        self.blocked_candidate_reason: str = ""
        self.matched_blocked_lines: List[str] = []
        self.completed_early_by_watchdog: bool = False
        self.ignore_anomaly_notified: bool = False

    def reset_for_attempt(
        self,
        record: TaskRunRecord,
        process: Optional[subprocess.Popen],
        use_gui: bool,
        attempt: int,
        max_attempts: int,
        mode_label: str,
    ) -> None:
        """复用外层占位上下文并重置单次尝试的运行态字段"""
        self.close_log_file()
        with self.lock:
            self._reset_attempt_fields(
                run_record=record,
                process=process,
                use_gui=use_gui,
                attempt=attempt,
                max_attempts=max_attempts,
                phase="running",
                mode_label=mode_label,
            )

    def _ensure_log_handle(self):
        path = self.run_record.log_file
        if not path:
            return None
        if self._log_fh is not None and self._log_fh_path == path:
            return self._log_fh
        self.close_log_file()
        try:
            self._log_fh = open(path, "a", encoding="utf-8", buffering=1)
            self._log_fh_path = path
            return self._log_fh
        except Exception:
            self._log_fh = None
            self._log_fh_path = ""
            return None

    def write_raw_log_line(self, line: str):
        """以线程安全缓冲句柄追加一行原始文本至当前运行日志文件"""
        with self.lock:
            fh = self._ensure_log_handle()
            if fh is not None:
                try:
                    fh.write(line + "\n")
                except Exception:
                    pass

    def close_log_file(self):
        with self.lock:
            if self._log_fh is not None:
                try:
                    self._log_fh.flush()
                    self._log_fh.close()
                except Exception:
                    pass
                self._log_fh = None
                self._log_fh_path = ""

    def append_log(self, line: str) -> str:
        with self.lock:
            ts_str = datetime.now().strftime("%H:%M:%S")
            formatted = f"[{ts_str}] [{self.tool.name}] {line.rstrip()}"
            self.log_lines.append(formatted)
            if len(self.log_lines) > 1500:
                self.log_lines = self.log_lines[-1500:]
            self.last_output_ts = time.time()
            fh = self._ensure_log_handle()
            if fh is not None:
                try:
                    fh.write(formatted + "\n")
                except Exception:
                    pass
            return formatted


def build_running_tool_summary(
    tid: str,
    ctx: ActiveProcessContext,
    game: Any,
    policy: Optional[Dict[str, Any]],
    web_port: Optional[int],
    now: float,
) -> Dict[str, Any]:
    """组装单个运行中上下文的实时状态摘要字典"""
    if game and policy is not None:
        target_label = (
            f"{game.name} · 模拟器 #{policy.get('emu_index', 0)}"
            if policy.get("platform") == "emulator"
            else f"{game.name} · PC"
        )
    else:
        target_label = ctx.tool.game_name or "未绑定游戏"
    wd = ctx.tool.watchdog
    return {
        "tool_id": tid,
        "tool_name": ctx.tool.name,
        "game_name": game.name if game else ctx.tool.game_name,
        "target_label": target_label,
        "run_id": ctx.run_record.run_id,
        "phase": ctx.phase,
        "pid": ctx.adopted_pid or (ctx.process.pid if ctx.process else 0),
        "adopted_pid": ctx.adopted_pid,
        "elapsed_seconds": round(now - ctx.start_ts, 1),
        "idle_seconds": round(now - ctx.last_output_ts, 1),
        "max_duration_seconds": (wd.max_duration_minutes * 60) if (ctx.run_kind != "service" and wd.enabled and wd.max_duration_minutes > 0) else 0,
        "log_idle_limit_seconds": (wd.log_idle_minutes * 60) if (ctx.run_kind != "service" and wd.enabled and wd.log_idle_minutes > 0) else 0,
        "attempt": ctx.attempt,
        "max_attempts": ctx.max_attempts,
        "mode_label": ctx.mode_label,
        "run_kind": ctx.run_kind,
        "web_port": web_port,
        "trigger_source": ctx.trigger_source,
        "source_id": ctx.source_id,
        "source_label": ctx.source_label,
        "log_channel_mode": ctx.log_channel_mode,
        "game_alive": ctx.game_alive,
        "game_status_label": ctx.game_status_label,
        "game_crashed": ctx.game_crashed,
        "command_line": ctx.run_record.command_line,
        "use_gui": ctx.use_gui,
    }


def inspect_log_event(ctx: ActiveProcessContext, text: str):
    """结合适配器契约识别完成信号与异常线索：正常推进日志会自动撤销挂起的阻塞候选"""
    wd = ctx.tool.watchdog
    if not wd.enabled or not getattr(wd, "enable_log_events", True) or not text:
        return

    with ctx.lock:
        if ctx._cached_log_contract is None:
            from gab.adapters.registry import adapter_registry
            contract = adapter_registry.get_adapter(ctx.tool.adapter_id).get_log_contract()
            done_kws = list(getattr(wd, "log_complete_keywords", []) or []) + contract.get("complete_keywords", [])
            blocked_kws = list(getattr(wd, "log_blocked_keywords", []) or []) + contract.get("blocked_keywords", [])
            ctx._cached_log_contract = (done_kws, blocked_kws)
        done_kws, blocked_kws = ctx._cached_log_contract

        if any(k and k in text for k in done_kws):
            now = time.time()
            ctx.log_event = "semantic_done"
            ctx.log_event_reason = text[:80]
            ctx.log_event_ts = now
            ctx.done_detected_ts = ctx.done_detected_ts or now
            ctx.done_detected_reason = text[:80]
            ctx.blocked_candidate_ts = None
            ctx.blocked_candidate_reason = ""
            return

        for k in blocked_kws:
            if k and k in text:
                if len(ctx.matched_blocked_lines) < 20:
                    ctx.matched_blocked_lines.append(text[:80])
                if getattr(wd, "block_action_mode", "soft_alert") == "idle_confirm":
                    ctx.blocked_candidate_ts = time.time()
                    ctx.blocked_candidate_reason = k
                return

        if ctx.blocked_candidate_ts is not None:
            ctx.blocked_candidate_ts = None
            ctx.blocked_candidate_reason = ""


def _emit_stdout_line(
    ctx: ActiveProcessContext,
    raw_line: bytes,
    broadcast_fn: Callable[[str, Any], None],
) -> None:
    decoded = decode_console_bytes(raw_line).strip()
    if decoded:
        if len(decoded) > MAX_STDOUT_LINE_CHARS:
            decoded = decoded[: MAX_STDOUT_LINE_CHARS - 16] + "... [truncated]"
        inspect_log_event(ctx, decoded)
        line = ctx.append_log(decoded)
        broadcast_fn("log", {"tool_id": ctx.tool.id, "line": line})


def _get_win32_pipe_handle(stream: Any) -> Optional[Tuple[int, int]]:
    """若当前在 Windows 上且 stream 对应真实的 Win32 匿名/命名管道，返回 (fd, osfhandle)"""
    if os.name != "nt":
        return None
    try:
        import ctypes
        import msvcrt

        fd = stream.fileno()
        if not isinstance(fd, int) or fd < 0:
            return None
        handle = msvcrt.get_osfhandle(fd)
        file_type = ctypes.windll.kernel32.GetFileType(ctypes.c_void_p(handle))
        if file_type != 0x0003:  # FILE_TYPE_PIPE
            return None
        return fd, handle
    except Exception:
        return None


def _stdout_reader_win32_pipe(
    ctx: ActiveProcessContext,
    fd: int,
    handle: int,
    broadcast_fn: Callable[[str, Any], None],
    stop_event: Optional[threading.Event] = None,
) -> None:
    """Windows 管道非阻塞探测读取：先 PeekNamedPipe 再按需 os.read，杜绝孙进程继承管道句柄时 close() 内核死锁"""
    import ctypes
    from ctypes import wintypes

    peek = ctypes.windll.kernel32.PeekNamedPipe
    peek.argtypes = [
        wintypes.HANDLE,
        wintypes.LPVOID,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.POINTER(wintypes.DWORD),
        ctypes.POINTER(wintypes.DWORD),
    ]
    peek.restype = wintypes.BOOL

    avail = wintypes.DWORD(0)
    buf = b""
    max_partial_bytes = MAX_STDOUT_LINE_CHARS * 4

    try:
        while True:
            ok = peek(wintypes.HANDLE(handle), None, 0, None, ctypes.byref(avail), None)
            if not ok:
                break
            if avail.value > 0:
                chunk = os.read(fd, min(avail.value, 65536))
                if not chunk:
                    break
                buf += chunk
                while b"\n" in buf:
                    raw_line, buf = buf.split(b"\n", 1)
                    _emit_stdout_line(ctx, raw_line, broadcast_fn)
                if len(buf) > max_partial_bytes:
                    _emit_stdout_line(ctx, buf, broadcast_fn)
                    buf = b""
            else:
                if stop_event is not None and stop_event.is_set():
                    break
                time.sleep(0.05)
    except Exception:
        pass
    finally:
        if buf:
            try:
                _emit_stdout_line(ctx, buf, broadcast_fn)
            except Exception:
                pass


def stdout_reader_loop(
    ctx: ActiveProcessContext,
    broadcast_fn: Callable[[str, Any], None],
    stop_event: Optional[threading.Event] = None,
):
    proc = ctx.process
    if not proc or not proc.stdout:
        return
    win_pipe = _get_win32_pipe_handle(proc.stdout)
    if win_pipe is not None:
        fd, handle = win_pipe
        _stdout_reader_win32_pipe(ctx, fd, handle, broadcast_fn, stop_event=stop_event)
        return
    try:
        for raw_line in iter(proc.stdout.readline, b""):
            if not raw_line:
                break
            _emit_stdout_line(ctx, raw_line, broadcast_fn)
            if stop_event is not None and stop_event.is_set():
                break
    except Exception:
        pass


def format_and_filter_external_log(raw_line: str, noise_keywords: Optional[List[str]] = None) -> Optional[str]:
    """按适配器契约过滤噪声并规范化外部日志输出"""
    line = raw_line.strip()
    if not line:
        return None
    if noise_keywords and any(k and k in line for k in noise_keywords):
        return None
    if len(line) > 400:
        line = line[:397] + "..."
    return line


def external_log_tail_loop(
    ctx: ActiveProcessContext,
    broadcast_fn: Callable[[str, Any], None],
    stop_event: Optional[threading.Event] = None,
):
    """增量追踪第三方工具选填的外部日志文件（若未配置外部日志，则安静等待且绝不报错）"""
    from gab.adapters.registry import adapter_registry

    file_positions: Dict[str, int] = {}
    partial_buffers: Dict[str, bytes] = {}
    last_target_scan_ts = 0.0
    adapter = adapter_registry.get_adapter(ctx.tool.adapter_id)
    noise_keywords = adapter.get_log_contract().get("noise_keywords", [])

    while ctx.is_active and not ctx.stop_requested and not (stop_event and stop_event.is_set()):
        try:
            now = time.time()
            if now - last_target_scan_ts > (2.0 if now - ctx.start_ts < 20.0 else 10.0):
                targets = adapter.resolve_log_targets(ctx.tool)
                for t in targets:
                    if t not in file_positions and os.path.exists(t):
                        f_size = os.path.getsize(t)
                        is_new_session_log = bool(re.search(r"\d{4}-\d{2}-\d{2}-\d+\.log$", t))
                        file_positions[t] = 0 if (is_new_session_log and f_size < 100 * 1024) else f_size
                if file_positions:
                    ctx.log_channel_mode = "双通道"
                last_target_scan_ts = now

            for fpath in list(file_positions.keys()):
                if not os.path.exists(fpath):
                    continue
                curr_size = os.path.getsize(fpath)
                last_pos = file_positions.get(fpath, 0)
                if curr_size < last_pos:
                    last_pos = 0
                    partial_buffers.pop(fpath, None)
                if curr_size > last_pos:
                    read_size = min(curr_size - last_pos, MAX_EXTERNAL_LOG_READ_BYTES)
                    with open(fpath, "rb") as f:
                        f.seek(last_pos)
                        new_bytes = f.read(read_size)
                    file_positions[fpath] = last_pos + len(new_bytes)
                    buf = partial_buffers.pop(fpath, b"") + new_bytes
                    last_nl = buf.rfind(b"\n")
                    if last_nl != -1:
                        ready_bytes = buf[: last_nl + 1]
                        rem_bytes = buf[last_nl + 1 :]
                        if rem_bytes:
                            partial_buffers[fpath] = rem_bytes
                    elif len(buf) > 16384:
                        ready_bytes = buf
                    else:
                        partial_buffers[fpath] = buf
                        ready_bytes = b""
                    if not ready_bytes:
                        continue
                    text = decode_console_bytes(ready_bytes)
                    for raw_ln in text.splitlines():
                        fmt = format_and_filter_external_log(raw_ln, noise_keywords)
                        if fmt:
                            inspect_log_event(ctx, fmt)
                            formatted = ctx.append_log(fmt)
                            broadcast_fn("log", {"tool_id": ctx.tool.id, "line": formatted})
        except Exception:
            pass
        time.sleep(1.0)


def finish_resident_process(
    ctx: ActiveProcessContext,
    broadcast_fn: Callable[[str, Any], None],
    terminate_fn: Callable[[int, Optional[List[str]]], None],
):
    """任务确认完成但脚本进程未自行退出时的体面收尾：解除常驻GUI托管或唤醒/清理CLI"""
    wd = ctx.tool.watchdog
    is_gui_or_adopted = bool(ctx.use_gui or ctx.adopted_pid)

    if not is_gui_or_adopted and ctx.process and ctx.process.poll() is None and ctx.process.stdin:
        try:
            ctx.process.stdin.write(b"\n")
            ctx.process.stdin.flush()
            time.sleep(1.5)
        except Exception:
            pass

    if is_gui_or_adopted or getattr(wd, "resident_mode", False):
        msg = (
            "[Watchdog 收尾] 已识别任务完成，保留常驻图形界面运行并自动解除本次监控托管。"
            if is_gui_or_adopted
            else "[Watchdog 收尾] 已开启常驻守护模式 (resident_mode)，保留进程运行并自动解除本次监控托管。"
        )
        line = ctx.append_log(msg)
        broadcast_fn("log", {"tool_id": ctx.tool.id, "line": line})
        return

    if ctx.process and ctx.process.poll() is None:
        msg = "[Watchdog 收尾] 脚本已完成任务但未自动退出，正在安全结束后台 CLI 进程..."
        line = ctx.append_log(msg)
        broadcast_fn("log", {"tool_id": ctx.tool.id, "line": line})
        descendants = snapshot_descendant_processes(getattr(ctx.process, "pid", 0))
        try:
            ctx.process.terminate()
            ctx.process.wait(timeout=2.5)
        except Exception:
            terminate_fn(ctx.process.pid, None)
        finally:
            if descendants:
                cleanup_descendant_snapshot(descendants)


def run_post_log_self_check(
    ctx: ActiveProcessContext,
    exit_code: Optional[int],
    broadcast_fn: Callable[[str, Any], None],
):
    """事后日志软告警：脚本正常结束后若发现阻塞/异常线索仅做提示，不推翻成功状态"""
    wd = ctx.tool.watchdog
    if not wd.enabled or not getattr(wd, "enable_log_events", True):
        return
    if ctx.log_event == "semantic_done" or not ctx.matched_blocked_lines:
        return
    unique_hits = []
    for item in ctx.matched_blocked_lines:
        if item not in unique_hits:
            unique_hits.append(item)
        if len(unique_hits) >= 3:
            break
    hint = " | ".join(unique_hits)
    warn_line = ctx.append_log(
        f"[事后自检提示] 脚本已结束 (ExitCode={exit_code if exit_code is not None else 0})，但运行期间曾记录告警线索: {hint}"
    )
    broadcast_fn("log", {"tool_id": ctx.tool.id, "line": warn_line})


def monitor_active_context(
    ctx: ActiveProcessContext,
    is_proc_alive_fn: Callable[[], bool],
    game: Optional[GameEntry],
    check_alive_fn: Callable[[Optional[GameEntry], ResolvedProcess], Optional[bool]],
    on_stuck_fn: Callable[[ActiveProcessContext, str, str], None],
    on_finish_resident_fn: Callable[[ActiveProcessContext], None],
    on_tick_fn: Callable[[], None],
    broadcast_fn: Callable[[str, Any], None],
):
    """
    统一 Watchdog 三阶段监控循环：
    1. 优先处理完成态收尾豁免（避免做完关游戏后被误判卡死/崩溃）
    2. 游戏存活状态与脚本心跳做“与门联锁”（脚本仍在推进时不抢杀重启中的游戏）
    3. 日志降级为心跳 + 可选停滞后介入，总超时与静默超时兜底
    """
    wd = ctx.tool.watchdog
    if getattr(ctx, "run_kind", "task") == "service":
        ctx.game_status_label = "服务托管"
        while is_proc_alive_fn() and not ctx.stop_requested:
            on_tick_fn()
            time.sleep(1.0)
        return

    tick = 0
    while is_proc_alive_fn() and not ctx.stop_requested:
        tick += 1
        now = time.time()
        elapsed = now - ctx.start_ts
        idle_sec = now - ctx.last_output_ts

        if tick == 1 or tick % 3 == 0:
            alive = check_alive_fn(game, ctx.tool)
            ctx.game_alive = alive
            if alive is True:
                ctx.game_ever_alive = True
                ctx.game_missing_since = None
                ctx.game_status_label = "在线"
            elif alive is False:
                if ctx.game_ever_alive and ctx.game_missing_since is None:
                    ctx.game_missing_since = now
                ctx.game_status_label = "离线" if ctx.game_ever_alive else "未启动"

        if ctx.log_event == "semantic_done":
            ctx.game_status_label = "已完成" if ctx.game_alive is False else "收尾中"
            grace = max(3, getattr(wd, "done_grace_seconds", 12) or 12)
            since_done = now - (ctx.done_detected_ts or ctx.log_event_ts or now)
            if since_done >= grace and idle_sec >= 3.0:
                ctx.completed_early_by_watchdog = True
                ctx.phase = "finishing"
                ctx.mode_label = "正在收尾..."
                on_tick_fn()
                on_finish_resident_fn(ctx)
                break
            on_tick_fn()
            time.sleep(1.0)
            continue

        if ctx.game_alive is False and ctx.game_ever_alive and ctx.game_missing_since is not None:
            missing_sec = now - ctx.game_missing_since
            crash_confirm = max(5, getattr(wd, "game_crash_confirm_seconds", 15) or 15)
            restart_grace = max(crash_confirm, getattr(wd, "game_restart_grace_seconds", 90) or 90)

            if wd.enabled and getattr(wd, "treat_game_exit_as_done", False):
                if missing_sec >= crash_confirm and idle_sec >= 8.0 and elapsed >= max(5, wd.min_runtime_seconds):
                    ctx.log_event = "semantic_done"
                    ctx.done_detected_ts = now
                    ctx.done_detected_reason = "游戏已退出且脚本静默(黑盒完成判定)"
                    ctx.completed_early_by_watchdog = True
                    ctx.phase = "finishing"
                    ctx.mode_label = "正在收尾..."
                    on_tick_fn()
                    on_finish_resident_fn(ctx)
                    break
                ctx.game_status_label = "收尾确认中"
            elif wd.enabled and not ctx.ignore_anomaly_notified and getattr(wd, "monitor_game_process", True):
                if idle_sec < crash_confirm and missing_sec < restart_grace:
                    ctx.game_status_label = "重启/重连中"
                elif (idle_sec >= crash_confirm and missing_sec >= crash_confirm) or missing_sec >= restart_grace:
                    ctx.game_crashed = True
                    ctx.game_status_label = "已崩溃"
                    warn_line = ctx.append_log(
                        f"[Watchdog 告警] 游戏进程消失 {int(missing_sec)}s 且{'超出重启宽限' if missing_sec >= restart_grace else '脚本同步停滞'}，判定为游戏崩溃！"
                    )
                    broadcast_fn("log", {"tool_id": ctx.tool.id, "line": warn_line})
                    on_stuck_fn(
                        ctx,
                        "game_crashed",
                        "任务运行中途目标游戏/模拟器进程消失且未能自愈恢复",
                    )
                    if not ctx.ignore_anomaly_notified:
                        break

        if (
            wd.enabled
            and not ctx.ignore_anomaly_notified
            and getattr(wd, "enable_log_events", True)
            and getattr(wd, "block_action_mode", "soft_alert") == "idle_confirm"
            and ctx.blocked_candidate_ts is not None
            and (now - ctx.blocked_candidate_ts >= 12.0)
        ):
            warn_line = ctx.append_log(
                f"[Watchdog 告警] 日志命中阻塞条件 ({ctx.blocked_candidate_reason}) 且已持续停滞 12 秒，提前结束当前等待！"
            )
            broadcast_fn("log", {"tool_id": ctx.tool.id, "line": warn_line})
            on_stuck_fn(
                ctx,
                "semantic_blocked",
                f"日志命中阻塞条件并停滞: {ctx.blocked_candidate_reason}",
            )
            if not ctx.ignore_anomaly_notified:
                break

        if wd.enabled and not ctx.ignore_anomaly_notified:
            if wd.max_duration_minutes > 0 and elapsed > wd.max_duration_minutes * 60:
                warn_line = ctx.append_log(
                    f"[Watchdog 告警] 任务运行已达 {elapsed/60:.1f} 分钟，超过最大限制 ({wd.max_duration_minutes} 分钟)，判定为超时卡死！"
                )
                broadcast_fn("log", {"tool_id": ctx.tool.id, "line": warn_line})
                on_stuck_fn(
                    ctx,
                    "timeout_stuck",
                    f"执行时间超过设定上限 ({wd.max_duration_minutes} 分钟)",
                )
                if not ctx.ignore_anomaly_notified:
                    break

            if wd.log_idle_minutes > 0 and idle_sec > wd.log_idle_minutes * 60:
                warn_line = ctx.append_log(
                    f"[Watchdog 告警] 终端与日志文件已连续 {idle_sec/60:.1f} 分钟无任何更新，判定为界面/逻辑卡死！"
                )
                broadcast_fn("log", {"tool_id": ctx.tool.id, "line": warn_line})
                on_stuck_fn(
                    ctx,
                    "log_idle_stuck",
                    f"连续 {wd.log_idle_minutes} 分钟无日志与状态输出，疑似画面卡死或连接断开",
                )
                if not ctx.ignore_anomaly_notified:
                    break

        on_tick_fn()

        time.sleep(1.0)

