# -*- coding: utf-8 -*-
"""
MaaFgo 专属深度控制器 (MaaFgo & FGO Emulator Controller)
解决 MaaFgo 痛点：
1. 弥补 MaaFgo 无模拟器自启动能力：提供【雷电模拟器 + FGO 客户端】一键启动入口 (通过 ldconsole.exe launchex / runapp 与 adb am start)。
2. 解决 MaaFgo 无法直接通过启动参数指定预设任务 (tasks/preset/default.json) 的问题：
   - 自动将选定的预设序列 (如 default 日常戴冠战 / daily_event 日常活动 / battle_only 纯战斗 等) 注入 config/mxu-MaaFgo.json 活动实例（保留各任务已有的礼装/队伍 optionValues 配置）。
   - 自动写入 settings.autoStartInstanceId 与 settings.autoRunOnLaunch = true。
3. 对接 MaaFgo (MXU) 内部开始任务接口：
   - 接口 A (HTTP REST API): 对接 MaaFgo 内置 12701 端口 (/api/maa/state, /api/maa/devices, /api/maa/instances/{id}/connect, /api/maa/instances/{id}/resource/load, /api/maa/instances/{id}/tasks/start, /api/maa/instances/{id}/tasks/stop)
   - 接口 B (MXU 事件总线热键触发): 对接 MaaFgo 内部 document.addEventListener("mxu-start-tasks") 监听通道 (F10 启动 / F11 停止)
   - 接口 C (进程自启动参数): MaaFgo.exe --autostart -i "默认设置" --quit-after-run
"""

import os
import time
import json
import uuid
import subprocess
import threading
from typing import Dict, Any, Optional, List
import requests

try:
    import win32gui
    import win32con
    import win32api
    HAS_WIN32 = True
except Exception:
    HAS_WIN32 = False

from gab.core.models import ToolConfig
from gab.core.config import config_manager
from gab.services.runner import runner_service, decode_console_bytes


# FGO 各区服包名与启动 Activity 映射表 (源自 J:\leidian\MaaFgo\options\包名填写.json)
FGO_SERVER_PACKAGES: Dict[str, Dict[str, str]] = {
    "B服": {
        "package": "com.bilibili.fatego",
        "activity": "com.bilibili.fatego/.EmptyClass"
    },
    "日服": {
        "package": "com.aniplex.fategrandorder",
        "activity": "com.aniplex.fategrandorder/jp.delightworks.Fgo.player.AndroidPlugin"
    },
    "迁移服": {
        "package": "com.bilibili.uo.fatego",
        "activity": "com.bilibili.uo.fatego"
    },
    "应用宝服": {
        "package": "com.tencent.tmgp.fgo",
        "activity": "com.tencent.tmgp.fgo/com.bilibili.fatego.PermissionActivity"
    },
    "小米服": {
        "package": "com.bilibili.fgo.mi",
        "activity": "com.bilibili.fgo.mi/com.bilibili.fatego.PermissionActivity"
    },
    "9游服": {
        "package": "com.bilibili.fgo.uc",
        "activity": "com.bilibili.fgo.uc"
    },
    "4399服": {
        "package": "com.bilibili.fgo.m4399",
        "activity": "com.bilibili.fgo.m4399/com.bilibili.fatego.SplashActivity"
    },
    "vivo服": {
        "package": "com.bilibili.fgo.vivo",
        "activity": "com.bilibili.fgo.vivo/com.bilibili.fatego.PermissionActivity"
    }
}


class MaaFgoController:
    """MaaFgo 与 FGO 模拟器全链路控制器"""

    # -------------------------------------------------------------------------
    # 1. FGO 游戏与雷电模拟器一键启动 / 停止入口
    # -------------------------------------------------------------------------
    @staticmethod
    def get_emulator_and_fgo_status(emulator_dir: str = r"J:\leidian\LDPlayer14", index: int = 0) -> Dict[str, Any]:
        """查询当前雷电模拟器是否运行、ADB 设备是否在线、MaaFgo 12701 接口是否就绪"""
        ld_running = False
        ldconsole = os.path.join(emulator_dir, "ldconsole.exe") if emulator_dir else ""
        if ldconsole and os.path.exists(ldconsole):
            try:
                out = subprocess.check_output(
                    [ldconsole, "isrunning", "--index", str(index)],
                    stderr=subprocess.STDOUT,
                    timeout=4
                )
                ld_running = decode_console_bytes(out).strip().lower() == "running"
            except Exception:
                pass

        mxu_state = MaaFgoController.query_mxu_http_state(12701)
        return {
            "emulator_dir": emulator_dir,
            "emulator_index": index,
            "emulator_running": ld_running,
            "mxu_online": mxu_state.get("online", False),
            "mxu_is_running_task": mxu_state.get("is_running", False),
            "mxu_connected": mxu_state.get("connected", False),
            "mxu_state": mxu_state,
            "fgo_servers": list(FGO_SERVER_PACKAGES.keys())
        }

    @staticmethod
    def launch_emulator_and_fgo(
        emulator_dir: str = r"J:\leidian\LDPlayer14",
        index: int = 0,
        server_name: str = "B服",
        wait_ready: bool = True
    ) -> Dict[str, Any]:
        """
        一键启动雷电模拟器并自动打开 FGO 客户端：
        - 若模拟器未启动：调用 ldconsole.exe launchex --index 0 --packagename com.bilibili.fatego
          （模拟器启动后会自动打开 FGO），并等待 ADB 端口就绪。
        - 若模拟器已启动：调用 ldconsole.exe runapp --index 0 --packagename com.bilibili.fatego
          并辅以 adb shell am start -n com.bilibili.fatego/.EmptyClass 确保直接拉起 FGO 窗口。
        """
        if not emulator_dir or not os.path.exists(emulator_dir):
            return {"success": False, "error": f"模拟器目录不存在: {emulator_dir}"}

        ldconsole = os.path.join(emulator_dir, "ldconsole.exe")
        adb_exe = os.path.join(emulator_dir, "adb.exe")
        if not os.path.exists(ldconsole):
            return {"success": False, "error": f"未找到 ldconsole.exe: {ldconsole}"}

        srv_info = FGO_SERVER_PACKAGES.get(server_name, FGO_SERVER_PACKAGES["B服"])
        pkg_name = srv_info["package"]
        activity_name = srv_info["activity"]
        idx_str = str(index)
        adb_serial = f"emulator-{5554 + index * 2}"

        try:
            out = subprocess.check_output([ldconsole, "isrunning", "--index", idx_str], timeout=5)
            is_running = decode_console_bytes(out).strip().lower() == "running"
        except Exception:
            is_running = False

        if not is_running:
            runner_service.emit_system_log(
                f"[FGO入口] 模拟器未运行，正在通过 launchex 一键启动雷电模拟器并拉起 FGO ({server_name}: {pkg_name})...",
                "tool_maafgo"
            )
            subprocess.Popen(
                [ldconsole, "launchex", "--index", idx_str, "--packagename", pkg_name],
                cwd=emulator_dir
            )
            if wait_ready:
                for step in range(30):
                    time.sleep(2.0)
                    try:
                        chk = subprocess.check_output([ldconsole, "isrunning", "--index", idx_str], timeout=4)
                        if decode_console_bytes(chk).strip().lower() == "running":
                            runner_service.emit_system_log(
                                f"[FGO入口] 雷电模拟器进程已启动，正在等待安卓系统与 ADB ({adb_serial}) 完全就绪...",
                                "tool_maafgo"
                            )
                            break
                    except Exception:
                        pass

                # 等待 ADB 中 sys.boot_completed == 1
                if os.path.exists(adb_exe):
                    for _ in range(25):
                        try:
                            boot_out = subprocess.check_output(
                                [adb_exe, "-s", adb_serial, "shell", "getprop", "sys.boot_completed"],
                                stderr=subprocess.STDOUT,
                                timeout=4
                            )
                            if decode_console_bytes(boot_out).strip() == "1":
                                runner_service.emit_system_log(
                                    f"[FGO入口] 安卓系统引导完成，正在确保 FGO ({pkg_name}) 前台运行...",
                                    "tool_maafgo"
                                )
                                break
                        except Exception:
                            pass
                        time.sleep(2.0)
        else:
            runner_service.emit_system_log(
                f"[FGO入口] 雷电模拟器已在运行，正在直接唤醒打开 FGO ({server_name}: {pkg_name})...",
                "tool_maafgo"
            )

        # 无论刚启动还是已运行，执行一次 runapp + adb am start 确保 FGO 处于前台打开状态
        try:
            subprocess.Popen([ldconsole, "runapp", "--index", idx_str, "--packagename", pkg_name], cwd=emulator_dir)
        except Exception:
            pass

        if os.path.exists(adb_exe) and "/" in activity_name:
            try:
                subprocess.Popen(
                    [adb_exe, "-s", adb_serial, "shell", "am", "start", "-n", activity_name],
                    cwd=emulator_dir,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL
                )
            except Exception:
                pass

        return {
            "success": True,
            "message": f"已启动雷电模拟器并拉起 FGO ({server_name}: {pkg_name})",
            "package": pkg_name,
            "adb_serial": adb_serial
        }

    # -------------------------------------------------------------------------
    # 2. 预设方案注入与 mxu-MaaFgo.json 自启动参数准备
    # -------------------------------------------------------------------------
    @staticmethod
    def prepare_mxu_config_for_run(
        root_dir: str,
        preset_name: Optional[str] = None,
        server_name: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        在启动或调用 MaaFgo 任务前，自动准备 config/mxu-MaaFgo.json：
        1. 若指定了 preset_name (如 'default' 日常戴冠战, 'daily_event' 日常活动, 'battle_only' 纯战斗 等)，
           从 tasks/preset/default.json 读取该预设的任务列表，并同步到当前实例 (保留已有的礼装/队伍 optionValues)。
        2. 自动设置 settings.autoStartInstanceId = 当前实例 ID，settings.autoRunOnLaunch = True，
           settings.webServerEnabled = True (12701 端口)，settings.hotkeys.globalEnabled = True (开启 F10/F11 全局热键)，
           并关闭自动更新弹窗阻塞 (mirrorChyan.autoUpdateEnabled = False) 以防弹窗打断自动运行！
        """
        mxu_path = os.path.join(root_dir, "config", "mxu-MaaFgo.json")
        preset_path = os.path.join(root_dir, "tasks", "preset", "default.json")
        if not os.path.exists(mxu_path):
            return {"success": False, "error": f"未找到配置文件: {mxu_path}"}

        try:
            with open(mxu_path, "r", encoding="utf-8") as f:
                mxu_data = json.load(f)

            instances = mxu_data.get("instances", [])
            if not instances:
                return {"success": False, "error": "mxu-MaaFgo.json 中没有任何配置实例"}

            last_id = mxu_data.get("lastActiveInstanceId")
            active_inst = instances[0]
            for inst in instances:
                if inst.get("id") == last_id:
                    active_inst = inst
                    break

            inst_id = active_inst.get("id", "f0yonyx")
            inst_name = active_inst.get("name", "默认设置")
            ctrl_name = active_inst.get("controllerName", "安卓设备")

            # 如果指定了预设名称 (且不为 'current' 保持当前)，将预设任务同步至 active_inst
            applied_preset_label = "当前实例已勾选序列"
            if preset_name and preset_name != "current" and os.path.exists(preset_path):
                with open(preset_path, "r", encoding="utf-8") as pf:
                    preset_json = json.load(pf)
                target_preset = None
                for p in preset_json.get("preset", []):
                    if p.get("name") == preset_name:
                        target_preset = p
                        break

                if target_preset:
                    applied_preset_label = f"预设: {preset_name}"
                    existing_by_name = {t.get("taskName"): t for t in active_inst.get("tasks", [])}
                    new_tasks = []
                    for pt in target_preset.get("task", []):
                        tname = pt.get("name")
                        if not tname:
                            continue
                        is_en = pt.get("enabled", True) is not False
                        if tname in existing_by_name:
                            copied = dict(existing_by_name[tname])
                            copied["enabled"] = is_en
                            copied["enabledByController"] = {ctrl_name: is_en}
                            new_tasks.append(copied)
                        else:
                            new_tasks.append({
                                "id": str(uuid.uuid4())[:7],
                                "taskName": tname,
                                "enabled": is_en,
                                "enabledByController": {ctrl_name: is_en},
                                "optionValues": {},
                                "expanded": False
                            })
                    active_inst["tasks"] = new_tasks

            # 如果指定了 FGO 区服，同步更新『登录』任务的包名选项
            if server_name:
                for t in active_inst.get("tasks", []):
                    if t.get("taskName") == "登录":
                        if "optionValues" not in t or not isinstance(t["optionValues"], dict):
                            t["optionValues"] = {}
                        t["optionValues"]["包名"] = {"type": "select", "caseName": server_name}

            # 核心：写入自启动实例 ID、开启启动即运行、开启 12701 Web 接口、开启 F10/F11 热键接口
            settings = mxu_data.setdefault("settings", {})
            settings["autoStartInstanceId"] = inst_id
            settings["autoRunOnLaunch"] = True
            settings["webServerEnabled"] = True
            settings["webServerPort"] = settings.get("webServerPort", 12701)
            hotkeys = settings.setdefault("hotkeys", {})
            hotkeys["startTasks"] = hotkeys.get("startTasks", "F10")
            hotkeys["stopTasks"] = hotkeys.get("stopTasks", "F11")
            hotkeys["globalEnabled"] = True

            # 避免自启动时被更新提示弹窗拦截 (MaaFgo.exe 内部若检测到更新弹窗会将 fe 置为 false)
            mc = settings.setdefault("mirrorChyan", {})
            mc["autoUpdateEnabled"] = False

            mxu_data["lastActiveInstanceId"] = inst_id

            with open(mxu_path, "w", encoding="utf-8") as f:
                json.dump(mxu_data, f, ensure_ascii=False, indent=2)

            return {
                "success": True,
                "instance_id": inst_id,
                "instance_name": inst_name,
                "web_port": settings["webServerPort"],
                "applied_preset": applied_preset_label
            }
        except Exception as e:
            return {"success": False, "error": f"准备 mxu-MaaFgo.json 失败: {e}"}

    @staticmethod
    def ensure_safe_gui_config(root_dir: str):
        """确保用户通过 GAB 单纯打开 MaaFgo 前端修改设置时，不会自动运行任务或触发模拟器"""
        mxu_path = os.path.join(root_dir, "config", "mxu-MaaFgo.json")
        if os.path.exists(mxu_path):
            try:
                with open(mxu_path, "r", encoding="utf-8") as f:
                    mxu_data = json.load(f)
                settings = mxu_data.setdefault("settings", {})
                settings["autoRunOnLaunch"] = False
                with open(mxu_path, "w", encoding="utf-8") as f:
                    json.dump(mxu_data, f, ensure_ascii=False, indent=2)
            except Exception:
                pass

    # -------------------------------------------------------------------------
    # 3. MaaFgo 开始任务接口调用 (12701 HTTP REST API + F10 事件触发 + 进程自启动)
    # -------------------------------------------------------------------------
    @staticmethod
    def query_mxu_http_state(port: int = 12701) -> Dict[str, Any]:
        """调用 MaaFgo (MXU) 内置的 GET http://127.0.0.1:12701/api/maa/state 接口获取实时状态"""
        url = f"http://127.0.0.1:{port}/api/maa/state"
        try:
            resp = requests.get(url, timeout=1.2)
            if resp.status_code == 200:
                data = resp.json()
                instances = data.get("instances", {})
                any_running = any(v.get("is_running") for v in instances.values())
                any_connected = any(v.get("connected") for v in instances.values())
                return {
                    "online": True,
                    "is_running": any_running,
                    "connected": any_connected,
                    "instances": instances,
                    "cached_adb_devices": data.get("cached_adb_devices", [])
                }
        except Exception:
            pass
        return {"online": False, "is_running": False, "connected": False, "instances": {}}

    @staticmethod
    def send_mxu_hotkey_signal(stop: bool = False) -> bool:
        """
        触发 MaaFgo.exe 的 mxu-start-tasks (F10) 或 mxu-stop-tasks (F11) 事件总线接口
        """
        if not HAS_WIN32:
            return False
        vk_code = win32con.VK_F11 if stop else win32con.VK_F10
        try:
            # 1. 查找 MaaFgo 窗口并发送按键消息
            def find_maafgo_hwnd():
                found = []
                def cb(hwnd, _):
                    if win32gui.IsWindowVisible(hwnd):
                        title = win32gui.GetWindowText(hwnd) or ""
                        if "maafgo" in title.lower() or "mxu" in title.lower():
                            found.append(hwnd)
                    return True
                win32gui.EnumWindows(cb, None)
                return found

            hwnds = find_maafgo_hwnd()
            for hwnd in hwnds:
                try:
                    win32api.PostMessage(hwnd, win32con.WM_KEYDOWN, vk_code, 0)
                    time.sleep(0.05)
                    win32api.PostMessage(hwnd, win32con.WM_KEYUP, vk_code, 0)
                except Exception:
                    pass

            # 2. 发送全局热键事件 (配合 hotkeys.globalEnabled = true)
            win32api.keybd_event(vk_code, 0, 0, 0)
            time.sleep(0.05)
            win32api.keybd_event(vk_code, 0, win32con.KEYEVENTF_KEYUP, 0)
            return True
        except Exception:
            return False

    @staticmethod
    def stop_maafgo_tasks(port: int = 12701) -> Dict[str, Any]:
        """调用 MaaFgo 内置 /api/maa/instances/{id}/tasks/stop 接口与 F11 停止信号"""
        state = MaaFgoController.query_mxu_http_state(port)
        stopped_ids = []
        if state.get("online"):
            for inst_id in state.get("instances", {}).keys():
                try:
                    requests.post(f"http://127.0.0.1:{port}/api/maa/instances/{inst_id}/tasks/stop", json={}, timeout=3)
                    requests.post(f"http://127.0.0.1:{port}/api/maa/instances/{inst_id}/agent/stop", json={}, timeout=3)
                    stopped_ids.append(inst_id)
                except Exception:
                    pass
        MaaFgoController.send_mxu_hotkey_signal(stop=True)
        runner_service.emit_system_log(f"[MaaFgo控制] 已发送停止任务指令 (实例: {stopped_ids or '全局信号'})", "tool_maafgo")
        return {"success": True, "stopped_instances": stopped_ids}

    @staticmethod
    def one_click_start_fgo_and_maafgo(
        tool: ToolConfig,
        preset_name: str = "current",
        server_name: str = "B服",
        launch_fgo_first: bool = True,
        quit_after_run: bool = False
    ) -> Dict[str, Any]:
        """
        【一键启动 FGO 游戏 + 开始 MaaFgo 任务】完整工作流（异步后台线程执行并实时输出到 GAB 终端）：
        1. 若勾选了『同时启动模拟器与 FGO 游戏』，先通过 ldconsole.exe launchex/runapp 启动雷电模拟器与 FGO。
        2. 自动将所选预设 (preset_name) 写入 mxu-MaaFgo.json 并开启 autoStartInstanceId 与 autoRunOnLaunch。
        3. 若 MaaFgo.exe 已在运行：直接触发 mxu-start-tasks 接口 (F10 + 12701 端口状态确认) 开始执行任务！
           若 MaaFgo.exe 未在运行：拉起 MaaFgo.exe --autostart -i "默认设置"，并在 12701 端口就绪后双重校验确保任务已开始执行！
        """
        def _worker():
            root_dir = tool.root_dir or r"J:\leidian\MaaFgo"
            emulator_dir = tool.emulator_dir or r"J:\leidian\LDPlayer14"

            # 步骤 1：启动模拟器与 FGO 游戏
            if launch_fgo_first and os.path.exists(emulator_dir):
                MaaFgoController.launch_emulator_and_fgo(
                    emulator_dir=emulator_dir,
                    index=tool.emulator_index,
                    server_name=server_name,
                    wait_ready=True
                )

            # 步骤 2：准备 mxu-MaaFgo.json 配置与预设注入
            prep = MaaFgoController.prepare_mxu_config_for_run(
                root_dir=root_dir,
                preset_name=preset_name,
                server_name=server_name
            )
            if not prep.get("success"):
                runner_service.emit_system_log(f"[MaaFgo错误] {prep.get('error')}", tool.id)
                return

            inst_name = prep["instance_name"]
            web_port = prep["web_port"]
            runner_service.emit_system_log(
                f"[MaaFgo控制] 已就绪配置实例『{inst_name}』({prep['applied_preset']})，正在检测 MaaFgo 接口状态...",
                tool.id
            )

            # 步骤 3：检查 MaaFgo.exe (12701 端口) 是否已经在运行
            state = MaaFgoController.query_mxu_http_state(web_port)
            if state.get("online"):
                if state.get("is_running"):
                    runner_service.emit_system_log("[MaaFgo控制] 检测到 MaaFgo 当前已有任务正在执行中！", tool.id)
                    return

                runner_service.emit_system_log(
                    "[MaaFgo控制] 检测到 MaaFgo 客户端已在线，正在直接调用 mxu-start-tasks 开始任务接口...",
                    tool.id
                )
                MaaFgoController.send_mxu_hotkey_signal(stop=False)
                time.sleep(2.0)
                st_after = MaaFgoController.query_mxu_http_state(web_port)
                if st_after.get("is_running"):
                    runner_service.emit_system_log("[MaaFgo控制] ✓ MaaFgo 已成功响应接口并开始执行任务序列！", tool.id)
                    return
                else:
                    runner_service.emit_system_log(
                        "[MaaFgo控制] 正在重启 MaaFgo 以加载新注入的预设序列并触发自启动...",
                        tool.id
                    )
                    runner_service.terminate_process_tree(0, ["MaaFgo.exe"])
                    time.sleep(1.5)

            # 步骤 4：通过 RunnerService 启动 MaaFgo.exe 并监控实时日志与 12701 状态
            quit_flag = " --quit-after-run" if quit_after_run else ""
            override_args = f'--autostart -i "{inst_name}"{quit_flag}'

            # 启动一个辅助确认协程：待 12701 端口上线后确认 is_running 状态，若未自动触发则补发一次开始信号
            def _verify_started():
                for _ in range(25):
                    time.sleep(1.0)
                    st = MaaFgoController.query_mxu_http_state(web_port)
                    if st.get("online"):
                        time.sleep(2.5)
                        st2 = MaaFgoController.query_mxu_http_state(web_port)
                        if not st2.get("is_running"):
                            runner_service.emit_system_log(
                                "[MaaFgo控制] 检测到 12701 接口已就绪，正在发送开始任务触发信号 (F10)...",
                                tool.id
                            )
                            MaaFgoController.send_mxu_hotkey_signal(stop=False)
                        else:
                            runner_service.emit_system_log(
                                "[MaaFgo控制] ✓ 12701 接口确认：MaaFgo 已成功连接模拟器并正在执行任务序列！",
                                tool.id
                            )
                        return

            threading.Thread(target=_verify_started, daemon=True).start()
            runner_service.run_tool_sync(tool=tool, override_args=override_args, use_gui=False, dry_run=False)

        threading.Thread(target=_worker, daemon=True).start()
        return {
            "success": True,
            "message": f"已启动 FGO ({server_name}) + MaaFgo 任务序列 ({preset_name})，请查看实时终端与状态面板"
        }

