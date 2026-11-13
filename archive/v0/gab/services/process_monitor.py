# -*- coding: utf-8 -*-
"""
游戏与自动化进程监控服务 (Game & Automation Process Monitor)
跨进程探测：模拟器 (雷电/MuMu/夜神等)、游戏客户端 (ZenlessZoneZero, FGO等)、自动化辅助工具
提供进程状态查询、内存与运行时长统计，以及安全与强制终止功能
"""

import os
import time
import subprocess
from datetime import datetime
from typing import List, Dict, Any, Optional

try:
    import psutil
except ImportError:
    psutil = None


# 常见的二游模拟器与客户端可执行文件特征库
KNOWN_EMULATOR_EXES = {
    "dnplayer.exe": "雷电模拟器 (主窗口)",
    "ldvboxheadless.exe": "雷电模拟器 (虚拟内核)",
    "ldboxheadless.exe": "雷电模拟器 (虚拟内核)",
    "ldconsole.exe": "雷电控制台 (命令行)",
    "nemuplayer.exe": "MuMu模拟器 (主窗口)",
    "mumuplayer.exe": "MuMu模拟器 (主窗口)",
    "nox.exe": "夜神模拟器 (主窗口)",
    "noxheadless.exe": "夜神模拟器 (虚拟内核)",
    "hd-player.exe": "BlueStacks (主窗口)",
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

KNOWN_TOOL_EXES = {
    "maafgo.exe": "MaaFgo 自动化助手",
    "onedragon-launcher.exe": "ZZZAuto / OneDragon 启动器",
    "onedragon.exe": "OneDragon 任务进程",
    "maapicli.exe": "MaaPiCli 命令行执行器",
    "mfaavalonia.exe": "MFA 客户端",
    "mxu.exe": "MXU 客户端",
}


class ProcessMonitorService:
    """监控当前系统中与二游及自动化相关的进程"""

    @staticmethod
    def get_target_process_names(configured_tools: list = None, configured_games: list = None) -> Dict[str, str]:
        """汇总所有需要被纳管监控的进程名称 -> 显示标识"""
        targets = {}
        targets.update(KNOWN_EMULATOR_EXES)
        targets.update(KNOWN_GAME_EXES)
        targets.update(KNOWN_TOOL_EXES)

        # 动态混入用户在配置中指定的 game_process_names
        if configured_tools:
            for t in configured_tools:
                wd = getattr(t, "watchdog", None) or (t.get("watchdog") if isinstance(t, dict) else None)
                if wd:
                    proc_names = getattr(wd, "game_process_names", []) or (wd.get("game_process_names", []) if isinstance(wd, dict) else [])
                    for name in proc_names:
                        if name:
                            targets[name.lower()] = f"{t.name if hasattr(t, 'name') else t.get('name', '脚本')} 关联进程"

        if configured_games:
            for g in configured_games:
                proc_names = getattr(g, "game_process_names", []) or (g.get("game_process_names", []) if isinstance(g, dict) else [])
                g_name = getattr(g, "name", "游戏") if hasattr(g, "name") else g.get("name", "游戏")
                for name in proc_names:
                    if name:
                        targets[name.lower()] = f"{g_name} 游戏客户端"

        return targets

    @staticmethod
    def scan_active_processes(target_names: Dict[str, str] = None) -> Dict[str, Any]:
        """
        全面扫描系统中运行中的目标进程
        返回结构化分类：emulators (模拟器), games (游戏客户端), tools (辅助工具), others (其他)
        """
        if target_names is None:
            target_names = ProcessMonitorService.get_target_process_names()

        target_lower_keys = {k.lower(): (k, desc) for k, desc in target_names.items()}
        results = {
            "summary": {"total_running": 0, "total_memory_mb": 0.0},
            "emulators": [],
            "games": [],
            "tools": [],
            "others": []
        }

        if psutil is not None:
            try:
                for proc in psutil.process_iter(['pid', 'name', 'memory_info', 'create_time', 'cpu_percent']):
                    try:
                        pinfo = proc.info
                        pname = (pinfo.get('name') or '').lower()
                        if pname in target_lower_keys:
                            orig_key, desc = target_lower_keys[pname]
                            mem_bytes = pinfo.get('memory_info').rss if pinfo.get('memory_info') else 0
                            mem_mb = round(mem_bytes / (1024 * 1024), 1)
                            c_time = pinfo.get('create_time') or time.time()
                            uptime_sec = int(time.time() - c_time)
                            uptime_str = f"{uptime_sec // 60}m {uptime_sec % 60}s" if uptime_sec >= 60 else f"{uptime_sec}s"

                            item = {
                                "pid": pinfo.get('pid'),
                                "name": pinfo.get('name'),
                                "display_name": desc,
                                "memory_mb": mem_mb,
                                "uptime_sec": uptime_sec,
                                "uptime_str": uptime_str,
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
                    except (psutil.NoSuchProcess, psutil.AccessDenied):
                        continue
            except Exception:
                pass
        else:
            # Fallback 使用 Windows tasklist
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

        return results

    @staticmethod
    def kill_process(pid: int = None, process_name: str = None) -> Dict[str, Any]:
        """强行终止指定进程"""
        try:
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
    def kill_all_game_and_emulator_processes(additional_names: List[str] = None) -> Dict[str, Any]:
        """一键清理所有游戏与模拟器进程（用于任务后清理或卡死救援）"""
        to_kill = set()
        for k in KNOWN_EMULATOR_EXES.keys():
            to_kill.add(k)
        for k in KNOWN_GAME_EXES.keys():
            to_kill.add(k)
        if additional_names:
            for n in additional_names:
                if n:
                    to_kill.add(n.lower())

        killed = []
        for name in to_kill:
            try:
                res = subprocess.run(f'taskkill /F /IM "{name}"', shell=True, capture_output=True, creationflags=0x08000000)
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

