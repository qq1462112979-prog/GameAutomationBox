# -*- coding: utf-8 -*-
"""游戏一级条目与模拟器 ADB 扫描路由"""

import os

from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from gab.core.config import config_manager
from gab.core.models import GameEntry, WindowControlConfig
from gab.services.game_env import GameLaunchError, game_env_manager
from gab.services.remote_access import require_local_request
from gab.services.icon_extractor import (
    build_icon_cache_headers,
    is_path_within_configured_roots,
    resolve_game_icon_png,
)
from gab.services.runner import runner_service

router = APIRouter()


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


class GameSaveResponse(BaseModel):
    success: bool
    game: GameEntry


class GameDeleteResponse(BaseModel):
    success: bool


class EmulatorPackagesResponse(BaseModel):
    success: bool
    adb_address: Optional[str] = None
    foreground: Optional[str] = None
    packages: List[str] = Field(default_factory=list)
    error: Optional[str] = None


@router.post("/api/games", response_model=GameSaveResponse)
def save_game_entry(game: GameEntry):
    config_manager.upsert_game(game)
    return {"success": True, "game": game.model_dump()}


@router.delete("/api/games/{game_id}", response_model=GameDeleteResponse)
def remove_game_entry(game_id: str, delete_tools: bool = False):
    if delete_tools:
        game_tools = config_manager.list_tools(game_id=game_id)
        game_processes = [
            p for t in game_tools for p in config_manager.list_processes(tool_id=t.id)
        ]
        running_processes = [p for p in game_processes if runner_service.is_tool_running(p.id)]
        if running_processes:
            names = "、".join(p.name or p.id for p in running_processes)
            raise HTTPException(
                status_code=409,
                detail=f"无法删除游戏：关联流程 [{names}] 正在运行中，请先停止后再删除",
            )
    ok = config_manager.delete_game(game_id, delete_tools=delete_tools)
    return {"success": ok}


@router.get("/api/games/icon")
def get_game_executable_icon(path: str = "", package: str = "", emu_dir: str = "", size: int = 64, v: str = ""):
    """从游戏路径或已缓存的 Android 包名提取并输出透明 PNG 图标"""
    games = config_manager.config.games
    tools = config_manager.list_tools()
    if (path and not is_path_within_configured_roots(path, games, tools)) or (
        emu_dir and not is_path_within_configured_roots(emu_dir, games, tools)
    ):
        raise HTTPException(status_code=403, detail="图标路径不在已配置的游戏或工具目录范围内")

    png_bytes = resolve_game_icon_png(
        exec_path=path,
        package_name=package,
        size=size,
    )
    if not png_bytes:
        raise HTTPException(status_code=404, detail="未找到目标文件或无法提取图标")
    return Response(
        content=png_bytes,
        media_type="image/png",
        headers=build_icon_cache_headers(v, max_age_seconds=60),
    )


@router.get("/api/emulators/packages", response_model=EmulatorPackagesResponse)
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
        err_detail = AdbHelper.get_last_error(adb_addr)
        return {
            "success": False,
            "error": err_detail or f"无法连接 ADB ({adb_addr})，请确认模拟器已开启 ADB 调试且已完成开机引导",
        }

    resolved_adb = AdbHelper.get_last_resolved_address(adb_addr)
    pkgs = AdbHelper.list_third_party_packages(resolved_adb, emu_dir_clean)
    fg = AdbHelper.get_foreground_package(resolved_adb, emu_dir_clean)
    if fg and fg in pkgs:
        pkgs = [fg] + [p for p in pkgs if p != fg]

    return {
        "success": True,
        "adb_address": resolved_adb,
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
        configured_tools=config_manager.list_tools(),
    )


@router.get("/api/games/probe-pc-launch")
def probe_pc_launch(exec_path: str = "", process_names: str = ""):
    """自查 PC 游戏引擎指纹、快捷方式参数及运行态进程脱敏命令行"""
    from gab.services.pc_launch_inspector import probe_pc_launch_profile

    procs = [p.strip() for p in (process_names or "").replace("，", ",").split(",") if p.strip()]
    return probe_pc_launch_profile(exec_path=exec_path, process_names=procs)


@router.post("/api/games/test-pc-window", dependencies=[Depends(require_local_request)])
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


@router.post("/api/games/test-emulator-window", dependencies=[Depends(require_local_request)])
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
