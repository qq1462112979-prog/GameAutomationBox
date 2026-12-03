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
from typing import Any, Dict, Optional, Tuple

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
        self.task_folder = "\\GAB"
        self.task_prefix = "GAB_Schedule_"
        self.autostart_task_name = "GAB_AutoStart_OnLogon"

    def _split_task_path(self, task_name: str) -> Tuple[str, str]:
        """解析任务路径为 (所在文件夹路径, 任务叶子名称)，默认收拢至 \\GAB 文件夹"""
        normalized = (task_name or "").strip().replace("/", "\\")
        if "\\" in normalized:
            cleaned = "\\" + normalized.lstrip("\\")
            folder, leaf = cleaned.rsplit("\\", 1)
            return (folder or "\\"), leaf
        return self.task_folder, normalized

    def _full_task_path(self, task_name: str) -> str:
        """返回包含目标文件夹的完整任务路径（如 \\GAB\\GAB_Schedule_xxx）"""
        folder, leaf = self._split_task_path(task_name)
        return f"\\{leaf}" if folder == "\\" else f"{folder}\\{leaf}"

    def _get_com_folder(self, ts: Any, folder_path: str, create: bool = False) -> Optional[Any]:
        """获取或按需创建 Windows 任务计划程序目标文件夹"""
        normalized = "\\" + (folder_path or "\\").replace("/", "\\").strip("\\")
        try:
            return ts.GetFolder(normalized)
        except Exception:
            if not create:
                return None

        current = ts.GetFolder("\\")
        parts = [p for p in normalized.split("\\") if p]
        acc = ""
        for part in parts:
            acc = f"{acc}\\{part}"
            try:
                current = ts.GetFolder(acc)
            except Exception:
                try:
                    current = current.CreateFolder(part)
                except Exception:
                    current = ts.GetFolder(acc)
        return current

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

        task_name = self._full_task_path(self._get_task_name(sched.id))
        folder_path, _ = self._split_task_path(task_name)
        target_exe, action_args = self._build_trigger_action(sched.id)

        # 优先通过 Windows Task Scheduler 2.0 COM 接口进行原子级精细注册
        res: Optional[Dict[str, Any]] = None
        if HAS_WIN32COM:
            try:
                com_res = self._register_via_com(task_name, sched, target_exe, action_args)
                if com_res.get("success"):
                    res = com_res
            except Exception as e:
                print(f"[WindowsScheduler] COM 注册遇到异常: {e}，将尝试通过 schtasks.exe 命令行兜底...")

        # 备选方案：通过 Windows 内置 schtasks.exe 命令行进行注册
        if res is None:
            res = self._register_via_schtasks(task_name, sched, target_exe, action_args)

        if res.get("success") and folder_path != "\\":
            self._cleanup_legacy_root_task(task_name)
        return res

    def _register_via_com(self, task_name: str, sched: ScheduleItem, target_exe: str, action_args: str) -> Dict[str, Any]:
        """通过 Windows Schedule.Service COM 接口精细注册任务 (支持特权自适应降级)"""
        _ensure_com_initialized()
        ts = win32com.client.Dispatch("Schedule.Service")
        ts.Connect()
        folder_path, leaf_name = self._split_task_path(task_name)
        full_task_path = self._full_task_path(task_name)
        target_folder = self._get_com_folder(ts, folder_path, create=True)
        if target_folder is None:
            raise RuntimeError(f"无法获取或创建任务计划文件夹: {folder_path}")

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
        today_iso = now.strftime("%Y-%m-%d")
        mode = getattr(sched, "schedule_mode", "daily") or "daily"
        d_time = sched.daily_time if sched.daily_time else "04:30"
        weekdays = sorted({w for w in (sched.weekdays or []) if 0 <= w <= 6})

        if mode == "weekly":
            # 每周指定星期触发 (TASK_TRIGGER_WEEKLY = 3)
            trigger = task_def.Triggers.Create(3)
            trigger.StartBoundary = f"{today_iso}T{d_time}:00"
            trigger.WeeksInterval = 1
            active_days = weekdays if weekdays else [0]
            day_mask = 0
            for w in active_days:
                day_mask |= 1 << ((w + 1) % 7)
            trigger.DaysOfWeek = day_mask
        elif mode == "daily":
            # 每日固定时间触发（兼容旧数据：若 weekdays 非全周子集则下沉为 TASK_TRIGGER_WEEKLY）
            if weekdays and weekdays != [0, 1, 2, 3, 4, 5, 6]:
                trigger = task_def.Triggers.Create(3)  # 3 = TASK_TRIGGER_WEEKLY
                trigger.StartBoundary = f"{today_iso}T{d_time}:00"
                trigger.WeeksInterval = 1
                day_mask = 0
                for w in weekdays:
                    day_mask |= 1 << ((w + 1) % 7)
                trigger.DaysOfWeek = day_mask
            else:
                trigger = task_def.Triggers.Create(2)  # 2 = TASK_TRIGGER_DAILY
                trigger.StartBoundary = f"{today_iso}T{d_time}:00"
                trigger.DaysInterval = 1
        elif mode == "monthly":
            # 每月固定日期触发 (TASK_TRIGGER_MONTHLY = 4)
            trigger = task_def.Triggers.Create(4)
            trigger.StartBoundary = f"{today_iso}T{d_time}:00"
            trigger.MonthsOfYear = 0xFFF
            m_days = sorted({d for d in (sched.month_days or []) if 1 <= d <= 31})
            use_last = sched.monthly_last_day
            if not m_days and not use_last:
                m_days = [1]
            days_mask = 0
            for d in m_days:
                days_mask |= 1 << (d - 1)
            trigger.DaysOfMonth = days_mask
            if use_last:
                trigger.RunOnLastDayOfMonth = True
        elif mode == "once":
            # 单次指定日期时间触发 (TASK_TRIGGER_TIME = 1)
            trigger = task_def.Triggers.Create(1)
            once_raw = sched.once_datetime.strip()
            if once_raw:
                once_iso = once_raw.replace(" ", "T")
                if len(once_iso) == 16:
                    once_iso = f"{once_iso}:00"
                trigger.StartBoundary = once_iso
            else:
                trigger.StartBoundary = f"{today_iso}T{d_time}:00"
        elif mode == "interval":
            # 按间隔循环触发（支持限定每日生效时段与 >=1440 分钟长周期）
            mins = max(1, sched.interval_minutes)
            win_enabled = sched.interval_window_enabled
            win_start = sched.interval_window_start.strip() or "08:00"
            win_end = sched.interval_window_end.strip() or "23:00"
            start_hhmm = win_start if win_enabled else "00:00"

            trigger = task_def.Triggers.Create(2)  # 2 = TASK_TRIGGER_DAILY
            trigger.StartBoundary = f"{today_iso}T{start_hhmm}:00"
            if mins >= 1440:
                trigger.DaysInterval = max(1, round(mins / 1440))
            else:
                trigger.DaysInterval = 1
                if win_enabled:
                    try:
                        sh, sm = win_start.split(":", 1)
                        eh, em = win_end.split(":", 1)
                        span_mins = ((int(eh) * 60 + int(em)) - (int(sh) * 60 + int(sm))) % 1440
                        if span_mins == 0:
                            span_mins = 1440
                    except Exception:
                        span_mins = 1440
                    if span_mins >= mins:
                        trigger.Repetition.Interval = f"PT{mins}M"
                        trigger.Repetition.Duration = "P1D" if span_mins >= 1440 else f"PT{span_mins}M"
                else:
                    trigger.Repetition.Interval = f"PT{mins}M"
                    trigger.Repetition.Duration = "P1D"
        else:
            trigger = task_def.Triggers.Create(2)
            trigger.StartBoundary = f"{today_iso}T{d_time}:00"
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
        reg_task = target_folder.RegisterTaskDefinition(leaf_name, task_def, 6, None, None, logon_type)

        next_run = ""
        try:
            next_run = str(reg_task.NextRunTime)
        except Exception:
            pass

        return {
            "success": True,
            "method": "COM",
            "task_name": full_task_path,
            "next_run_time": next_run,
            "wake_to_run": settings.WakeToRun,
            "message": f"已成功将计划『{sched.name}』托管至 Windows 任务计划程序！"
        }

    def _schtasks_create_with_uac(
        self,
        cmd: list[str],
        task_name: str,
        is_admin: bool,
        normal_extra: Dict[str, Any],
        uac_extra: Dict[str, Any],
        error_prefix: str,
    ) -> Dict[str, Any]:
        """通用 schtasks /create 执行与按需 UAC 提权重试原语"""
        last_err = ""
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, errors="replace", creationflags=NO_WINDOW_FLAGS)
            if proc.returncode == 0:
                return {"success": True, "method": "schtasks", "task_name": task_name, **normal_extra}
            last_err = proc.stderr.strip() or proc.stdout.strip()
        except Exception as e:
            last_err = str(e)

        if "拒绝访问" in last_err or "Access is denied" in last_err or not is_admin:
            elev_cmd = cmd[1:]
            if "/rl" not in elev_cmd:
                elev_cmd = [*elev_cmd, "/rl", "HIGHEST"]
            ok, msg = _run_elevated_schtasks(subprocess.list2cmdline(elev_cmd))
            if ok:
                return {"success": True, "method": "schtasks (UAC提权)", "task_name": task_name, **uac_extra}
            last_err = f"{last_err} -> {msg}"

        return {"success": False, "error": f"{error_prefix}: {last_err}", **({"registered": False} if "registered" in normal_extra else {})}

    def _delete_single_task(
        self,
        full_task_path: str,
        com_msg: str,
        schtasks_msg: str,
        uac_msg: str,
        ignore_missing_msg: Optional[str] = None,
    ) -> Tuple[bool, str, bool]:
        """删除精确路径下的单个 Windows 计划任务，返回 (是否成功, 消息, 是否本就不存在)"""
        folder_path, leaf_name = self._split_task_path(full_task_path)
        if HAS_WIN32COM:
            try:
                _ensure_com_initialized()
                ts = win32com.client.Dispatch("Schedule.Service")
                ts.Connect()
                target_folder = self._get_com_folder(ts, folder_path, create=False)
                if target_folder is not None:
                    target_folder.DeleteTask(leaf_name, 0)
                    return True, com_msg, False
            except Exception:
                pass

        proc = subprocess.run(
            ["schtasks", "/delete", "/tn", full_task_path, "/f"],
            shell=False,
            capture_output=True,
            text=True,
            errors="replace",
            creationflags=NO_WINDOW_FLAGS,
        )
        if proc.returncode == 0:
            return True, schtasks_msg, False

        del_err = proc.stderr.strip() or proc.stdout.strip()
        if "找不到" in del_err or "cannot find" in del_err.lower() or "does not exist" in del_err.lower():
            return True, (ignore_missing_msg or del_err), True
        if "拒绝访问" in del_err or "Access is denied" in del_err:
            ok, msg = _run_elevated_schtasks(f'/delete /tn "{full_task_path}" /f')
            if ok:
                return True, uac_msg, False
            return False, msg, False

        return False, del_err, False

    def _cleanup_legacy_root_task(self, task_name: str) -> None:
        """静默清理早期版本遗留在根目录 \\ 下的同名旧任务，避免双份触发"""
        _, leaf_name = self._split_task_path(task_name)
        legacy_path = f"\\{leaf_name}"
        try:
            task, raw_csv = self._query_single_task(legacy_path)
            if task is not None or raw_csv:
                self._delete_single_task(
                    full_task_path=legacy_path,
                    com_msg="",
                    schtasks_msg="",
                    uac_msg="",
                    ignore_missing_msg="",
                )
        except Exception:
            pass

    def _delete_task_common(
        self,
        task_name: str,
        com_msg: str,
        schtasks_msg: str,
        uac_msg: str,
        ignore_missing_msg: Optional[str] = None,
        extra: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """通用 COM 优先 + schtasks + UAC 提权删除计划任务原语（同时兼容清理根目录历史残留）"""
        tail = dict(extra or {})
        folder_path, leaf_name = self._split_task_path(task_name)
        full_path = self._full_task_path(task_name)

        ok, msg, missing = self._delete_single_task(
            full_task_path=full_path,
            com_msg=com_msg,
            schtasks_msg=schtasks_msg,
            uac_msg=uac_msg,
            ignore_missing_msg=ignore_missing_msg,
        )

        legacy_deleted = False
        if folder_path != "\\":
            legacy_path = f"\\{leaf_name}"
            l_task, l_csv = self._query_single_task(legacy_path)
            if l_task is not None or l_csv:
                l_ok, l_msg, l_missing = self._delete_single_task(
                    full_task_path=legacy_path,
                    com_msg=com_msg,
                    schtasks_msg=schtasks_msg,
                    uac_msg=uac_msg,
                    ignore_missing_msg=ignore_missing_msg,
                )
                if l_ok and not l_missing:
                    legacy_deleted = True
                    msg = l_msg
                elif not l_ok and (not ok or missing):
                    return {"success": False, "error": l_msg}

        if not ok:
            return {"success": False, "error": msg}
        if missing and not legacy_deleted and ignore_missing_msg is None:
            return {"success": False, "error": msg}
        return {"success": True, "message": msg, **tail}

    def _query_single_task(self, full_task_path: str) -> Tuple[Optional[Any], str]:
        """查询精确路径下的单个 Windows 计划任务"""
        folder_path, leaf_name = self._split_task_path(full_task_path)
        if HAS_WIN32COM:
            try:
                _ensure_com_initialized()
                ts = win32com.client.Dispatch("Schedule.Service")
                ts.Connect()
                target_folder = self._get_com_folder(ts, folder_path, create=False)
                if target_folder is not None:
                    task = target_folder.GetTask(leaf_name)
                    if task:
                        return task, ""
            except Exception:
                pass

        try:
            proc = subprocess.run(
                ["schtasks", "/query", "/tn", full_task_path, "/fo", "CSV", "/nh"],
                shell=False,
                capture_output=True,
                text=True,
                errors="replace",
                creationflags=NO_WINDOW_FLAGS,
            )
            if proc.returncode == 0 and leaf_name in proc.stdout:
                return None, proc.stdout.strip()
        except Exception:
            pass
        return None, ""

    def _query_task_common(self, task_name: str) -> Tuple[Optional[Any], str]:
        """通用 COM 任务查询 + schtasks CSV 兜底查询（优先 \\GAB 文件夹，兼容回退根目录）"""
        full_path = self._full_task_path(task_name)
        task, raw_csv = self._query_single_task(full_path)
        if task is not None or raw_csv:
            return task, raw_csv

        folder_path, leaf_name = self._split_task_path(full_path)
        if folder_path != "\\":
            return self._query_single_task(f"\\{leaf_name}")
        return None, ""

    def _register_via_schtasks(self, task_name: str, sched: ScheduleItem, target_exe: str, action_args: str) -> Dict[str, Any]:
        """通过系统 schtasks.exe 命令行兜底注册 (定时直接开启 GAB 并触发计划任务)"""
        d_time = sched.daily_time if sched.daily_time else "04:30"
        tr_cmd = f'"{target_exe}" {action_args}'
        is_admin = is_user_admin()

        weekday_names = {0: "MON", 1: "TUE", 2: "WED", 3: "THU", 4: "FRI", 5: "SAT", 6: "SUN"}
        weekdays = sorted({w for w in (sched.weekdays or []) if 0 <= w <= 6})
        mode = getattr(sched, "schedule_mode", "daily") or "daily"

        schedule_args: list[str]
        if mode == "interval":
            mins = max(1, sched.interval_minutes)
            if mins >= 1440:
                days = max(1, round(mins / 1440))
                start_t = (sched.interval_window_start or d_time) if sched.interval_window_enabled else d_time
                schedule_args = ["/sc", "DAILY", "/mo", str(days), "/st", start_t]
            else:
                schedule_args = ["/sc", "MINUTE", "/mo", str(mins)]
                if sched.interval_window_enabled:
                    schedule_args.extend(["/st", sched.interval_window_start or "08:00"])
        elif mode == "weekly":
            active_days = weekdays if weekdays else [0]
            days_csv = ",".join(weekday_names[w] for w in active_days)
            schedule_args = ["/sc", "WEEKLY", "/d", days_csv, "/st", d_time]
        elif mode == "monthly":
            m_days = sorted({d for d in (sched.month_days or []) if 1 <= d <= 31})
            if m_days:
                days_csv = ",".join(str(d) for d in m_days)
                schedule_args = ["/sc", "MONTHLY", "/d", days_csv, "/st", d_time]
            elif sched.monthly_last_day:
                schedule_args = ["/sc", "MONTHLY", "/mo", "LASTDAY", "/m", "*", "/st", d_time]
            else:
                schedule_args = ["/sc", "MONTHLY", "/d", "1", "/st", d_time]
        elif mode == "once":
            once_raw = sched.once_datetime.strip().replace("T", " ")
            if " " in once_raw:
                o_date, o_time = once_raw.split(" ", 1)
                schedule_args = ["/sc", "ONCE", "/sd", o_date.replace("-", "/"), "/st", o_time[:5]]
            else:
                schedule_args = ["/sc", "ONCE", "/st", d_time]
        elif weekdays and weekdays != [0, 1, 2, 3, 4, 5, 6]:
            days_csv = ",".join(weekday_names[w] for w in weekdays)
            schedule_args = ["/sc", "WEEKLY", "/d", days_csv, "/st", d_time]
        else:
            schedule_args = ["/sc", "DAILY", "/st", d_time]

        full_task_path = self._full_task_path(task_name)
        cmd = ["schtasks", "/create", "/tn", full_task_path, "/tr", tr_cmd, "/f", *schedule_args]
        if is_admin:
            cmd.extend(["/rl", "HIGHEST"])

        return self._schtasks_create_with_uac(
            cmd=cmd,
            task_name=full_task_path,
            is_admin=is_admin,
            normal_extra={
                "highest_privilege": is_admin,
                "message": f"已成功将计划『{sched.name}』注册至 Windows 任务计划程序！",
            },
            uac_extra={
                "highest_privilege": True,
                "message": f"已通过管理员权限将计划『{sched.name}』注册至 Windows 任务计划程序！",
            },
            error_prefix="schtasks 注册失败",
        )

    def unregister_schedule(self, schedule_id: str) -> Dict[str, Any]:
        """从 Windows 任务计划程序中移除指定的定时任务"""
        if not self.is_available():
            return {"success": False, "error": "非 Windows 环境"}

        task_name = self._full_task_path(self._get_task_name(schedule_id))
        return self._delete_task_common(
            task_name=task_name,
            com_msg=f"已成功从 Windows 系统移除任务计划: {task_name}",
            schtasks_msg=f"已移除 Windows 系统任务: {task_name}",
            uac_msg=f"已通过管理员权限移除系统任务: {task_name}",
        )

    def get_task_status(self, schedule_id: str) -> Dict[str, Any]:
        """查询指定的任务在 Windows 系统的当前注册与执行状态"""
        if not self.is_available():
            return {"registered": False, "available": False}

        task_name = self._full_task_path(self._get_task_name(schedule_id))
        task, raw_csv = self._query_task_common(task_name)
        if task is not None:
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
            state_names = {0: "未知", 1: "已禁用", 2: "队列中", 3: "就绪", 4: "运行中"}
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
        if raw_csv:
            return {
                "registered": True,
                "available": True,
                "task_name": task_name,
                "state_label": "已就绪",
                "raw_query": raw_csv,
            }

        return {
            "registered": False,
            "available": True,
            "task_name": task_name,
            "state_label": "未注册",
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

        if getattr(config_manager.config.settings, "auto_start_on_boot", False) and is_user_admin():
            cur_task, cur_csv = self._query_single_task(self._full_task_path(self.autostart_task_name))
            if cur_task is None and not cur_csv:
                legacy_task, legacy_csv = self._query_single_task(f"\\{self.autostart_task_name}")
                if legacy_task is not None or legacy_csv:
                    self.register_boot_autostart()

        return {"success": True, "synced_count": synced}

    # ------------------------------------------------------------------
    # Windows 登录静默自启托管 (GAB_AutoStart_OnLogon -> --tray --silent)
    # ------------------------------------------------------------------
    def register_boot_autostart(self) -> Dict[str, Any]:
        """注册 Windows 用户登录时自动静默启动 GAB 并驻留系统托盘（支持高权限无 UAC 弹窗）"""
        if not self.is_available():
            return {"success": False, "error": "当前操作系统非 Windows，不支持开机静默自启"}

        folder_path, leaf_name = self._split_task_path(self.autostart_task_name)
        full_task_path = self._full_task_path(self.autostart_task_name)
        target_exe, action_args = self._build_boot_autostart_action()
        is_admin = is_user_admin()

        if HAS_WIN32COM:
            try:
                _ensure_com_initialized()
                ts = win32com.client.Dispatch("Schedule.Service")
                ts.Connect()
                target_folder = self._get_com_folder(ts, folder_path, create=True)
                if target_folder is None:
                    raise RuntimeError(f"无法获取或创建任务计划文件夹: {folder_path}")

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
                target_folder.RegisterTaskDefinition(leaf_name, task_def, 6, None, None, logon_type)
                if folder_path != "\\":
                    self._cleanup_legacy_root_task(leaf_name)
                return {
                    "success": True,
                    "method": "COM",
                    "task_name": full_task_path,
                    "registered": True,
                    "highest_privilege": is_admin,
                    "message": "已启用 Windows 开机静默自启（驻留系统托盘）",
                }
            except Exception as e:
                print(f"[WindowsScheduler] 开机自启 COM 注册异常: {e}，将回退至 schtasks.exe...")

        tr_cmd = f'"{target_exe}" {action_args}'
        cmd = ["schtasks", "/create", "/tn", full_task_path, "/tr", tr_cmd, "/sc", "ONLOGON", "/f"]
        if is_admin:
            cmd.extend(["/rl", "HIGHEST"])

        res = self._schtasks_create_with_uac(
            cmd=cmd,
            task_name=full_task_path,
            is_admin=is_admin,
            normal_extra={
                "registered": True,
                "highest_privilege": is_admin,
                "message": "已启用 Windows 开机静默自启（驻留系统托盘）",
            },
            uac_extra={
                "registered": True,
                "highest_privilege": True,
                "message": "已通过管理员权限启用 Windows 开机静默自启（驻留系统托盘）",
            },
            error_prefix="注册开机静默自启失败",
        )
        if res.get("success") and folder_path != "\\":
            self._cleanup_legacy_root_task(leaf_name)
        return res

    def unregister_boot_autostart(self) -> Dict[str, Any]:
        """移除 Windows 开机静默自启任务"""
        if not self.is_available():
            return {"success": False, "error": "非 Windows 环境"}

        return self._delete_task_common(
            task_name=self._full_task_path(self.autostart_task_name),
            com_msg="已关闭 Windows 开机静默自启",
            schtasks_msg="已关闭 Windows 开机静默自启",
            uac_msg="已通过管理员权限关闭 Windows 开机静默自启",
            ignore_missing_msg="开机静默自启当前未注册",
            extra={"registered": False},
        )

    def get_boot_autostart_status(self) -> Dict[str, Any]:
        """查询开机静默自启任务在 Windows 系统中的注册状态"""
        if not self.is_available():
            return {"registered": False, "available": False, "state_label": "不支持"}

        task_name = self._full_task_path(self.autostart_task_name)
        task, raw_csv = self._query_task_common(task_name)
        if task is not None:
            return {
                "registered": True,
                "available": True,
                "enabled": bool(task.Enabled),
                "task_name": task_name,
                "state_label": "已注册" if task.Enabled else "已禁用",
            }
        if raw_csv:
            return {
                "registered": True,
                "available": True,
                "enabled": True,
                "task_name": task_name,
                "state_label": "已注册",
            }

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

