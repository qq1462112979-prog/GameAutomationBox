# -*- coding: utf-8 -*-
"""游戏一级条目与模拟器 ADB 扫描路由"""

import os

from typing import List

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from gab.core.config import config_manager
from gab.core.models import GameEntry, WindowControlConfig
from gab.services.game_env import GameLaunchError, game_env_manager
from gab.services.icon_extractor import (
    build_icon_cache_headers,
    find_local_emulator_cached_icon,
    get_package_icon_cache_path,
    is_path_within_configured_roots,
    resolve_game_icon_png,
    save_package_icon_bytes,
)
from gab.services.runner import runner_service

router = APIRouter()


class ExtractEmulatorIconRequest(BaseModel):
    emu_dir: str = ""
    index: int = 0
    adb_address: str = ""
    android_package: str = ""
    force: bool = False


class TestPcWindowRequest(BaseModel):
    name: str = "PC测试"
    game_exec_path: str = ""
    game_process_names: List[str] = Field(default_factory=list)
    window_control: WindowControlConfig = Field(default_factory=WindowControlConfig)


class TestEmulatorWindowRequest(BaseModel):
    name: str = "模拟器测试"
    emulator_dir: str = ""
    emulator_index: int = 0
    game_process_names: List[str] = Field(default_factory=list)
    window_control: WindowControlConfig = Field(default_factory=WindowControlConfig)


@router.post("/api/games")
def save_game_entry(game: GameEntry):
    config_manager.upsert_game(game)
    return {"success": True, "game": game.model_dump()}


@router.delete("/api/games/{game_id}")
def remove_game_entry(game_id: str, delete_tools: bool = False):
    ok = config_manager.delete_game(game_id, delete_inner_tools=delete_tools)
    return {"success": ok}


@router.get("/api/games/icon")
def get_game_executable_icon(path: str = "", package: str = "", emu_dir: str = "", size: int = 64, v: str = ""):
    """从游戏路径、已缓存的 Android 包名或模拟器本地缓存目录提取并输出透明 PNG 图标"""
    games = config_manager.config.games
    tools = config_manager.config.tools
    if (path and not is_path_within_configured_roots(path, games, tools)) or (
        emu_dir and not is_path_within_configured_roots(emu_dir, games, tools)
    ):
        raise HTTPException(status_code=403, detail="图标路径不在已配置的游戏或工具目录范围内")

    png_bytes = resolve_game_icon_png(
        exec_path=path,
        package_name=package,
        emu_dir=emu_dir,
        configured_games=games,
        size=size,
    )
    if not png_bytes:
        raise HTTPException(status_code=404, detail="未找到目标文件或无法提取图标")
    return Response(
        content=png_bytes,
        media_type="image/png",
        headers=build_icon_cache_headers(v, max_age_seconds=60),
    )


@router.get("/api/emulators/packages")
def list_emulator_packages(emu_dir: str = "", index: int = 0, adb_address: str = ""):
    """扫描指定模拟器实例内已安装的第三方 Android 应用包名，辅助快速关联游戏"""
    from gab.services.emulator_driver import AdbHelper, emulator_driver_manager

    emu_dir_clean = (emu_dir or "").strip()
    custom_adb = (adb_address or "").strip()
    if not emu_dir_clean and not custom_adb:
        return {"success": False, "error": "请先填写模拟器目录或自定义 ADB 地址"}

    if emu_dir_clean:
        inst_running = emulator_driver_manager.is_instance_running(emu_dir_clean, index)
        if inst_running is False:
            return {"success": False, "error": f"模拟器实例 #{index} 尚未启动，请先启动模拟器后再扫描包名"}

    adb_addr = emulator_driver_manager.resolve_adb_address(emu_dir_clean, index, custom_adb)
    if not adb_addr:
        return {"success": False, "error": "未能推导出 ADB 地址，请手动填写 ADB 地址 (如 127.0.0.1:5555)"}

    if not AdbHelper.ensure_connected(adb_addr, emu_dir_clean):
        return {"success": False, "error": f"无法连接 ADB ({adb_addr})，请确认模拟器已开启 ADB 调试且已完成开机引导"}

    pkgs = AdbHelper.list_third_party_packages(adb_addr, emu_dir_clean)
    fg = AdbHelper.get_foreground_package(adb_addr, emu_dir_clean)
    if fg and fg in pkgs:
        pkgs = [fg] + [p for p in pkgs if p != fg]

    return {
        "success": True,
        "adb_address": adb_addr,
        "foreground": fg,
        "packages": pkgs,
    }


@router.get("/api/games/probe-processes")
def probe_game_processes(platform: str = "emulator", exec_path: str = "", emu_dir: str = ""):
    """探测游戏或模拟器关联的宿主机进程候选（结合驱动原生查询、目录锚定与运行态扫描）"""
    from gab.services.process_anchors import probe_game_process_candidates

    return probe_game_process_candidates(
        platform=platform,
        exec_path=exec_path,
        emu_dir=emu_dir,
        configured_tools=config_manager.config.tools,
    )


@router.get("/api/games/probe-pc-launch")
def probe_pc_launch(exec_path: str = "", process_names: str = ""):
    """自查 PC 游戏引擎指纹、快捷方式参数及运行态进程脱敏命令行"""
    from gab.services.pc_launch_inspector import probe_pc_launch_profile

    procs = [p.strip() for p in (process_names or "").replace("，", ",").split(",") if p.strip()]
    return probe_pc_launch_profile(exec_path=exec_path, process_names=procs)


@router.post("/api/games/test-pc-window")
def test_pc_window(req: TestPcWindowRequest):
    """使用当前 PC 自启动与窗口预设测试拉起游戏，并返回真实 HWND 客户区尺寸"""
    draft_game = GameEntry(
        name=req.name or "PC测试",
        platform="pc",
        game_exec_path=req.game_exec_path,
        game_process_names=req.game_process_names,
        window_control=req.window_control,
    )
    try:
        return game_env_manager.test_pc_window_launch(draft_game, emit_log=runner_service.emit_system_log)
    except GameLaunchError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)


@router.get("/api/games/probe-emulator-window")
def probe_emulator_window(emu_dir: str = "", index: int = 0, process_names: str = ""):
    """探测模拟器控制台能力、当前实例安卓分辨率及宿主机窗口矩形"""
    from gab.services.emulator_window_inspector import probe_emulator_window_profile

    procs = [p.strip() for p in (process_names or "").replace("，", ",").split(",") if p.strip()]
    return probe_emulator_window_profile(emu_dir=emu_dir, index=index, process_names=procs)


@router.post("/api/games/test-emulator-window")
def test_emulator_window(req: TestEmulatorWindowRequest):
    """使用当前模拟器参数与窗口预设测试启动并校准宿主 HWND 定位"""
    from gab.services.emulator_window_inspector import test_emulator_window_launch

    draft_game = GameEntry(
        name=req.name or "模拟器测试",
        platform="emulator",
        emulator_dir=req.emulator_dir,
        emulator_index=req.emulator_index,
        game_process_names=req.game_process_names,
        window_control=req.window_control,
    )
    return test_emulator_window_launch(draft_game, emit_log=runner_service.emit_system_log)


@router.post("/api/emulators/extract-icon")
def extract_emulator_package_icon(req: ExtractEmulatorIconRequest):
    """按 Android 包名从模拟器 APK 中轻量化提取图标并持久化缓存到 data/icons/"""
    from gab.services.emulator_driver import AdbHelper, emulator_driver_manager

    pkg = (req.android_package or "").strip()
    if not pkg:
        return {"success": False, "error": "Android 包名不能为空"}

    cache_path = get_package_icon_cache_path(pkg)
    if not req.force and cache_path and os.path.isfile(cache_path):
        return {
            "success": True,
            "cached": True,
            "package": pkg,
            "icon_url": f"/api/games/icon?package={pkg}&size=64",
        }

    emu_dir_clean = (req.emu_dir or "").strip()
    if emu_dir_clean:
        local_png = find_local_emulator_cached_icon(emu_dir_clean, pkg, size=128)
        if local_png:
            return {
                "success": True,
                "cached": False,
                "source": "emulator_local_cache",
                "package": pkg,
                "icon_url": f"/api/games/icon?package={pkg}&size=64",
            }

    adb_addr = emulator_driver_manager.resolve_adb_address(emu_dir_clean, req.index, req.adb_address)
    if not adb_addr:
        return {"success": False, "error": "未找到可用的 ADB 连接地址"}

    raw_bytes = AdbHelper.extract_package_icon_bytes(adb_addr, pkg, emu_dir_clean)
    if not raw_bytes:
        return {"success": False, "error": f"未能从 {pkg} 的 APK 中提取到位图图标（模拟器可能未开启或无 unzip）"}

    saved_path = save_package_icon_bytes(pkg, raw_bytes, size=128)
    if not saved_path:
        return {"success": False, "error": "图标解码或写入缓存失败"}

    return {
        "success": True,
        "cached": False,
        "package": pkg,
        "icon_url": f"/api/games/icon?package={pkg}&size=64",
    }


@router.post("/api/games/{game_id}/launch")
def launch_game_entry(game_id: str):
    """直接从游戏一级条目启动游戏程序（PC 客户端或模拟器/安卓客户端）"""
    game = config_manager.get_game(game_id)
    if not game:
        raise HTTPException(status_code=404, detail="未找到指定游戏条目")
    try:
        return game_env_manager.launch_game_entry(game, emit_log=runner_service.emit_system_log)
    except GameLaunchError as e:
        raise HTTPException(status_code=e.status_code, detail=e.detail)
