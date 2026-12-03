# -*- coding: utf-8 -*-
"""
模拟器多开驱动与统一调度门面 (Emulator Driver Facade)
负责：
1. 自动识别主流安卓模拟器 (雷电 / MuMu12 / 夜神 / 逍遥 / 蓝叠 / 通用回退) 并按实例索引精确启停
2. 统一共享 CLI 执行 helper 并向外重导出 AdbHelper / BaseEmulatorDriver / BlueStacksDriver
"""

import json
import os
import subprocess
import threading
import time
from typing import Any, Dict, List, Optional, Tuple

import psutil

from gab.core.win_utils import NO_WINDOW_FLAGS, decode_console_bytes, launch_detached_process
from gab.services.adb_helper import AdbHelper
from gab.services.emulator_base import GENERIC_EMULATOR_EXES, BaseEmulatorDriver
from gab.services.emulator_bluestacks import BlueStacksDriver

__all__ = [
    "GENERIC_EMULATOR_EXES",
    "AdbHelper",
    "BaseEmulatorDriver",
    "BlueStacksDriver",
    "LDPlayerDriver",
    "MuMu12Driver",
    "NoxDriver",
    "MEmuDriver",
    "GenericEmulatorDriver",
    "EmulatorDriverManager",
    "emulator_driver_manager",
]


def _run_cli_output(cmd: List[str], timeout: float = 4.0) -> Optional[str]:
    """静默执行模拟器控制台查询命令并返回解码文本；失败返回 None"""
    try:
        out = subprocess.check_output(cmd, timeout=timeout, creationflags=NO_WINDOW_FLAGS)
        return decode_console_bytes(out)
    except Exception:
        return None


def _run_cli_status(cmd: List[str], cwd: str, timeout: float = 8.0) -> bool:
    """静默执行模拟器控制台控制命令并返回退出码是否为 0"""
    try:
        res = subprocess.run(cmd, cwd=cwd, timeout=timeout, creationflags=NO_WINDOW_FLAGS)
        return res.returncode == 0
    except Exception:
        return False


def _launch_cli_detached(cmd: List[str], cwd: str) -> bool:
    """异步拉起脱离终端的模拟器进程并捕获异常"""
    try:
        launch_detached_process(cmd, cwd=cwd)
        return True
    except Exception:
        return False


class LDPlayerDriver(BaseEmulatorDriver):
    """雷电模拟器驱动 (ldconsole.exe)"""

    driver_name = "ldplayer"
    process_roles = {
        "dnplayer.exe": "雷电模拟器 (主窗口)",
        "dnmultiplayer.exe": "雷电多开器",
        "ldvboxheadless.exe": "雷电模拟器 (虚拟内核)",
        "ldboxheadless.exe": "雷电模拟器 (虚拟内核)",
        "ld9boxheadless.exe": "雷电模拟器 (虚拟内核)",
        "ld9boxsvc.exe": "雷电模拟器 (虚拟服务)",
        "ldconsole.exe": "雷电控制台 (命令行)",
    }

    def __init__(self, emu_dir: str, console_exe: str):
        super().__init__(emu_dir)
        self.console_exe = console_exe

    def get_console_executable(self) -> str:
        return self.console_exe

    def get_running_pids(self) -> Dict[int, str]:
        pids: Dict[int, str] = {}
        text = _run_cli_output([self.console_exe, "list2"])
        if not text:
            return pids
        for line in text.splitlines():
            cols = [c.strip() for c in line.split(",")]
            if len(cols) < 7 or not cols[0].isdigit():
                continue
            idx = cols[0]
            if cols[5].isdigit() and int(cols[5]) > 0:
                pids[int(cols[5])] = f"雷电模拟器 #{idx} (主窗口)"
            if cols[6].isdigit() and int(cols[6]) > 0:
                pids[int(cols[6])] = f"雷电模拟器 #{idx} (虚拟内核)"
        return pids

    def is_running(self, index: int) -> Optional[bool]:
        text = _run_cli_output([self.console_exe, "isrunning", "--index", str(index)])
        return text.strip().lower() == "running" if text is not None else None

    def launch(self, index: int) -> bool:
        return _launch_cli_detached([self.console_exe, "launch", "--index", str(index)], cwd=self.emu_dir)

    def quit(self, index: int) -> bool:
        return _run_cli_status([self.console_exe, "quit", "--index", str(index)], cwd=self.emu_dir)

    def get_adb_address(self, index: int) -> str:
        return f"127.0.0.1:{5555 + max(0, index) * 2}"

    def launch_app(self, index: int, package_name: str) -> bool:
        return _run_cli_status(
            [self.console_exe, "runapp", "--index", str(index), "--packagename", package_name],
            cwd=self.emu_dir,
        )


class MuMu12Driver(BaseEmulatorDriver):
    """MuMu 模拟器 12 驱动 (MuMuManager.exe)"""

    driver_name = "mumu12"
    process_roles = {
        "nemuplayer.exe": "MuMu模拟器 (主窗口)",
        "mumuplayer.exe": "MuMu模拟器 (主窗口)",
        "mumuplayer12.exe": "MuMu模拟器 12 (主窗口)",
        "mumunxdevice.exe": "MuMu模拟器 12 (设备窗口)",
        "mumunxmain.exe": "MuMu模拟器 12 (主窗口)",
        "nemuvmheadless.exe": "MuMu模拟器 (虚拟内核)",
        "nemuheadless.exe": "MuMu模拟器 (虚拟内核)",
        "mumuheadless.exe": "MuMu模拟器 (虚拟内核)",
        "mumuvmmheadless.exe": "MuMu模拟器 12 (虚拟内核)",
        "mumu.exe": "MuMu模拟器 启动器",
    }

    def __init__(self, emu_dir: str, manager_exe: str):
        super().__init__(emu_dir)
        self.manager_exe = manager_exe

    def _manager_cwd(self) -> str:
        return os.path.dirname(self.manager_exe) or self.emu_dir

    def get_console_executable(self) -> str:
        return self.manager_exe

    def query_info(self, index: int) -> Optional[Dict[str, Any]]:
        """查询指定实例的 JSON 元数据"""
        text = _run_cli_output([self.manager_exe, "info", "-v", str(index)])
        raw = (text or "").strip()
        if raw.startswith("{"):
            try:
                return json.loads(raw)
            except Exception:
                return None
        return None

    def is_running(self, index: int) -> Optional[bool]:
        info = self.query_info(index)
        if info is not None:
            if "is_process_started" in info:
                return bool(info["is_process_started"])
            state = str(info.get("player_state", "")).lower()
            if state:
                return state in ("start_finished", "running", "starting")
        return None

    def launch(self, index: int) -> bool:
        return _launch_cli_detached(
            [self.manager_exe, "control", "-v", str(index), "launch"],
            cwd=self._manager_cwd(),
        )

    def quit(self, index: int) -> bool:
        return _run_cli_status(
            [self.manager_exe, "control", "-v", str(index), "shutdown"],
            cwd=self._manager_cwd(),
        )

    def get_adb_address(self, index: int) -> str:
        info = self.query_info(index)
        if info:
            host = info.get("adb_host_ip") or "127.0.0.1"
            port = info.get("adb_port")
            if port:
                return f"{host}:{port}"
        return f"127.0.0.1:{16384 + max(0, index) * 32}"


class NoxDriver(BaseEmulatorDriver):
    """夜神模拟器驱动 (NoxConsole.exe)"""

    driver_name = "nox"
    process_roles = {
        "nox.exe": "夜神模拟器 (主窗口)",
        "noxheadless.exe": "夜神模拟器 (虚拟内核)",
        "noxvmhandle.exe": "夜神模拟器 (虚拟内核)",
    }

    def __init__(self, emu_dir: str, console_exe: str):
        super().__init__(emu_dir)
        self.console_exe = console_exe

    def get_console_executable(self) -> str:
        return self.console_exe

    def get_running_pids(self) -> Dict[int, str]:
        pids: Dict[int, str] = {}
        text = _run_cli_output([self.console_exe, "list"])
        if not text:
            return pids
        for line in text.splitlines():
            cols = [c.strip() for c in line.split(",")]
            if len(cols) >= 6 and cols[0].isdigit() and cols[5].isdigit() and int(cols[5]) > 0:
                pids[int(cols[5])] = f"夜神模拟器 #{cols[0]} (主窗口)"
        return pids

    def is_running(self, index: int) -> Optional[bool]:
        text = _run_cli_output([self.console_exe, "list"])
        if text is None:
            return None
        prefix = f"{index},"
        for line in text.splitlines():
            if line.strip().startswith(prefix):
                cols = [c.strip() for c in line.split(",")]
                # 夜神 list 输出末尾列通常包含主进程 PID (>0 表示运行中)
                if len(cols) >= 6:
                    pid_col = cols[5]
                    return pid_col.isdigit() and int(pid_col) > 0
        return False

    def launch(self, index: int) -> bool:
        return _launch_cli_detached([self.console_exe, "launch", f"-index:{index}"], cwd=self.emu_dir)

    def quit(self, index: int) -> bool:
        return _run_cli_status([self.console_exe, "quit", f"-index:{index}"], cwd=self.emu_dir)

    def get_adb_address(self, index: int) -> str:
        idx = max(0, index)
        port = 62001 if idx == 0 else 62024 + idx
        return f"127.0.0.1:{port}"


class MEmuDriver(BaseEmulatorDriver):
    """逍遥模拟器驱动 (memuc.exe)"""

    driver_name = "memu"
    process_roles = {
        "memu.exe": "逍遥模拟器 (主窗口)",
        "memuconsole.exe": "逍遥多开器",
        "meplay.exe": "逍遥模拟器 (主窗口)",
        "memuheadless.exe": "逍遥模拟器 (虚拟内核)",
    }

    def __init__(self, emu_dir: str, memuc_exe: str):
        super().__init__(emu_dir)
        self.memuc_exe = memuc_exe

    def get_console_executable(self) -> str:
        return self.memuc_exe

    def is_running(self, index: int) -> Optional[bool]:
        text = _run_cli_output([self.memuc_exe, "isvmrunning", "-i", str(index)])
        return text.strip().lower() == "running" if text is not None else None

    def launch(self, index: int) -> bool:
        return _launch_cli_detached([self.memuc_exe, "start", "-i", str(index)], cwd=self.emu_dir)

    def quit(self, index: int) -> bool:
        return _run_cli_status([self.memuc_exe, "stop", "-i", str(index)], cwd=self.emu_dir)

    def get_adb_address(self, index: int) -> str:
        text = _run_cli_output([self.memuc_exe, "getadbport", "-i", str(index)])
        port = (text or "").strip()
        if port.isdigit():
            return f"127.0.0.1:{port}"
        return f"127.0.0.1:{21503 + max(0, index) * 10}"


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
        return _launch_cli_detached([self.main_exe], cwd=self.emu_dir)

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

    def get_running_pids(self) -> Dict[int, str]:
        pids: Dict[int, str] = {}
        target_norm = os.path.normcase(os.path.abspath(self.main_exe))
        label = f"{os.path.basename(self.main_exe)} (模拟器)"
        try:
            for proc in psutil.process_iter(["pid", "exe"]):
                exe = proc.info.get("exe")
                if exe and os.path.normcase(os.path.abspath(exe)) == target_norm:
                    pids[int(proc.info["pid"])] = label
        except Exception:
            pass
        return pids


class EmulatorDriverManager:
    """模拟器驱动工厂与统一调度门面"""

    _PID_CACHE_TTL_SEC = 5.0
    _pid_cache_lock = threading.Lock()
    _pid_cache: Dict[str, Tuple[float, Dict[int, str]]] = {}

    @staticmethod
    def get_known_emulator_exes() -> Dict[str, str]:
        """汇总全部内置驱动与通用回退的模拟器进程字典 (Single Source of Truth)"""
        merged: Dict[str, str] = {}
        for cls in (LDPlayerDriver, MuMu12Driver, NoxDriver, MEmuDriver, BlueStacksDriver):
            merged.update(cls.process_roles)
        return merged

    @classmethod
    def invalidate_pid_cache(cls, emu_dir: str = "") -> None:
        norm = os.path.normcase(os.path.abspath(emu_dir)) if emu_dir else ""
        with cls._pid_cache_lock:
            if not norm:
                cls._pid_cache.clear()
            else:
                cls._pid_cache.pop(norm, None)

    def collect_running_emulator_pids(
        self, emu_dirs: List[str], use_cache: bool = True
    ) -> Dict[int, str]:
        """聚合指定模拟器目录列表当前活跃实例的宿主 PID -> 展示名称（带 5s 缓存）"""
        merged: Dict[int, str] = {}
        seen = set()
        now = time.monotonic()
        for raw_dir in emu_dirs or []:
            d = (raw_dir or "").strip()
            if not d or not os.path.isdir(d):
                continue
            key = os.path.normcase(os.path.abspath(d))
            if key in seen:
                continue
            seen.add(key)

            cached_map: Optional[Dict[int, str]] = None
            if use_cache:
                with self._pid_cache_lock:
                    hit = self._pid_cache.get(key)
                    if hit and (now - hit[0]) < self._PID_CACHE_TTL_SEC:
                        cached_map = hit[1]
            if cached_map is None:
                drv = self.get_driver(d)
                cached_map = drv.get_running_pids() if drv else {}
                with self._pid_cache_lock:
                    self._pid_cache[key] = (now, cached_map)
            merged.update(cached_map)
        return merged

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

        memuc = os.path.join(emu_dir, "memuc.exe")
        if os.path.isfile(memuc):
            return MEmuDriver(emu_dir, memuc)

        hd_player = os.path.join(emu_dir, "HD-Player.exe")
        if os.path.isfile(hd_player):
            return BlueStacksDriver(emu_dir, hd_player)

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

    def launch_instance(self, emu_dir: str, index: int = 0) -> bool:
        """按驱动启动指定索引的模拟器实例，返回是否发起成功"""
        driver = self.get_driver(emu_dir)
        if not driver:
            return False
        ok = driver.launch(index)
        self.invalidate_pid_cache(emu_dir)
        return ok

    def quit_instance(self, emu_dir: str, index: int = 0) -> bool:
        """按驱动优雅关闭指定索引的模拟器实例，返回是否执行成功"""
        driver = self.get_driver(emu_dir)
        if not driver:
            return False
        ok = driver.quit(index)
        self.invalidate_pid_cache(emu_dir)
        return ok


emulator_driver_manager = EmulatorDriverManager()
