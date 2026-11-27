# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 原生 Tauri 一体化桌面客户端编译工具
负责：
1. 自动检测 Rust 工具链与 Cargo 环境
2. 编译轻量化原生 WebView2 桌面容器 (同 MaaFgo 原生无框架构)
3. 产出原生无框可执行文件，彻底消除浏览器原生顶栏与黑边
"""

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
TAURI_DIR = BASE_DIR / "src-tauri"


def _is_ascii_path(path: Path) -> bool:
    try:
        str(path).encode("ascii")
        return True
    except UnicodeEncodeError:
        return False


def _resolve_cargo_target_dir() -> Path:
    """优先使用 CARGO_TARGET_DIR；若仓库含非 ASCII 路径则自动回落至临时 ASCII 目录规避 MinGW windres 限制"""
    env_target = os.environ.get("CARGO_TARGET_DIR", "").strip()
    if env_target:
        p = Path(env_target)
        p.mkdir(parents=True, exist_ok=True)
        return p

    if _is_ascii_path(TAURI_DIR):
        p = TAURI_DIR / "target"
    else:
        p = Path(tempfile.gettempdir()) / "gab_cargo_target"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _resolve_mingw_bin() -> str:
    """按环境变量 / PATH / 常见安装位置可移植地探测 MinGW toolchain 目录"""
    env_mingw = os.environ.get("MINGW_BIN", "").strip()
    if env_mingw and Path(env_mingw).exists():
        return env_mingw

    gcc_path = shutil.which("gcc")
    if gcc_path and shutil.which("dlltool"):
        return str(Path(gcc_path).resolve().parent)

    candidates = [
        Path.home() / "mingw64" / "bin",
        Path("C:/msys64/mingw64/bin"),
        Path("C:/mingw64/bin"),
    ]
    for cand in candidates:
        if (cand / "gcc.exe").exists():
            return str(cand)
    return ""


def _resolve_build_cwd() -> Path:
    """优先使用显式环境变量 GAB_TAURI_ASCII_SRC（应对非 ASCII 仓库路径上的 ld.exe 限制）"""
    env_src = os.environ.get("GAB_TAURI_ASCII_SRC", "").strip()
    if env_src:
        p = Path(env_src)
        if (p / "Cargo.toml").exists():
            return p
    return TAURI_DIR


def find_cargo() -> str:
    """定位 cargo 编译工具路径"""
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

    target_dir = _resolve_cargo_target_dir()
    env = os.environ.copy()

    # 将图标复制到纯 ASCII 缓存目录并通过环境变量传入 build.rs
    src_icon = TAURI_DIR / "icons" / "icon.ico"
    if src_icon.exists():
        ascii_icon = target_dir / "icon.ico"
        shutil.copy2(src_icon, ascii_icon)
        env["GAB_WINDOW_ICON_PATH"] = str(ascii_icon)

    build_cwd = _resolve_build_cwd()

    extra_paths = [p for p in (_resolve_mingw_bin(), str(Path.home() / ".cargo" / "bin")) if p]
    if extra_paths:
        env["PATH"] = ";".join(extra_paths) + ";" + env.get("PATH", "")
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
            shutil.copy2(out_exe, target_exe)

            # 同步复制 WebView2 运行时加载依赖动态库至 bin 目录
            loader_dll = target_dir / sub_dir / "WebView2Loader.dll"
            if loader_dll.exists():
                shutil.copy2(loader_dll, bin_dir / "WebView2Loader.dll")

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
