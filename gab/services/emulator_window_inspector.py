# -*- coding: utf-8 -*-
"""
模拟器参数自查与宿主窗口校准服务 (Emulator Window Inspector & Control)
负责：
1. PE 安全校验后探测本地模拟器控制台 CLI (--help) 实际能力（分辨率同步 / 锁窗 / 查询）
2. 在冷启动前写入安卓内部画面分辨率、DPI 与锁定窗口策略（运行中不强杀，给出明确提示）
3. 精确按实例索引隔离宿主 PID / HWND，复用 WindowManager 完成跨显示器与坐标定位
"""

import ctypes
import os
import re
import subprocess
import time
from typing import Any, Callable, Dict, List, Optional

from gab.core.models import GameEntry, WindowControlConfig
from gab.core.win_utils import NO_WINDOW_FLAGS, decode_console_bytes, is_gui_executable
from gab.services.emulator_driver import (
    BaseEmulatorDriver,
    BlueStacksDriver,
    LDPlayerDriver,
    MEmuDriver,
    MuMu12Driver,
    NoxDriver,
    emulator_driver_manager,
)
from gab.services.pc_launch_inspector import should_apply_window_control
from gab.services.window_manager import window_manager

_DRIVER_LABELS: Dict[str, str] = {
    "ldplayer": "雷电模拟器 (LDPlayer)",
    "mumu12": "MuMu 模拟器 12",
    "nox": "夜神模拟器 (Nox)",
    "memu": "逍遥模拟器 (MEmu)",
    "bluestacks": "BlueStacks (蓝叠模拟器)",
    "generic": "通用模拟器 (无专用 CLI)",
}


def infer_recommended_dpi(width: int, height: int, explicit_dpi: int = 0) -> int:
    """推导安卓合理 DPI；显式配置 >0 时直接保留"""
    if explicit_dpi > 0:
        return explicit_dpi
    short_edge = min(max(0, width), max(0, height))
    if short_edge <= 0:
        return 240
    if short_edge <= 720:
        return 240
    if short_edge <= 900:
        return 240
    return 280


def resolve_driver_console_exe(driver: Optional[BaseEmulatorDriver]) -> str:
    """提取驱动关联的控制台 CLI 可执行文件路径（通用回退驱动返回空）"""
    if isinstance(driver, (LDPlayerDriver, NoxDriver)):
        return driver.console_exe
    if isinstance(driver, MuMu12Driver):
        return driver.manager_exe
    if isinstance(driver, MEmuDriver):
        return driver.memuc_exe
    return ""


def _read_cui_help_text(console_exe: str) -> str:
    """在确认 PE 子系统非 GUI 后，安全读取控制台帮助文本"""
    if not console_exe or not os.path.isfile(console_exe):
        return ""
    if is_gui_executable(console_exe):
        return ""
    for args in ([console_exe, "--help"], [console_exe, "-h"], [console_exe]):
        try:
            res = subprocess.run(
                args,
                capture_output=True,
                timeout=4,
                creationflags=NO_WINDOW_FLAGS,
            )
            txt = decode_console_bytes((res.stdout or b"") + (res.stderr or b"")).strip()
            if txt:
                return txt
        except Exception:
            continue
    return ""


def probe_emulator_console_capabilities(driver: Optional[BaseEmulatorDriver]) -> Dict[str, Any]:
    """探测模拟器控制台 CLI 与桌面窗口控制能力"""
    if driver is None:
        return {
            "detected": False,
            "driver_name": "none",
            "driver_label": "未识别模拟器",
            "console_exe": "",
            "console_verified": False,
            "supports_android_resolution": False,
            "supports_read_resolution": False,
            "supports_lock_window": False,
            "supports_host_win32": True,
            "warnings": ["未在模拟器目录识别到受支持的控制台工具，请确认「模拟器目录」填写正确。"],
        }

    drv_name = getattr(driver, "driver_name", "generic") or "generic"
    drv_label = _DRIVER_LABELS.get(drv_name, drv_name)
    console_exe = resolve_driver_console_exe(driver)
    help_text = _read_cui_help_text(console_exe).lower() if console_exe else ""

    supports_res = False
    supports_read = False
    supports_lock = False
    warnings: List[str] = []

    if drv_name == "ldplayer":
        if help_text:
            supports_res = "modify" in help_text and "--resolution" in help_text
            supports_lock = "modify" in help_text and "--lockwindow" in help_text
            supports_read = "list2" in help_text
        else:
            warnings.append("未能读取到 ldconsole.exe --help 输出，无法确认当前版本参数支持。")
    elif drv_name == "mumu12":
        if help_text:
            supports_res = "setting" in help_text
            supports_read = "info" in help_text or "setting" in help_text
            supports_lock = "setting" in help_text
        else:
            warnings.append("未能读取到 MuMuManager.exe 帮助输出，冷启动前分辨率写入可能受版本影响。")
    elif drv_name == "nox":
        if help_text:
            supports_res = "modify" in help_text and "-resolution" in help_text
            supports_read = "list" in help_text
        else:
            warnings.append("未能读取到 NoxConsole.exe 帮助输出。")
    elif drv_name == "memu":
        if help_text:
            supports_res = "setconfigex" in help_text
        else:
            warnings.append("未能读取到 memuc.exe 帮助输出。")
    elif isinstance(driver, BlueStacksDriver):
        conf_path = driver.resolve_config_path()
        if conf_path:
            supports_res = True
            supports_read = True
        else:
            warnings.append("未找到 bluestacks.conf 配置文件，仅支持桌面 Win32 窗口校准。")
    else:
        warnings.append("当前目录仅命中通用主程序，不支持 CLI 修改安卓内部分辨率；桌面位置与显示器校准仍可通过 Win32 生效。")

    return {
        "detected": True,
        "driver_name": drv_name,
        "driver_label": drv_label,
        "console_exe": console_exe,
        "console_verified": bool(help_text) or (isinstance(driver, BlueStacksDriver) and bool(driver.resolve_config_path())),
        "supports_android_resolution": supports_res,
        "supports_read_resolution": supports_read,
        "supports_lock_window": supports_lock,
        "supports_host_win32": True,
        "warnings": warnings,
    }


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        return int(str(val).strip())
    except (TypeError, ValueError):
        return default


def _is_valid_hwnd(hwnd: int) -> bool:
    if hwnd <= 0 or os.name != "nt":
        return False
    try:
        return bool(ctypes.windll.user32.IsWindow(hwnd))
    except Exception:
        return False


def _filter_driver_pids_for_index(driver: BaseEmulatorDriver, index: int) -> List[int]:
    """按实例索引隔离宿主机 PID，优先返回对应索引的主窗口进程"""
    pid_map = driver.get_running_pids() or {}
    if not pid_map:
        return []

    idx_token = f"#{index} "
    matched_main: List[int] = []
    matched_other: List[int] = []
    for pid, label in pid_map.items():
        if idx_token in label:
            if "主窗口" in label:
                matched_main.append(pid)
            else:
                matched_other.append(pid)
    if matched_main or matched_other:
        return matched_main + matched_other

    # 对不支持按索引打标的驱动（如 GenericEmulatorDriver），返回全部驱动 PID
    return [p for p in pid_map.keys() if p > 0]


def _query_mumu_setting(manager_exe: str, index: int, key: str) -> str:
    """安全读取 MuMuManager.exe 单个配置键值"""
    if not manager_exe or not os.path.isfile(manager_exe) or is_gui_executable(manager_exe):
        return ""
    try:
        res = subprocess.run(
            [manager_exe, "setting", "-v", str(index), "-k", key],
            capture_output=True,
            timeout=4,
            creationflags=NO_WINDOW_FLAGS,
        )
        if res.returncode != 0:
            return ""
        raw = decode_console_bytes(res.stdout or b"").strip()
        if raw.startswith("{"):
            import json

            parsed = json.loads(raw)
            if isinstance(parsed, dict) and key in parsed:
                return str(parsed[key])
        m = re.search(r"([0-9]+)", raw)
        return m.group(1) if m else raw
    except Exception:
        return ""


def _resolve_mumu_resolution_keys(manager_exe: str, index: int) -> tuple[str, str]:
    """按实际安装版本探测 MuMu12 宽高配置键名，避免盲猜不兼容版本"""
    for w_key, h_key in (
        ("resolution_width.custom", "resolution_height.custom"),
        ("resolution_width", "resolution_height"),
    ):
        if _query_mumu_setting(manager_exe, index, w_key):
            return w_key, h_key
    return ("resolution_width.custom", "resolution_height.custom")


def inspect_emulator_instance_window(
    emu_dir: str,
    index: int = 0,
    process_names: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """读取模拟器实例运行态、安卓分辨率与宿主桌面窗口指标"""
    emu_clean = (emu_dir or "").strip()
    driver = emulator_driver_manager.get_driver(emu_clean) if emu_clean else None
    result: Dict[str, Any] = {
        "driver_name": getattr(driver, "driver_name", "none") if driver else "none",
        "index": index,
        "instance_name": "",
        "is_running": False,
        "pid": 0,
        "top_hwnd": 0,
        "android_width": 0,
        "android_height": 0,
        "android_dpi": 0,
        "window": {},
    }
    if not driver:
        return result

    running = driver.is_running(index)
    result["is_running"] = bool(running)

    if isinstance(driver, LDPlayerDriver) and os.path.isfile(driver.console_exe) and not is_gui_executable(driver.console_exe):
        try:
            out = subprocess.check_output(
                [driver.console_exe, "list2"],
                timeout=4,
                creationflags=NO_WINDOW_FLAGS,
            )
            for line in decode_console_bytes(out).splitlines():
                cols = [c.strip() for c in line.split(",")]
                if len(cols) >= 7 and cols[0].isdigit() and int(cols[0]) == index:
                    result["instance_name"] = cols[1]
                    top_hwnd = _safe_int(cols[2])
                    pid = _safe_int(cols[5])
                    if top_hwnd > 0:
                        result["top_hwnd"] = top_hwnd
                    if pid > 0:
                        result["pid"] = pid
                        result["is_running"] = True
                    if len(cols) >= 10:
                        result["android_width"] = max(0, _safe_int(cols[7]))
                        result["android_height"] = max(0, _safe_int(cols[8]))
                        result["android_dpi"] = max(0, _safe_int(cols[9]))
                    break
        except Exception:
            pass
    elif isinstance(driver, MuMu12Driver):
        info = driver._query_info(index)
        if isinstance(info, dict):
            result["instance_name"] = str(info.get("name") or "")
            if _safe_int(info.get("pid")) > 0:
                result["pid"] = _safe_int(info.get("pid"))
            for wnd_key in ("main_wnd", "render_wnd", "hwnd"):
                wnd_val = _safe_int(info.get(wnd_key))
                if wnd_val > 0:
                    result["top_hwnd"] = wnd_val
                    break
        w_key, h_key = _resolve_mumu_resolution_keys(driver.manager_exe, index)
        w_val = _safe_int(_query_mumu_setting(driver.manager_exe, index, w_key))
        h_val = _safe_int(_query_mumu_setting(driver.manager_exe, index, h_key))
        dpi_val = _safe_int(_query_mumu_setting(driver.manager_exe, index, "resolution_dpi"))
        if w_val > 0 and h_val > 0:
            result["android_width"] = w_val
            result["android_height"] = h_val
            if dpi_val > 0:
                result["android_dpi"] = dpi_val
    elif isinstance(driver, NoxDriver) and os.path.isfile(driver.console_exe) and not is_gui_executable(driver.console_exe):
        try:
            out = subprocess.check_output(
                [driver.console_exe, "list"],
                timeout=4,
                creationflags=NO_WINDOW_FLAGS,
            )
            for line in decode_console_bytes(out).splitlines():
                cols = [c.strip() for c in line.split(",")]
                if len(cols) >= 6 and cols[0].isdigit() and int(cols[0]) == index:
                    result["instance_name"] = cols[1]
                    top_hwnd = _safe_int(cols[2])
                    pid = _safe_int(cols[5])
                    if top_hwnd > 0:
                        result["top_hwnd"] = top_hwnd
                    if pid > 0:
                        result["pid"] = pid
                        result["is_running"] = True
                    break
        except Exception:
            pass
    elif isinstance(driver, BlueStacksDriver):
        inst_cfg = driver.resolve_instance(index)
        if inst_cfg:
            result["instance_name"] = inst_cfg.get("display_name") or inst_cfg.get("id") or ""
            result["android_width"] = max(0, _safe_int(inst_cfg.get("fb_width")))
            result["android_height"] = max(0, _safe_int(inst_cfg.get("fb_height")))
            result["android_dpi"] = max(0, _safe_int(inst_cfg.get("dpi")))

    top_hwnd = int(result["top_hwnd"] or 0)
    if _is_valid_hwnd(top_hwnd):
        win_info = window_manager.inspect_window(top_hwnd)
        if win_info:
            result["window"] = win_info
            return result

    seed_pids: List[int] = [int(result["pid"])] if int(result["pid"] or 0) > 0 else []
    if not seed_pids:
        seed_pids = _filter_driver_pids_for_index(driver, index)
    all_pids = window_manager.collect_pids_for_game(seed_pids=seed_pids or None, process_names=process_names)
    if all_pids:
        cands = window_manager.find_windows_for_pids(all_pids)
        for cand in cands:
            info = window_manager.inspect_window(int(cand["hwnd"]))
            if info and (info.get("is_minimized") or (info.get("client_w", 0) >= 240 and info.get("client_h", 0) >= 180)):
                result["window"] = info
                result["top_hwnd"] = int(info.get("hwnd") or 0)
                if not result["pid"]:
                    result["pid"] = int(cand.get("pid") or 0)
                break
    return result


def probe_emulator_window_profile(
    emu_dir: str,
    index: int = 0,
    process_names: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """自查模拟器控制台能力、当前实例安卓分辨率及桌面窗口实时矩形"""
    emu_clean = (emu_dir or "").strip()
    if not emu_clean or not os.path.isdir(emu_clean):
        return {"success": False, "error": "请先在「编辑游戏」中配置有效的模拟器安装目录"}

    driver = emulator_driver_manager.get_driver(emu_clean)
    caps = probe_emulator_console_capabilities(driver)
    inst = inspect_emulator_instance_window(emu_clean, index=index, process_names=process_names)
    return {
        "success": True,
        "capabilities": caps,
        "instance": inst,
    }


def apply_emulator_prelaunch_config(
    emu_dir: str,
    index: int,
    win_cfg: Optional[WindowControlConfig],
    is_automation: bool,
    emit_log: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    """在模拟器冷启动前写入安卓分辨率/DPI/锁窗配置；若运行中则安全跳过并提示"""
    if not should_apply_window_control(win_cfg, is_automation=is_automation) or win_cfg is None:
        return {"applied": False, "skipped": True, "reason": "未在当前启动场景启用窗口控制"}

    sync_res = win_cfg.emu_sync_resolution
    target_w = win_cfg.emu_android_width
    target_h = win_cfg.emu_android_height
    target_dpi = infer_recommended_dpi(target_w, target_h, win_cfg.emu_android_dpi)
    lock_mode = (win_cfg.emu_lock_window or "keep").strip().lower()

    want_res = sync_res and target_w > 0 and target_h > 0
    want_lock = lock_mode in ("lock", "unlock")
    if not want_res and not want_lock:
        return {"applied": False, "skipped": False}

    driver = emulator_driver_manager.get_driver(emu_dir)
    if not driver:
        return {"applied": False, "supported": False, "reason": "未识别到有效的模拟器多开驱动"}

    caps = probe_emulator_console_capabilities(driver)
    inst = inspect_emulator_instance_window(emu_dir, index=index)
    if inst.get("is_running"):
        cur_w = int(inst.get("android_width") or 0)
        cur_h = int(inst.get("android_height") or 0)
        if want_res and (cur_w != target_w or cur_h != target_h):
            msg = f"模拟器实例 #{index} 正在运行中（当前 {cur_w}×{cur_h}），安卓分辨率需关闭并重新冷启动后才可写入 {target_w}×{target_h}"
            if emit_log:
                emit_log(msg)
            return {"applied": False, "skipped_running": True, "reason": msg}
        return {"applied": False, "skipped_running": True, "already_matched": True}

    drv_name = caps.get("driver_name", "generic")
    if drv_name == "ldplayer" and isinstance(driver, LDPlayerDriver):
        if not caps.get("supports_android_resolution") and want_res:
            return {"applied": False, "supported": False, "reason": "当前雷电控制台未确认 --resolution 参数"}
        cmd = [driver.console_exe, "modify", "--index", str(index)]
        if want_res:
            cmd.extend(["--resolution", f"{target_w},{target_h},{target_dpi}"])
        if lock_mode == "lock" and caps.get("supports_lock_window"):
            cmd.extend(["--lockwindow", "1"])
        elif lock_mode == "unlock" and caps.get("supports_lock_window"):
            cmd.extend(["--lockwindow", "0"])
        if len(cmd) <= 4:
            return {"applied": False, "supported": False, "reason": "当前雷电版本未提供对应修改参数"}
        try:
            res = subprocess.run(cmd, cwd=emu_dir, capture_output=True, timeout=8, creationflags=NO_WINDOW_FLAGS)
            ok = res.returncode == 0
            if ok and emit_log:
                note_parts = []
                if want_res:
                    note_parts.append(f"分辨率 {target_w}×{target_h} @ {target_dpi} DPI")
                if want_lock and caps.get("supports_lock_window"):
                    note_parts.append("锁定窗口大小" if lock_mode == "lock" else "允许缩放窗口")
                emit_log(f"已于冷启动前写入雷电实例 #{index} 参数: {' · '.join(note_parts)}")
            return {"applied": ok, "supported": True, "reason": "" if ok else "ldconsole modify 返回非零状态"}
        except Exception as e:
            return {"applied": False, "supported": True, "reason": f"执行 ldconsole modify 失败: {e}"}

    if drv_name == "mumu12" and isinstance(driver, MuMu12Driver) and caps.get("supports_android_resolution"):
        cmds: List[List[str]] = []
        if want_res:
            w_key, h_key = _resolve_mumu_resolution_keys(driver.manager_exe, index)
            if w_key.endswith(".custom"):
                cmds.append([driver.manager_exe, "setting", "-v", str(index), "-k", "resolution_mode", "-val", "tablet.1"])
            cmds.append([driver.manager_exe, "setting", "-v", str(index), "-k", w_key, "-val", str(target_w)])
            cmds.append([driver.manager_exe, "setting", "-v", str(index), "-k", h_key, "-val", str(target_h)])
            if getattr(win_cfg, "emu_android_dpi", 0) > 0:
                cmds.append([driver.manager_exe, "setting", "-v", str(index), "-k", "resolution_dpi", "-val", str(target_dpi)])
        if lock_mode == "lock":
            cmds.append([driver.manager_exe, "setting", "-v", str(index), "-k", "window_size_fixed", "-val", "true"])
        elif lock_mode == "unlock":
            cmds.append([driver.manager_exe, "setting", "-v", str(index), "-k", "window_size_fixed", "-val", "false"])
        applied_any = False
        for cmd in cmds:
            try:
                res = subprocess.run(cmd, capture_output=True, timeout=6, creationflags=NO_WINDOW_FLAGS)
                if res.returncode == 0:
                    applied_any = True
            except Exception:
                pass
        if applied_any and emit_log:
            emit_log(f"已于冷启动前通过 MuMuManager 写入实例 #{index} 配置")
        return {"applied": applied_any, "supported": True, "reason": "" if applied_any else "MuMuManager setting 写入未成功"}

    if drv_name == "nox" and isinstance(driver, NoxDriver) and want_res and caps.get("supports_android_resolution"):
        try:
            res = subprocess.run(
                [driver.console_exe, "modify", f"-index:{index}", f"-resolution:{target_w},{target_h},{target_dpi}"],
                cwd=emu_dir,
                capture_output=True,
                timeout=8,
                creationflags=NO_WINDOW_FLAGS,
            )
            ok = res.returncode == 0
            if ok and emit_log:
                emit_log(f"已于冷启动前写入夜神实例 #{index} 分辨率: {target_w}×{target_h} @ {target_dpi} DPI")
            return {"applied": ok, "supported": True}
        except Exception as e:
            return {"applied": False, "supported": True, "reason": f"执行 NoxConsole modify 失败: {e}"}

    if drv_name == "memu" and isinstance(driver, MEmuDriver) and want_res and caps.get("supports_android_resolution"):
        try:
            res = subprocess.run(
                [driver.memuc_exe, "setconfigex", "-i", str(index), "custom_resolution", f"{target_w} {target_h} {target_dpi}"],
                cwd=emu_dir,
                capture_output=True,
                timeout=8,
                creationflags=NO_WINDOW_FLAGS,
            )
            ok = res.returncode == 0
            if ok and emit_log:
                emit_log(f"已于冷启动前写入逍遥实例 #{index} 分辨率: {target_w}×{target_h} @ {target_dpi} DPI")
            return {"applied": ok, "supported": True}
        except Exception as e:
            return {"applied": False, "supported": True, "reason": f"执行 memuc setconfigex 失败: {e}"}

    if drv_name == "bluestacks" and isinstance(driver, BlueStacksDriver) and want_res:
        if not caps.get("supports_android_resolution"):
            return {"applied": False, "supported": False, "reason": "未找到 bluestacks.conf 配置文件"}
        ok, err_reason = driver.set_instance_resolution(index, target_w, target_h, target_dpi)
        if ok and emit_log:
            emit_log(f"已于冷启动前写入 BlueStacks 实例 #{index} 分辨率: {target_w}×{target_h} @ {target_dpi} DPI")
        return {"applied": ok, "supported": True, "reason": err_reason}

    return {"applied": False, "supported": False, "reason": f"{caps.get('driver_label', drv_name)} 暂不支持通过 CLI 同步内部分辨率"}


def apply_emulator_host_window(
    emu_dir: str,
    index: int,
    win_cfg: Optional[WindowControlConfig],
    game_name: str = "",
    process_names: Optional[List[str]] = None,
    is_automation: bool = True,
    wait_sec: float = 0.0,
) -> Dict[str, Any]:
    """定位指定模拟器实例的 Windows 宿主 HWND 并执行显示器、坐标、尺寸与显示状态校准"""
    if not should_apply_window_control(win_cfg, is_automation=is_automation) or win_cfg is None:
        return {"success": True, "found": False, "applied": False, "skipped": True}
    if not win_cfg.win32_enforce and win_cfg.post_launch_state == "normal":
        return {"success": True, "found": False, "applied": False, "skipped": True}

    deadline = time.time() + max(0.0, float(wait_sec or 0.0))
    driver = emulator_driver_manager.get_driver(emu_dir) if emu_dir else None
    seed_pids: List[int] = []

    while True:
        inst = inspect_emulator_instance_window(emu_dir, index=index, process_names=process_names)
        if int(inst.get("pid") or 0) > 0:
            seed_pids = [int(inst["pid"])]
        elif driver:
            seed_pids = _filter_driver_pids_for_index(driver, index)
        if inst.get("window") or time.time() >= deadline:
            break
        time.sleep(0.4)

    # 模拟器宿主窗保留原生边框与工具栏，不剥离 GWL_STYLE，避免破坏 Qt/Win32 控件
    safe_host_cfg = win_cfg.model_copy(update={"window_mode": "keep"})
    hints = [inst.get("instance_name")] if inst.get("instance_name") else ([game_name] if game_name else None)
    cal = window_manager.apply_window_profile(
        seed_pids=seed_pids or None,
        process_names=process_names,
        win_cfg=safe_host_cfg,
        title_hints=[h for h in (hints or []) if h],
        wait_sec=1.5 if not inst.get("window") else 0.0,
    )
    after = cal.get("after") or {}
    req_w = win_cfg.target_width
    req_h = win_cfg.target_height
    if (
        cal.get("found")
        and win_cfg.win32_enforce
        and req_w > 0
        and req_h > 0
        and (abs(int(after.get("client_w") or 0) - req_w) > 48 or abs(int(after.get("client_h") or 0) - req_h) > 48)
        and not cal.get("reason")
    ):
        cal["reason"] = "桌面尺寸与目标存在偏差（可能受模拟器「锁定窗口」或最小尺寸限制）"
    return cal


def test_emulator_window_launch(
    game: GameEntry,
    emit_log: Optional[Callable[[str], None]] = None,
) -> Dict[str, Any]:
    """使用当前模拟器窗口控制配置执行测试启动并实测返回安卓内部分辨率与宿主 HWND 状态"""
    emu_dir = (game.emulator_dir or "").strip()
    emu_idx = game.emulator_index or 0
    if not emu_dir or not os.path.isdir(emu_dir):
        return {"success": False, "error": "请先在「编辑游戏」中配置有效的模拟器安装目录"}

    driver = emulator_driver_manager.get_driver(emu_dir)
    if not driver:
        return {"success": False, "error": f"未在目录 {emu_dir} 识别到可启动的模拟器驱动"}

    win_cfg = getattr(game, "window_control", None)
    pre_res = apply_emulator_prelaunch_config(
        emu_dir,
        emu_idx,
        win_cfg,
        is_automation=True,
        emit_log=emit_log,
    )

    was_running = bool(driver.is_running(emu_idx))
    if not was_running:
        if not emulator_driver_manager.launch_instance(emu_dir, emu_idx):
            return {"success": False, "error": f"通过 {driver.driver_name} 启动实例 #{emu_idx} 失败"}
        if emit_log:
            emit_log(f"[{game.name}] 测试启动模拟器 ({driver.driver_name} 实例 #{emu_idx})...")

    proc_names = list(getattr(game, "game_process_names", []) or [])
    cal = apply_emulator_host_window(
        emu_dir,
        emu_idx,
        win_cfg,
        game_name=game.name or "",
        process_names=proc_names,
        is_automation=True,
        wait_sec=2.0 if was_running else 12.0,
    )
    inst = inspect_emulator_instance_window(emu_dir, index=emu_idx, process_names=proc_names)
    win_info = cal.get("after") or inst.get("window") or {}
    found = bool(cal.get("found") or win_info)

    aw = int(inst.get("android_width") or 0)
    ah = int(inst.get("android_height") or 0)
    adpi = int(inst.get("android_dpi") or 0)
    android_txt = f"安卓 {aw}×{ah}" + (f" ({adpi} DPI)" if adpi > 0 else "") if aw > 0 and ah > 0 else "安卓分辨率未读取"

    if found:
        ww = int(win_info.get("window_w") or 0)
        wh = int(win_info.get("window_h") or 0)
        wx = int(win_info.get("window_x") or 0)
        wy = int(win_info.get("window_y") or 0)
        note = f"{android_txt} · 宿主外框 {ww}×{wh} @ ({wx}, {wy})"
        if pre_res.get("skipped_running") and pre_res.get("reason"):
            note += f" · {pre_res['reason']}"
        elif cal.get("reason"):
            note += f" · {cal['reason']}"
    else:
        note = f"已发起启动（{android_txt}），暂未捕获到桌面窗口句柄（可能仍在冷启动加载）"

    return {
        "success": True,
        "already_running": was_running,
        "prelaunch": pre_res,
        "found": found,
        "pid": cal.get("pid") or inst.get("pid"),
        "hwnd": cal.get("hwnd") or inst.get("top_hwnd"),
        "instance": inst,
        "window": win_info,
        "applied": bool(cal.get("applied")),
        "degraded": bool(cal.get("degraded")),
        "message": note,
    }
