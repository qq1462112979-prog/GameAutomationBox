# -*- coding: utf-8 -*-
"""
通用 ADB 命令执行与 Android 应用生命周期探测工具 (ADB Helper)
负责：
1. 自动探测模拟器目录或系统 PATH 中的 adb.exe
2. 提供零黑框、带超时保护的设备连接、系统引导就绪、包名存活探测、强停与拉起能力
"""

import os
import re
import shutil
import subprocess
from typing import List, Optional, Tuple

from gab.core.win_utils import NO_WINDOW_FLAGS, decode_console_bytes


class AdbHelper:
    """通用 ADB 命令执行与 Android 应用生命周期探测工具"""

    _CANDIDATE_REL_PATHS = (
        "adb.exe",
        "HD-Adb.exe",
        os.path.join("nx_main", "adb.exe"),
        os.path.join("shell", "adb.exe"),
        os.path.join("bin", "adb.exe"),
        os.path.join("platform-tools", "adb.exe"),
    )

    @classmethod
    def resolve_adb_executable(cls, emu_dir: str = "") -> str:
        """优先从模拟器目录查找自带 adb.exe，缺失时回退系统 PATH"""
        if emu_dir and os.path.isdir(emu_dir):
            for rel in cls._CANDIDATE_REL_PATHS:
                cand = os.path.join(emu_dir, rel)
                if os.path.isfile(cand):
                    return cand
        found = shutil.which("adb")
        return found or ""

    @staticmethod
    def run_adb(adb_exe: str, args: List[str], timeout: float = 4.0) -> Tuple[bool, str]:
        """静默执行 ADB 命令并返回 (是否成功, 标准输出)"""
        if not adb_exe:
            return False, ""
        try:
            res = subprocess.run(
                [adb_exe, *args],
                capture_output=True,
                timeout=timeout,
                creationflags=NO_WINDOW_FLAGS,
            )
            out = decode_console_bytes(res.stdout or b"").strip()
            return res.returncode == 0, out
        except Exception:
            return False, ""

    @classmethod
    def ensure_connected(cls, adb_addr: str, emu_dir: str = "") -> bool:
        """确保目标 ADB 设备已连接且处于 device 状态"""
        adb_addr = (adb_addr or "").strip()
        if not adb_addr:
            return False
        adb_exe = cls.resolve_adb_executable(emu_dir)
        if not adb_exe:
            return False

        ok, state = cls.run_adb(adb_exe, ["-s", adb_addr, "get-state"], timeout=2.5)
        if ok and state.strip().lower() == "device":
            return True

        cls.run_adb(adb_exe, ["connect", adb_addr], timeout=3.5)
        ok2, state2 = cls.run_adb(adb_exe, ["-s", adb_addr, "get-state"], timeout=2.5)
        return ok2 and state2.strip().lower() == "device"

    @classmethod
    def is_boot_completed(cls, adb_addr: str, emu_dir: str = "") -> bool:
        """检测 Android 系统是否已完成引导 (sys.boot_completed == 1)"""
        if not cls.ensure_connected(adb_addr, emu_dir):
            return False
        adb_exe = cls.resolve_adb_executable(emu_dir)
        ok, out = cls.run_adb(
            adb_exe, ["-s", adb_addr, "shell", "getprop", "sys.boot_completed"], timeout=3.0
        )
        return ok and out.strip() == "1"

    @classmethod
    def get_package_pid(cls, adb_addr: str, package_name: str, emu_dir: str = "") -> Optional[int]:
        """探测模拟器内部指定 Android 包名的进程 PID；未运行返回 None"""
        pkg = (package_name or "").strip()
        if not pkg or not cls.ensure_connected(adb_addr, emu_dir):
            return None
        adb_exe = cls.resolve_adb_executable(emu_dir)

        ok, out = cls.run_adb(adb_exe, ["-s", adb_addr, "shell", "pidof", pkg], timeout=3.0)
        if ok and out:
            for token in out.split():
                if token.isdigit():
                    return int(token)

        # 兼容未内置 pidof 的精简系统镜像，回退 ps 解析
        for ps_cmd in (["-s", adb_addr, "shell", "ps", "-A"], ["-s", adb_addr, "shell", "ps"]):
            ok_ps, out_ps = cls.run_adb(adb_exe, ps_cmd, timeout=3.5)
            if not ok_ps or not out_ps:
                continue
            for line in out_ps.splitlines():
                parts = line.split()
                if len(parts) >= 2 and parts[-1] == pkg:
                    for col in parts[1:3]:
                        if col.isdigit():
                            return int(col)
                    return 1
        return None

    @classmethod
    def is_package_running(cls, adb_addr: str, package_name: str, emu_dir: str = "") -> bool:
        """判断模拟器内部指定包名游戏是否正在运行"""
        return cls.get_package_pid(adb_addr, package_name, emu_dir) is not None

    @classmethod
    def launch_package(cls, adb_addr: str, package_name: str, emu_dir: str = "") -> bool:
        """通过 ADB 启动指定包名的 Android 应用 (优先 resolve-activity + am start，回退 monkey)"""
        pkg = (package_name or "").strip()
        adb_exe = cls.resolve_adb_executable(emu_dir)
        if not pkg or not adb_exe or not cls.ensure_connected(adb_addr, emu_dir):
            return False

        # 通道 1: 标准 Android resolve-activity + am start (最稳定，兼容各类游戏 Activity)
        ok_res, out_res = cls.run_adb(
            adb_exe, ["-s", adb_addr, "shell", "cmd", "package", "resolve-activity", "--brief", pkg], timeout=6.0
        )
        if ok_res and out_res:
            comp = ""
            for line in reversed(out_res.splitlines()):
                s = line.strip()
                if "/" in s and " " not in s and not s.lower().startswith("error"):
                    comp = s
                    break
            if comp:
                ok_am, out_am = cls.run_adb(
                    adb_exe, ["-s", adb_addr, "shell", "am", "start", "-n", comp], timeout=8.0
                )
                if ok_am and "error:" not in (out_am or "").lower():
                    return True

        # 通道 2: 回退 monkey (兼容精简/老旧系统，并校验未发生 aborted)
        ok_mk, out_mk = cls.run_adb(
            adb_exe,
            ["-s", adb_addr, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"],
            timeout=8.0,
        )
        low_mk = (out_mk or "").lower()
        if ok_mk and "aborted" not in low_mk and "no activities found" not in low_mk:
            return True
        return False

    @classmethod
    def force_stop_package(cls, adb_addr: str, package_name: str, emu_dir: str = "") -> bool:
        """通过 ADB am force-stop 单独关闭模拟器内的指定应用，不影响模拟器本身"""
        pkg = (package_name or "").strip()
        if not pkg or not cls.ensure_connected(adb_addr, emu_dir):
            return False
        adb_exe = cls.resolve_adb_executable(emu_dir)
        ok, _ = cls.run_adb(
            adb_exe, ["-s", adb_addr, "shell", "am", "force-stop", pkg], timeout=4.0
        )
        return ok

    @classmethod
    def list_third_party_packages(cls, adb_addr: str, emu_dir: str = "") -> List[str]:
        """列出模拟器中已安装的第三方应用包名 (pm list packages -3)"""
        if not cls.ensure_connected(adb_addr, emu_dir):
            return []
        adb_exe = cls.resolve_adb_executable(emu_dir)
        ok, out = cls.run_adb(
            adb_exe, ["-s", adb_addr, "shell", "pm", "list", "packages", "-3"], timeout=6.0
        )
        if not ok or not out:
            return []
        pkgs: List[str] = []
        for line in out.splitlines():
            s = line.strip()
            if s.startswith("package:"):
                pkg = s[len("package:"):].strip()
                if pkg:
                    pkgs.append(pkg)
        return sorted(set(pkgs))

    @classmethod
    def get_foreground_package(cls, adb_addr: str, emu_dir: str = "") -> str:
        """探测模拟器当前前台窗口所属的应用包名"""
        if not cls.ensure_connected(adb_addr, emu_dir):
            return ""
        adb_exe = cls.resolve_adb_executable(emu_dir)
        for cmd in (
            ["-s", adb_addr, "shell", "dumpsys", "window", "windows"],
            ["-s", adb_addr, "shell", "dumpsys", "activity", "activities"],
        ):
            ok, out = cls.run_adb(adb_exe, cmd, timeout=4.0)
            if not ok or not out:
                continue
            for line in out.splitlines():
                if "mCurrentFocus" in line or "mFocusedApp" in line or "topResumedActivity" in line:
                    m = re.search(r"([a-zA-Z0-9_]+(?:\.[a-zA-Z0-9_]+)+)/", line)
                    if m:
                        return m.group(1)
        return ""
