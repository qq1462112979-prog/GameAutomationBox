# -*- coding: utf-8 -*-
"""
模拟器驱动抽象基类与通用回退常量 (Emulator Driver Base)
提供统一的驱动契约接口，供具体模拟器驱动及驱动管理器引用，避免循环依赖。
"""

from abc import ABC, abstractmethod
from typing import Dict, Optional

GENERIC_EMULATOR_EXES = (
    "MuMuPlayer.exe",
    "MuMuNxDevice.exe",
    "NemuPlayer.exe",
    "dnplayer.exe",
    "Nox.exe",
    "MEmu.exe",
)


class BaseEmulatorDriver(ABC):
    """模拟器多开 CLI 驱动基类"""

    driver_name: str = "base"
    process_roles: Dict[str, str] = {}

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

    def get_running_pids(self) -> Dict[int, str]:
        """可选：通过驱动原生 CLI 查询运行中实例的宿主 PID -> 展示名称"""
        return {}

    def get_console_executable(self) -> str:
        """可选：返回该驱动对应的控制台 CLI 可执行文件路径"""
        return ""
