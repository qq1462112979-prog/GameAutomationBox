# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 源码部署环境一键初始化脚本
负责：
1. 创建/复用仓库根目录 .venv 虚拟环境并安装 requirements.txt 依赖
2. 检查并准备桌面壳 (bin/GameAutomationBox.exe + WebView2Loader.dll) 与根启动器 (GameAutomationBox.exe)
   - 本地若安装 Cargo / Rust，直接调用 scripts/build_desktop.py 编译
   - 若无 Rust 环境且指定 --fetch-bin 或交互确认，从最新 GitHub Release 便携包提取现成桌面二进制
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


def _venv_python(base_dir: Path) -> Path:
    if os.name == "nt":
        return base_dir / ".venv" / "Scripts" / "python.exe"
    return base_dir / ".venv" / "bin" / "python"


def _ensure_venv(base_dir: Path) -> Path:
    py_path = _venv_python(base_dir)
    if py_path.is_file():
        print(f"[环境] 复用现有虚拟环境: {py_path}")
        return py_path

    print("[环境] 正在创建 .venv 虚拟环境...")
    res = subprocess.run([sys.executable, "-m", "venv", str(base_dir / ".venv")], cwd=str(base_dir))
    if res.returncode != 0 or not py_path.is_file():
        raise RuntimeError("创建 .venv 虚拟环境失败，请确认当前 Python 包含 venv 模块。")
    print(f"[环境] .venv 创建完成: {py_path}")
    return py_path


def _install_requirements(venv_py: Path, base_dir: Path, pip_index_url: str = "") -> None:
    req_file = base_dir / "requirements.txt"
    if not req_file.is_file():
        raise RuntimeError(f"未找到依赖清单: {req_file}")

    cmd = [str(venv_py), "-m", "pip", "install", "-r", str(req_file)]
    if pip_index_url:
        cmd.extend(["-i", pip_index_url])
    print("[依赖] 正在安装/更新 Python 依赖...")
    res = subprocess.run(cmd, cwd=str(base_dir))
    if res.returncode != 0:
        raise RuntimeError("安装 requirements.txt 依赖失败，可尝试通过 --index-url 指定国内 PyPI 镜像源。")
    print("[依赖] Python 依赖安装完成。")


def _sync_root_launcher(base_dir: Path) -> bool:
    launcher_src = base_dir / "bin" / "GameAutomationBox_Launcher.exe"
    if not launcher_src.is_file():
        return False
    root_launcher = base_dir / "GameAutomationBox.exe"
    shutil.copy2(launcher_src, root_launcher)
    print(f"[启动器] 已同步源码根目录启动器: {root_launcher}")
    return True


def _has_all_desktop_binaries(base_dir: Path) -> bool:
    required = [
        base_dir / "bin" / "GameAutomationBox.exe",
        base_dir / "bin" / "WebView2Loader.dll",
        base_dir / "bin" / "GameAutomationBox_Launcher.exe",
        base_dir / "GameAutomationBox.exe",
    ]
    return all(p.is_file() for p in required)


def _fetch_desktop_binaries_from_release(base_dir: Path) -> bool:
    if str(base_dir) not in sys.path:
        sys.path.insert(0, str(base_dir))

    from gab.core.io_utils import safe_extract_zip
    from gab.services.github_release_client import (
        download_github_release_asset,
        fetch_latest_github_release,
        get_network_config,
        select_best_windows_asset,
    )
    from gab.services.self_updater import GAB_GITHUB_REPO

    net_cfg = get_network_config()
    print("[桌面壳] 正在查询最新 GitHub Release 中的桌面二进制...")
    rel = fetch_latest_github_release(GAB_GITHUB_REPO, net_cfg)
    if not rel.get("found"):
        print(f"[桌面壳] 未能获取 Release 信息: {rel.get('error') or '未知错误'}")
        return False

    best = select_best_windows_asset(rel.get("assets") or [], "GameAutomationBox")
    if not best:
        print("[桌面壳] 最新 Release 中未找到匹配的 Windows 压缩包。")
        return False

    url = str(best.get("browser_download_url") or "")
    api_url = str(best.get("url") or "")
    source = str(rel.get("source") or "")
    expected_size = int(best.get("size") or 0)

    with tempfile.TemporaryDirectory(prefix="gab_shell_fetch_") as tmp:
        tmp_dir = Path(tmp)
        zip_path = tmp_dir / str(best.get("name") or "release.zip")
        extract_dir = tmp_dir / "extracted"
        print(f"[桌面壳] 正在下载 {zip_path.name} 以提取桌面壳与启动器...")
        download_github_release_asset(
            browser_download_url=url,
            dest_path=str(zip_path),
            net_cfg=net_cfg,
            api_asset_url=api_url,
            release_source=source,
            expected_size=expected_size,
            timeout=25,
        )
        safe_extract_zip(str(zip_path), str(extract_dir), verify_crc=True)

        bin_dir = base_dir / "bin"
        bin_dir.mkdir(parents=True, exist_ok=True)
        copied = False
        for file_path in extract_dir.rglob("*"):
            if not file_path.is_file():
                continue
            low = file_path.name.lower()
            parent_low = file_path.parent.name.lower()
            if low == "webview2loader.dll" and parent_low == "bin":
                shutil.copy2(file_path, bin_dir / "WebView2Loader.dll")
                copied = True
            elif low == "gameautomationbox.exe" and parent_low == "bin":
                shutil.copy2(file_path, bin_dir / "GameAutomationBox.exe")
                copied = True
            elif low == "gameautomationbox.exe" and parent_low != "bin":
                shutil.copy2(file_path, bin_dir / "GameAutomationBox_Launcher.exe")
                shutil.copy2(file_path, base_dir / "GameAutomationBox.exe")
                copied = True
        return copied and _has_all_desktop_binaries(base_dir)


def _setup_desktop_binaries(base_dir: Path, fetch_bin: Optional[bool]) -> bool:
    _sync_root_launcher(base_dir)
    if _has_all_desktop_binaries(base_dir):
        print("[桌面壳] 桌面壳与启动器已就绪。")
        return True

    cargo_exe = shutil.which("cargo") or str(Path.home() / ".cargo" / "bin" / "cargo.exe")
    has_cargo = bool(cargo_exe and os.path.isfile(cargo_exe))
    if has_cargo:
        print("[桌面壳] 检测到 Rust/Cargo 环境，开始本地编译桌面壳与启动器...")
        build_script = Path(__file__).resolve().parent / "build_desktop.py"
        res = subprocess.run([sys.executable, str(build_script)], cwd=str(base_dir))
        if res.returncode == 0:
            _sync_root_launcher(base_dir)
            if _has_all_desktop_binaries(base_dir):
                print("[桌面壳] 本地编译完成，桌面壳与启动器已就绪。")
                return True
            print("[桌面壳] 编译命令返回成功，但未检测到完整的桌面壳二进制文件 (bin/GameAutomationBox.exe、WebView2Loader.dll、GameAutomationBox_Launcher.exe 与根启动器)。")
        else:
            print(f"[桌面壳] 本地编译桌面壳失败 (退出码 {res.returncode})。")

    should_fetch = fetch_bin
    if should_fetch is None:
        if sys.stdin is not None and sys.stdin.isatty():
            ans = input("[桌面壳] 未检测到 Rust 编译环境，是否从最新 Release 自动提取现成桌面壳与启动器？[Y/n]: ").strip().lower()
            should_fetch = ans in ("", "y", "yes")
        else:
            should_fetch = False

    if should_fetch:
        try:
            if _fetch_desktop_binaries_from_release(base_dir):
                print("[桌面壳] 已成功从 Release 提取桌面壳与启动器。")
                return True
            print("[桌面壳] 从 Release 提取桌面壳失败。")
        except Exception as exc:
            print(f"[桌面壳] 提取桌面二进制失败: {exc}")

    print("[提示] 未准备原生桌面壳 (bin/GameAutomationBox.exe)，后续启动将自动回退至系统浏览器；如需原生壳可运行 py scripts/build_desktop.py。")
    return False


def main() -> int:
    parser = argparse.ArgumentParser(description="GameAutomationBox 源码部署环境初始化")
    parser.add_argument("--index-url", default="", help="可选 PyPI 镜像地址 (如 https://pypi.tuna.tsinghua.edu.cn/simple)")
    parser.add_argument("--fetch-bin", action="store_true", help="无 Rust 环境时自动从 Release 提取桌面壳与启动器")
    parser.add_argument("--no-fetch-bin", action="store_true", help="跳过从 Release 提取桌面二进制")
    parser.add_argument("--inside-venv", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()

    if not args.inside_venv:
        venv_py = _ensure_venv(BASE_DIR)
        _install_requirements(venv_py, BASE_DIR, pip_index_url=args.index_url.strip())
        next_args = [str(venv_py), str(Path(__file__).resolve()), "--inside-venv"]
        if args.fetch_bin:
            next_args.append("--fetch-bin")
        if args.no_fetch_bin:
            next_args.append("--no-fetch-bin")
        res = subprocess.run(next_args, cwd=str(BASE_DIR))
        return res.returncode

    fetch_mode: Optional[bool] = True if args.fetch_bin else (False if args.no_fetch_bin else None)
    ok = _setup_desktop_binaries(BASE_DIR, fetch_mode)
    return 0 if ok else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"[错误] {exc}")
        raise SystemExit(1)
