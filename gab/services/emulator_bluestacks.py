# -*- coding: utf-8 -*-
"""
BlueStacks 5 / 蓝叠模拟器驱动 (BlueStacks Driver)
负责：
1. 从便携目录 / ProgramData / 注册表 DataDir 定位与解析 bluestacks.conf
2. 基于 HD-Player.exe 进程与命令行实例名精准探测、启停与冷启动前分辨率同步
"""

import os
import re
from typing import Dict, List, Optional, Tuple

import psutil

from gab.core.win_utils import launch_detached_process
from gab.services.emulator_base import BaseEmulatorDriver


class BlueStacksDriver(BaseEmulatorDriver):
    """BlueStacks 5 / 蓝叠模拟器驱动 (HD-Player.exe + bluestacks.conf)"""

    driver_name = "bluestacks"
    process_roles = {
        "hd-player.exe": "BlueStacks (主窗口)",
        "hd-multiinstancemanager.exe": "BlueStacks 多开器",
        "bstkvmmgr.exe": "BlueStacks (虚拟服务)",
        "bstksvc.exe": "BlueStacks (虚拟服务)",
        "bluestacksservices.exe": "BlueStacks 后台服务",
    }
    _INSTANCE_LINE_RE = re.compile(r'^bst\.instance\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_.]+)="([^"]*)"\s*$')

    def __init__(self, emu_dir: str, player_exe: str, conf_path: Optional[str] = None):
        super().__init__(emu_dir)
        self.player_exe = player_exe
        self._explicit_conf_path = conf_path

    @staticmethod
    def _read_registry_data_dirs() -> List[str]:
        """读取 Windows 注册表中记录的 BlueStacks DataDir 路径列表"""
        if os.name != "nt":
            return []
        dirs: List[str] = []
        try:
            import winreg

            for subkey in (r"SOFTWARE\BlueStacks_nxt", r"SOFTWARE\BlueStacks_nxt_cn", r"SOFTWARE\BlueStacks"):
                try:
                    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, subkey) as key:
                        val, _ = winreg.QueryValueEx(key, "DataDir")
                        if isinstance(val, str) and val.strip():
                            dirs.append(val.strip())
                except OSError:
                    continue
        except Exception:
            pass
        return dirs

    def resolve_config_path(self) -> str:
        """按便携目录 -> ProgramData -> 注册表 DataDir 顺序定位 bluestacks.conf"""
        if self._explicit_conf_path:
            return self._explicit_conf_path if os.path.isfile(self._explicit_conf_path) else ""

        candidates: List[str] = [os.path.join(self.emu_dir, "bluestacks.conf")]
        prog_data = os.environ.get("ProgramData") or os.environ.get("ALLUSERSPROFILE") or r"C:\ProgramData"
        for folder in ("BlueStacks_nxt", "BlueStacks_nxt_cn", "BlueStacks"):
            candidates.append(os.path.join(prog_data, folder, "bluestacks.conf"))
        for reg_dir in self._read_registry_data_dirs():
            candidates.append(os.path.join(reg_dir, "bluestacks.conf"))
            candidates.append(os.path.join(os.path.dirname(reg_dir.rstrip("\\/")), "bluestacks.conf"))

        seen = set()
        for cand in candidates:
            norm = os.path.normcase(os.path.abspath(cand))
            if norm in seen:
                continue
            seen.add(norm)
            if os.path.isfile(cand):
                return cand
        return ""

    def list_instances(self) -> List[Dict[str, str]]:
        """解析 bluestacks.conf 中各实例的属性集合，按配置出现顺序返回"""
        conf_path = self.resolve_config_path()
        if not conf_path:
            return []
        instances: Dict[str, Dict[str, str]] = {}
        try:
            with open(conf_path, "r", encoding="utf-8", errors="replace") as f:
                for raw_line in f:
                    m = self._INSTANCE_LINE_RE.match(raw_line.strip())
                    if not m:
                        continue
                    inst_id, field, value = m.group(1), m.group(2), m.group(3)
                    entry = instances.setdefault(inst_id, {"id": inst_id})
                    entry[field] = value
        except Exception:
            return []
        return list(instances.values())

    def resolve_instance(self, index: int) -> Dict[str, str]:
        """根据数值索引获取对应 BlueStacks 实例信息（无配置时退化为空字典）"""
        items = self.list_instances()
        idx = max(0, index)
        if 0 <= idx < len(items):
            return items[idx]
        return {}

    def resolve_instance_name(self, index: int) -> str:
        """返回指定索引对应的 BlueStacks 实例 ID"""
        inst = self.resolve_instance(index)
        return inst.get("id", "")

    def _find_player_pids(self) -> List[Tuple[int, str]]:
        """扫描当前正在运行的 BlueStacks HD-Player.exe，返回 [(pid, instance_name)]"""
        target_norm = os.path.normcase(os.path.abspath(self.player_exe))
        emu_dir_norm = os.path.normcase(os.path.abspath(self.emu_dir))
        found: List[Tuple[int, str]] = []
        try:
            for proc in psutil.process_iter(["pid", "name", "exe", "cmdline"]):
                name = str(proc.info.get("name") or "").lower()
                exe = proc.info.get("exe") or ""
                if name != "hd-player.exe" and (not exe or os.path.normcase(os.path.abspath(exe)) != target_norm):
                    continue
                if exe:
                    exe_norm = os.path.normcase(os.path.abspath(exe))
                    if exe_norm != target_norm and not exe_norm.startswith(emu_dir_norm + os.sep):
                        continue
                cmdline = proc.info.get("cmdline") or []
                inst_name = ""
                for i, tok in enumerate(cmdline):
                    if tok in ("--instance", "-instance") and i + 1 < len(cmdline):
                        inst_name = str(cmdline[i + 1]).strip()
                        break
                    if tok.startswith("--instance="):
                        inst_name = tok.split("=", 1)[1].strip()
                        break
                found.append((int(proc.info["pid"]), inst_name))
        except Exception:
            pass
        return found

    def _matches_target_instance(self, running_inst: str, target_inst: str, index: int) -> bool:
        """判断运行中进程归属的实例名称是否匹配目标索引"""
        if target_inst:
            return running_inst == target_inst or (index == 0 and not running_inst)
        return index == 0 and not running_inst

    def get_running_pids(self) -> Dict[int, str]:
        """返回活跃 BlueStacks 实例的 PID -> 展示名称映射"""
        pids: Dict[int, str] = {}
        instances = self.list_instances()
        idx_by_id = {item["id"]: i for i, item in enumerate(instances) if item.get("id")}
        for pid, inst_name in self._find_player_pids():
            idx = idx_by_id.get(inst_name, 0 if not inst_name else -1)
            if idx >= 0:
                suffix = f" ({inst_name})" if inst_name else ""
                pids[pid] = f"BlueStacks #{idx}{suffix} (主窗口)"
            else:
                pids[pid] = f"BlueStacks ({inst_name}) (主窗口)"
        return pids

    def is_running(self, index: int) -> Optional[bool]:
        """检测指定索引的 BlueStacks 实例是否正在运行"""
        target_inst = self.resolve_instance_name(index)
        try:
            for _, running_inst in self._find_player_pids():
                if self._matches_target_instance(running_inst, target_inst, index):
                    return True
            return False
        except Exception:
            return None

    def launch(self, index: int) -> bool:
        """通过 HD-Player.exe 启动指定索引实例"""
        target_inst = self.resolve_instance_name(index)
        cmd = [self.player_exe]
        if target_inst:
            cmd.extend(["--instance", target_inst])
        elif index > 0:
            return False
        try:
            launch_detached_process(cmd, cwd=self.emu_dir)
            return True
        except Exception:
            return False

    def quit(self, index: int) -> bool:
        """终止指定索引对应 BlueStacks HD-Player.exe 进程"""
        target_inst = self.resolve_instance_name(index)
        killed = False
        for pid, running_inst in self._find_player_pids():
            if self._matches_target_instance(running_inst, target_inst, index):
                try:
                    psutil.Process(pid).terminate()
                    killed = True
                except Exception:
                    pass
        return killed

    def get_adb_address(self, index: int) -> str:
        """从 bluestacks.conf 或默认端口规律获取指定实例 ADB 地址"""
        inst = self.resolve_instance(index)
        raw_port = (inst.get("status.adb_port") or "").strip()
        if raw_port.isdigit() and int(raw_port) > 0:
            return f"127.0.0.1:{int(raw_port)}"
        return f"127.0.0.1:{5555 + max(0, index) * 10}"

    def set_instance_resolution(self, index: int, width: int, height: int, dpi: int) -> Tuple[bool, str]:
        """冷启动前更新 bluestacks.conf 中对应实例的分辨率与 DPI"""
        conf_path = self.resolve_config_path()
        if not conf_path:
            return False, "未找到 bluestacks.conf 配置文件"
        inst_name = self.resolve_instance_name(index)
        if not inst_name:
            return False, f"未在 bluestacks.conf 中找到索引 #{index} 对应的实例"

        updates = {
            f"bst.instance.{inst_name}.fb_width": str(width),
            f"bst.instance.{inst_name}.fb_height": str(height),
            f"bst.instance.{inst_name}.dpi": str(dpi),
        }
        try:
            with open(conf_path, "r", encoding="utf-8", errors="replace") as f:
                lines = f.read().splitlines()

            seen_keys = set()
            new_lines: List[str] = []
            for line in lines:
                stripped = line.strip()
                matched_key = ""
                for key in updates:
                    if stripped.startswith(f"{key}="):
                        matched_key = key
                        break
                if matched_key:
                    new_lines.append(f'{matched_key}="{updates[matched_key]}"')
                    seen_keys.add(matched_key)
                else:
                    new_lines.append(line)

            for key, val in updates.items():
                if key not in seen_keys:
                    new_lines.append(f'{key}="{val}"')

            with open(conf_path, "w", encoding="utf-8", newline="\n") as f:
                f.write("\n".join(new_lines) + "\n")
            return True, ""
        except Exception as exc:
            return False, f"写入 bluestacks.conf 失败: {exc}"
