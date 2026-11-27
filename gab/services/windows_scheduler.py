# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - Windows 系统任务计划程序托管服务 (Windows Task Scheduler Service)
负责：
1. 将 GAB 的定时任务/循环序列直接同步注册至 Windows 原生任务计划程序 (通过 Task Scheduler 2.0 COM 或 schtasks)
2. 支持离线触发：即使用户彻底关闭 GAB 进程，Windows 系统仍会在设定时间自动唤醒并静默执行
3. 支持睡眠唤醒 (WakeToRun)：支持在电脑处于睡眠或现代待机状态时由硬件 RTC 唤醒执行任务
4. 支持最高管理员特权运行 (RunLevel Highest)，自动穿透游戏与模拟器的 UAC 提权要求
5. 查询任务在系统底层的运行状态、下次唤醒时间与上次执行结果
"""

import os
import subprocess
from datetime import datetime
from typing import Dict, Any, Tuple

from gab.core.models import ScheduleItem
from gab.core.config import config_manager, BASE_DIR
from gab.core.win_utils import NO_WINDOW_FLAGS, build_self_launch_command, is_user_admin

try:
    import win32com.client
    import pythoncom
    HAS_WIN32COM = True
except ImportError:
    HAS_WIN32COM = False


def _ensure_com_initialized():
    if HAS_WIN32COM:
        try:
            pythoncom.CoInitialize()
        except Exception:
            pass


def _run_elevated_schtasks(params: str, timeout_sec: int = 15) -> tuple:
    """
    当普通权限受到 Windows UAC 拒绝访问阻拦时，
    通过 ShellExecuteExW 以 'runas' 请求管理员单次提权执行 schtasks.exe。
    用户在 UAC 弹窗点击'是'后即可完成系统任务注册。
    """
    if os.name != "nt":
        return False, "非 Windows 操作系统"

    try:
        import ctypes
        from ctypes import wintypes

        class SHELLEXECUTEINFO(ctypes.Structure):
            _fields_ = [
                ("cbSize", wintypes.DWORD),
                ("fMask", wintypes.ULONG),
                ("hwnd", wintypes.HWND),
                ("lpVerb", wintypes.LPCWSTR),
                ("lpFile", wintypes.LPCWSTR),
                ("lpParameters", wintypes.LPCWSTR),
                ("lpDirectory", wintypes.LPCWSTR),
                ("nShow", ctypes.c_int),
                ("hInstApp", wintypes.HINSTANCE),
                ("lpIDList", wintypes.LPVOID),
                ("lpClass", wintypes.LPCWSTR),
                ("hkeyClass", wintypes.HKEY),
                ("dwHotKey", wintypes.DWORD),
                ("hIconOrMonitor", wintypes.HANDLE),
                ("hProcess", wintypes.HANDLE),
            ]

        SEE_MASK_NOCLOSEPROCESS = 0x00000040
        sei = SHELLEXECUTEINFO()
        sei.cbSize = ctypes.sizeof(sei)
        sei.fMask = SEE_MASK_NOCLOSEPROCESS
        sei.lpVerb = "runas"
        sei.lpFile = "schtasks.exe"
        sei.lpParameters = params
        sei.nShow = 0  # SW_HIDE 静默运行

        ret = ctypes.windll.shell32.ShellExecuteExW(ctypes.byref(sei))
        if not ret:
            err = ctypes.GetLastError()
            if err == 1223:
                return False, "用户取消了 Windows 管理员提权授权 (UAC)"
            return False, f"请求管理员提权失败 (WinError {err})"

        hProcess = sei.hProcess
        if not hProcess:
            return True, "提权指令已提交"

        wait_rc = ctypes.windll.kernel32.WaitForSingleObject(hProcess, timeout_sec * 1000)
        if wait_rc == 0x00000102:  # WAIT_TIMEOUT
            ctypes.windll.kernel32.CloseHandle(hProcess)
            return False, f"提权执行等待超时 ({timeout_sec}s)"
        exit_code = wintypes.DWORD()
        ctypes.windll.kernel32.GetExitCodeProcess(hProcess, ctypes.byref(exit_code))
        ctypes.windll.kernel32.CloseHandle(hProcess)

        if exit_code.value == 0:
            return True, "提权执行成功"
        else:
            return False, f"提权执行返回错误码: {exit_code.value}"
    except Exception as e:
        return False, f"提权异常: {e}"


class WindowsSchedulerService:
    """Windows 原生任务计划程序服务封装"""

    def __init__(self):
        self.task_prefix = "GAB_Schedule_"
        self.autostart_task_name = "GAB_AutoStart_OnLogon"

    def _build_trigger_action(self, schedule_id: str) -> Tuple[str, str]:
        """构造定时唤醒时调用的目标可执行文件与命令行参数（兼容源码态与打包态）"""
        extra = ["--trigger-schedule", schedule_id, "--silent"]
        if getattr(config_manager.config.settings, "silent_schedule_wakeup", True):
            extra.append("--no-browser")
        target_exe, cmd_args = build_self_launch_command(
            extra,
            prefer_windowless=True,
        )
        return target_exe, subprocess.list2cmdline(cmd_args)

    def _build_boot_autostart_action(self) -> Tuple[str, str]:
        """构造 Windows 登录后静默驻留托盘的自启动命令"""
        target_exe, cmd_args = build_self_launch_command(
            ["--tray", "--silent"],
            prefer_windowless=True,
        )
        return target_exe, subprocess.list2cmdline(cmd_args)

    def is_available(self) -> bool:
        """检查当前运行环境是否支持 Windows 任务计划程序管理"""
        return os.name == "nt"

    def _get_task_name(self, schedule_id: str) -> str:
        return f"{self.task_prefix}{schedule_id}"

    def register_schedule(self, sched: ScheduleItem) -> Dict[str, Any]:
        """
        将指定的 GAB ScheduleItem 注册或更新至 Windows 任务计划程序
        """
        if not self.is_available():
            return {"success": False, "error": "当前操作系统非 Windows，不支持任务计划程序托管"}

        task_name = self._get_task_name(sched.id)
        target_exe, action_args = self._build_trigger_action(sched.id)

        # 优先通过 Windows Task Scheduler 2.0 COM 接口进行原子级精细注册
        if HAS_WIN32COM:
            try:
                res = self._register_via_com(task_name, sched, target_exe, action_args)
                if res.get("success"):
                    return res
            except Exception as e:
                print(f"[WindowsScheduler] COM 注册遇到异常: {e}，将尝试通过 schtasks.exe 命令行兜底...")

        # 备选方案：通过 Windows 内置 schtasks.exe 命令行进行注册
        return self._register_via_schtasks(task_name, sched, target_exe, action_args)

    def _register_via_com(self, task_name: str, sched: ScheduleItem, target_exe: str, action_args: str) -> Dict[str, Any]:
        """通过 Windows Schedule.Service COM 接口精细注册任务 (支持特权自适应降级)"""
        _ensure_com_initialized()
        ts = win32com.client.Dispatch("Schedule.Service")
        ts.Connect()
        root_folder = ts.GetFolder("\\")

        task_def = ts.NewTask(0)
        task_def.RegistrationInfo.Description = f"定时唤醒并启动 GameAutomationBox 自动执行计划: {sched.name} (ID: {sched.id})"
        task_def.RegistrationInfo.Author = "GameAutomationBox (GAB)"

        is_admin = is_user_admin()

        # 2. 基础系统行为设置
        settings = task_def.Settings
        settings.Enabled = sched.enabled
        settings.WakeToRun = getattr(sched, "wake_to_run", True)
        settings.DisallowStartIfOnBatteries = False  # 笔记本电池供电模式下依然允许启动
        settings.StopIfGoingOnBatteries = False      # 切换至电池供电时不中断
        settings.ExecutionTimeLimit = "PT4H"        # 单次最大允许执行 4 小时
        settings.StartWhenAvailable = False         # 关键修复：绝不在电脑开机后盲目补跑错过的日常任务，彻底杜绝开机瞬间并发唤醒与关机
        try:
            settings.MultipleInstances = 2          # 2 = TASK_INSTANCES_IGNORE_NEW: 若系统已有该任务在执行，忽略新触发
        except Exception:
            pass

        # 3. 触发器设置
        now = datetime.now()
        weekdays = sorted({w for w in (sched.weekdays or []) if 0 <= w <= 6})
        if sched.schedule_mode == "daily":
            # 每日固定时间触发（若 weekdays 非全周子集则下沉为 TASK_TRIGGER_WEEKLY）
            d_time = sched.daily_time if sched.daily_time else "04:30"
            if weekdays and weekdays != [0, 1, 2, 3, 4, 5, 6]:
                trigger = task_def.Triggers.Create(3)  # 3 = TASK_TRIGGER_WEEKLY
                trigger.StartBoundary = f"{now.strftime('%Y-%m-%d')}T{d_time}:00"
                trigger.WeeksInterval = 1
                day_mask = 0
                for w in weekdays:
                    day_mask |= 1 << ((w + 1) % 7)
                trigger.DaysOfWeek = day_mask
            else:
                trigger = task_def.Triggers.Create(2)  # 2 = TASK_TRIGGER_DAILY
                trigger.StartBoundary = f"{now.strftime('%Y-%m-%d')}T{d_time}:00"
                trigger.DaysInterval = 1
        elif sched.schedule_mode == "interval":
            # 周期循环触发
            mins = max(1, sched.interval_minutes)
            trigger = task_def.Triggers.Create(2)  # 2 = TASK_TRIGGER_DAILY
            trigger.StartBoundary = f"{now.strftime('%Y-%m-%d')}T00:00:00"
            trigger.DaysInterval = 1
            trigger.Repetition.Interval = f"PT{mins}M"
            trigger.Repetition.Duration = "P1D"
        else:
            trigger = task_def.Triggers.Create(2)
            trigger.StartBoundary = f"{now.strftime('%Y-%m-%d')}T04:30:00"
            trigger.DaysInterval = 1

        # 4. 执行动作设置 (定时唤醒直接启动 GAB 完整应用与监控服务，自动跑日常并完整记入运行历史)
        action = task_def.Actions.Create(0)  # 0 = TASK_ACTION_EXEC
        action.Path = target_exe
        action.Arguments = action_args
        action.WorkingDirectory = str(BASE_DIR)

        # 5. 注册至系统 (6 = TASK_CREATE_OR_UPDATE)
        # 以最高特权(RunLevel=1)和交互令牌(LogonType=3)直接原子注册
        task_def.Principal.RunLevel = 1 if is_admin else 0
        logon_type = 3 if is_admin else 0
        reg_task = root_folder.RegisterTaskDefinition(task_name, task_def, 6, None, None, logon_type)

        next_run = ""
        try:
            next_run = str(reg_task.NextRunTime)
        except Exception:
            pass

        return {
            "success": True,
            "method": "COM",
            "task_name": task_name,
            "next_run_time": next_run,
            "wake_to_run": settings.WakeToRun,
            "message": f"已成功将计划『{sched.name}』托管至 Windows 任务计划程序！"
        }

    def _register_via_schtasks(self, task_name: str, sched: ScheduleItem, target_exe: str, action_args: str) -> Dict[str, Any]:
        """通过系统 schtasks.exe 命令行兜底注册 (定时直接开启 GAB 并触发计划任务)"""
        d_time = sched.daily_time if sched.daily_time else "04:30"
        tr_cmd = f'"{target_exe}" {action_args}'
        is_admin = is_user_admin()

        weekday_names = {0: "MON", 1: "TUE", 2: "WED", 3: "THU", 4: "FRI", 5: "SAT", 6: "SUN"}
        weekdays = sorted({w for w in (sched.weekdays or []) if 0 <= w <= 6})

        schedule_args: list[str]
        if sched.schedule_mode == "interval":
            schedule_args = ["/sc", "MINUTE", "/mo", str(max(1, sched.interval_minutes))]
        elif weekdays and weekdays != [0, 1, 2, 3, 4, 5, 6]:
            days_csv = ",".join(weekday_names[w] for w in weekdays)
            schedule_args = ["/sc", "WEEKLY", "/d", days_csv, "/st", d_time]
        else:
            schedule_args = ["/sc", "DAILY", "/st", d_time]

        cmd = ["schtasks", "/create", "/tn", task_name, "/tr", tr_cmd, "/f", *schedule_args]
        if is_admin:
            cmd.extend(["/rl", "HIGHEST"])

        last_err = ""
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, errors="replace", creationflags=NO_WINDOW_FLAGS)
            if proc.returncode == 0:
                return {
                    "success": True,
                    "method": "schtasks",
                    "task_name": task_name,
                    "highest_privilege": is_admin,
                    "message": f"已成功将计划『{sched.name}』注册至 Windows 任务计划程序！"
                }
            last_err = proc.stderr.strip() or proc.stdout.strip()
        except Exception as e:
            last_err = str(e)

        # 若普通执行因“拒绝访问”失败，且当前非管理员环境，自动唤起单次 UAC 提权执行
        if "拒绝访问" in last_err or "Access is denied" in last_err or not is_admin:
            elev_cmd = ["/create", "/tn", task_name, "/tr", tr_cmd, "/f", *schedule_args, "/rl", "HIGHEST"]
            ok, msg = _run_elevated_schtasks(subprocess.list2cmdline(elev_cmd))
            if ok:
                return {
                    "success": True,
                    "method": "schtasks (UAC提权)",
                    "task_name": task_name,
                    "highest_privilege": True,
                    "message": f"已通过管理员权限将计划『{sched.name}』注册至 Windows 任务计划程序！"
                }
            else:
                last_err = f"{last_err} -> {msg}"

        return {
            "success": False,
            "error": f"schtasks 注册失败: {last_err}"
        }

    def unregister_schedule(self, schedule_id: str) -> Dict[str, Any]:
        """从 Windows 任务计划程序中移除指定的定时任务"""
        if not self.is_available():
            return {"success": False, "error": "非 Windows 环境"}

        task_name = self._get_task_name(schedule_id)

        # 1. 尝试 COM 删除
        if HAS_WIN32COM:
            try:
                _ensure_com_initialized()
                ts = win32com.client.Dispatch("Schedule.Service")
                ts.Connect()
                root = ts.GetFolder("\\")
                root.DeleteTask(task_name, 0)
                return {"success": True, "message": f"已成功从 Windows 系统移除任务计划: {task_name}"}
            except Exception:
                pass

        # 2. 尝试 schtasks 普通删除
        proc = subprocess.run(
            ["schtasks", "/delete", "/tn", task_name, "/f"],
            shell=False,
            capture_output=True,
            text=True,
            errors="replace",
            creationflags=NO_WINDOW_FLAGS,
        )
        if proc.returncode == 0:
            return {"success": True, "message": f"已移除 Windows 系统任务: {task_name}"}

        del_err = proc.stderr.strip() or proc.stdout.strip()
        if "拒绝访问" in del_err or "Access is denied" in del_err:
            ok, msg = _run_elevated_schtasks(f'/delete /tn "{task_name}" /f')
            if ok:
                return {"success": True, "message": f"已通过管理员权限移除系统任务: {task_name}"}
            return {"success": False, "error": msg}

        return {"success": False, "error": del_err}

    def get_task_status(self, schedule_id: str) -> Dict[str, Any]:
        """查询指定的任务在 Windows 系统的当前注册与执行状态"""
        if not self.is_available():
            return {"registered": False, "available": False}

        task_name = self._get_task_name(schedule_id)
        if HAS_WIN32COM:
            try:
                _ensure_com_initialized()
                ts = win32com.client.Dispatch("Schedule.Service")
                ts.Connect()
                root = ts.GetFolder("\\")
                task = root.GetTask(task_name)
                if task:
                    next_run = ""
                    last_run = ""
                    try:
                        next_run = str(task.NextRunTime)
                    except Exception:
                        pass
                    try:
                        last_run = str(task.LastRunTime)
                    except Exception:
                        pass

                    state_names = {
                        0: "未知",
                        1: "已禁用",
                        2: "队列中",
                        3: "就绪",
                        4: "运行中"
                    }
                    return {
                        "registered": True,
                        "available": True,
                        "task_name": task_name,
                        "enabled": bool(task.Enabled),
                        "state_code": task.State,
                        "state_label": state_names.get(task.State, "已就绪"),
                        "next_run_time": next_run,
                        "last_run_time": last_run,
                        "last_result": task.LastTaskResult,
                    }
            except Exception:
                pass

        # 命令行查询兜底
        try:
            proc = subprocess.run(
                ["schtasks", "/query", "/tn", task_name, "/fo", "CSV", "/nh"],
                shell=False,
                capture_output=True,
                text=True,
                errors="replace",
                creationflags=NO_WINDOW_FLAGS,
            )
            if proc.returncode == 0 and task_name in proc.stdout:
                return {
                    "registered": True,
                    "available": True,
                    "task_name": task_name,
                    "state_label": "已就绪",
                    "raw_query": proc.stdout.strip()
                }
        except Exception:
            pass

        return {
            "registered": False,
            "available": True,
            "task_name": task_name,
            "state_label": "未注册"
        }

    def get_all_schedules_status(self) -> Dict[str, Any]:
        """批量获取所有配置中计划的 Windows 系统任务状态"""
        res = {}
        for s in config_manager.config.schedules:
            res[s.id] = self.get_task_status(s.id)
        return res

    def sync_all_configured_schedules(self) -> Dict[str, Any]:
        """启动或应用配置时，自动根据配置将已勾选 sync_to_windows 的计划对齐至系统底层"""
        if not self.is_available():
            return {"success": False, "count": 0}

        synced = 0
        for s in config_manager.config.schedules:
            if getattr(s, "sync_to_windows", False) and s.enabled:
                self.register_schedule(s)
                synced += 1
            else:
                # 若未开启或未启用，确保系统底层不残留多余任务
                self.unregister_schedule(s.id)

        return {"success": True, "synced_count": synced}

    # ------------------------------------------------------------------
    # Windows 登录静默自启托管 (GAB_AutoStart_OnLogon -> --tray --silent)
    # ------------------------------------------------------------------
    def register_boot_autostart(self) -> Dict[str, Any]:
        """注册 Windows 用户登录时自动静默启动 GAB 并驻留系统托盘（支持高权限无 UAC 弹窗）"""
        if not self.is_available():
            return {"success": False, "error": "当前操作系统非 Windows，不支持开机静默自启"}

        task_name = self.autostart_task_name
        target_exe, action_args = self._build_boot_autostart_action()
        is_admin = is_user_admin()

        if HAS_WIN32COM:
            try:
                _ensure_com_initialized()
                ts = win32com.client.Dispatch("Schedule.Service")
                ts.Connect()
                root_folder = ts.GetFolder("\\")

                task_def = ts.NewTask(0)
                task_def.RegistrationInfo.Description = (
                    "登录 Windows 时静默启动 GameAutomationBox (GAB) 后端服务并驻留系统托盘"
                )
                task_def.RegistrationInfo.Author = "GameAutomationBox (GAB)"

                settings = task_def.Settings
                settings.Enabled = True
                settings.DisallowStartIfOnBatteries = False
                settings.StopIfGoingOnBatteries = False
                settings.ExecutionTimeLimit = "PT0S"  # 后台常驻服务不设超时强杀
                try:
                    settings.MultipleInstances = 2  # TASK_INSTANCES_IGNORE_NEW
                except Exception:
                    pass

                trigger = task_def.Triggers.Create(9)  # 9 = TASK_TRIGGER_LOGON
                try:
                    trigger.Delay = "PT10S"  # 登录后延迟 10 秒，等待桌面与任务栏就绪
                except Exception:
                    pass

                action = task_def.Actions.Create(0)  # 0 = TASK_ACTION_EXEC
                action.Path = target_exe
                action.Arguments = action_args
                action.WorkingDirectory = str(BASE_DIR)

                task_def.Principal.RunLevel = 1 if is_admin else 0
                logon_type = 3 if is_admin else 0
                root_folder.RegisterTaskDefinition(task_name, task_def, 6, None, None, logon_type)
                return {
                    "success": True,
                    "method": "COM",
                    "task_name": task_name,
                    "registered": True,
                    "highest_privilege": is_admin,
                    "message": "已启用 Windows 开机静默自启（驻留系统托盘）",
                }
            except Exception as e:
                print(f"[WindowsScheduler] 开机自启 COM 注册异常: {e}，将回退至 schtasks.exe...")

        tr_cmd = f'"{target_exe}" {action_args}'
        cmd = ["schtasks", "/create", "/tn", task_name, "/tr", tr_cmd, "/sc", "ONLOGON", "/f"]
        if is_admin:
            cmd.extend(["/rl", "HIGHEST"])

        last_err = ""
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, errors="replace", creationflags=NO_WINDOW_FLAGS)
            if proc.returncode == 0:
                return {
                    "success": True,
                    "method": "schtasks",
                    "task_name": task_name,
                    "registered": True,
                    "highest_privilege": is_admin,
                    "message": "已启用 Windows 开机静默自启（驻留系统托盘）",
                }
            last_err = proc.stderr.strip() or proc.stdout.strip()
        except Exception as e:
            last_err = str(e)

        if "拒绝访问" in last_err or "Access is denied" in last_err or not is_admin:
            elev_cmd = ["/create", "/tn", task_name, "/tr", tr_cmd, "/sc", "ONLOGON", "/rl", "HIGHEST", "/f"]
            ok, msg = _run_elevated_schtasks(subprocess.list2cmdline(elev_cmd))
            if ok:
                return {
                    "success": True,
                    "method": "schtasks (UAC提权)",
                    "task_name": task_name,
                    "registered": True,
                    "highest_privilege": True,
                    "message": "已通过管理员权限启用 Windows 开机静默自启（驻留系统托盘）",
                }
            last_err = f"{last_err} -> {msg}"

        return {"success": False, "registered": False, "error": f"注册开机静默自启失败: {last_err}"}

    def unregister_boot_autostart(self) -> Dict[str, Any]:
        """移除 Windows 开机静默自启任务"""
        if not self.is_available():
            return {"success": False, "error": "非 Windows 环境"}

        task_name = self.autostart_task_name
        if HAS_WIN32COM:
            try:
                _ensure_com_initialized()
                ts = win32com.client.Dispatch("Schedule.Service")
                ts.Connect()
                root = ts.GetFolder("\\")
                root.DeleteTask(task_name, 0)
                return {"success": True, "registered": False, "message": "已关闭 Windows 开机静默自启"}
            except Exception:
                pass

        proc = subprocess.run(
            ["schtasks", "/delete", "/tn", task_name, "/f"],
            shell=False,
            capture_output=True,
            text=True,
            errors="replace",
            creationflags=NO_WINDOW_FLAGS,
        )
        if proc.returncode == 0:
            return {"success": True, "registered": False, "message": "已关闭 Windows 开机静默自启"}

        del_err = proc.stderr.strip() or proc.stdout.strip()
        if "找不到" in del_err or "cannot find" in del_err.lower() or "does not exist" in del_err.lower():
            return {"success": True, "registered": False, "message": "开机静默自启当前未注册"}
        if "拒绝访问" in del_err or "Access is denied" in del_err:
            ok, msg = _run_elevated_schtasks(f'/delete /tn "{task_name}" /f')
            if ok:
                return {"success": True, "registered": False, "message": "已通过管理员权限关闭 Windows 开机静默自启"}
            return {"success": False, "error": msg}

        return {"success": False, "error": del_err}

    def get_boot_autostart_status(self) -> Dict[str, Any]:
        """查询开机静默自启任务在 Windows 系统中的注册状态"""
        if not self.is_available():
            return {"registered": False, "available": False, "state_label": "不支持"}

        task_name = self.autostart_task_name
        if HAS_WIN32COM:
            try:
                _ensure_com_initialized()
                ts = win32com.client.Dispatch("Schedule.Service")
                ts.Connect()
                root = ts.GetFolder("\\")
                task = root.GetTask(task_name)
                if task:
                    return {
                        "registered": True,
                        "available": True,
                        "enabled": bool(task.Enabled),
                        "task_name": task_name,
                        "state_label": "已注册" if task.Enabled else "已禁用",
                    }
            except Exception:
                pass

        try:
            proc = subprocess.run(
                ["schtasks", "/query", "/tn", task_name, "/fo", "CSV", "/nh"],
                shell=False,
                capture_output=True,
                text=True,
                errors="replace",
                creationflags=NO_WINDOW_FLAGS,
            )
            if proc.returncode == 0 and task_name in proc.stdout:
                return {
                    "registered": True,
                    "available": True,
                    "enabled": True,
                    "task_name": task_name,
                    "state_label": "已注册",
                }
        except Exception:
            pass

        return {
            "registered": False,
            "available": True,
            "enabled": False,
            "task_name": task_name,
            "state_label": "未注册",
        }

    def sync_boot_autostart(self, enabled: bool) -> Dict[str, Any]:
        """根据全局设置同步注册或移除 Windows 开机静默自启任务"""
        if enabled:
            return self.register_boot_autostart()
        return self.unregister_boot_autostart()


windows_scheduler_service = WindowsSchedulerService()

