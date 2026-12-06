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
import threading
from typing import List, Optional, Tuple

from gab.core.win_utils import NO_WINDOW_FLAGS, decode_console_bytes

_EMU_SERIAL_RE = re.compile(r"^emulator-(\d+)$", re.IGNORECASE)
_LOCAL_TCP_RE = re.compile(r"^(?:127\.0\.0\.1|localhost):(\d+)$", re.IGNORECASE)


class _AdbConnectContext(threading.local):
    """线程局部保存最近一次 ADB 连接解析结果与诊断文本，避免多线程串扰"""

    request_addr: str = ""
    resolved_serial: str = ""
    error_message: str = ""


class AdbHelper:
    """通用 ADB 命令执行与 Android 应用生命周期探测工具"""

    _connect_ctx = _AdbConnectContext()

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
    def resolve_address_pair(adb_addr: str) -> Tuple[str, str]:
        """推导等价的 (TCP 地址, emulator-XXXX 序列号) 对，用于兼容雷电等双标识映射"""
        addr = (adb_addr or "").strip()
        if not addr:
            return "", ""

        m_emu = _EMU_SERIAL_RE.match(addr)
        if m_emu:
            console_port = int(m_emu.group(1))
            if console_port % 2 == 0 and 5554 <= console_port <= 5682:
                return f"127.0.0.1:{console_port + 1}", f"emulator-{console_port}"
            return "", addr

        m_tcp = _LOCAL_TCP_RE.match(addr)
        if m_tcp:
            adb_port = int(m_tcp.group(1))
            if adb_port % 2 == 1 and 5555 <= adb_port <= 5683:
                return f"127.0.0.1:{adb_port}", f"emulator-{adb_port - 1}"
            return addr, ""

        return addr, ""

    @classmethod
    def _record_connect_result(cls, request_addr: str, resolved_serial: str, error_message: str) -> None:
        cls._connect_ctx.request_addr = request_addr
        cls._connect_ctx.resolved_serial = resolved_serial
        cls._connect_ctx.error_message = error_message

    @classmethod
    def get_last_resolved_address(cls, adb_addr: str) -> str:
        """获取当前线程最近一次连接解析出的可用设备序列号，未命中时原样回退"""
        addr = (adb_addr or "").strip()
        if addr and cls._connect_ctx.request_addr == addr and cls._connect_ctx.resolved_serial:
            return cls._connect_ctx.resolved_serial
        return addr

    @classmethod
    def get_last_error(cls, adb_addr: str) -> str:
        """获取当前线程最近一次连接失败的中文诊断说明"""
        addr = (adb_addr or "").strip()
        if addr and cls._connect_ctx.request_addr == addr:
            return cls._connect_ctx.error_message
        return ""

    @staticmethod
    def run_adb(adb_exe: str, args: List[str], timeout: float = 4.0) -> Tuple[bool, str]:
        """静默执行 ADB 命令并返回 (是否成功, 输出；失败且 stdout 为空时回退 stderr)"""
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
            if res.returncode == 0:
                return True, out
            err = decode_console_bytes(res.stderr or b"").strip()
            return False, out or err
        except subprocess.TimeoutExpired:
            return False, f"ADB 命令执行超时 ({timeout:.1f}s)"
        except Exception as e:
            return False, str(e)

    @staticmethod
    def _format_connect_error(
        adb_addr: str,
        observed_states: List[str],
        connect_output: str,
        last_error: str,
        server_was_reset: bool,
    ) -> str:
        """将底层 ADB 失败输出归类为高信噪比中文排障提示"""
        low_states = {s.lower() for s in observed_states if s}
        combined = " | ".join(part for part in (connect_output, last_error) if part).strip()
        low_combined = combined.lower()

        is_refused = (
            "10061" in low_combined
            or "actively refused" in low_combined
            or "积极拒绝" in combined
            or "connection refused" in low_combined
        )

        if "host" in low_states:
            if server_was_reset and is_refused:
                return (
                    f"无法连接 ADB ({adb_addr})：检测到异常 host 状态（常见于 TCP 端口自连接），"
                    "已重置 ADB 服务但目标端口仍拒绝连接（10061），请彻底重启模拟器（含虚拟服务进程）"
                    "并检查 Windows TCP 动态端口范围是否覆盖了 5555"
                )
            return (
                f"无法连接 ADB ({adb_addr})：设备处于异常 host 状态（常见于 ADB 端口自连接或服务卡死），"
                "请重置 ADB 服务并重启模拟器后重试"
            )

        if "unauthorized" in low_states:
            return f"无法连接 ADB ({adb_addr})：设备未授权（unauthorized），请在模拟器内允许 ADB 调试授权"

        if "offline" in low_states:
            return f"无法连接 ADB ({adb_addr})：设备处于 offline 离线态，请等待模拟器完全开机或重启模拟器"

        if is_refused:
            return (
                f"无法连接 ADB ({adb_addr})：目标端口拒绝连接（10061），"
                "请确认模拟器已开启 ADB 调试且启动时端口转发未失败（可彻底重启模拟器重试）"
            )

        if "超时" in combined or "timed out" in low_combined or "timeout" in low_combined:
            return f"无法连接 ADB ({adb_addr})：连接超时，请确认模拟器已完成开机引导且未卡死"

        if combined:
            compact = " ".join(combined.splitlines()).strip()
            if len(compact) > 140:
                compact = compact[:137] + "..."
            return f"无法连接 ADB ({adb_addr})：{compact}"

        return f"无法连接 ADB ({adb_addr})，请确认模拟器已开启 ADB 调试且已完成开机引导"

    @classmethod
    def _probe_candidates_state(
        cls,
        adb_exe: str,
        candidates: List[str],
    ) -> Tuple[str, List[str], str]:
        """依次探测候选序列号状态，返回 (就绪序列号, 观测到的异常状态列表, 最近失败信息)"""
        observed_states: List[str] = []
        last_err = ""
        for cand in candidates:
            ok, out = cls.run_adb(adb_exe, ["-s", cand, "get-state"], timeout=2.5)
            cleaned = (out or "").strip()
            low = cleaned.lower()
            if ok and low == "device":
                return cand, observed_states, ""
            if ok and low in ("host", "offline", "unauthorized", "bootloader", "recovery"):
                observed_states.append(low)
            elif cleaned:
                if "offline" in low:
                    observed_states.append("offline")
                elif "unauthorized" in low:
                    observed_states.append("unauthorized")
                last_err = cleaned
        return "", observed_states, last_err

    @classmethod
    def connect_with_diagnostics(
        cls,
        adb_addr: str,
        emu_dir: str = "",
        allow_server_reset: bool = True,
    ) -> Tuple[bool, str, str]:
        """连接目标 ADB 设备（兼容 emulator-5554 与 127.0.0.1:5555 互认、异常 host 自愈并返回中文诊断）"""
        addr = (adb_addr or "").strip()
        if not addr:
            cls._record_connect_result("", "", "ADB 地址为空")
            return False, "", "ADB 地址为空"

        adb_exe = cls.resolve_adb_executable(emu_dir)
        if not adb_exe:
            err = "未找到可用的 adb.exe，请检查模拟器目录是否正确或将其加入系统 PATH"
            cls._record_connect_result(addr, "", err)
            return False, "", err

        tcp_addr, emu_serial = cls.resolve_address_pair(addr)
        candidates: List[str] = [addr]
        for alt in (tcp_addr, emu_serial):
            if alt and alt not in candidates:
                candidates.append(alt)

        ready, observed_states, last_err = cls._probe_candidates_state(adb_exe, candidates)
        if ready:
            cls._record_connect_result(addr, ready, "")
            return True, ready, ""

        server_was_reset = False
        if "host" in observed_states and allow_server_reset:
            cls.run_adb(adb_exe, ["kill-server"], timeout=3.0)
            server_was_reset = True
        elif "offline" in observed_states and tcp_addr:
            cls.run_adb(adb_exe, ["disconnect", tcp_addr], timeout=2.5)

        connect_out = ""
        if tcp_addr:
            _, connect_out = cls.run_adb(adb_exe, ["connect", tcp_addr], timeout=3.5)

        ready2, states2, last_err2 = cls._probe_candidates_state(adb_exe, candidates)
        observed_states.extend(states2)
        if ready2:
            cls._record_connect_result(addr, ready2, "")
            return True, ready2, ""

        if "host" in states2 and allow_server_reset and not server_was_reset:
            cls.run_adb(adb_exe, ["kill-server"], timeout=3.0)
            server_was_reset = True
            if tcp_addr:
                _, connect_out = cls.run_adb(adb_exe, ["connect", tcp_addr], timeout=3.5)
            ready3, states3, last_err3 = cls._probe_candidates_state(adb_exe, candidates)
            observed_states.extend(states3)
            if ready3:
                cls._record_connect_result(addr, ready3, "")
                return True, ready3, ""
            if last_err3:
                last_err2 = last_err3

        err_msg = cls._format_connect_error(
            adb_addr=addr,
            observed_states=observed_states,
            connect_output=connect_out,
            last_error=last_err2 or last_err,
            server_was_reset=server_was_reset,
        )
        cls._record_connect_result(addr, "", err_msg)
        return False, "", err_msg

    @classmethod
    def ensure_connected(cls, adb_addr: str, emu_dir: str = "") -> bool:
        """确保目标 ADB 设备已连接且处于 device 状态"""
        ok, _, _ = cls.connect_with_diagnostics(adb_addr, emu_dir)
        return ok

    @classmethod
    def is_boot_completed(cls, adb_addr: str, emu_dir: str = "") -> bool:
        """检测 Android 系统是否已完成引导 (sys.boot_completed == 1)"""
        if not cls.ensure_connected(adb_addr, emu_dir):
            return False
        target = cls.get_last_resolved_address(adb_addr)
        adb_exe = cls.resolve_adb_executable(emu_dir)
        ok, out = cls.run_adb(
            adb_exe, ["-s", target, "shell", "getprop", "sys.boot_completed"], timeout=3.0
        )
        return ok and out.strip() == "1"

    @classmethod
    def get_package_pid(cls, adb_addr: str, package_name: str, emu_dir: str = "") -> Optional[int]:
        """探测模拟器内部指定 Android 包名的进程 PID；未运行返回 None"""
        pkg = (package_name or "").strip()
        if not pkg or not cls.ensure_connected(adb_addr, emu_dir):
            return None
        target = cls.get_last_resolved_address(adb_addr)
        adb_exe = cls.resolve_adb_executable(emu_dir)

        ok, out = cls.run_adb(adb_exe, ["-s", target, "shell", "pidof", pkg], timeout=3.0)
        if ok and out:
            for token in out.split():
                if token.isdigit():
                    return int(token)

        # 兼容未内置 pidof 的精简系统镜像，回退 ps 解析
        for ps_cmd in (["-s", target, "shell", "ps", "-A"], ["-s", target, "shell", "ps"]):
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
        target = cls.get_last_resolved_address(adb_addr)

        # 通道 1: 标准 Android resolve-activity + am start (最稳定，兼容各类游戏 Activity)
        ok_res, out_res = cls.run_adb(
            adb_exe, ["-s", target, "shell", "cmd", "package", "resolve-activity", "--brief", pkg], timeout=6.0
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
                    adb_exe, ["-s", target, "shell", "am", "start", "-n", comp], timeout=8.0
                )
                if ok_am and "error:" not in (out_am or "").lower():
                    return True

        # 通道 2: 回退 monkey (兼容精简/老旧系统，并校验未发生 aborted)
        ok_mk, out_mk = cls.run_adb(
            adb_exe,
            ["-s", target, "shell", "monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"],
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
        target = cls.get_last_resolved_address(adb_addr)
        adb_exe = cls.resolve_adb_executable(emu_dir)
        ok, _ = cls.run_adb(
            adb_exe, ["-s", target, "shell", "am", "force-stop", pkg], timeout=4.0
        )
        return ok

    @classmethod
    def list_third_party_packages(cls, adb_addr: str, emu_dir: str = "") -> List[str]:
        """列出模拟器中已安装的第三方应用包名 (pm list packages -3)"""
        if not cls.ensure_connected(adb_addr, emu_dir):
            return []
        target = cls.get_last_resolved_address(adb_addr)
        adb_exe = cls.resolve_adb_executable(emu_dir)
        ok, out = cls.run_adb(
            adb_exe, ["-s", target, "shell", "pm", "list", "packages", "-3"], timeout=6.0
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
        target = cls.get_last_resolved_address(adb_addr)
        adb_exe = cls.resolve_adb_executable(emu_dir)
        for cmd in (
            ["-s", target, "shell", "dumpsys", "window", "windows"],
            ["-s", target, "shell", "dumpsys", "activity", "activities"],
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
