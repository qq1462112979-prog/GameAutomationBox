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


def is_user_admin() -> bool:
    """检测当前进程是否具有 Windows 管理员权限"""
    if os.name != "nt":
        return True
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False


def elevate_to_admin():
    """通过 ShellExecuteW 'runas' 将当前 Python 脚本提升至管理员权限运行"""
    if os.name != "nt":
        return
    script_path = os.path.abspath(__file__)
    params = " ".join([f'"{arg}"' for arg in sys.argv[1:] if arg != "--elevate"])
    full_params = f'"{script_path}" {params}'.strip()
    print("[GAB] 正在请求 Windows 管理员权限 (用于兼容绝区零等管理员权限运行的二游客户端)...")
    ret = ctypes.windll.shell32.ShellExecuteW(
        None,
        "runas",
        sys.executable,
        full_params,
        str(BASE_DIR),
        1
    )
    if int(ret) > 32:
        sys.exit(0)
    else:
        print("[GAB] 提示：未授予管理员权限，将继续以普通权限模式运行。")


def wait_for_port(host: str, port: int, timeout: float = 10.0) -> bool:
    start = time.time()
    while time.time() - start < timeout:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.settimeout(0.5)
            if s.connect_ex((host, port)) == 0:
                return True
        time.sleep(0.2)
    return False


def open_gab_desktop_window(url: str):
    """优先使用 Edge / Chrome 的 --app 独立桌面窗口模式打开 GAB 前端，提供原生桌面软件体验"""
    if not wait_for_port("127.0.0.1", int(url.split(":")[-1].split("/")[0]), timeout=12.0):
        return

    if os.name == "nt":
        edge_candidates = [
            shutil.which("msedge"),
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        ]
        for exe in edge_candidates:
            if exe and os.path.exists(exe):
                try:
                    w_width, w_height = 1920, 1080
                    try:
                        from gab.core.config import config_manager
                        w_width = config_manager.config.settings.window_width or 1920
                        w_height = config_manager.config.settings.window_height or 1080
                    except Exception:
                        pass
                    subprocess.Popen([
                        exe,
                        f"--app={url}",
                        f"--window-size={w_width},{w_height}",
                        "--window-position=0,0"
                    ])
                    return
                except Exception:
                    pass

    webbrowser.open(url)


def release_existing_port(port: int):
    """若目标端口已被旧的 GAB 进程占用，自动停止旧进程以确保最新代码与 WebSocket 生效"""
    try:
        import psutil
        curr_pid = os.getpid()
        for conn in psutil.net_connections(kind="tcp"):
            if conn.laddr and conn.laddr.port == port and conn.status == psutil.CONN_LISTEN:
                pid = conn.pid
                if pid and pid != curr_pid:
                    try:
                        p = psutil.Process(pid)
                        print(f"[GAB] 检测到旧版 GAB 服务正在占用端口 {port} (PID={pid})，正在自动重启替换...")
                        p.terminate()
                        p.wait(timeout=4)
                    except Exception:
                        pass
    except Exception:
        pass


def main():
    parser = argparse.ArgumentParser(description="GameAutomationBox (GAB) 启动器")
    parser.add_argument("--host", default="127.0.0.1", help="监听地址")
    parser.add_argument("--port", type=int, default=8765, help="监听端口")
    parser.add_argument("--no-browser", action="store_true", help="启动时不自动打开前端界面窗口")
    parser.add_argument("--elevate", action="store_true", help="请求以 Windows 管理员权限启动")
    args = parser.parse_args()

    if args.elevate and not is_user_admin():
        elevate_to_admin()

    release_existing_port(args.port)

    admin_tag = "已获取管理员权限" if is_user_admin() else "普通用户权限 (如需操控绝区零可加 --elevate 参数)"
    url = f"http://{args.host}:{args.port}"

    print("=" * 68)
    print("  GameAutomationBox (GAB) - 二游自动化日常脚本统一管理工具箱")
    print(f"  工作目录: {BASE_DIR}")
    print(f"  权限状态: {admin_tag}")
    print(f"  前端地址: {url}")
    print("=" * 68)

    if not args.no_browser:
        threading.Thread(target=open_gab_desktop_window, args=(url,), daemon=True).start()

    import uvicorn
    from gab.api.server import app

    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()

