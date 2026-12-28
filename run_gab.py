# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) 启动入口脚本
负责：
1. 环境与依赖自检、中文控制台编码设置
2. Windows 管理员权限检测与按需提权 (通过 ctypes.windll.shell32.IsUserAnAdmin 与 ShellExecuteW "runas")
3. 启动 FastAPI + Uvicorn 后端服务，并自动拉起独立桌面应用模式窗口 (--app 模式)
"""

import os
import sys
import time
import traceback
from datetime import datetime
import ctypes
import secrets
import threading
import subprocess
import argparse
from pathlib import Path
from typing import TYPE_CHECKING, Optional

if TYPE_CHECKING:
    from gab.core.config import ConfigManager

_SCRIPT_DIR = Path(__file__).resolve().parent
if not getattr(sys, "frozen", False) and str(_SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(_SCRIPT_DIR))

from gab.core.instance_guard import (
    find_available_port,
    release_existing_port,
    release_instance_mutex,
    resolve_existing_instance_conflict,
    try_acquire_instance_mutex,
)
from gab.core.win_utils import (
    DETACHED_FLAGS,
    NO_WINDOW_FLAGS,
    build_self_launch_command,
    get_app_base_dir,
    is_frozen_app,
    is_user_admin,
    is_windowless_python,
    resolve_python_executable,
)

BASE_DIR = get_app_base_dir()

_SILENT_LOG_STREAM = None
_SILENT_STDIN_STREAM = None


def configure_silent_stdio(base_dir: Path):
    """
    在无控制台 (pythonw.exe) 或静默模式下，将 stdout/stderr 重定向至 UTF-8 日志文件，
    并将 stdin 绑定到 devnull，彻底防止 uvicorn/logging/input 因 NoneType 崩溃。
    """
    global _SILENT_LOG_STREAM, _SILENT_STDIN_STREAM
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")

    try:
        log_dir = base_dir / "data" / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        log_path = log_dir / "gab_backend.log"
        if log_path.exists() and log_path.stat().st_size > 2 * 1024 * 1024:
            old_path = log_dir / "gab_backend.log.old"
            try:
                log_path.replace(old_path)
            except Exception:
                pass
        _SILENT_LOG_STREAM = open(log_path, "a", encoding="utf-8", errors="replace", buffering=1)
        sys.stdout = _SILENT_LOG_STREAM
        sys.stderr = _SILENT_LOG_STREAM
        _SILENT_LOG_STREAM.write(
            f"\n[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] ===== GAB 静默后台启动 (PID={os.getpid()}) =====\n"
        )
    except Exception:
        devnull_out = open(os.devnull, "w", encoding="utf-8", errors="replace")
        _SILENT_LOG_STREAM = devnull_out
        if sys.stdout is None:
            sys.stdout = devnull_out
        if sys.stderr is None:
            sys.stderr = devnull_out

    if sys.stdin is None:
        try:
            _SILENT_STDIN_STREAM = open(os.devnull, "r", encoding="utf-8")
            sys.stdin = _SILENT_STDIN_STREAM
        except Exception:
            pass


def show_error_popup(title: str, message: str):
    """静默模式下发生严重错误时弹出友好的中文 Windows 提示框"""
    if os.name == "nt":
        try:
            ctypes.windll.user32.MessageBoxW(0, message, title, 0x10)
        except Exception:
            pass


def _build_forwarded_args(extra_flags=None) -> list:
    skip_flags = {"--elevate", "--elevated-child", "--relaunched-silent"}
    args = [arg for arg in sys.argv[1:] if arg not in skip_flags]
    if extra_flags:
        for flag in extra_flags:
            if flag not in args:
                args.append(flag)
    return args


def _sync_source_requirements(base_dir: Path) -> None:
    """源码自更新发现 requirements.txt 变更时，在旧进程退出且三方库尚未导入前同步依赖。"""
    if is_frozen_app():
        return
    req_file = base_dir / "requirements.txt"
    if not req_file.is_file():
        return
    py_exe = resolve_python_executable(prefer_windowless=False)
    print("[GAB] 检测到依赖清单变更，正在同步 Python 依赖...")
    try:
        res = subprocess.run(
            [py_exe, "-m", "pip", "install", "-r", str(req_file)],
            cwd=str(base_dir),
            creationflags=NO_WINDOW_FLAGS if os.name == "nt" else 0,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=300,
        )
        if res.returncode == 0:
            print("[GAB] Python 依赖同步完成。")
        else:
            detail = (res.stderr or res.stdout or "").strip()[-400:]
            print(f"[GAB] 警告：Python 依赖同步失败 (code={res.returncode}): {detail}")
    except Exception as exc:
        print(f"[GAB] 警告：同步 Python 依赖异常: {exc}")


def elevate_to_admin(silent: bool = True):
    """通过 ShellExecuteW 'runas' 将当前 GAB 实例提升至管理员权限运行（兼容源码态与打包态）"""
    if os.name != "nt":
        return
    extra = ["--elevated-child"]
    if silent and "--console" not in sys.argv[1:]:
        extra.append("--silent")
    forwarded = _build_forwarded_args(extra)
    target_exe, cmd_args = build_self_launch_command(forwarded, prefer_windowless=silent, prefer_launcher=False)
    full_params = subprocess.list2cmdline(cmd_args)
    show_cmd = 0 if silent else 1
    print("[GAB] 正在请求 Windows 管理员权限 (用于系统任务计划托管及二游特权客户端)...")
    try:
        ret = ctypes.windll.shell32.ShellExecuteW(
            None,
            "runas",
            target_exe,
            full_params,
            str(BASE_DIR),
            show_cmd
        )
        if int(ret) > 32:
            sys.exit(0)
        else:
            print("[GAB] 提示：未授予管理员权限，将继续以普通权限模式运行。")
    except Exception as e:
        print(f"[GAB] 请求提权异常: {e}，将以普通权限继续运行。")


def relaunch_as_windowless_if_needed(silent: bool, already_relaunched: bool):
    """若源码态以控制台 python.exe 运行但要求静默启动，自动转交 pythonw.exe 无窗口接管"""
    if os.name != "nt" or is_frozen_app() or not silent or is_windowless_python() or already_relaunched:
        return

    pyw_exe = resolve_python_executable(prefer_windowless=True)
    if Path(pyw_exe).name.lower() == "pythonw.exe" and os.path.exists(pyw_exe):
        script_path = os.path.abspath(__file__)
        forwarded = _build_forwarded_args(["--relaunched-silent", "--no-elevate"])
        try:
            subprocess.Popen(
                [pyw_exe, script_path, *forwarded],
                cwd=str(BASE_DIR),
                creationflags=DETACHED_FLAGS,
                close_fds=True,
            )
            sys.exit(0)
        except Exception as e:
            print(f"[GAB] 切换至 pythonw.exe 静默进程失败: {e}")

    # 兜底：若系统无 pythonw.exe，仅在独占控制台窗口时隐藏自身控制台，避免误隐藏用户的交互式终端
    try:
        kernel32 = ctypes.windll.kernel32
        hwnd = kernel32.GetConsoleWindow()
        if hwnd:
            pid_buf = (ctypes.c_uint * 4)()
            count = kernel32.GetConsoleProcessList(pid_buf, 4)
            if count == 1:
                ctypes.windll.user32.ShowWindow(hwnd, 0)
    except Exception:
        pass


def _wait_for_restarting_parent(wait_pid: int, delay_start: float = 0.0) -> None:
    """平滑重启交接：在申请单实例互斥锁之前，确定性等待旧后端进程退出并释放锁与端口"""
    if wait_pid > 0 and wait_pid != os.getpid():
        waited = False
        if os.name == "nt":
            try:
                kernel32 = ctypes.windll.kernel32
                kernel32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_bool, ctypes.c_uint32]
                kernel32.OpenProcess.restype = ctypes.c_void_p
                kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
                kernel32.WaitForSingleObject.restype = ctypes.c_uint32
                kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
                kernel32.CloseHandle.restype = ctypes.c_bool
                h_proc = kernel32.OpenProcess(0x00100000, False, wait_pid)  # SYNCHRONIZE
                if h_proc:
                    try:
                        kernel32.WaitForSingleObject(h_proc, 8000)
                    finally:
                        kernel32.CloseHandle(h_proc)
                    waited = True
            except Exception:
                waited = False

        if not waited:
            try:
                import psutil

                deadline = time.time() + 8.0
                while time.time() < deadline and psutil.pid_exists(wait_pid):
                    time.sleep(0.1)
            except Exception:
                if delay_start > 0:
                    time.sleep(min(delay_start, 5.0))
        return

    if delay_start > 0:
        time.sleep(min(delay_start, 5.0))


def _is_loopback_listen_host(host: str) -> bool:
    cleaned = (host or "").strip().strip("[]").lower()
    return cleaned in ("127.0.0.1", "localhost", "::1")


def ensure_non_loopback_remote_pin(config_manager: "ConfigManager", listen_host: str) -> Optional[str]:
    """非本机回环监听且启用了口令保护但口令为空时，自动生成并持久化 6 位随机口令"""
    if _is_loopback_listen_host(listen_host):
        return None
    rc = config_manager.config.remote
    if not rc.require_pin or (rc.pin_code or "").strip():
        return None
    generated_pin = "".join(str(secrets.randbelow(10)) for _ in range(6))
    rc.pin_code = generated_pin
    config_manager.save()
    print(
        f"[GAB] 安全提示：检测到非本机监听 ({listen_host}) 且未配置远程访问口令，"
        f"已自动生成 6 位访问口令: {generated_pin}（请妥善保存）"
    )
    return generated_pin


def main():
    parser = argparse.ArgumentParser(description="GameAutomationBox (GAB) 启动器")
    parser.add_argument("--host", default=None, help="监听地址 (默认按远程访问配置决定 127.0.0.1 / 0.0.0.0 / 指定网卡 IP)")
    parser.add_argument("--port", type=int, default=None, help="监听端口 (默认读取配置 port，未配置时为 8765)")
    parser.add_argument("--no-browser", action="store_true", help="启动时不自动打开前端界面窗口")
    parser.add_argument("--tray", action="store_true", help="静默驻留系统托盘启动（不自动弹出前端界面窗口）")
    parser.add_argument("--no-tray", action="store_true", help="禁用系统托盘图标（调试或无桌面会话使用）")
    parser.add_argument("--no-elevate", action="store_true", help="禁用管理员提权请求")
    parser.add_argument("--silent", action="store_true", help="静默启动后端（无 Python 终端窗口，日志写入 data/logs/gab_backend.log）")
    parser.add_argument("--console", action="store_true", help="强制保留控制台终端输出（调试排错用）")
    parser.add_argument("--elevated-child", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--relaunched-silent", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--delay-start", type=float, default=0.0, help="延迟绑定端口秒数 (用于平滑重启)")
    parser.add_argument("--wait-pid", type=int, default=0, help=argparse.SUPPRESS)
    parser.add_argument("--sync-deps", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--trigger-schedule", type=str, default="", help="启动 GAB 并自动触发指定的定时计划 ID")
    args = parser.parse_args()

    silent_mode = (not args.console) and (args.silent or is_windowless_python() or is_frozen_app())
    if silent_mode or sys.stdout is None or sys.stderr is None or sys.stdin is None:
        configure_silent_stdio(BASE_DIR)

    # 1. 优先在申请单实例互斥锁之前完成提权与无窗口进程交接，彻底消除新旧进程抢锁竞态
    if not is_user_admin() and not args.no_elevate and not args.elevated_child:
        elevate_to_admin(silent=(not args.console))

    relaunch_as_windowless_if_needed(silent=silent_mode, already_relaunched=args.relaunched_silent)

    probe_host = "127.0.0.1" if (not args.host or args.host in ("0.0.0.0", "::")) else args.host
    target_sched_id = args.trigger_schedule
    no_browser_flag = bool(args.no_browser or args.tray)

    # 2. 平滑重启交接：必须先等旧后端进程退出释放互斥锁与端口，再进行单实例互斥检查
    _wait_for_restarting_parent(args.wait_pid, args.delay_start)

    if args.sync_deps:
        _sync_source_requirements(BASE_DIR)

    mutex_acquired = try_acquire_instance_mutex()
    if not mutex_acquired and (args.wait_pid > 0 or args.delay_start > 0):
        # 旧进程退出后给 Windows 内核短暂窗口完成互斥体句柄回收
        for _ in range(15):
            time.sleep(0.1)
            if try_acquire_instance_mutex():
                mutex_acquired = True
                break

    from gab.core.config import config_manager

    requested_port = args.port if (args.port is not None and 1024 <= args.port <= 65535) else (config_manager.config.port or 8765)

    # 3. 单实例互斥检查：若锁已被占用，智能区分同目录活跃服务 vs 残留/卡死/跨目录后端进程
    if not mutex_acquired:
        from gab.services.window_manager import window_manager

        def _open_window(target_url: str) -> None:
            window_manager.open_gab_desktop_window(target_url, wait_ready=True, base_dir=BASE_DIR)

        resolution = resolve_existing_instance_conflict(
            BASE_DIR,
            target_sched_id,
            probe_host,
            requested_port,
            _open_window,
            no_browser=no_browser_flag,
        )
        if resolution == "exit_handled":
            sys.exit(0)
        if resolution == "exit_abort":
            if silent_mode and not target_sched_id:
                show_error_popup(
                    "GameAutomationBox 启动受阻",
                    "检测到高权限或正在执行任务的残留 GAB 后端进程，当前启动未能接管。\n\n"
                    f"请检查日志文件：\n{BASE_DIR / 'data' / 'logs' / 'gab_backend.log'}",
                )
            sys.exit(1)

    try:
        release_existing_port(requested_port)

        from gab.services.remote_access import (
            get_lan_addresses,
            is_remote_listen_host,
            remote_auth_manager,
            resolve_configured_listen_host,
        )
        from gab.services.tray_service import tray_service
        from gab.services.window_manager import window_manager

        if args.host:
            listen_host = args.host
        else:
            listen_host = resolve_configured_listen_host(config_manager.config.remote)

        ensure_non_loopback_remote_pin(config_manager, listen_host)

        # 智能端口自愈：若配置端口被非 GAB 进程占用，自动切换可用端口，杜绝崩溃（不覆盖用户持久化的 config.port）
        actual_port = find_available_port(listen_host, requested_port)
        if actual_port != requested_port:
            print(f"[GAB] 提示：端口 {requested_port} 暂不可用，已智能自愈切换至端口 {actual_port}")

        remote_auth_manager.set_runtime_binding(listen_host, actual_port)
        local_host = "127.0.0.1" if listen_host in ("0.0.0.0", "::", "") else listen_host

        tray_started = False
        if not args.no_tray:
            tray_started = tray_service.start()

        settings = config_manager.config.settings
        silent_for_sched = bool(target_sched_id and getattr(settings, "silent_schedule_wakeup", True))
        start_min_to_tray = getattr(settings, "start_minimized_to_tray", False)
        should_open_window = not (no_browser_flag or silent_for_sched or start_min_to_tray)

        admin_tag = "已获取管理员权限" if is_user_admin() else "普通用户权限 (如受限于游戏权限，请以管理员身份运行)"
        url = f"http://{local_host}:{actual_port}"

        print("=" * 68)
        print("  GameAutomationBox (GAB) - 二游自动化日常脚本统一管理工具箱")
        print(f"  工作目录: {BASE_DIR}")
        print(f"  权限状态: {admin_tag}")
        print(f"  运行模式: {'静默无终端模式 (pythonw)' if silent_mode else '标准控制台模式'}")
        print(f"  系统托盘: {'已常驻 (双击托盘可随时唤起控制台)' if tray_started else '未启用'}")
        print(f"  前端窗口: {'自动拉起控制台' if should_open_window else '静默驻留托盘 (按需唤起)'}")
        print(f"  监听绑定: {listen_host}:{actual_port}")
        print(f"  桌面入口: {url}")
        if is_remote_listen_host(listen_host):
            if listen_host in ("0.0.0.0", "::"):
                addrs = get_lan_addresses()
                for item in addrs[:4]:
                    print(f"  局域网/组网入口 ({item['label']}): http://{item['ip']}:{actual_port}  (移动端: /m)")
            else:
                print(f"  指定网卡入口: http://{listen_host}:{actual_port}  (移动端: /m)")
            for ep in (config_manager.config.remote.custom_remote_urls or [])[:3]:
                if ep.url:
                    print(f"  自定义远程入口 ({ep.label}): {ep.url.rstrip('/')}")
        if target_sched_id:
            print(f"  定时唤醒: 将在服务就绪后自动执行计划 (ID: {target_sched_id})")
        print("=" * 68)

        if should_open_window:
            threading.Thread(
                target=window_manager.open_gab_desktop_window,
                args=(url,),
                kwargs={"wait_ready": True, "base_dir": BASE_DIR},
                daemon=True,
            ).start()

        # 若由系统任务计划定时开启 GAB，待完整服务就绪后自动触发该计划任务
        if target_sched_id:
            def auto_trigger_worker():
                if window_manager.wait_for_server_ready(url, timeout=25.0):
                    time.sleep(1.2)
                    try:
                        from gab.services.scheduler import scheduler_service
                        sched = next((s for s in config_manager.config.schedules if s.id == target_sched_id), None)
                        if sched:
                            print(f"[GAB 定时启动] 服务已就绪，正在静默触发定时计划: 【{sched.name}】")
                            scheduler_service.trigger_schedule_now(sched, scheduled_run=True)
                        else:
                            print(f"[GAB 定时启动] 提示: 未在配置中找到计划 ID={target_sched_id}")
                    except Exception as ex:
                        print(f"[GAB 定时启动] 触发计划异常: {ex}")

            threading.Thread(target=auto_trigger_worker, daemon=True).start()

        import uvicorn
        from gab.api.server import app
        from gab.core.win_utils import register_shutdown_callback

        uv_config = uvicorn.Config(
            app,
            host=listen_host,
            port=actual_port,
            log_level="info",
            use_colors=(False if silent_mode else None),
        )
        uv_server = uvicorn.Server(uv_config)

        def _graceful_stop():
            tray_service.stop()
            uv_server.should_exit = True

        register_shutdown_callback(_graceful_stop)
        uv_server.run()
    except Exception as e:
        err_msg = f"[GAB 严重错误] 服务异常退出: {e}"
        print(err_msg)
        traceback.print_exc()
        if silent_mode or not (sys.stdin and sys.stdin.isatty()):
            show_error_popup(
                "GameAutomationBox 启动失败",
                f"后端服务未能正常启动：{e}\n\n请检查日志文件：\n{BASE_DIR / 'data' / 'logs' / 'gab_backend.log'}"
            )
        else:
            input("按 Enter 键退出...")
    finally:
        try:
            from gab.services.tray_service import tray_service
            tray_service.stop()
        except Exception:
            pass
        release_instance_mutex()


if __name__ == "__main__":
    main()

