# -*- coding: utf-8 -*-
"""
模拟器生命周期与 ADB 应用调度 (Emulator Env Lifecycle)
负责：
1. 模拟器实例启动、系统引导探测 (sys.boot_completed)、宿主机窗口校准与包名拉起重试
2. 模拟器/非模拟器残留进程统一清理及 ADB 单独强停应用
"""

import os
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from gab.core.models import GameEntry, ResolvedProcess, WindowControlConfig
from gab.services.adb_helper import AdbHelper
from gab.services.emulator_driver import emulator_driver_manager
from gab.services.pc_game_launcher import IMAGE_EXTS, SHORTCUT_EXTS, GameLaunchError
from gab.services.pc_launch_inspector import should_apply_window_control
from gab.services.process_monitor import KNOWN_EMULATOR_EXES, process_monitor_service


def ensure_package_launched(
    emu_dir: str,
    emu_idx: int,
    adb_addr: str,
    pkg: str,
    label: str,
    emit_log: Optional[Callable[[str], None]] = None,
    max_attempts: int = 3,
) -> bool:
    """统一拉起模拟器内部游戏包名并复核进程存活（带重试与驱动原生 CLI 兜底）"""
    if not pkg:
        return False
    driver = emulator_driver_manager.get_driver(emu_dir) if emu_dir else None

    for attempt in range(1, max_attempts + 1):
        if adb_addr and AdbHelper.ensure_connected(adb_addr, emu_dir):
            if AdbHelper.is_package_running(adb_addr, pkg, emu_dir):
                return True
            launched = AdbHelper.launch_package(adb_addr, pkg, emu_dir)
            if not launched and driver:
                launched = driver.launch_app(emu_idx, pkg)
        elif driver:
            launched = driver.launch_app(emu_idx, pkg)
        else:
            launched = False

        if launched:
            process_monitor_service.invalidate_adb_cache(pkg)
            for _ in range(3):
                time.sleep(1.5)
                if adb_addr and AdbHelper.is_package_running(adb_addr, pkg, emu_dir):
                    if emit_log:
                        emit_log(f"[{label}] 已确认模拟器内游戏 {pkg} 成功启动 (实例 #{emu_idx})")
                    return True
        if attempt < max_attempts:
            time.sleep(2.0)

    if emit_log:
        emit_log(f"[{label}] 尝试拉起模拟器内游戏 {pkg} 未检测到存活进程，请检查包名或 ADB 连接 ({adb_addr})")
    return False


def apply_emulator_host_calibration(
    game: Optional[GameEntry],
    emu_dir: str,
    emu_idx: int,
    is_automation: bool,
    wait_sec: float,
    emit_log: Optional[Callable[[str], None]] = None,
    window_control: Optional[WindowControlConfig] = None,
) -> None:
    """按配置应用模拟器宿主桌面窗口的显示器、位置、尺寸与显示状态校准"""
    if game is None:
        return
    win_cfg = window_control if window_control is not None else getattr(game, "window_control", None)
    if not should_apply_window_control(win_cfg, is_automation=is_automation) or win_cfg is None:
        return
    if not win_cfg.win32_enforce and win_cfg.post_launch_state == "normal":
        return

    from gab.services.emulator_window_inspector import apply_emulator_host_window

    cal = apply_emulator_host_window(
        emu_dir=emu_dir,
        index=emu_idx,
        win_cfg=win_cfg,
        game_name=game.name or "",
        process_names=list(getattr(game, "game_process_names", []) or []),
        is_automation=is_automation,
        wait_sec=wait_sec,
    )
    if emit_log and cal.get("found"):
        after = cal.get("after") or {}
        if cal.get("degraded"):
            emit_log(f"[{game.name}] 模拟器窗口校准降级: {cal.get('reason')}")
        elif cal.get("applied"):
            emit_log(
                f"[{game.name}] 已校准模拟器宿主窗口: {after.get('window_w', 0)}×{after.get('window_h', 0)} "
                f"@ ({after.get('window_x', 0)}, {after.get('window_y', 0)})"
            )


def close_emulator_dir(
    emulator_dir: str,
    index: int = 0,
    emit_log: Optional[Callable[[str], None]] = None,
) -> None:
    """通过模拟器多开驱动优雅退出指定索引实例"""
    if not emulator_dir or not os.path.exists(emulator_dir):
        return
    driver = emulator_driver_manager.get_driver(emulator_dir)
    if not driver:
        return
    if emit_log:
        emit_log(f"正在关闭模拟器 ({driver.driver_name} Index={index}) 以释放内存与显存资源...")
    ok = emulator_driver_manager.quit_instance(emulator_dir, index)
    if not ok and emit_log:
        emit_log(f"关闭模拟器 ({driver.driver_name} Index={index}) 未成功响应")


def stop_android_package_via_adb(
    emu_dir: str,
    emu_idx: int,
    pkg: str,
    custom_adb: str = "",
) -> bool:
    """通过 ADB 单独关闭模拟器内指定包名应用，保留模拟器本身运行"""
    if not pkg or not emu_dir:
        return False
    adb_addr = emulator_driver_manager.resolve_adb_address(emu_dir, emu_idx, custom_adb)
    return bool(adb_addr and AdbHelper.force_stop_package(adb_addr, pkg, emu_dir))


def filter_non_emulator_procs(game_procs: List[str]) -> List[str]:
    """过滤出非模拟器宿主进程的名称列表"""
    return [p for p in game_procs if p.lower() not in KNOWN_EMULATOR_EXES]


def terminate_emulator_and_procs(
    is_emu: bool,
    emu_dir: str,
    emu_idx: int,
    game_procs: List[str],
    *,
    terminate_fn: Callable[[int, Optional[List[str]]], None],
    emit_log: Optional[Callable[[str], None]] = None,
    close_emu_fn: Callable[..., None] = close_emulator_dir,
) -> None:
    """统一关闭模拟器实例并清理相关宿主/游戏进程"""
    if is_emu and emu_dir:
        close_emu_fn(emu_dir, emu_idx, emit_log=emit_log)
        non_emu_procs = filter_non_emulator_procs(game_procs)
        if non_emu_procs:
            terminate_fn(0, non_emu_procs)
    elif game_procs:
        terminate_fn(0, game_procs)


def launch_emulator_game_entry(
    game: GameEntry,
    *,
    launch_exec_fn: Callable[..., Dict[str, Any]],
    emit_log: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    """从游戏一级条目直接拉起关联模拟器或快捷方式回退"""
    exec_path = (game.game_exec_path or "").strip()
    emu_dir = (game.emulator_dir or "").strip()
    emu_idx = getattr(game, "emulator_index", 0) or 0
    ext = Path(exec_path).suffix.lower() if exec_path else ""
    win_cfg = getattr(game, "window_control", None)

    driver = emulator_driver_manager.get_driver(emu_dir) if emu_dir else None
    if driver:
        running = driver.is_running(emu_idx)
        pkg = (getattr(game, "android_package", "") or "").strip()
        adb_addr = emulator_driver_manager.resolve_adb_address(
            emu_dir, emu_idx, getattr(game, "adb_address", "")
        )
        if running:
            apply_emulator_host_calibration(
                game, emu_dir, emu_idx, is_automation=False, wait_sec=1.5, emit_log=emit_log
            )
            if pkg:
                if adb_addr and AdbHelper.ensure_connected(adb_addr, emu_dir) and AdbHelper.is_package_running(adb_addr, pkg, emu_dir):
                    return {
                        "success": True,
                        "already_running": True,
                        "mode": "emulator",
                        "message": f"【{game.name}】模拟器实例 #{emu_idx} 与游戏 {pkg} 已在运行中",
                    }
                ok_pkg = ensure_package_launched(
                    emu_dir, emu_idx, adb_addr, pkg, game.name, emit_log=emit_log, max_attempts=2
                )
                if ok_pkg:
                    return {
                        "success": True,
                        "already_running": False,
                        "mode": "emulator",
                        "message": f"已在【{game.name}】模拟器实例 #{emu_idx} 中启动游戏",
                    }
                raise GameLaunchError(
                    f"模拟器实例 #{emu_idx} 已运行，但未能拉起游戏 {pkg}，请检查 ADB 连接或包名是否正确",
                    status_code=500,
                )
            return {
                "success": True,
                "already_running": True,
                "mode": "emulator",
                "message": f"【{game.name}】关联模拟器 ({driver.driver_name} 实例 #{emu_idx}) 已在运行中",
            }

        from gab.services.emulator_window_inspector import apply_emulator_prelaunch_config

        apply_emulator_prelaunch_config(
            emu_dir, emu_idx, win_cfg, is_automation=False, emit_log=emit_log
        )
        if emulator_driver_manager.launch_instance(emu_dir, emu_idx):
            if emit_log:
                emit_log(f"[{game.name}] 已通过 {driver.driver_name} 驱动启动模拟器 (实例 #{emu_idx})")

            def _post_launch_emulator_work() -> None:
                apply_emulator_host_calibration(
                    game, emu_dir, emu_idx, is_automation=False, wait_sec=12.0, emit_log=emit_log
                )
                if pkg and adb_addr:
                    deadline = time.time() + 75.0
                    while time.time() < deadline:
                        time.sleep(2.5)
                        if adb_addr and AdbHelper.is_boot_completed(adb_addr, emu_dir):
                            # 引导完成后额外缓冲 2 秒并复核一次宿主窗口，防止引导期桌面框架回弹
                            time.sleep(2.0)
                            apply_emulator_host_calibration(
                                game, emu_dir, emu_idx, is_automation=False, wait_sec=1.5, emit_log=None
                            )
                            ensure_package_launched(
                                emu_dir, emu_idx, adb_addr, pkg, game.name, emit_log=emit_log, max_attempts=3
                            )
                            return
                    if emit_log:
                        emit_log(f"[{game.name}] 等待模拟器引导超时，未能自动拉起 {pkg}")

            if (pkg and adb_addr) or (
                should_apply_window_control(win_cfg, is_automation=False)
                and win_cfg is not None
                and (win_cfg.win32_enforce or win_cfg.post_launch_state != "normal")
            ):
                threading.Thread(target=_post_launch_emulator_work, daemon=True).start()
            return {
                "success": True,
                "already_running": False,
                "mode": "emulator",
                "message": (
                    f"正在启动【{game.name}】模拟器 (实例 #{emu_idx})，就绪后将自动进入 {pkg}"
                    if pkg else f"正在启动【{game.name}】关联模拟器 (实例 #{emu_idx})"
                ),
            }
        raise GameLaunchError(f"通过 {driver.driver_name} 启动模拟器失败", status_code=500)

    if exec_path and ext in SHORTCUT_EXTS and os.path.exists(exec_path):
        try:
            return launch_exec_fn(exec_path, game.name, emit_log=emit_log)
        except Exception as e:
            raise GameLaunchError(f"启动快捷方式失败: {e}", status_code=500)

    if exec_path and ext not in IMAGE_EXTS and os.path.exists(exec_path):
        try:
            return launch_exec_fn(exec_path, game.name, emit_log=emit_log)
        except Exception as e:
            raise GameLaunchError(f"启动游戏失败: {e}", status_code=500)

    raise GameLaunchError(
        "未找到可启动的模拟器或游戏程序，请在「编辑游戏」中检查模拟器目录或游戏路径",
        status_code=400,
    )


def ensure_emulator_ready(
    policy: Dict[str, Any],
    tool: ResolvedProcess,
    wait_sec: int,
    game: Optional[GameEntry],
    ctx: Any,
    *,
    emit_log: Callable[[str, str], None],
    interruptible_sleep: Callable[[Any, float], bool],
    window_control: Optional[WindowControlConfig] = None,
) -> None:
    """检测并拉起关联模拟器 (统一通过多开驱动 + ADB sys.boot_completed 检测就绪)"""
    emu_dir = policy.get("emu_dir", "")
    emu_idx = int(policy.get("emu_index", 0) or 0)
    if not emu_dir or not os.path.exists(emu_dir):
        return

    driver = emulator_driver_manager.get_driver(emu_dir)
    if not driver:
        emit_log(f"未在目录 {emu_dir} 识别到可启动的模拟器主程序或控制台。", tool.id)
        return

    buf_sec = max(3, min(180, wait_sec or 8))
    custom_adb = getattr(game, "adb_address", "") if game else ""
    adb_addr = emulator_driver_manager.resolve_adb_address(emu_dir, emu_idx, custom_adb)
    pkg = (getattr(game, "android_package", "") or "").strip() if game else ""
    win_cfg = window_control if window_control is not None else (getattr(game, "window_control", None) if game else None)

    running = driver.is_running(emu_idx)
    if running:
        emit_log(f"检测到模拟器 ({driver.driver_name} Index={emu_idx}) 已在运行中。", tool.id)
        apply_emulator_host_calibration(
            game,
            emu_dir,
            emu_idx,
            is_automation=True,
            wait_sec=2.0,
            emit_log=lambda m: emit_log(m, tool.id),
            window_control=win_cfg,
        )
    else:
        from gab.services.emulator_window_inspector import apply_emulator_prelaunch_config

        apply_emulator_prelaunch_config(
            emu_dir,
            emu_idx,
            win_cfg,
            is_automation=True,
            emit_log=lambda m: emit_log(m, tool.id),
        )
        emit_log(f"正在自动启动关联模拟器: {driver.driver_name} (Index={emu_idx}) ...", tool.id)
        if not emulator_driver_manager.launch_instance(emu_dir, emu_idx):
            emit_log(f"自动启动模拟器 ({driver.driver_name}) 失败。", tool.id)
            return

        for _ in range(22):
            if not interruptible_sleep(ctx, 2.0):
                return
            if driver.is_running(emu_idx):
                break

        boot_ok = False
        if adb_addr and AdbHelper.resolve_adb_executable(emu_dir):
            emit_log(f"模拟器实例已拉起，正在探测系统引导与 ADB ({adb_addr})...", tool.id)
            boot_deadline = time.time() + max(25.0, float(buf_sec))
            while time.time() < boot_deadline:
                if not interruptible_sleep(ctx, 2.0):
                    return
                if AdbHelper.is_boot_completed(adb_addr, emu_dir):
                    boot_ok = True
                    emit_log(f"模拟器 Android 系统引导完成 (ADB: {adb_addr})。", tool.id)
                    break
        if not boot_ok:
            emit_log(f"等待模拟器与 ADB 端口稳定缓冲 ({buf_sec}秒)...", tool.id)
            if not interruptible_sleep(ctx, float(buf_sec)):
                return

        apply_emulator_host_calibration(
            game,
            emu_dir,
            emu_idx,
            is_automation=True,
            wait_sec=4.0,
            emit_log=lambda m: emit_log(m, tool.id),
            window_control=win_cfg,
        )

    if pkg:
        label = game.name if game else tool.name
        ensure_package_launched(
            emu_dir,
            emu_idx,
            adb_addr,
            pkg,
            label,
            emit_log=lambda m: emit_log(m, tool.id),
            max_attempts=3,
        )
