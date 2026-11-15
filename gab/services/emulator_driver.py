# -*- coding: utf-8 -*-
"""
模拟器多开驱动与通用 ADB 控制中心 (Emulator Driver & ADB Helper)
负责：
1. 自动识别主流安卓模拟器 (雷电 / MuMu12 / 夜神 / 逍遥 / 通用回退) 并按实例索引精确启停
2. 提供零黑框、带超时保护的通用 ADB 能力 (连接检测、系统引导就绪、包名存活探测、单独强停与拉起)
"""

import io
import json
import os
import re
import shutil
import subprocess
import tempfile
from abc import ABC, abstractmethod
from typing import Any, Dict, List, Optional, Tuple

import psutil

from gab.core.win_utils import DETACHED_FLAGS, NO_WINDOW_FLAGS, decode_console_bytes

GENERIC_EMULATOR_EXES = (
    "MuMuPlayer.exe",
    "MuMuNxDevice.exe",
    "NemuPlayer.exe",
    "dnplayer.exe",
    "HD-Player.exe",
    "Nox.exe",
    "MEmu.exe",
)


class AdbHelper:
    """通用 ADB 命令执行与 Android 应用生命周期探测工具"""

    _CANDIDATE_REL_PATHS = (
        "adb.exe",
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
        return bool(ok2 and state2.strip().lower() == "device")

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
        pkgs = []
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

    @staticmethod
    def _pick_best_apk_icon_entry(unzip_list_output: str) -> str:
        """从 unzip -l 输出中挑选最可能是游戏主图标的高清位图路径"""
        candidates: List[Tuple[int, int, str]] = []
        dpi_weights = {
            "xxxhdpi": 60,
            "xxhdpi": 50,
            "xhdpi": 40,
            "hdpi": 30,
            "mdpi": 20,
            "ldpi": 10,
        }
        for line in unzip_list_output.splitlines():
            m = re.match(r"^\s*(\d+)\s+\S+\s+\S+\s+(.+?)\s*$", line)
            if not m:
                continue
            fsize = int(m.group(1))
            entry = m.group(2).strip()
            lower = entry.lower()
            if fsize <= 0 or lower.endswith(".9.png"):
                continue
            if not lower.endswith((".png", ".webp", ".jpg", ".jpeg")):
                continue
            if not (lower.startswith("res/") or "mipmap" in lower or "drawable" in lower):
                continue

            bname = os.path.basename(lower)
            stem = os.path.splitext(bname)[0]
            if stem in ("ic_launcher", "app_icon", "game_icon"):
                name_score = 120
            elif stem in ("ic_launcher_round", "ic_app_icon"):
                name_score = 110
            elif "ic_launcher" in stem or "app_icon" in stem:
                name_score = 90
            elif "icon" in stem and "bg" not in stem and "background" not in stem and "notification" not in stem:
                name_score = 60
            else:
                continue

            dpi_score = 0
            for dpi_tag, w in dpi_weights.items():
                if dpi_tag in lower:
                    dpi_score = w
                    break

            candidates.append((name_score + dpi_score, fsize, entry))

        if not candidates:
            return ""
        candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
        return candidates[0][2]

    @staticmethod
    def _is_valid_image_bytes(raw: bytes) -> bool:
        if not raw:
            return False
        try:
            from PIL import Image
            with Image.open(io.BytesIO(raw)) as im:
                im.verify()
            return True
        except Exception:
            return False

    @classmethod
    def _read_apk_entry_bytes(
        cls, adb_exe: str, adb_addr: str, unzip_parts: List[str], apk_path: str, entry: str
    ) -> Optional[bytes]:
        """优先通过 exec-out 流式读取 APK 内部条目，失败时回退至设备端临时解压 + pull"""
        try:
            res = subprocess.run(
                [adb_exe, "-s", adb_addr, "exec-out", *unzip_parts, "-p", apk_path, entry],
                capture_output=True,
                timeout=8.0,
                creationflags=NO_WINDOW_FLAGS,
            )
            if res.returncode == 0 and cls._is_valid_image_bytes(res.stdout):
                return res.stdout
        except Exception:
            pass

        remote_tmp = "/data/local/tmp/gab_icon_tmp.bin"
        local_tmp = ""
        try:
            cmd_str = " ".join(unzip_parts)
            ok_uz, _ = cls.run_adb(
                adb_exe, ["-s", adb_addr, "shell", f'{cmd_str} -p "{apk_path}" "{entry}" > {remote_tmp}'], timeout=8.0
            )
            if not ok_uz:
                return None
            fd, local_tmp = tempfile.mkstemp(prefix="gab_icon_", suffix=".bin")
            os.close(fd)
            ok_pull, _ = cls.run_adb(adb_exe, ["-s", adb_addr, "pull", remote_tmp, local_tmp], timeout=8.0)
            if ok_pull and os.path.isfile(local_tmp):
                with open(local_tmp, "rb") as f:
                    data = f.read()
                if cls._is_valid_image_bytes(data):
                    return data
        except Exception:
            pass
        finally:
            cls.run_adb(adb_exe, ["-s", adb_addr, "shell", "rm", "-f", remote_tmp], timeout=3.0)
            if local_tmp and os.path.isfile(local_tmp):
                try:
                    os.remove(local_tmp)
                except Exception:
                    pass
        return None

    @classmethod
    def extract_package_icon_bytes(cls, adb_addr: str, package_name: str, emu_dir: str = "") -> Optional[bytes]:
        """轻量化从模拟器内目标 APK 提取图标位图字节 (免全量拉取 APK)"""
        pkg = (package_name or "").strip()
        adb_exe = cls.resolve_adb_executable(emu_dir)
        if not pkg or not adb_exe or not cls.ensure_connected(adb_addr, emu_dir):
            return None

        ok_path, out_path = cls.run_adb(adb_exe, ["-s", adb_addr, "shell", "pm", "path", pkg], timeout=4.0)
        apk_paths = [
            line[len("package:"):].strip()
            for line in (out_path or "").splitlines()
            if line.strip().startswith("package:")
        ] if ok_path else []
        if not apk_paths:
            return None
        apk_path = next((p for p in apk_paths if p.endswith("base.apk")), apk_paths[0])

        for unzip_parts in (["unzip"], ["busybox", "unzip"]):
            ok_ls, out_ls = cls.run_adb(
                adb_exe, ["-s", adb_addr, "shell", *unzip_parts, "-l", apk_path], timeout=8.0
            )
            if ok_ls and out_ls:
                entry = cls._pick_best_apk_icon_entry(out_ls)
                if entry:
                    return cls._read_apk_entry_bytes(adb_exe, adb_addr, unzip_parts, apk_path, entry)
        return None


class BaseEmulatorDriver(ABC):
    """模拟器多开 CLI 驱动基类"""

    driver_name: str = "base"

    def __init__(self, emu_dir: str):
        self.emu_dir = emu_dir

    @abstractmethod
    def is_running(self, index: int) -> Optional[bool]:
        """检测指定索引的模拟器实例是否正在运行"""

    @abstractmethod
    def launch(self, index: int) -> bool:
        """启动指定索引的模拟器实例"""

    @abstractmethod
    def quit(self, index: int) -> bool:
        """关闭指定索引的模拟器实例"""

    @abstractmethod
    def get_adb_address(self, index: int) -> str:
        """推导或查询指定索引实例对应的 ADB 连接地址 (如 127.0.0.1:5555)"""

    def launch_app(self, index: int, package_name: str) -> bool:
        """可选：通过模拟器原生 CLI 直接拉起指定包名应用"""
        return False


class LDPlayerDriver(BaseEmulatorDriver):
    """雷电模拟器驱动 (ldconsole.exe)"""

    driver_name = "ldplayer"

    def __init__(self, emu_dir: str, console_exe: str):
        super().__init__(emu_dir)
        self.console_exe = console_exe

    def is_running(self, index: int) -> Optional[bool]:
        try:
            out = subprocess.check_output(
                [self.console_exe, "isrunning", "--index", str(index)],
                timeout=4,
                creationflags=NO_WINDOW_FLAGS,
            )
            return decode_console_bytes(out).strip().lower() == "running"
        except Exception:
            return None

    def launch(self, index: int) -> bool:
        try:
            subprocess.Popen(
                [self.console_exe, "launch", "--index", str(index)],
                cwd=self.emu_dir,
                creationflags=DETACHED_FLAGS,
                close_fds=True,
            )
            return True
        except Exception:
            return False

    def quit(self, index: int) -> bool:
        try:
            subprocess.run(
                [self.console_exe, "quit", "--index", str(index)],
                cwd=self.emu_dir,
                timeout=8,
                creationflags=NO_WINDOW_FLAGS,
            )
            return True
        except Exception:
            return False

    def get_adb_address(self, index: int) -> str:
        return f"127.0.0.1:{5555 + max(0, int(index)) * 2}"

    def launch_app(self, index: int, package_name: str) -> bool:
        try:
            res = subprocess.run(
                [self.console_exe, "runapp", "--index", str(index), "--packagename", package_name],
                cwd=self.emu_dir,
                timeout=8,
                creationflags=NO_WINDOW_FLAGS,
            )
            return res.returncode == 0
        except Exception:
            return False


class MuMu12Driver(BaseEmulatorDriver):
    """MuMu 模拟器 12 驱动 (MuMuManager.exe)"""

    driver_name = "mumu12"

    def __init__(self, emu_dir: str, manager_exe: str):
        super().__init__(emu_dir)
        self.manager_exe = manager_exe

    def _query_info(self, index: int) -> Optional[Dict[str, Any]]:
        try:
            out = subprocess.check_output(
                [self.manager_exe, "info", "-v", str(index)],
                timeout=4,
                creationflags=NO_WINDOW_FLAGS,
            )
            raw = decode_console_bytes(out).strip()
            if raw.startswith("{"):
                return json.loads(raw)
        except Exception:
            pass
        return None

    def is_running(self, index: int) -> Optional[bool]:
        info = self._query_info(index)
        if info is not None:
            if "is_process_started" in info:
                return bool(info["is_process_started"])
            state = str(info.get("player_state", "")).lower()
            if state:
                return state in ("start_finished", "running", "starting")
        return None

    def launch(self, index: int) -> bool:
        try:
            subprocess.Popen(
                [self.manager_exe, "control", "-v", str(index), "launch"],
                cwd=os.path.dirname(self.manager_exe) or self.emu_dir,
                creationflags=DETACHED_FLAGS,
                close_fds=True,
            )
            return True
        except Exception:
            return False

    def quit(self, index: int) -> bool:
        try:
            subprocess.run(
                [self.manager_exe, "control", "-v", str(index), "shutdown"],
                cwd=os.path.dirname(self.manager_exe) or self.emu_dir,
                timeout=8,
                creationflags=NO_WINDOW_FLAGS,
            )
            return True
        except Exception:
            return False

    def get_adb_address(self, index: int) -> str:
        info = self._query_info(index)
        if info:
            host = info.get("adb_host_ip") or "127.0.0.1"
            port = info.get("adb_port")
            if port:
                return f"{host}:{port}"
        return f"127.0.0.1:{16384 + max(0, int(index)) * 32}"


class NoxDriver(BaseEmulatorDriver):
    """夜神模拟器驱动 (NoxConsole.exe)"""

    driver_name = "nox"

    def __init__(self, emu_dir: str, console_exe: str):
        super().__init__(emu_dir)
        self.console_exe = console_exe

    def is_running(self, index: int) -> Optional[bool]:
        try:
            out = subprocess.check_output(
                [self.console_exe, "list"],
                timeout=4,
                creationflags=NO_WINDOW_FLAGS,
            )
            prefix = f"{index},"
            for line in decode_console_bytes(out).splitlines():
                if line.strip().startswith(prefix):
                    cols = [c.strip() for c in line.split(",")]
                    # 夜神 list 输出末尾列通常包含主进程 PID (>0 表示运行中)
                    if len(cols) >= 6:
                        pid_col = cols[5]
                        return pid_col.isdigit() and int(pid_col) > 0
            return False
        except Exception:
            return None

    def launch(self, index: int) -> bool:
        try:
            subprocess.Popen(
                [self.console_exe, "launch", f"-index:{index}"],
                cwd=self.emu_dir,
                creationflags=DETACHED_FLAGS,
                close_fds=True,
            )
            return True
        except Exception:
            return False

    def quit(self, index: int) -> bool:
        try:
            subprocess.run(
                [self.console_exe, "quit", f"-index:{index}"],
                cwd=self.emu_dir,
                timeout=8,
                creationflags=NO_WINDOW_FLAGS,
            )
            return True
        except Exception:
            return False

    def get_adb_address(self, index: int) -> str:
        idx = max(0, int(index))
        port = 62001 if idx == 0 else 62024 + idx
        return f"127.0.0.1:{port}"


class MEmuDriver(BaseEmulatorDriver):
    """逍遥模拟器驱动 (memuc.exe)"""

    driver_name = "memu"

    def __init__(self, emu_dir: str, memuc_exe: str):
        super().__init__(emu_dir)
        self.memuc_exe = memuc_exe

    def is_running(self, index: int) -> Optional[bool]:
        try:
            out = subprocess.check_output(
                [self.memuc_exe, "isvmrunning", "-i", str(index)],
                timeout=4,
                creationflags=NO_WINDOW_FLAGS,
            )
            return decode_console_bytes(out).strip().lower() == "running"
        except Exception:
            return None

    def launch(self, index: int) -> bool:
        try:
            subprocess.Popen(
                [self.memuc_exe, "start", "-i", str(index)],
                cwd=self.emu_dir,
                creationflags=DETACHED_FLAGS,
                close_fds=True,
            )
            return True
        except Exception:
            return False

    def quit(self, index: int) -> bool:
        try:
            subprocess.run(
                [self.memuc_exe, "stop", "-i", str(index)],
                cwd=self.emu_dir,
                timeout=8,
                creationflags=NO_WINDOW_FLAGS,
            )
            return True
        except Exception:
            return False

    def get_adb_address(self, index: int) -> str:
        try:
            out = subprocess.check_output(
                [self.memuc_exe, "getadbport", "-i", str(index)],
                timeout=4,
                creationflags=NO_WINDOW_FLAGS,
            )
            port = decode_console_bytes(out).strip()
            if port.isdigit():
                return f"127.0.0.1:{port}"
        except Exception:
            pass
        return f"127.0.0.1:{21503 + max(0, int(index)) * 10}"


class GenericEmulatorDriver(BaseEmulatorDriver):
    """通用模拟器回退驱动 (直接基于主程序 .exe 检测与拉起)"""

    driver_name = "generic"

    def __init__(self, emu_dir: str, main_exe: str):
        super().__init__(emu_dir)
        self.main_exe = main_exe

    def is_running(self, index: int) -> Optional[bool]:
        target_norm = os.path.normcase(os.path.abspath(self.main_exe))
        try:
            for proc in psutil.process_iter(["exe"]):
                exe = proc.info.get("exe")
                if exe and os.path.normcase(os.path.abspath(exe)) == target_norm:
                    return True
            return False
        except Exception:
            return None

    def launch(self, index: int) -> bool:
        try:
            subprocess.Popen(
                [self.main_exe],
                cwd=self.emu_dir,
                creationflags=DETACHED_FLAGS,
                close_fds=True,
            )
            return True
        except Exception:
            return False

    def quit(self, index: int) -> bool:
        target_norm = os.path.normcase(os.path.abspath(self.main_exe))
        killed = False
        try:
            for proc in psutil.process_iter(["exe"]):
                exe = proc.info.get("exe")
                if exe and os.path.normcase(os.path.abspath(exe)) == target_norm:
                    proc.terminate()
                    killed = True
        except Exception:
            pass
        return killed

    def get_adb_address(self, index: int) -> str:
        return ""


class EmulatorDriverManager:
    """模拟器驱动工厂与统一调度门面"""

    @staticmethod
    def get_driver(emu_dir: str) -> Optional[BaseEmulatorDriver]:
        """根据模拟器安装目录自动匹配最优多开驱动"""
        emu_dir = (emu_dir or "").strip()
        if not emu_dir or not os.path.isdir(emu_dir):
            return None

        ldconsole = os.path.join(emu_dir, "ldconsole.exe")
        if os.path.isfile(ldconsole):
            return LDPlayerDriver(emu_dir, ldconsole)

        for mumu_rel in ("MuMuManager.exe", os.path.join("nx_main", "MuMuManager.exe")):
            mumu_mgr = os.path.join(emu_dir, mumu_rel)
            if os.path.isfile(mumu_mgr):
                return MuMu12Driver(emu_dir, mumu_mgr)

        nox_console = os.path.join(emu_dir, "NoxConsole.exe")
        if os.path.isfile(nox_console):
            return NoxDriver(emu_dir, nox_console)

        for memu_rel in ("memuc.exe", "MEmuConsole.exe"):
            memuc = os.path.join(emu_dir, memu_rel)
            if os.path.isfile(memuc):
                return MEmuDriver(emu_dir, memuc)

        for cand in GENERIC_EMULATOR_EXES:
            for rel in (cand, os.path.join("nx_main", cand)):
                cand_path = os.path.join(emu_dir, rel)
                if os.path.isfile(cand_path):
                    return GenericEmulatorDriver(emu_dir, cand_path)

        return None

    def resolve_adb_address(self, emu_dir: str, index: int = 0, custom_adb: str = "") -> str:
        """优先返回用户显式配置的 ADB 地址，否则交由对应模拟器驱动推导"""
        custom = (custom_adb or "").strip()
        if custom:
            return custom
        driver = self.get_driver(emu_dir)
        return driver.get_adb_address(index) if driver else ""

    def is_instance_running(self, emu_dir: str, index: int = 0) -> Optional[bool]:
        """精确探测指定索引的模拟器实例是否运行中"""
        driver = self.get_driver(emu_dir)
        return driver.is_running(index) if driver else None

    def launch_instance(self, emu_dir: str, index: int = 0) -> Tuple[bool, str]:
        """按驱动启动指定索引的模拟器实例，返回 (是否发起成功, 驱动名称)"""
        driver = self.get_driver(emu_dir)
        if not driver:
            return False, ""
        return driver.launch(index), driver.driver_name

    def quit_instance(self, emu_dir: str, index: int = 0) -> Tuple[bool, str]:
        """按驱动优雅关闭指定索引的模拟器实例，返回 (是否执行成功, 驱动名称)"""
        driver = self.get_driver(emu_dir)
        if not driver:
            return False, ""
        return driver.quit(index), driver.driver_name


emulator_driver_manager = EmulatorDriverManager()

