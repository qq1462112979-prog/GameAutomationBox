# -*- coding: utf-8 -*-
"""
游戏与自动化进程监控服务 (Game & Automation Process Monitor)
跨进程探测：模拟器 (雷电/MuMu/夜神等)、游戏客户端 (ZenlessZoneZero, FGO等)、自动化辅助工具
提供进程状态查询、内存与运行时长统计，以及安全与强制终止功能
"""

import os
import time
import subprocess
from typing import List, Dict, Any, Optional

from gab.core.win_utils import GENERIC_SHELL_EXES, NO_WINDOW_FLAGS

try:
    import psutil
except ImportError:
    psutil = None

# 常见的二游模拟器与客户端可执行文件特征库
KNOWN_EMULATOR_EXES = {
    "dnplayer.exe": "雷电模拟器 (主窗口)",
    "dnmultiplayer.exe": "雷电多开器",
    "ldvboxheadless.exe": "雷电模拟器 (虚拟内核)",
    "ldboxheadless.exe": "雷电模拟器 (虚拟内核)",
    "ldconsole.exe": "雷电控制台 (命令行)",
    "nemuplayer.exe": "MuMu模拟器 (主窗口)",
    "mumuplayer.exe": "MuMu模拟器 (主窗口)",
    "mumuplayer12.exe": "MuMu模拟器 12 (主窗口)",
    "nemuvmheadless.exe": "MuMu模拟器 (虚拟内核)",
    "mumuheadless.exe": "MuMu模拟器 (虚拟内核)",
    "mumu.exe": "MuMu模拟器 启动器",
    "nox.exe": "夜神模拟器 (主窗口)",
    "noxheadless.exe": "夜神模拟器 (虚拟内核)",
    "hd-player.exe": "BlueStacks (主窗口)",
    "meplay.exe": "逍遥模拟器 (主窗口)",
    "memuheadless.exe": "逍遥模拟器 (虚拟内核)",
}

KNOWN_GAME_EXES = {
    "zenlesszonezero.exe": "绝区零 (Zenless Zone Zero)",
    "starrail.exe": "崩坏：星穹铁道",
    "genshinimpact.exe": "原神",
    "yuanshen.exe": "原神 (国服)",
    "fgo.exe": "Fate/Grand Order",
    "fatego.exe": "Fate/Grand Order",
    "wutheringwaves.exe": "鸣潮",
    "arknights.exe": "明日方舟",
}

KNOWN_TOOL_EXES: Dict[str, str] = {}


class ProcessMonitorService:
    """监控当前系统中与二游及自动化相关的进程"""

    @staticmethod
    def extract_script_signatures(configured_tools: list = None) -> List[Dict[str, Any]]:
        """100% 委托适配器单一事实源提取面向解释器/脚本进程的高精度特征签名"""
        signatures = []
        if not configured_tools:
            return signatures

        from gab.adapters.registry import adapter_registry
        for t in configured_tools:
            aid = getattr(t, "adapter_id", "generic") if hasattr(t, "adapter_id") else (t.get("adapter_id", "generic") if isinstance(t, dict) else "generic")
            adapter = adapter_registry.get_adapter(aid)
            sig = adapter.extract_process_signature(t)
            if sig.get("root_norm") or sig.get("hints"):
                signatures.append(sig)

        return signatures

    @staticmethod
    def get_target_process_names(configured_tools: list = None, configured_games: list = None) -> Dict[str, str]:
        """汇总所有需要被纳管监控的进程名称 -> 显示标识（100% 由适配器与游戏配置定义）"""
        targets = {}
        targets.update(KNOWN_EMULATOR_EXES)
        targets.update(KNOWN_GAME_EXES)
        targets.update(KNOWN_TOOL_EXES)

        # 动态混入适配器声明的关联进程与看门狗进程
        if configured_tools:
            from gab.adapters.registry import adapter_registry
            for t in configured_tools:
                t_name = t.name if hasattr(t, "name") else t.get("name", "脚本")
                aid = getattr(t, "adapter_id", "generic") if hasattr(t, "adapter_id") else (t.get("adapter_id", "generic") if isinstance(t, dict) else "generic")
                ad = adapter_registry.get_adapter(aid)
                for pname in ad.get_associated_processes(t):
                    if pname and pname.lower() not in GENERIC_SHELL_EXES:
                        targets[pname.lower()] = f"{t_name} 关联进程"

                wd = getattr(t, "watchdog", None) or (t.get("watchdog") if isinstance(t, dict) else None)
                if wd:
                    proc_names = getattr(wd, "game_process_names", []) or (wd.get("game_process_names", []) if isinstance(wd, dict) else [])
                    for name in proc_names:
                        if name and name.lower() not in GENERIC_SHELL_EXES:
                            targets[name.lower()] = f"{t_name} 关联进程"

        if configured_games:
            for g in configured_games:
                proc_names = getattr(g, "game_process_names", []) or (g.get("game_process_names", []) if isinstance(g, dict) else [])
                g_name = getattr(g, "name", "游戏") if hasattr(g, "name") else g.get("name", "游戏")
                for name in proc_names:
                    if name and name.lower() not in GENERIC_SHELL_EXES:
                        targets[name.lower()] = f"{g_name} 游戏客户端"

        return targets

    @staticmethod
    def scan_active_processes(
        target_names: Dict[str, str] = None,
        configured_tools: list = None,
        configured_games: list = None,
    ) -> Dict[str, Any]:
        """
        全面扫描系统中运行中的目标进程（包含宿主机进程与模拟器内部 ADB Android 游戏进程）
        返回结构化分类：emulators (模拟器), games (游戏客户端), tools (辅助工具), others (其他)
        """
        if target_names is None:
            target_names = ProcessMonitorService.get_target_process_names(configured_tools=configured_tools)

        script_signatures = ProcessMonitorService.extract_script_signatures(configured_tools=configured_tools)
        target_lower_keys = {k.lower(): (k, desc) for k, desc in target_names.items()}
        current_gab_pid = os.getpid()

        results = {
            "summary": {"total_running": 0, "total_memory_mb": 0.0},
            "emulators": [],
            "games": [],
            "tools": [],
            "others": []
        }

        if psutil is not None:
            try:
                for proc in psutil.process_iter(['pid', 'name', 'memory_info', 'create_time', 'cpu_percent', 'cmdline']):
                    try:
                        pinfo = proc.info
                        pid = pinfo.get('pid') or 0
                        # 绝对排除 GAB 后端服务自身的进程，杜绝把 GAB 识别成第三方工具！
                        if pid <= 0 or pid == current_gab_pid:
                            continue

                        pname = (pinfo.get('name') or '').lower()
                        matched_desc = None
                        is_script_tool = False

                        if pname in target_lower_keys:
                            _, matched_desc = target_lower_keys[pname]
                        elif pname in ("python.exe", "pythonw.exe") and script_signatures:
                            cmdline_list = [str(arg).lower() for arg in (pinfo.get('cmdline') or [])]
                            cmdline_str = " ".join(cmdline_list)
                            for sig in script_signatures:
                                root_n = sig["root_norm"].lower()
                                root_matched = root_n and any(root_n in arg for arg in cmdline_list)
                                hint_matched = any(h in cmdline_str for h in sig["hints"])
                                if root_matched or hint_matched:
                                    matched_desc = f"{sig['tool_name']} 前端/脚本进程"
                                    is_script_tool = True
                                    break

                        if matched_desc:
                            mem_bytes = pinfo.get('memory_info').rss if pinfo.get('memory_info') else 0
                            mem_mb = round(mem_bytes / (1024 * 1024), 1)
                            c_time = pinfo.get('create_time') or time.time()
                            uptime_sec = int(time.time() - c_time)
                            uptime_str = f"{uptime_sec // 60}m {uptime_sec % 60}s" if uptime_sec >= 60 else f"{uptime_sec}s"

                            item = {
                                "pid": pid,
                                "name": pinfo.get('name'),
                                "display_name": matched_desc,
                                "memory_mb": mem_mb,
                                "uptime_sec": uptime_sec,
                                "uptime_str": uptime_str,
                                "status": "running"
                            }

                            results["summary"]["total_running"] += 1
                            results["summary"]["total_memory_mb"] = round(results["summary"]["total_memory_mb"] + mem_mb, 1)

                            if is_script_tool:
                                results["tools"].append(item)
                            elif pname in KNOWN_EMULATOR_EXES:
                                results["emulators"].append(item)
                            elif pname in KNOWN_GAME_EXES:
                                results["games"].append(item)
                            elif pname in KNOWN_TOOL_EXES or "脚本" in matched_desc:
                                results["tools"].append(item)
                            else:
                                results["others"].append(item)
                    except (psutil.NoSuchProcess, psutil.AccessDenied):
                        continue
            except Exception:
                pass
        else:
            # Fallback 使用 Windows tasklist (排除通用解释器)
            try:
                out = subprocess.check_output('tasklist /FO CSV /NH', shell=False, creationflags=0x08000000).decode('gbk', errors='ignore')
                for line in out.strip().splitlines():
                    parts = [p.strip('"') for p in line.split('","')]
                    if len(parts) >= 5:
                        pname = parts[0].lower()
                        if pname in target_lower_keys:
                            orig_key, desc = target_lower_keys[pname]
                            pid = int(parts[1]) if parts[1].isdigit() else 0
                            mem_str = parts[4].replace(',', '').replace(' K', '').replace('K', '').strip()
                            mem_mb = round(float(mem_str) / 1024, 1) if mem_str.isdigit() else 0.0

                            item = {
                                "pid": pid,
                                "name": parts[0],
                                "display_name": desc,
                                "memory_mb": mem_mb,
                                "uptime_sec": 0,
                                "uptime_str": "-",
                                "status": "running"
                            }
                            results["summary"]["total_running"] += 1
                            results["summary"]["total_memory_mb"] = round(results["summary"]["total_memory_mb"] + mem_mb, 1)

                            if pname in KNOWN_EMULATOR_EXES:
                                results["emulators"].append(item)
                            elif pname in KNOWN_GAME_EXES:
                                results["games"].append(item)
                            elif pname in KNOWN_TOOL_EXES:
                                results["tools"].append(item)
                            else:
                                results["others"].append(item)
            except Exception:
                pass

        # 若存在配置了 android_package 的模拟器游戏且本机有活跃模拟器，补充探测模拟器内部游戏进程
        if configured_games:
            ProcessMonitorService._append_adb_game_processes(results, configured_games)

        return results

    @staticmethod
    def _append_adb_game_processes(results: Dict[str, Any], configured_games: list) -> None:
        """通过 ADB 探测已运行模拟器实例内部的目标游戏进程并混入 games 分类"""
        from gab.services.emulator_driver import AdbHelper, emulator_driver_manager

        has_host_emu = len(results.get("emulators", [])) > 0
        seen_adb_pkg = set()

        for g in configured_games:
            platform = getattr(g, "platform", "emulator") if hasattr(g, "platform") else g.get("platform", "emulator")
            if platform != "emulator":
                continue
            pkg = (getattr(g, "android_package", "") if hasattr(g, "android_package") else g.get("android_package", "") or "").strip()
            if not pkg:
                continue

            emu_dir = (getattr(g, "emulator_dir", "") if hasattr(g, "emulator_dir") else g.get("emulator_dir", "") or "").strip()
            emu_idx = int(getattr(g, "emulator_index", 0) if hasattr(g, "emulator_index") else g.get("emulator_index", 0) or 0)
            custom_adb = (getattr(g, "adb_address", "") if hasattr(g, "adb_address") else g.get("adb_address", "") or "").strip()
            g_name = getattr(g, "name", "游戏") if hasattr(g, "name") else g.get("name", "游戏")

            if not has_host_emu and not custom_adb:
                continue

            if emu_dir:
                inst_state = emulator_driver_manager.is_instance_running(emu_dir, emu_idx)
                if inst_state is False:
                    continue

            adb_addr = emulator_driver_manager.resolve_adb_address(emu_dir, emu_idx, custom_adb)
            if not adb_addr:
                continue
            dedup_key = (adb_addr, pkg)
            if dedup_key in seen_adb_pkg:
                continue
            seen_adb_pkg.add(dedup_key)

            android_pid = AdbHelper.get_package_pid(adb_addr, pkg, emu_dir)
            if android_pid is not None:
                results["games"].append({
                    "pid": android_pid,
                    "name": pkg,
                    "display_name": f"{g_name} (模拟器 #{emu_idx})",
                    "memory_mb": 0.0,
                    "uptime_sec": 0,
                    "uptime_str": "ADB",
                    "status": "running",
                    "is_adb": True,
                    "adb_address": adb_addr,
                    "android_package": pkg,
                    "emu_dir": emu_dir,
                    "emulator_index": emu_idx,
                })
                results["summary"]["total_running"] += 1

    @staticmethod
    def kill_process(
        pid: int = None,
        process_name: str = None,
        adb_address: str = None,
        android_package: str = None,
        emu_dir: str = "",
    ) -> Dict[str, Any]:
        """强行终止指定宿主机进程或通过 ADB 终止模拟器内应用"""
        try:
            if adb_address and android_package:
                from gab.services.emulator_driver import AdbHelper
                ok = AdbHelper.force_stop_package(adb_address, android_package, emu_dir or "")
                if ok:
                    return {"success": True, "message": f"已通过 ADB 终止模拟器内应用 {android_package} ({adb_address})"}
                return {"success": False, "error": f"通过 ADB 终止 {android_package} 失败，请检查 ADB 连接 ({adb_address})"}
            if pid and pid > 0:
                if psutil is not None:
                    try:
                        p = psutil.Process(pid)
                        p.kill()
                        return {"success": True, "message": f"已终止进程 PID={pid}"}
                    except psutil.NoSuchProcess:
                        return {"success": True, "message": f"进程 PID={pid} 已不存在"}
                else:
                    subprocess.run(f"taskkill /F /PID {pid}", shell=True, creationflags=0x08000000)
                    return {"success": True, "message": f"已终止进程 PID={pid}"}

            if process_name:
                clean_name = os.path.basename(process_name)
                subprocess.run(f'taskkill /F /IM "{clean_name}"', shell=True, creationflags=0x08000000)
                return {"success": True, "message": f"已终止进程 {clean_name}"}

            return {"success": False, "error": "必须提供 pid 或 process_name"}
        except Exception as e:
            return {"success": False, "error": str(e)}

    @staticmethod
    def find_existing_instance_pid(
        exec_path: str,
        exclude_pid: int = 0,
        tool: Optional[Any] = None,
    ) -> Optional[int]:
        """按完整可执行路径（或脚本绝对路径）精确查找活跃实例，排除 GAB 自身并防止通用解释器误认"""
        if not exec_path or psutil is None:
            return None
        target_norm = os.path.normcase(os.path.abspath(exec_path))
        bname = os.path.basename(exec_path).lower()
        is_shell = bname in GENERIC_SHELL_EXES
        is_script = exec_path.lower().endswith((".py", ".bat", ".cmd", ".ahk"))
        curr_gab_pid = os.getpid()

        root_norm = os.path.normcase(os.path.abspath(tool.root_dir)) if (tool and getattr(tool, "root_dir", "")) else ""
        hints = set()
        if tool:
            from gab.adapters.registry import adapter_registry
            adapter = adapter_registry.get_adapter(getattr(tool, "adapter_id", "generic"))
            hints = set(adapter.get_process_hints(tool))

        for p in psutil.process_iter(["pid", "exe", "cmdline"]):
            try:
                pid = int(p.info.get("pid") or 0)
                if pid <= 0 or pid == exclude_pid or pid == curr_gab_pid:
                    continue

                cmdline = [str(arg) for arg in (p.info.get("cmdline") or [])]
                cmdline_str = " ".join(cmdline).lower()

                if is_shell:
                    p_exe = p.info.get("exe") or ""
                    if p_exe and os.path.normcase(os.path.abspath(p_exe)) == target_norm:
                        if (root_norm and any(root_norm in arg.lower() for arg in cmdline)) or (hints and any(h in cmdline_str for h in hints)):
                            return pid
                elif not is_script:
                    p_exe = p.info.get("exe") or ""
                    if p_exe and os.path.normcase(os.path.abspath(p_exe)) == target_norm:
                        return pid
                else:
                    for arg in cmdline[1:]:
                        if arg and os.path.normcase(os.path.abspath(arg)) == target_norm:
                            return pid
            except Exception:
                continue
        return None

    @staticmethod
    def kill_all_game_and_emulator_processes(additional_names: List[str] = None) -> Dict[str, Any]:
        """一键清理所有游戏与模拟器进程（包含硬编码特征库与用户配置的游戏进程名）"""
        to_kill = set()
        for k in KNOWN_EMULATOR_EXES.keys():
            to_kill.add(k)
        for k in KNOWN_GAME_EXES.keys():
            to_kill.add(k)

        try:
            from gab.core.config import config_manager
            for g in config_manager.config.games:
                for pname in getattr(g, "game_process_names", []) or []:
                    if pname and pname.strip() and pname.strip().lower() not in GENERIC_SHELL_EXES:
                        to_kill.add(pname.strip().lower())
        except Exception:
            pass

        if additional_names:
            for n in additional_names:
                if n and n.strip().lower() not in GENERIC_SHELL_EXES:
                    to_kill.add(n.strip().lower())

        killed = []
        for name in to_kill:
            try:
                res = subprocess.run(
                    f'taskkill /F /IM "{name}"',
                    shell=True,
                    capture_output=True,
                    creationflags=NO_WINDOW_FLAGS,
                )
                if res.returncode == 0:
                    killed.append(name)
            except Exception:
                pass

        return {
            "success": True,
            "killed_count": len(killed),
            "killed_processes": killed,
            "message": f"已清理 {len(killed)} 个游戏/模拟器进程" if killed else "当前无残留的游戏或模拟器进程"
        }


process_monitor_service = ProcessMonitorService()

