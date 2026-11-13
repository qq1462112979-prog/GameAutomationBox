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
import socket
import ctypes
import shutil
import threading
import subprocess
import webbrowser
import argparse
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from gab.core.win_utils import (
    DETACHED_FLAGS,
    is_windowless_python,
    resolve_python_executable,
)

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
            ctypes.windll.user32.MessageBoxW(0, str(message), str(title), 0x10)
        except Exception:
            pass


def is_user_admin() -> bool:
    """检测当前进程是否具有 Windows 管理员权限"""
    if os.name != "nt":
        return True
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def _build_forwarded_args(extra_flags=None) -> list:
    skip_flags = {"--elevate", "--elevated-child", "--relaunched-silent"}
    args = [arg for arg in sys.argv[1:] if arg not in skip_flags]
    if extra_flags:
        for flag in extra_flags:
            if flag not in args:
                args.append(flag)
    return args


def elevate_to_admin(silent: bool = True):
    """通过 ShellExecuteW 'runas' 将当前 Python 脚本提升至管理员权限运行"""
    if os.name != "nt":
        return
    script_path = os.path.abspath(__file__)
    extra = ["--elevated-child"]
    if silent and "--console" not in sys.argv[1:]:
        extra.append("--silent")
    forwarded = _build_forwarded_args(extra)
    target_exe = resolve_python_executable(prefer_windowless=silent)
    full_params = subprocess.list2cmdline([script_path, *forwarded])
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
            release_instance_mutex()
            release_instance_mutex()
            sys.exit(0)
        else:
            print("[GAB] 提示：未授予管理员权限，将继续以普通权限模式运行。")
    except Exception as e:
        print(f"[GAB] 请求提权异常: {e}，将以普通权限继续运行。")


def relaunch_as_windowless_if_needed(silent: bool, already_relaunched: bool):
    """若当前以控制台 python.exe 运行但要求静默启动，自动转交 pythonw.exe 无窗口接管"""
    if os.name != "nt" or not silent or is_windowless_python() or already_relaunched:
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
            release_instance_mutex()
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


def wait_for_server_ready(url: str, timeout: float = 15.0) -> bool:
    """
    真实发起 HTTP 请求检测 FastAPI 后端是否完全启动就绪。
    彻底杜绝提前拉起浏览器导致 ERR_CONNECTION_REFUSED。
    """
    import urllib.request
    health_url = f"{url.rstrip('/')}/api/state"
    start = time.time()
    # 强制不使用任何系统代理进行本地健康检测
    proxy_handler = urllib.request.ProxyHandler({})
    opener = urllib.request.build_opener(proxy_handler)

    while time.time() - start < timeout:
        try:
            req = urllib.request.Request(
                health_url,
                headers={"User-Agent": "GAB-HealthCheck/1.0"}
            )
            with opener.open(req, timeout=1.0) as resp:
                if resp.status == 200:
                    time.sleep(0.15)  # 给予少许渲染缓冲
                    return True
        except Exception:
            pass
        time.sleep(0.2)
    return False


def find_available_port(host: str, start_port: int, max_tries: int = 10) -> int:
    """若指定端口仍被占用且无法释放，自动递增寻找可用端口，杜绝 Uvicorn 直接崩溃"""
    for p in range(start_port, start_port + max_tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind((host, p))
                return p
            except OSError:
                continue
    return start_port


def open_gab_desktop_window(url: str):
    """启动 GAB 桌面窗口：优先使用原生一体化无边框桌面壳 (同 MaaFgo 原生体验)，次选 Chromium 桌面模式"""
    if not wait_for_server_ready(url, timeout=15.0):
        print(f"[GAB] 提示：等待服务就绪超时，正在尝试通过默认通道打开: {url}")
        webbrowser.open(url)
        return

    # 1. 优先启动原生一体化无边框桌面壳 (MaaFgo 同款 WebView2 壳，彻底杜绝 HTML 外框)
    tauri_exe = BASE_DIR / "bin" / "GameAutomationBox.exe"
    if tauri_exe.exists():
        try:
            print(f"[GAB] 正在启动原生一体化无框桌面客户端: {tauri_exe} ...")
            subprocess.Popen([str(tauri_exe)], cwd=str(tauri_exe.parent))
            return
        except Exception as e:
            print(f"[GAB] 启动原生客户端失败: {e}，将回退至 Chromium 模式...")

    # 2. 备选：回退至 Chromium / Edge 独立 App 模式
    if os.name == "nt":
        browser_candidates = [
            os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
            os.path.expandvars(r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"),
            shutil.which("msedge"),
            os.path.expandvars(r"%ProgramFiles%\Google\Chrome\Application\chrome.exe"),
            os.path.expandvars(r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"),
            os.path.expandvars(r"%LocalAppData%\Google\Chrome\Application\chrome.exe"),
            shutil.which("chrome"),
        ]
        exe = None
        for cand in browser_candidates:
            if cand and os.path.exists(cand):
                exe = cand
                break

        if exe:
            try:
                from gab.core.config import config_manager
                cfg_w = config_manager.config.settings.window_width or 1440
                cfg_h = config_manager.config.settings.window_height or 960

                # 采用独立的 profile 目录，确保 Chromium 绝不与已有浏览器标签混用
                profile_dir = str(BASE_DIR / "data" / "gab_browser_profile")
                os.makedirs(profile_dir, exist_ok=True)

                subprocess.Popen([
                    exe,
                    f"--app={url}",
                    f"--window-size={cfg_w},{cfg_h}",
                    f"--user-data-dir={profile_dir}",
                    # 关键防御：强制跳过系统代理/VPN，彻底杜绝代理拦截本地 127.0.0.1 导致 ERR_CONNECTION_REFUSED
                    "--proxy-bypass-list=<-loopback>;127.0.0.1;localhost;::1",
                    "--no-first-run",
                    "--no-default-browser-check",
                    "--disable-extensions",
                    "--disable-component-update",
                    "--disable-background-networking",
                ])
                return
            except Exception as e:
                print(f"[GAB] 启动独立桌面应用窗口失败: {e}，正在回退至系统默认浏览器...")

    webbrowser.open(url)


def release_existing_port(port: int):
    """若目标端口已被旧的 GAB 进程占用，自动停止旧进程以确保最新代码与 WebSocket 生效"""
    try:
        import psutil
        curr_pid = os.getpid()
        killed = False
        for conn in psutil.net_connections(kind="tcp"):
            if conn.laddr and conn.laddr.port == port and conn.status == psutil.CONN_LISTEN:
                pid = conn.pid
                if pid and pid != curr_pid:
                    try:
                        p = psutil.Process(pid)
                        print(f"[GAB] 检测到旧版 GAB 服务正在占用端口 {port} (PID={pid})，正在自动终止替换...")
                        p.terminate()
                        try:
                            p.wait(timeout=2.0)
                        except psutil.TimeoutExpired:
                            p.kill()
                            p.wait(timeout=1.0)
                        killed = True
                    except Exception:
                        pass
        if killed:
            for _ in range(15):
                time.sleep(0.1)
                with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                    s.settimeout(0.1)
                    if s.connect_ex(("127.0.0.1", port)) != 0:
                        break
    except Exception:
        pass


_GLOBAL_MUTEX_HANDLE = None


def try_acquire_instance_mutex(mutex_name: str = "Global\\GameAutomationBox_SingleInstance_Mutex") -> bool:
    """
    尝试创建/获取 Windows 全局单实例命名互斥体。
    成功获得返回 True (当前进程是主服务)；
    若已存在返回 False (说明已有其他主服务正在运行或初始化)。
    """
    global _GLOBAL_MUTEX_HANDLE
    if os.name != "nt":
        return True
    try:
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.CreateMutexW(None, False, mutex_name)
        err = kernel32.GetLastError()
        if err == 183:  # ERROR_ALREADY_EXISTS
            if handle:
                kernel32.CloseHandle(handle)
            return False
        _GLOBAL_MUTEX_HANDLE = handle
        return True
    except Exception:
        return True


def release_instance_mutex():
    """显式释放当前持有的单实例互斥体 (在进程切换转交时使用)"""
    global _GLOBAL_MUTEX_HANDLE
    if _GLOBAL_MUTEX_HANDLE:
        try:
            ctypes.windll.kernel32.CloseHandle(_GLOBAL_MUTEX_HANDLE)
        except Exception:
            pass
        _GLOBAL_MUTEX_HANDLE = None


def forward_to_existing_instance_and_exit(
    sched_id: str,
    host: str = "127.0.0.1",
    port: int = 8765,
    timeout_sec: float = 20.0
) -> bool:
    """
    当检测到已有 GAB 主服务实例时：
    等待主服务 HTTP 接口完全就绪，将定时计划转交主服务执行，随后平稳退出。
    彻底杜绝启动多个 GAB 服务进程与多个窗口。
    """
    import urllib.request
    base_url = f"http://{host}:{port}"
    print(f"[GAB 单实例管理] 检测到已有 GAB 主服务正在运行或启动中，等待服务就绪并转交任务 (最多等待 {int(timeout_sec)}s)...")

    if wait_for_server_ready(base_url, timeout=timeout_sec):
        if sched_id:
            trigger_url = f"{base_url}/api/schedules/{sched_id}/trigger"
            try:
                proxy_handler = urllib.request.ProxyHandler({})
                opener = urllib.request.build_opener(proxy_handler)
                req_trig = urllib.request.Request(
                    trigger_url,
                    data=b"{}",
                    headers={"Content-Type": "application/json", "User-Agent": "GAB-SingleInstanceProxy/1.0"},
                    method="POST"
                )
                with opener.open(req_trig, timeout=5.0) as resp:
                    if resp.status == 200:
                        print(f"[GAB 单实例管理] 已成功将定时计划 【ID: {sched_id}】 委托给运行中的主服务，探针正常退出。")
                        release_instance_mutex()
                        sys.exit(0)
            except Exception as e:
                print(f"[GAB 单实例管理] 委托计划至主服务异常: {e}")
                return False
        else:
            print("[GAB 单实例管理] GAB 主服务已在后台正常运行，无需重复启动第二个实例。")
            release_instance_mutex()
            sys.exit(0)
    else:
        print("[GAB 单实例管理] 等待现有 GAB 主服务就绪超时，原主进程可能已僵死或退出。将尝试接管启动...")
        return False
    return True


def notify_running_gab_or_start(sched_id: str, host: str = "127.0.0.1", port: int = 8765) -> bool:
    """
    Windows 定时计划智能唤醒：
    1. 检查是否已有正在运行的 GAB 实例：若有，直接通知前台服务执行该定时计划，随后当前探针进程正常退出；
    2. 若 GAB 尚未运行：返回 False，由当前进程直接以完整图形化服务模式启动 GAB，并在就绪后自动开始跑任务。
    """
    import urllib.request
    health_url = f"http://{host}:{port}/api/state"
    trigger_url = f"http://{host}:{port}/api/schedules/{sched_id}/trigger"
    proxy_handler = urllib.request.ProxyHandler({})
    opener = urllib.request.build_opener(proxy_handler)

    try:
        req_health = urllib.request.Request(health_url, headers={"User-Agent": "GAB-Launcher/1.0"})
        with opener.open(req_health, timeout=1.0) as resp:
            if resp.status == 200:
                print(f"[GAB 唤醒器] 检测到桌面已存在运行中的 GAB 服务，正在转发启动计划指令...")
                req_trig = urllib.request.Request(trigger_url, data=b"{}", headers={"Content-Type": "application/json"}, method="POST")
                with opener.open(req_trig, timeout=3.0) as tr_resp:
                    if tr_resp.status == 200:
                        print(f"[GAB 唤醒器] 已成功通知现有 GAB 实例执行计划 【ID: {sched_id}】，探针正常离场。")
                        return True
    except Exception:
        pass
    return False


def main():
    parser = argparse.ArgumentParser(description="GameAutomationBox (GAB) 启动器")
    parser.add_argument("--host", default=None, help="监听地址 (默认按远程访问配置决定 127.0.0.1 或 0.0.0.0)")
    parser.add_argument("--port", type=int, default=8765, help="监听端口")
    parser.add_argument("--no-browser", action="store_true", help="启动时不自动打开前端界面窗口")
    parser.add_argument("--elevate", action="store_true", help="请求以 Windows 管理员权限启动")
    parser.add_argument("--no-elevate", action="store_true", help="禁用管理员提权请求")
    parser.add_argument("--silent", action="store_true", help="静默启动后端（无 Python 终端窗口，日志写入 data/logs/gab_backend.log）")
    parser.add_argument("--console", action="store_true", help="强制保留控制台终端输出（调试排错用）")
    parser.add_argument("--elevated-child", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--relaunched-silent", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--delay-start", type=float, default=0.0, help="延迟绑定端口秒数 (用于平滑重启)")
    parser.add_argument("--trigger-schedule", type=str, default="", help="启动 GAB 并自动触发指定的定时计划 ID")
    parser.add_argument("--run-schedule", type=str, default="", help="兼容旧版计划参数")
    args = parser.parse_args()

    silent_mode = (not args.console) and (args.silent or is_windowless_python())
    if silent_mode or sys.stdout is None or sys.stderr is None or sys.stdin is None:
        configure_silent_stdio(BASE_DIR)

    probe_host = "127.0.0.1" if (not args.host or args.host in ("0.0.0.0", "::")) else args.host
    target_sched_id = args.trigger_schedule or args.run_schedule

    # 1. 单实例互斥检查：尝试创建/获取主服务全局互斥体
    # 若已被占用，说明已有 GAB 主服务正在运行或正在初始化
    if not try_acquire_instance_mutex():
        # 转交任务给运行中的主服务；若委托成功则当前进程平稳退出，绝不启动第二实例或重复开窗
        if forward_to_existing_instance_and_exit(target_sched_id, probe_host, args.port, timeout_sec=20.0):
            sys.exit(0)

    if target_sched_id:
        # 兼容性兜底：若桌面已存在活跃运行的 GAB 服务，通知其执行计划并退出
        if notify_running_gab_or_start(target_sched_id, probe_host, args.port):
            release_instance_mutex()
            sys.exit(0)

    # 若未处于管理员权限且未明确禁用提权，默认尝试提权启动 (系统任务托管与绝区零必备)
    if not is_user_admin() and not args.no_elevate and not args.elevated_child:
        elevate_to_admin(silent=(not args.console))

    # 若仍处于 python.exe 控制台进程但要求静默运行，自动切换为 pythonw.exe 无窗口接管
    relaunch_as_windowless_if_needed(silent=silent_mode, already_relaunched=args.relaunched_silent)

    if args.delay_start > 0:
        time.sleep(min(args.delay_start, 5.0))

    try:
        release_existing_port(args.port)

        from gab.core.config import config_manager
        from gab.services.remote_access import remote_auth_manager, get_lan_addresses

        if args.host:
            listen_host = args.host
        else:
            listen_host = "0.0.0.0" if config_manager.config.remote.enabled else "127.0.0.1"

        # 智能端口自愈：若 8765 仍被非 GAB 进程不可抗力占用，自动切换可用端口，杜绝崩溃
        actual_port = find_available_port(listen_host, args.port)
        if actual_port != args.port:
            print(f"[GAB] 提示：端口 {args.port} 暂不可用，已智能自愈切换至端口 {actual_port}")

        remote_auth_manager.set_runtime_binding(listen_host, actual_port)
        local_host = "127.0.0.1" if listen_host in ("0.0.0.0", "::", "") else listen_host

        admin_tag = "已获取管理员权限" if is_user_admin() else "普通用户权限 (如需操控绝区零可加 --elevate 参数)"
        url = f"http://{local_host}:{actual_port}"

        print("=" * 68)
        print("  GameAutomationBox (GAB) - 二游自动化日常脚本统一管理工具箱")
        print(f"  工作目录: {BASE_DIR}")
        print(f"  权限状态: {admin_tag}")
        print(f"  运行模式: {'静默无终端模式 (pythonw)' if silent_mode else '标准控制台模式'}")
        print(f"  监听绑定: {listen_host}:{actual_port}")
        print(f"  桌面入口: {url}")
        if listen_host == "0.0.0.0":
            addrs = get_lan_addresses()
            for item in addrs[:3]:
                print(f"  安卓入口 ({item['label']}): http://{item['ip']}:{actual_port}/m")
            if config_manager.config.remote.custom_remote_url:
                print(f"  远程入口 (自定义): {config_manager.config.remote.custom_remote_url.rstrip('/')}/m")
        if target_sched_id:
            print(f"  定时唤醒: 将在服务就绪后自动执行计划 (ID: {target_sched_id})")
        print("=" * 68)

        if not args.no_browser:
            threading.Thread(target=open_gab_desktop_window, args=(url,), daemon=True).start()

        # 若由系统任务计划定时开启 GAB，待完整服务就绪后自动触发该计划任务
        if target_sched_id:
            def auto_trigger_worker():
                if wait_for_server_ready(url, timeout=25.0):
                    time.sleep(1.2)
                    try:
                        from gab.services.scheduler import scheduler_service
                        sched = next((s for s in config_manager.config.schedules if s.id == target_sched_id), None)
                        if sched:
                            print(f"[GAB 定时启动] 服务与界面已就绪，正在自动触发定时计划: 【{sched.name}】")
                            scheduler_service._trigger_scheduled_item(sched)
                        else:
                            print(f"[GAB 定时启动] 提示: 未在配置中找到计划 ID={target_sched_id}")
                    except Exception as ex:
                        print(f"[GAB 定时启动] 触发计划异常: {ex}")

            threading.Thread(target=auto_trigger_worker, daemon=True).start()

        import uvicorn
        from gab.api.server import app

        uvicorn.run(
            app,
            host=listen_host,
            port=actual_port,
            log_level="info",
            use_colors=(False if silent_mode else None),
        )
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
        release_instance_mutex()


if __name__ == "__main__":
    main()

