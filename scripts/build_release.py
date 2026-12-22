# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 绿色便携发布版一键打包工具
负责：
1. 读取 package.json 中的统一项目版本号
2. 校验并准备 Tauri 原生桌面壳 (bin/GameAutomationBox.exe 与 WebView2Loader.dll)
3. 使用 PyInstaller (--onedir --noconsole --uac-admin) 封装 Python 后端与 WebUI/适配器资源
4. 组装完全独立、数据隔离、开箱即用的发布目录 dist/GameAutomationBox_v{version}/
"""

import argparse
import hashlib
import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Optional

BASE_DIR = Path(__file__).resolve().parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from gab.core.io_utils import read_app_package_version

DIST_ROOT = BASE_DIR / "dist"
BUILD_WORK_DIR = BASE_DIR / "build" / "pyinstaller"
APP_EXE_NAME = "GameAutomationBox_Server"
ROOT_LAUNCHER_NAME = "GameAutomationBox.exe"


def _find_npm_executable() -> Optional[str]:
    """跨平台定位 npm 可执行文件（Windows 优先 npm.cmd）"""
    return shutil.which("npm.cmd") or shutil.which("npm")


def build_frontend_dist(root_dir: Path) -> None:
    """构建 React 前端产物至 gab/web/dist/，确保随 gab/web 一并打入便携版"""
    frontend_dir = root_dir / "frontend"
    package_json = frontend_dir / "package.json"
    if not package_json.is_file():
        raise RuntimeError(f"未找到前端工程清单: {package_json}")

    npm_exe = _find_npm_executable()
    if not npm_exe:
        raise RuntimeError("未找到 npm 可执行文件，请先安装 Node.js 并确保 npm 在 PATH 中。")

    print(f"[打包] 正在构建 React 前端产物 (工作区: {frontend_dir})...")
    subprocess.run(
        [npm_exe, "--prefix", str(frontend_dir), "run", "build"],
        cwd=str(root_dir),
        check=True,
    )

    dist_index = root_dir / "gab" / "web" / "dist" / "index.html"
    if not dist_index.is_file():
        raise RuntimeError(f"前端构建未产出预期入口文件: {dist_index}")
    print(f"[成功] React 前端产物已就绪: {dist_index.parent}")


def read_project_version() -> str:
    """从 package.json 读取当前统一版本号"""
    return read_app_package_version(BASE_DIR, fallback="0.0.0")


def ensure_pyinstaller_ready():
    """检查当前 Python 环境是否已安装 PyInstaller"""
    try:
        import PyInstaller  # noqa: F401
    except ImportError:
        print("[错误] 当前 Python 环境未安装 PyInstaller。")
        print(f"请先执行: \"{sys.executable}\" -m pip install pyinstaller")
        sys.exit(1)


def ensure_tauri_shell_ready():
    """确保 Tauri 原生桌面壳与版本化根启动器已就绪；若缺失则自动触发 build_desktop.py 构建"""
    tauri_exe = BASE_DIR / "bin" / "GameAutomationBox.exe"
    loader_dll = BASE_DIR / "bin" / "WebView2Loader.dll"
    launcher_exe = BASE_DIR / "bin" / "GameAutomationBox_Launcher.exe"
    if tauri_exe.exists() and loader_dll.exists() and launcher_exe.exists():
        return

    print("[打包] 未检测到完整的原生桌面壳或根启动器，正在尝试自动编译...")
    build_script = Path(__file__).resolve().parent / "build_desktop.py"
    res = subprocess.run([sys.executable, str(build_script)], cwd=str(BASE_DIR))
    if res.returncode != 0 or not tauri_exe.exists() or not loader_dll.exists() or not launcher_exe.exists():
        print("[错误] 原生桌面壳或根启动器构建失败，请先单独运行 scripts/build_desktop.py 排查。")
        sys.exit(1)


def build_release(make_zip: bool = False, skip_frontend_build: bool = False):
    version = read_project_version()
    release_name = f"GameAutomationBox_v{version}"
    pyinstaller_out_dir = DIST_ROOT / "_staging"
    release_dir = DIST_ROOT / release_name

    print("=" * 68)
    print(f"  GameAutomationBox (GAB) - 绿色便携发布版打包 ({release_name})")
    print("=" * 68)

    ensure_pyinstaller_ready()
    if not skip_frontend_build:
        try:
            build_frontend_dist(BASE_DIR)
        except (RuntimeError, subprocess.CalledProcessError) as exc:
            print(f"[错误] 前端产物构建失败: {exc}")
            sys.exit(1)
    ensure_tauri_shell_ready()

    if pyinstaller_out_dir.exists():
        shutil.rmtree(pyinstaller_out_dir, ignore_errors=True)
    if release_dir.exists():
        shutil.rmtree(release_dir, ignore_errors=True)

    icon_path = BASE_DIR / "src-tauri" / "icons" / "icon.ico"
    pkg_file = BASE_DIR / "package.json"
    web_src = BASE_DIR / "gab" / "web"
    specs_src = BASE_DIR / "gab" / "adapters" / "specs"

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--noconsole",
        "--uac-admin",
        "--name",
        APP_EXE_NAME,
        "--distpath",
        str(pyinstaller_out_dir),
        "--workpath",
        str(BUILD_WORK_DIR),
        "--specpath",
        str(BUILD_WORK_DIR),
        "--add-data",
        f"{pkg_file}{os.pathsep}.",
        "--add-data",
        f"{web_src}{os.pathsep}gab/web",
        "--add-data",
        f"{specs_src}{os.pathsep}gab/adapters/specs",
        "--hidden-import",
        "uvicorn.logging",
        "--hidden-import",
        "uvicorn.loops",
        "--hidden-import",
        "uvicorn.loops.auto",
        "--hidden-import",
        "uvicorn.protocols",
        "--hidden-import",
        "uvicorn.protocols.http",
        "--hidden-import",
        "uvicorn.protocols.http.auto",
        "--hidden-import",
        "uvicorn.protocols.websockets",
        "--hidden-import",
        "uvicorn.protocols.websockets.auto",
        "--hidden-import",
        "uvicorn.lifespan",
        "--hidden-import",
        "uvicorn.lifespan.on",
        "--hidden-import",
        "win32com.client",
        "--hidden-import",
        "pythoncom",
        "--hidden-import",
        "win32gui",
        "--hidden-import",
        "win32con",
        "--hidden-import",
        "yaml",
    ]
    if icon_path.exists():
        cmd.extend(["--icon", str(icon_path)])

    cmd.append(str(BASE_DIR / "run_gab.py"))

    print("[打包] 正在通过 PyInstaller 封装后端引擎与内部资源 (--onedir --noconsole --uac-admin)...")
    res = subprocess.run(cmd, cwd=str(BASE_DIR))
    if res.returncode != 0:
        print("[错误] PyInstaller 打包失败，请检查上方编译输出。")
        sys.exit(res.returncode)

    staged_app_dir = pyinstaller_out_dir / APP_EXE_NAME
    if not staged_app_dir.exists():
        print(f"[错误] 未找到打包产物目录: {staged_app_dir}")
        sys.exit(1)

    version_tag = f"v{version}"
    version_dir = release_dir / "versions" / version_tag
    version_dir.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(staged_app_dir), str(version_dir))
    shutil.rmtree(pyinstaller_out_dir, ignore_errors=True)

    # 装配 Tauri 原生桌面壳与 WebView2 运行时动态库至当前版本目录
    release_bin_dir = version_dir / "bin"
    release_bin_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(BASE_DIR / "bin" / "GameAutomationBox.exe", release_bin_dir / "GameAutomationBox.exe")
    shutil.copy2(BASE_DIR / "bin" / "WebView2Loader.dll", release_bin_dir / "WebView2Loader.dll")

    # 装配固定根启动器与当前激活版本指针，彻底隔离程序更新与运行中文件锁
    shutil.copy2(BASE_DIR / "bin" / "GameAutomationBox_Launcher.exe", release_dir / ROOT_LAUNCHER_NAME)
    license_file = BASE_DIR / "LICENSE"
    if license_file.exists():
        shutil.copy2(license_file, release_dir / "LICENSE")
    (release_dir / "current.txt").write_text(f"{version_tag}\n", encoding="utf-8")

    # 创建干净的外部运行数据目录与内置托管脚本目录（与开发仓库配置隔离，不携带私人日志与测试配置）
    (release_dir / "data" / "logs").mkdir(parents=True, exist_ok=True)
    (release_dir / "data" / "reports").mkdir(parents=True, exist_ok=True)
    release_tools_dir = release_dir / "tools"
    release_tools_dir.mkdir(parents=True, exist_ok=True)
    (release_tools_dir / "README.txt").write_text(
        "将第三方脚本项目作为独立子目录放入此文件夹（例如 tools\\MaaFgo\\、tools\\BGI\\），\n"
        "即可在 GAB「脚本库」中一键扫描并纳入管理，且自动保存为便携相对路径，移动整个 GAB 目录不失效。\n",
        encoding="utf-8",
    )

    print("=" * 68)
    print(f"[成功] 发布目录已就绪: {release_dir}")
    print(f"       启动入口: {release_dir / ROOT_LAUNCHER_NAME}")
    print(f"       当前版本目录: {version_dir}")
    print("       提示：可将整个目录复制到任意位置作为日常正式版使用；")
    print("             如需迁移现有配置，只需将 data/gab_config.json 复制过去即可。")

    if make_zip:
        zip_base = DIST_ROOT / release_name
        archive_path = Path(shutil.make_archive(str(zip_base), "zip", root_dir=str(DIST_ROOT), base_dir=release_name))
        digest = hashlib.sha256()
        with open(archive_path, "rb") as f:
            for chunk in iter(lambda: f.read(1024 * 1024), b""):
                digest.update(chunk)
        sha_path = Path(f"{archive_path}.sha256")
        sha_path.write_text(f"{digest.hexdigest()}  {archive_path.name}\n", encoding="utf-8")
        print(f"[成功] 已同步生成便携压缩包: {archive_path}")
        print(f"[成功] 已同步生成 SHA256 校验文件: {sha_path}")

    print("=" * 68)


def _parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="GameAutomationBox 绿色便携发布版打包")
    parser.add_argument("--zip", action="store_true", help="同时生成便携压缩包与 SHA256 校验文件")
    parser.add_argument(
        "--skip-frontend-build",
        action="store_true",
        help="跳过 React 前端产物构建（复用现有 gab/web/dist/）",
    )
    parsed: argparse.Namespace = parser.parse_args(argv)
    return parsed


if __name__ == "__main__":
    args = _parse_args()
    build_release(make_zip=bool(args.zip), skip_frontend_build=bool(args.skip_frontend_build))

