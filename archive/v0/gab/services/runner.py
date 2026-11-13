# -*- coding: utf-8 -*-
"""
任务执行器、实时终端日志流与防卡死/防闪退监控引擎 (Task Runner & Watchdog Service)
核心能力：
1. 启动并托管第三方自动化脚本进程（如 MaaPiCli.exe、MXU.exe、OneDragon-RuntimeLauncher.exe）
2. 双通道日志采集：同时捕获进程的标准输出 (stdout/stderr，智能兼容 UTF-8 与 GBK) 与第三方外部日志文件 (如 debug/maa.log)
3. 实时终端交互：支持通过 WebSocket 实时推送终端流，并支持向进程 stdin 发送交互指令
4. 卡死与闪退检测 (Watchdog)：
   - 最大执行时长超时检测 (timeout_stuck)
   - 日志/画面长时间无更新静默卡死检测 (log_idle_stuck)
   - 异常退出码与秒退闪退检测 (crash_exit)
   - 自动生成 Markdown + JSON 异常诊断报告，并按预设策略执行（终止并继续、自动重试、清理残留游戏进程或忽略）
"""

import os
import sys
import time
import shlex
import subprocess
import threading
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Callable, Any
import psutil

from gab.core.models import (
    ToolConfig,
    AnomalyReport,
    TaskRunRecord,
    OnStuckPolicy,
)
from gab.core.config import config_manager, LOGS_DIR


def decode_console_bytes(raw: bytes) -> str:
    """兼容 Windows 中文环境下的 UTF-8 与 GBK/CP936 双编码自适应解码"""
    if not raw:
        return ""
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        try:
            return raw.decode("gbk", errors="replace")
        except Exception:
            return raw.decode("utf-8", errors="replace")


class ActiveProcessContext:
    """单个正在运行的第三方工具进程上下文"""

    def __init__(
        self,
        tool: ToolConfig,
        run_record: TaskRunRecord,
        process: Optional[subprocess.Popen],
        use_gui: bool = False,
        is_dry_run: bool = False
    ):
        self.tool = tool
        self.run_record = run_record
        self.process = process
        self.use_gui = use_gui
        self.is_dry_run = is_dry_run
        self.start_ts = time.time()
        self.last_output_ts = time.time()
        self.log_lines: List[str] = []
        self.stop_requested = False
        self.anomaly_triggered: Optional[AnomalyReport] = None
        self.is_active = True
        self.adopted_pid: Optional[int] = None
        self.lock = threading.RLock()

    def append_log(self, line: str):
        with self.lock:
            ts_str = datetime.now().strftime("%H:%M:%S")
            formatted = f"[{ts_str}] [{self.tool.name}] {line.rstrip()}"
            self.log_lines.append(formatted)
            if len(self.log_lines) > 1500:
                self.log_lines = self.log_lines[-1500:]
            self.last_output_ts = time.time()
            # 写入本次运行的独立日志文件
            if self.run_record.log_file:
                try:
                    with open(self.run_record.log_file, "a", encoding="utf-8") as f:
                        f.write(formatted + "\n")
                except Exception:
                    pass
            return formatted


class RunnerService:
    """统一管理所有第三方工具的启动、终端流、Web UI 辅助进程与防卡死监控"""

    def __init__(self):
        self.active_contexts: Dict[str, ActiveProcessContext] = {}
        self.web_helper_procs: Dict[str, subprocess.Popen] = {}
        self.global_logs: List[str] = []
        self._listeners: List[Callable[[dict], None]] = []
        self._lock = threading.RLock()

    def add_ws_listener(self, cb: Callable[[dict], None]):
        with self._lock:
            self._listeners.append(cb)

    def remove_ws_listener(self, cb: Callable[[dict], None]):
        with self._lock:
            if cb in self._listeners:
                self._listeners.remove(cb)

    def broadcast_event(self, event_type: str, payload: Any):
        msg = {
            "type": event_type,
            "timestamp": datetime.now().strftime("%H:%M:%S"),
            "data": payload
        }
        with self._lock:
            if event_type == "log" and isinstance(payload, dict) and "line" in payload:
                self.global_logs.append(payload["line"])
                if len(self.global_logs) > 2000:
                    self.global_logs = self.global_logs[-2000:]
            listeners = list(self._listeners)

        for cb in listeners:
            try:
                cb(msg)
            except Exception:
                pass

    def emit_system_log(self, text: str, tool_id: str = "system"):
        ts_str = datetime.now().strftime("%H:%M:%S")
        line = f"[{ts_str}] [GAB系统] {text}"
        self.broadcast_event("log", {"tool_id": tool_id, "line": line})

    def is_tool_running(self, tool_id: str) -> bool:
        with self._lock:
            ctx = self.active_contexts.get(tool_id)
            if not ctx:
                return False
            if ctx.is_dry_run:
                return not ctx.stop_requested
            if ctx.process and ctx.process.poll() is None:
                return True
            return False

    def get_running_tools_summary(self) -> Dict[str, Any]:
        with self._lock:
            res = {}
            for tid, ctx in list(self.active_contexts.items()):
                elapsed = time.time() - ctx.start_ts
                idle_sec = time.time() - ctx.last_output_ts
                res[tid] = {
                    "tool_id": tid,
                    "tool_name": ctx.tool.name,
                    "run_id": ctx.run_record.run_id,
                    "pid": ctx.process.pid if ctx.process else 0,
                    "elapsed_seconds": round(elapsed, 1),
                    "idle_seconds": round(idle_sec, 1),
                    "command_line": ctx.run_record.command_line,
                    "use_gui": ctx.use_gui,
                }
            return res

    def send_stdin(self, tool_id: str, text: str) -> Dict[str, Any]:
        """向正在运行的第三方脚本终端发送键盘输入 (如回车确认或菜单序号)"""
        with self._lock:
            ctx = self.active_contexts.get(tool_id)
        if not ctx or not ctx.process or ctx.process.poll() is not None:
            return {"success": False, "error": "该工具当前未在运行状态"}
        try:
            if ctx.process.stdin:
                payload = (text + "\n").encode("utf-8")
                ctx.process.stdin.write(payload)
                ctx.process.stdin.flush()
                line = ctx.append_log(f">>> [终端输入] {text}")
                self.broadcast_event("log", {"tool_id": tool_id, "line": line})
                return {"success": True}
            return {"success": False, "error": "当前进程未开放标准输入流"}
        except Exception as e:
            return {"success": False, "error": str(e)}

    def start_tool_web_editor(self, tool: ToolConfig) -> Dict[str, Any]:
        """
        启动第三方工具附带的本地 Web 服务（专门适配 MaaFgo 的 agent/battle_editor/launcher.py）：
        若检测到 MaaFgo 的随包 python/python.exe 与 agent/battle_editor/launcher.py，
        直接以 --no-browser 启动并解析返回的含 ?project= 绑定的完整 URL，从而无缝内嵌到 GAB 前端 iframe！
        """
        if tool.root_dir and os.path.exists(tool.root_dir):
            launcher_py = os.path.join(tool.root_dir, "agent", "battle_editor", "launcher.py")
            bundle_py = os.path.join(tool.root_dir, "python", "python.exe")
            py_exe = bundle_py if os.path.exists(bundle_py) else sys.executable
            if os.path.exists(launcher_py):
                try:
                    out = subprocess.check_output(
                        [py_exe, "-X", "utf8", launcher_py, "--project-root", tool.root_dir, "--no-browser"],
                        cwd=tool.root_dir,
                        stderr=subprocess.STDOUT,
                        timeout=20
                    )
                    text = decode_console_bytes(out).strip()
                    for line in reversed(text.splitlines()):
                        line = line.strip()
                        if line.startswith("{") and line.endswith("}"):
                            import json
                            info = json.loads(line)
                            editor_url = info.get("url") or "http://127.0.0.1:18765"
                            tool.web_ui_url = editor_url
                            config_manager.upsert_tool(tool)
                            self.emit_system_log(
                                f"已启动 [{tool.name}] 编队与战斗编辑器服务 (PID: {info.get('pid')}) -> {editor_url}",
                                tool.id
                            )
                            return {"success": True, "pid": info.get("pid"), "url": editor_url}
                except Exception as e:
                    self.emit_system_log(f"通过 launcher.py 启动编队编辑器异常: {e}", tool.id)

        if not tool.web_ui_start_cmd or not os.path.exists(tool.web_ui_start_cmd):
            return {"success": False, "error": "未配置或找不到 Web 编辑器启动脚本"}

        existing = self.web_helper_procs.get(tool.id)
        if existing and existing.poll() is None:
            return {"success": True, "message": "Web 编辑器服务已在运行中", "url": tool.web_ui_url}

        try:
            cwd = tool.root_dir or os.path.dirname(tool.web_ui_start_cmd)
            proc = subprocess.Popen(
                tool.web_ui_start_cmd,
                cwd=cwd,
                shell=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT
            )
            self.web_helper_procs[tool.id] = proc
            self.emit_system_log(f"已启动 [{tool.name}] 本地 Web 编辑器辅助进程 (PID: {proc.pid})", tool.id)
            return {"success": True, "pid": proc.pid, "url": tool.web_ui_url}
        except Exception as e:
            return {"success": False, "error": str(e)}

    def terminate_process_tree(self, pid: int, also_kill_names: Optional[List[str]] = None):
        """安全递归清理进程树及其派生的子进程，以及关联的卡死游戏进程"""
        if pid and pid > 0:
            try:
                parent = psutil.Process(pid)
                children = parent.children(recursive=True)
                for child in children:
                    try:
                        child.terminate()
                    except Exception:
                        pass
                parent.terminate()
                _, alive = psutil.wait_procs(children + [parent], timeout=3)
                for p in alive:
                    try:
                        p.kill()
                    except Exception:
                        pass
            except psutil.NoSuchProcess:
                pass
            except Exception as e:
                self.emit_system_log(f"清理进程树 (PID={pid}) 时遇到异常: {e}")

        if also_kill_names:
            target_lower = {n.lower() for n in also_kill_names if n}
            for proc in psutil.process_iter(["pid", "name"]):
                try:
                    pname = (proc.info.get("name") or "").lower()
                    if pname in target_lower:
                        self.emit_system_log(f"正在清理关联游戏/模拟器残留进程: {proc.info.get('name')} (PID={proc.info.get('pid')})")
                        proc.terminate()
                except Exception:
                    pass

    def stop_tool(self, tool_id: str, reason: str = "用户手动终止") -> Dict[str, Any]:
        with self._lock:
            ctx = self.active_contexts.get(tool_id)
        if not ctx:
            return {"success": False, "error": "该工具当前未在运行"}

        ctx.stop_requested = True
        line = ctx.append_log(f"收到停止指令: {reason}，正在终止进程树...")
        self.broadcast_event("log", {"tool_id": tool_id, "line": line})

        if ctx.process and ctx.process.poll() is None:
            self.terminate_process_tree(ctx.process.pid)

        return {"success": True, "message": f"已终止 {ctx.tool.name}"}

    def run_tool_sync(
        self,
        tool: ToolConfig,
        override_args: str = "",
        use_gui: bool = False,
        dry_run: bool = False
    ) -> TaskRunRecord:
        """
        同步阻塞执行单个工具并全程挂载实时日志采集与防卡死/闪退监控（供后台线程或序列调度器调用）
        支持自动重试策略（若 Watchdog 触发 RETRY_TASK）。
        """
        max_attempts = 1 + (tool.watchdog.max_retries if tool.watchdog.on_stuck_policy == OnStuckPolicy.RETRY_TASK else 0)
        attempt = 0
        last_record: Optional[TaskRunRecord] = None

        while attempt < max_attempts:
            attempt += 1
            if attempt > 1:
                self.emit_system_log(f"[{tool.name}] 正在进行第 {attempt - 1}/{tool.watchdog.max_retries} 次异常自动重试...", tool.id)
                time.sleep(3)

            last_record = self._execute_single_attempt(tool, override_args, use_gui, dry_run)
            if last_record.status == "completed" or last_record.status == "terminated":
                break
            if tool.watchdog.on_stuck_policy != OnStuckPolicy.RETRY_TASK:
                break

        return last_record

    def _execute_single_attempt(
        self,
        tool: ToolConfig,
        override_args: str,
        use_gui: bool,
        dry_run: bool
    ) -> TaskRunRecord:
        start_dt = datetime.now()
        log_filename = f"{start_dt.strftime('%Y%m%d_%H%M%S')}_{tool.id}.log"
        log_filepath = str(LOGS_DIR / log_filename)

        exec_path = tool.gui_exec_path if (use_gui and tool.gui_exec_path) else (tool.cli_exec_path or tool.gui_exec_path)
        args_str = override_args if override_args != "" else (tool.gui_args if use_gui else tool.cli_args)

        # 判断是否进入模拟演示模式 (当用户尚未配置实际路径或显式点击模拟测试时)
        is_simulated = dry_run or not exec_path or not os.path.exists(exec_path)
        cmd_display = f'"{exec_path}" {args_str}'.strip() if not is_simulated else f"[模拟演练模式] {tool.name} {args_str}"

        record = TaskRunRecord(
            tool_id=tool.id,
            tool_name=tool.name,
            start_time=start_dt.strftime("%Y-%m-%d %H:%M:%S"),
            status="running",
            command_line=cmd_display,
            log_file=log_filepath
        )
        config_manager.add_history_record(record)

        tool.last_run_time = record.start_time
        tool.last_status = "running"
        config_manager.upsert_tool(tool)
        self.broadcast_event("status_change", {"tool_id": tool.id, "status": "running", "record": record.model_dump()})

        if is_simulated:
            return self._run_simulated_process(tool, record, exec_path)

        # 前置钩子：若开启了自动启动模拟器 (且仅在自动化执行模式下)，先确保模拟器已启动
        if not use_gui and tool.auto_start_emulator and tool.emulator_dir and os.path.exists(tool.emulator_dir):
            self._ensure_emulator_ready(tool)

        # 若为 MaaFgo：
        # - 在自动化执行模式下 (use_gui=False)：自动确保 autoRunOnLaunch 就绪
        # - 在纯打开客户端模式下 (use_gui=True)：关闭 autoRunOnLaunch，绝不自启动模拟器与任务，供用户修改设置
        if tool.tool_type.value == "maafgo" and tool.root_dir and os.path.exists(tool.root_dir):
            try:
                from gab.services.maafgo_controller import MaaFgoController
                if not use_gui:
                    MaaFgoController.prepare_mxu_config_for_run(tool.root_dir)
                else:
                    MaaFgoController.ensure_safe_gui_config(tool.root_dir)
            except Exception as e:
                self.emit_system_log(f"准备 MaaFgo 配置提示: {e}", tool.id)

        # 构造真实命令
        cwd = tool.root_dir if (tool.root_dir and os.path.exists(tool.root_dir)) else os.path.dirname(exec_path)
        if exec_path.lower().endswith(".py"):
            full_cmd = f'"{sys.executable}" "{exec_path}" {args_str}'.strip()
        else:
            full_cmd = f'"{exec_path}" {args_str}'.strip()

        try:
            # 禁用 shell=True，直接调用 CreateProcessW 运行目标可执行程序，
            # 彻底杜绝 cmd.exe 壳子秒退导致的假闪退与误触发结束钩子问题！
            proc = subprocess.Popen(
                full_cmd,
                cwd=cwd,
                shell=False,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                bufsize=0
            )
        except Exception as e:
            record.status = "failed"
            record.end_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            self._handle_anomaly(
                tool=tool,
                record=record,
                anomaly_type="start_failed",
                summary=f"进程启动失败: {e}",
                runtime_sec=0.0,
                exit_code=-1,
                tail_logs=[f"Command: {full_cmd}", f"Error: {e}"]
            )
            return record

        ctx = ActiveProcessContext(tool=tool, run_record=record, process=proc, use_gui=use_gui, is_dry_run=False)
        with self._lock:
            self.active_contexts[tool.id] = ctx

        init_line = ctx.append_log(f"已启动任务 (PID={proc.pid})，命令: {full_cmd}")
        self.broadcast_event("log", {"tool_id": tool.id, "line": init_line})

        # 启动 stdout 读取线程
        stdout_thread = threading.Thread(target=self._stdout_reader_loop, args=(ctx,), daemon=True)
        stdout_thread.start()

        # 启动外部日志文件 (如 debug/maa.log 或 .log/app.log) 增量追踪线程
        ext_log_thread = threading.Thread(target=self._external_log_tail_loop, args=(ctx,), daemon=True)
        ext_log_thread.start()

        # 主循环：监控进程状态与 Watchdog 卡死/闪退条件
        wd = tool.watchdog
        while proc.poll() is None:
            if ctx.stop_requested:
                break

            now = time.time()
            elapsed = now - ctx.start_ts
            idle_sec = now - ctx.last_output_ts

            if wd.enabled:
                # 1. 检测最大执行时间超时卡死
                if wd.max_duration_minutes > 0 and elapsed > wd.max_duration_minutes * 60:
                    warn_line = ctx.append_log(
                        f"[Watchdog 告警] 任务运行已达 {elapsed/60:.1f} 分钟，超过最大限制 ({wd.max_duration_minutes} 分钟)，判定为超时卡死！"
                    )
                    self.broadcast_event("log", {"tool_id": tool.id, "line": warn_line})
                    self._trigger_stuck_handling(
                        ctx,
                        anomaly_type="timeout_stuck",
                        summary=f"执行时间超过设定上限 ({wd.max_duration_minutes} 分钟)"
                    )
                    break

                # 2. 检测日志/画面无输出静默卡死
                if wd.log_idle_minutes > 0 and idle_sec > wd.log_idle_minutes * 60:
                    warn_line = ctx.append_log(
                        f"[Watchdog 告警] 终端与日志文件已连续 {idle_sec/60:.1f} 分钟无任何更新，判定为界面/逻辑卡死！"
                    )
                    self.broadcast_event("log", {"tool_id": tool.id, "line": warn_line})
                    self._trigger_stuck_handling(
                        ctx,
                        anomaly_type="log_idle_stuck",
                        summary=f"连续 {wd.log_idle_minutes} 分钟无日志与状态输出，疑似画面卡死或连接断开"
                    )
                    break

            time.sleep(1.0)

        stdout_thread.join(timeout=1.0)
        exit_code = proc.poll()
        runtime_sec = round(time.time() - ctx.start_ts, 2)

        # 单实例桌面程序 (Single Instance Desktop App) 自动接管逻辑：
        # 典型如桌面已运行的 MaaFgo.exe 或 OneDragon：
        # 当通过命令行再次拉起它时，新进程会将命令行参数交由已存在的常驻主窗口执行，随后新进程以 ExitCode=0 正常退出。
        # 此时绝对不能判定为闪退！应当自动查找并接管桌面上已经存在的常驻主进程，继续监控！
        if (
            not ctx.stop_requested
            and not ctx.anomaly_triggered
            and exit_code == 0
            and runtime_sec < wd.min_runtime_seconds
        ):
            exe_name = os.path.basename(exec_path).lower() if exec_path else ""
            existing_proc = None
            if exe_name:
                for p in psutil.process_iter(["pid", "name"]):
                    try:
                        if (p.info.get("name") or "").lower() == exe_name and p.info.get("pid") != proc.pid:
                            existing_proc = p
                            break
                    except Exception:
                        pass

            if existing_proc:
                ctx.adopted_pid = existing_proc.pid
                adopt_line = ctx.append_log(
                    f"[单实例联动] 检测到桌面已存在活跃运行的主程序 {exe_name} (PID={existing_proc.pid})，任务已交由该实例执行，持续跟踪运行状态..."
                )
                self.broadcast_event("log", {"tool_id": tool.id, "line": adopt_line})

                # 接管常驻主进程并继续监控运行状态与卡死检测
                while existing_proc.is_running() and not ctx.stop_requested:
                    now = time.time()
                    elapsed = now - ctx.start_ts
                    idle_sec = now - ctx.last_output_ts

                    if wd.enabled:
                        if wd.max_duration_minutes > 0 and elapsed > wd.max_duration_minutes * 60:
                            warn_line = ctx.append_log(f"[Watchdog 告警] 任务运行已达 {elapsed/60:.1f} 分钟，判定为超时卡死！")
                            self.broadcast_event("log", {"tool_id": tool.id, "line": warn_line})
                            self._trigger_stuck_handling(ctx, anomaly_type="timeout_stuck", summary=f"执行超时 ({wd.max_duration_minutes} 分钟)")
                            break
                        if wd.log_idle_minutes > 0 and idle_sec > wd.log_idle_minutes * 60:
                            warn_line = ctx.append_log(f"[Watchdog 告警] 连续 {idle_sec/60:.1f} 分钟无任何输出，判定为界面卡死！")
                            self.broadcast_event("log", {"tool_id": tool.id, "line": warn_line})
                            self._trigger_stuck_handling(ctx, anomaly_type="log_idle_stuck", summary=f"连续 {wd.log_idle_minutes} 分钟无输出")
                            break

                    time.sleep(1.0)

                runtime_sec = round(time.time() - ctx.start_ts, 2)
                exit_code = 0

        # 标志任务监控结束，等待外部日志线程安全刷盘退出
        ctx.is_active = False
        ext_log_thread.join(timeout=2.0)

        with self._lock:
            self.active_contexts.pop(tool.id, None)

        record.end_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        record.duration_seconds = runtime_sec
        record.exit_code = exit_code

        # 判断结束状态：手动停止 / 卡死处置 / 异常闪退 / 正常完成
        if ctx.stop_requested:
            record.status = "terminated"
            tool.last_status = "idle"
            end_line = ctx.append_log(f"任务已手动停止 (耗时 {runtime_sec}s)")
            self.broadcast_event("log", {"tool_id": tool.id, "line": end_line})
        elif ctx.anomaly_triggered:
            record.status = "stuck"
            record.anomaly_id = ctx.anomaly_triggered.id
            tool.last_status = "stuck"
        else:
            # 检测是否发生异常闪退 (非零退出码 或 极短时间内秒退且开启了 Watchdog)
            is_crash = (exit_code is not None and exit_code != 0) or (
                wd.enabled and runtime_sec < wd.min_runtime_seconds
            )
            if is_crash:
                record.status = "failed"
                tool.last_status = "error"
                reason = (
                    f"进程异常退出 (ExitCode={exit_code}, 耗时={runtime_sec}s)"
                    if exit_code != 0
                    else f"进程启动后仅 {runtime_sec}s 即闪退退出 (低于最小正常运行时长 {wd.min_runtime_seconds}s)"
                )
                err_line = ctx.append_log(f"[Watchdog 闪退检测] {reason}")
                self.broadcast_event("log", {"tool_id": tool.id, "line": err_line})
                report = self._handle_anomaly(
                    tool=tool,
                    record=record,
                    anomaly_type="crash_exit",
                    summary=reason,
                    runtime_sec=runtime_sec,
                    exit_code=exit_code,
                    tail_logs=ctx.log_lines[-50:]
                )
                record.anomaly_id = report.id
                if wd.kill_game_on_stuck and wd.game_process_names:
                    self.terminate_process_tree(0, wd.game_process_names)
            else:
                record.status = "completed"
                tool.last_status = "success"
                ok_line = ctx.append_log(f"任务执行顺利完成 (ExitCode=0, 耗时 {runtime_sec}s)")
                self.broadcast_event("log", {"tool_id": tool.id, "line": ok_line})

        # 后置钩子：若配置了任务结束后自动关闭模拟器 (释放内存给下一个游戏如绝区零)
        # 严格限定触发节点：
        # 1. 只有当任务状态确认为顺利完成 (record.status == "completed")
        # 2. 且非 GUI 纯客户端查看模式 (not use_gui)
        # 3. 且非沙盒模拟演练模式 (not dry_run)
        # 严禁在异常闪退、启动失败或手动终止时误关模拟器，确保现场可供排查与重试！
        if (
            record.status == "completed"
            and not use_gui
            and not dry_run
            and tool.close_emulator_after
            and tool.emulator_dir
            and os.path.exists(tool.emulator_dir)
        ):
            self._close_emulator(tool)

        config_manager.add_history_record(record)
        config_manager.upsert_tool(tool)
        self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": record.model_dump()})
        return record

    def _ensure_emulator_ready(self, tool: ToolConfig):
        """检测雷电模拟器 (ldconsole.exe) 是否在运行，若未运行则自动启动（若为 MaaFgo 则一并拉起 FGO 客户端）并等待就绪"""
        if tool.tool_type.value == "maafgo":
            try:
                from gab.services.maafgo_controller import MaaFgoController
                MaaFgoController.launch_emulator_and_fgo(
                    emulator_dir=tool.emulator_dir,
                    index=tool.emulator_index,
                    server_name="B服",
                    wait_ready=True
                )
                return
            except Exception as e:
                self.emit_system_log(f"调用 MaaFgoController 启动模拟器与 FGO 异常: {e}", tool.id)

        ldconsole = os.path.join(tool.emulator_dir, "ldconsole.exe")
        if not os.path.exists(ldconsole):
            return
        idx = str(tool.emulator_index)
        try:
            out = subprocess.check_output([ldconsole, "isrunning", "--index", idx], timeout=5)
            state_str = decode_console_bytes(out).strip().lower()
            if state_str == "running":
                self.emit_system_log(f"检测到模拟器 (Index={idx}) 已在运行中。", tool.id)
                return

            self.emit_system_log(f"正在自动启动关联模拟器: {ldconsole} launch --index {idx} ...", tool.id)
            subprocess.Popen([ldconsole, "launch", "--index", idx], cwd=tool.emulator_dir)

            # 等待模拟器进程就绪（最多等待 45 秒）
            for i in range(22):
                time.sleep(2.0)
                out_chk = subprocess.check_output([ldconsole, "isrunning", "--index", idx], timeout=5)
                if decode_console_bytes(out_chk).strip().lower() == "running":
                    self.emit_system_log(f"模拟器已启动，等待安卓系统引导与 ADB 端口就绪 (8秒)...", tool.id)
                    time.sleep(8.0)
                    break
        except Exception as e:
            self.emit_system_log(f"自动启动模拟器检测异常: {e}", tool.id)

    def _close_emulator(self, tool: ToolConfig):
        """任务完成后通过 ldconsole.exe 自动关闭关联模拟器，释放内存与显存"""
        ldconsole = os.path.join(tool.emulator_dir, "ldconsole.exe")
        if not os.path.exists(ldconsole):
            return
        idx = str(tool.emulator_index)
        try:
            self.emit_system_log(f"任务结束，正在自动关闭关联模拟器 (Index={idx}) 以释放系统资源...", tool.id)
            subprocess.run([ldconsole, "quit", "--index", idx], cwd=tool.emulator_dir, timeout=8)
        except Exception as e:
            self.emit_system_log(f"自动关闭模拟器异常: {e}", tool.id)

    def _stdout_reader_loop(self, ctx: ActiveProcessContext):
        proc = ctx.process
        if not proc or not proc.stdout:
            return
        try:
            for raw_line in iter(proc.stdout.readline, b""):
                if not raw_line:
                    break
                decoded = decode_console_bytes(raw_line).strip()
                if decoded:
                    line = ctx.append_log(decoded)
                    self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": line})
        except Exception:
            pass

    def _resolve_external_log_file(self, tool: ToolConfig) -> Optional[str]:
        """智能定位第三方工具当前的有效活动日志文件路径"""
        root_dir = tool.root_dir or ""
        configured = tool.external_log_path
        if configured:
            p = configured if os.path.isabs(configured) else os.path.join(root_dir, configured)
            if os.path.exists(p):
                return p

        # 智能动态定位机制 (覆盖 MaaFgo、ZZZAuto 等)
        candidates = []
        is_fgo = tool.tool_type.value == "maafgo" or os.path.exists(os.path.join(root_dir, "interface.json"))
        if is_fgo:
            candidates.append(os.path.join(root_dir, "debug", "mxu-tauri.log"))
            candidates.append(os.path.join(root_dir, "debug", "maafw.log"))
            debug_dir = os.path.join(root_dir, "debug")
            if os.path.exists(debug_dir):
                today_str = datetime.now().strftime("%Y-%m-%d")
                day_logs = [os.path.join(debug_dir, f) for f in os.listdir(debug_dir) if f.startswith(today_str) and f.endswith(".log")]
                if day_logs:
                    day_logs.sort(key=lambda x: os.path.getmtime(x), reverse=True)
                    candidates.insert(0, day_logs[0])
        elif tool.tool_type.value == "zzzauto":
            candidates.extend([
                os.path.join(root_dir, ".log", "log.txt"),
                os.path.join(root_dir, ".log", "app.log"),
                os.path.join(root_dir, "log.txt"),
            ])

        for cand in candidates:
            if cand and os.path.exists(cand):
                return cand
        return None

    def _format_and_filter_external_log(self, raw_line: str) -> Optional[str]:
        """对第三方程序输出的原始日志进行语义提炼与过滤，转换为高可读性的运行日志"""
        line = raw_line.strip()
        if not line:
            return None

        # 过滤底层 GUI 框架/无意义的事件与噪声
        noise_keywords = [
            "RedrawEventsCleared",
            "MainEventsCleared",
            "NewEvents emitted",
            "Asset `resource/",
            "maa_get_all_states",
            "maa_get_version",
            "handle_context_tasker",
            "handle_context_get_node_data",
            "handle_tasker_stopping",
            "Reading local file:",
            "AppConfigState: loaded interface",
            "AppConfigState: merged import",
            "跳过本客户端自身触发的 config-changed",
            "[调度器] 窗口获得焦点，触发检查",
            "TaskRunState updated",
        ]
        if any(k in line for k in noise_keywords):
            return None

        # MaaFgo 任务调度语义提炼
        if "Preparing task" in line and "entry=" in line:
            entry_name = line.split("entry=")[-1].strip()
            return f"[任务调度] 准备执行任务: {entry_name}"

        if "All tasks submitted" in line:
            return "[任务流] 预设任务序列已全部提交，开始自动化巡航"

        if "Connected successfully!" in line:
            return "[设备连接] 控制器 Agent 已成功连接设备"

        if "[agent#0][stdout]" in line:
            stdout_text = line.split("[stdout]")[-1].strip()
            if stdout_text:
                return f"[Agent输出] {stdout_text}"

        # 截断过长底层数据
        if len(line) > 280:
            line = line[:277] + "..."

        return f"[运行日志] {line}"

    def _external_log_tail_loop(self, ctx: ActiveProcessContext):
        """增量追踪第三方工具自身的日志文件 (如 MaaFgo 的 debug/mxu-tauri.log 或 OneDragon 的 .log/log.txt)"""
        ext_path = self._resolve_external_log_file(ctx.tool)
        last_size = os.path.getsize(ext_path) if (ext_path and os.path.exists(ext_path)) else 0

        while ctx.is_active and not ctx.stop_requested:
            try:
                # 重新定位或响应日期轮转
                if not ext_path or not os.path.exists(ext_path):
                    new_p = self._resolve_external_log_file(ctx.tool)
                    if new_p:
                        ext_path = new_p
                        last_size = os.path.getsize(ext_path)

                if ext_path and os.path.exists(ext_path):
                    curr_size = os.path.getsize(ext_path)
                    if curr_size < last_size:
                        last_size = 0
                    if curr_size > last_size:
                        with open(ext_path, "rb") as f:
                            f.seek(last_size)
                            new_bytes = f.read(curr_size - last_size)
                        last_size = curr_size
                        text = decode_console_bytes(new_bytes)
                        for raw_ln in text.splitlines():
                            fmt = self._format_and_filter_external_log(raw_ln)
                            if fmt:
                                formatted = ctx.append_log(fmt)
                                self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": formatted})
            except Exception:
                pass
            time.sleep(1.0)

    def _trigger_stuck_handling(self, ctx: ActiveProcessContext, anomaly_type: str, summary: str):
        wd = ctx.tool.watchdog
        runtime_sec = round(time.time() - ctx.start_ts, 2)
        report = self._handle_anomaly(
            tool=ctx.tool,
            record=ctx.run_record,
            anomaly_type=anomaly_type,
            summary=summary,
            runtime_sec=runtime_sec,
            exit_code=None,
            tail_logs=ctx.log_lines[-50:]
        )
        ctx.anomaly_triggered = report

        if wd.on_stuck_policy == OnStuckPolicy.IGNORE:
            ignore_line = ctx.append_log("[Watchdog 处置] 当前策略为『忽略异常』，已生成异常报告，不强制终止进程。")
            self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": ignore_line})
            return

        # 终止卡死进程树及关联游戏进程
        kill_line = ctx.append_log(f"[Watchdog 处置] 正在按策略 ({wd.on_stuck_policy.value}) 终止卡死进程并清理现场...")
        self.broadcast_event("log", {"tool_id": ctx.tool.id, "line": kill_line})
        pid = ctx.process.pid if ctx.process else 0
        extra_kills = wd.game_process_names if wd.kill_game_on_stuck else None
        self.terminate_process_tree(pid, extra_kills)

    def _handle_anomaly(
        self,
        tool: ToolConfig,
        record: TaskRunRecord,
        anomaly_type: str,
        summary: str,
        runtime_sec: float,
        exit_code: Optional[int],
        tail_logs: List[str]
    ) -> AnomalyReport:
        report = AnomalyReport(
            timestamp=datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            tool_id=tool.id,
            tool_name=tool.name,
            anomaly_type=anomaly_type,
            summary=summary,
            runtime_seconds=runtime_sec,
            exit_code=exit_code,
            policy_taken=tool.watchdog.on_stuck_policy.value,
            tail_logs=tail_logs
        )
        config_manager.save_anomaly(report)
        self.broadcast_event("anomaly", report.model_dump())
        return report

    def _run_simulated_process(self, tool: ToolConfig, record: TaskRunRecord, configured_path: str) -> TaskRunRecord:
        """
        当用户尚未导入本地真实路径或点击【模拟演练】时，提供逼真的任务执行流，方便测试序列调度与实时终端监控
        """
        ctx = ActiveProcessContext(tool=tool, run_record=record, process=None, use_gui=False, is_dry_run=True)
        with self._lock:
            self.active_contexts[tool.id] = ctx

        steps = [
            f"提示：当前未绑定有效可执行程序路径 ({configured_path or '未填写'})，正在以【GAB 沙盒演练模式】运行 [{tool.name}]...",
            f"正在初始化 {tool.game_name} 自动化环境与配置参数 ({tool.cli_args})...",
            "正在检测模拟器 / 游戏窗口句柄与 ADB / 图像捕获通道...",
            f"正在读取 [{tool.name}] 预设任务序列：第 1 阶段 - 自动登录与每日签到...",
            f"正在执行 [{tool.name}] 核心任务：第 2 阶段 - 自动清理日常体力与关卡周回...",
            f"正在执行 [{tool.name}] 收尾阶段：领取每日任务奖励并安全退出...",
            f"[{tool.name}] 自动化任务序列全部执行完毕！"
        ]

        for msg in steps:
            if ctx.stop_requested:
                break
            line = ctx.append_log(msg)
            self.broadcast_event("log", {"tool_id": tool.id, "line": line})
            time.sleep(1.2)

        with self._lock:
            self.active_contexts.pop(tool.id, None)

        runtime_sec = round(time.time() - ctx.start_ts, 2)
        record.end_time = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        record.duration_seconds = runtime_sec
        record.exit_code = 0 if not ctx.stop_requested else -1
        record.status = "completed" if not ctx.stop_requested else "terminated"
        tool.last_status = "success" if not ctx.stop_requested else "idle"

        config_manager.add_history_record(record)
        config_manager.upsert_tool(tool)
        self.broadcast_event("status_change", {"tool_id": tool.id, "status": tool.last_status, "record": record.model_dump()})
        return record


runner_service = RunnerService()

