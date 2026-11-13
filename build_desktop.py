# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 原生 Tauri 一体化桌面客户端编译工具
负责：
1. 自动检测 Rust 工具链与 Cargo 环境
2. 编译轻量化原生 WebView2 桌面容器 (同 MaaFgo 原生无框架构)
3. 产出原生无框可执行文件，彻底消除浏览器原生顶栏与黑边
"""

import os
import sys
import subprocess
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
TAURI_DIR = BASE_DIR / "src-tauri"


def find_cargo() -> str:
    """定位 cargo 编译工具路径"""
    import shutil
    c = shutil.which("cargo")
    if c and os.path.exists(c):
        return c

    user_cargo = Path.home() / ".cargo" / "bin" / "cargo.exe"
    if user_cargo.exists():
        return str(user_cargo)

    return "cargo"


def build_tauri(release: bool = True):
    print("=" * 68)
    print("  GameAutomationBox - 原生 Tauri 一体化桌面壳构建")
    print("=" * 68)

    cargo_exe = find_cargo()
    print(f"[构建] 正在使用 Cargo: {cargo_exe}")

    target_dir = Path("C:/cargo_gab_target")
    target_dir.mkdir(parents=True, exist_ok=True)

    # 预先将图标复制到纯 ASCII 目录，规避 MinGW windres 对中文路径的无法解析问题
    src_icon = TAURI_DIR / "icons" / "icon.ico"
    if src_icon.exists():
        import shutil
        shutil.copy2(src_icon, target_dir / "icon.ico")

    # 优先使用 ASCII 软链接目录 C:\gab_src 规避 MinGW ld.exe 对中文路径的已知问题
    ascii_src = Path("C:/gab_src/src-tauri")
    build_cwd = ascii_src if ascii_src.exists() else TAURI_DIR

    env = os.environ.copy()
    mingw_bin = r"C:\Users\Administrator\mingw64\bin"
    cargo_bin = str(Path.home() / ".cargo" / "bin")
    env["PATH"] = f"{mingw_bin};{cargo_bin};" + env.get("PATH", "")
    env["CARGO_TARGET_DIR"] = str(target_dir)

    cmd = [cargo_exe, "build"]
    if release:
        cmd.append("--release")

    print(f"[构建] 正在编译原生客户端 (工作区: {build_cwd} -> 缓存: {target_dir})...")
    res = subprocess.run(cmd, cwd=str(build_cwd), env=env)
    if res.returncode == 0:
        sub_dir = "release" if release else "debug"
        out_exe = target_dir / sub_dir / "GameAutomationBox.exe"
        if not out_exe.exists():
            # 部分环境根据 package name 命名为 app.exe
            alt_exe = target_dir / sub_dir / "app.exe"
            if alt_exe.exists():
                out_exe = alt_exe

        if out_exe.exists():
            bin_dir = BASE_DIR / "bin"
            bin_dir.mkdir(parents=True, exist_ok=True)
            target_exe = bin_dir / "GameAutomationBox.exe"
            import shutil
            shutil.copy2(out_exe, target_exe)

            # 同步复制 WebView2 运行时加载依赖动态库
            loader_dll = target_dir / sub_dir / "WebView2Loader.dll"
            if loader_dll.exists():
                shutil.copy2(loader_dll, bin_dir / "WebView2Loader.dll")
                shutil.copy2(loader_dll, BASE_DIR / "WebView2Loader.dll")

            print("=" * 68)
            print(f"[成功] 原生一体化桌面可执行文件已就绪: {target_exe}")
            print(f"[成功] 核心动态库就绪: {bin_dir / 'WebView2Loader.dll'}")
            print("       后续双击 start_gab.bat 将自动拉起该原生一体化客户端！")
            print("=" * 68)
            return True
    print("[错误] 编译失败，请检查上方编译输出。")
    return False


if __name__ == "__main__":
    is_rel = "--debug" not in sys.argv
    build_tauri(release=is_rel)
