# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 原生 Tauri 一体化桌面客户端编译工具
负责：
1. 自动检测 Rust 工具链与 Cargo 环境
2. 编译轻量化原生 WebView2 桌面容器 (同 MaaFgo 原生无框架构)
3. 产出原生无框可执行文件，彻底消除浏览器原生顶栏与黑边
"""

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Optional

BASE_DIR = Path(__file__).resolve().parent.parent
TAURI_DIR = BASE_DIR / "src-tauri"
LAUNCHER_DIR = BASE_DIR / "src-launcher"


def _find_npm_executable() -> Optional[str]:
    """跨平台定位 npm 可执行文件（Windows 优先 npm.cmd）"""
    return shutil.which("npm.cmd") or shutil.which("npm")


def build_frontend_dist(root_dir: Path) -> None:
    """构建 React 前端产物至 gab/web/dist/，供 Tauri WebView 与便携发布包消费"""
    frontend_dir = root_dir / "frontend"
    package_json = frontend_dir / "package.json"
    if not package_json.is_file():
        raise RuntimeError(f"未找到前端工程清单: {package_json}")

    npm_exe = _find_npm_executable()
    if not npm_exe:
        raise RuntimeError("未找到 npm 可执行文件，请先安装 Node.js 并确保 npm 在 PATH 中。")

    print(f"[构建] 正在构建 React 前端产物 (工作区: {frontend_dir})...")
    subprocess.run(
        [npm_exe, "--prefix", str(frontend_dir), "run", "build"],
        cwd=str(root_dir),
        check=True,
    )

    dist_index = root_dir / "gab" / "web" / "dist" / "index.html"
    if not dist_index.is_file():
        raise RuntimeError(f"前端构建未产出预期入口文件: {dist_index}")
    print(f"[成功] React 前端产物已就绪: {dist_index.parent}")


def _is_ascii_path(path: Path) -> bool:
    try:
        str(path).encode("ascii")
        return True
    except UnicodeEncodeError:
        return False


def _resolve_cargo_target_dir(subdir_name: str = "gab_cargo_target") -> Path:
    """优先使用 CARGO_TARGET_DIR；若仓库含非 ASCII 路径则自动回落至临时 ASCII 目录规避 MinGW windres 限制"""
    env_target = os.environ.get("CARGO_TARGET_DIR", "").strip()
    if env_target:
        p = Path(env_target) / subdir_name if subdir_name != "gab_cargo_target" else Path(env_target)
        p.mkdir(parents=True, exist_ok=True)
        return p

    base = TAURI_DIR if subdir_name == "gab_cargo_target" else LAUNCHER_DIR
    if _is_ascii_path(base):
        p = base / "target"
    else:
        p = Path(tempfile.gettempdir()) / subdir_name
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


def _prepare_rust_build_env(target_dir: Path) -> dict[str, str]:
    """构造 Cargo 构建环境变量并同步暂存 ASCII 图标路径"""
    env = os.environ.copy()
    src_icon = TAURI_DIR / "icons" / "icon.ico"
    if src_icon.exists():
        ascii_icon = target_dir / "icon.ico"
        shutil.copy2(src_icon, ascii_icon)
        env["GAB_WINDOW_ICON_PATH"] = str(ascii_icon)

    extra_paths = [p for p in (_resolve_mingw_bin(), str(Path.home() / ".cargo" / "bin")) if p]
    if extra_paths:
        env["PATH"] = ";".join(extra_paths) + ";" + env.get("PATH", "")
    env["CARGO_TARGET_DIR"] = str(target_dir)
    return env


def build_launcher(cargo_exe: str, release: bool = True) -> bool:
    """编译便携版根入口极简 Rust 启动器 -> bin/GameAutomationBox_Launcher.exe"""
    if not (LAUNCHER_DIR / "Cargo.toml").exists():
        print(f"[警告] 未找到启动器工程 {LAUNCHER_DIR}，跳过编译。")
        return False

    target_dir = _resolve_cargo_target_dir("gab_launcher_target")
    env = _prepare_rust_build_env(target_dir)
    cmd = [cargo_exe, "build"]
    if release:
        cmd.append("--release")

    print(f"[构建] 正在编译根入口轻启动器 (工作区: {LAUNCHER_DIR} -> 缓存: {target_dir})...")
    res = subprocess.run(cmd, cwd=str(LAUNCHER_DIR), env=env)
    if res.returncode != 0:
        print("[错误] 根入口启动器编译失败。")
        return False

    sub_dir = "release" if release else "debug"
    out_exe = target_dir / sub_dir / "gab-launcher.exe"
    if not out_exe.exists():
        print(f"[错误] 未找到启动器产物: {out_exe}")
        return False

    bin_dir = BASE_DIR / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    dest_exe = bin_dir / "GameAutomationBox_Launcher.exe"
    shutil.copy2(out_exe, dest_exe)
    print(f"[成功] 根入口轻启动器已就绪: {dest_exe}")
    if (BASE_DIR / "run_gab.py").is_file():
        root_launcher = BASE_DIR / "GameAutomationBox.exe"
        shutil.copy2(out_exe, root_launcher)
        print(f"[成功] 源码根入口启动器已同步: {root_launcher}")
    return True


def build_tauri(release: bool = True):
    print("=" * 68)
    print("  GameAutomationBox - 原生 Tauri 桌面壳与启动器构建")
    print("=" * 68)

    cargo_exe = find_cargo()
    print(f"[构建] 正在使用 Cargo: {cargo_exe}")

    target_dir = _resolve_cargo_target_dir("gab_cargo_target")
    env = _prepare_rust_build_env(target_dir)
    build_cwd = _resolve_build_cwd()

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

            launcher_ok = build_launcher(cargo_exe, release=release)
            print("=" * 68)
            print(f"[成功] 原生一体化桌面可执行文件已就绪: {target_exe}")
            print(f"[成功] 核心动态库就绪: {bin_dir / 'WebView2Loader.dll'}")
            if launcher_ok:
                print(f"[成功] 版本化根启动器已就绪: {bin_dir / 'GameAutomationBox_Launcher.exe'}")
            print("=" * 68)
            return launcher_ok
    print("[错误] 编译失败，请检查上方编译输出。")
    return False


def _parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="GameAutomationBox 原生桌面壳与启动器构建")
    parser.add_argument("--debug", action="store_true", help="以 debug 配置构建（默认 release）")
    parser.add_argument(
        "--skip-frontend-build",
        action="store_true",
        help="跳过 React 前端产物构建（复用现有 gab/web/dist/）",
    )
    parsed: argparse.Namespace = parser.parse_args(argv)
    return parsed


if __name__ == "__main__":
    args = _parse_args()
    if not args.skip_frontend_build:
        try:
            build_frontend_dist(BASE_DIR)
        except (RuntimeError, subprocess.CalledProcessError) as exc:
            print(f"[错误] 前端产物构建失败: {exc}")
            sys.exit(1)
    ok = build_tauri(release=not args.debug)
    sys.exit(0 if ok else 1)
