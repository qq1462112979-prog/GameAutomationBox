# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 通用工具探测门面 (Tool Inspector)
完全基于统一适配器注册表 (adapter_registry) 工作，不含任何硬编码工具黑箱。
"""

import os
import string
from typing import Any, Dict, List, Optional

from gab.adapters.registry import adapter_registry


class ToolInspector:
    """基于统一适配器框架的目录探测、CLI 参数解析与配置契约门面"""

    @staticmethod
    def inspect_directory(root_dir: str, adapter_id: Optional[str] = None) -> Dict[str, Any]:
        """
        给定本地目录路径：
        - 若显式指定 adapter_id，则使用对应适配器进行探测；
        - 否则由 adapter_registry 自动选择匹配度最高的适配器（默认回退 generic）。
        """
        if not root_dir:
            return {"valid": False, "error": "目录路径为空"}

        norm_dir = os.path.abspath(root_dir.strip('"').strip("'"))
        if os.path.isfile(norm_dir):
            norm_dir = os.path.dirname(norm_dir)
        if not os.path.exists(norm_dir):
            return {"valid": False, "error": f"目录不存在: {norm_dir}"}

        adapter = (
            adapter_registry.get_adapter(adapter_id)
            if adapter_id
            else adapter_registry.match_best_adapter(norm_dir)
        )
        return adapter.inspect_directory(norm_dir)

    @staticmethod
    def inspect_cli_options(
        exec_path: str = "",
        adapter_id: str = "",
        root_dir: str = "",
        run_probe: bool = False,
        execution_mode_override: str = "",
    ) -> Dict[str, Any]:
        """调用绑定适配器的标准 CLI 参数探测接口"""
        adapter = adapter_registry.get_adapter(adapter_id)
        return adapter.inspect_cli_options(
            exec_path=exec_path,
            root_dir=root_dir,
            run_probe=run_probe,
            execution_mode_override=execution_mode_override,
        )

    @staticmethod
    def auto_discover_on_drives() -> List[Dict[str, Any]]:
        """
        基于已注册扩展适配器的 signature_files 进行通用磁盘一级/二级目录发现。
        若未注册带特征文件的扩展适配器，返回空列表（用户可通过目录选择与 generic 适配器导入任意脚本）。
        """
        signatures = set()
        for summary in adapter_registry.list_adapters():
            aid = summary.get("adapter_id")
            if aid == "generic":
                continue
            ad = adapter_registry.get_adapter(aid)
            for sig in ad.spec.detection.signature_files:
                signatures.add(sig.lower())

        if not signatures:
            return []

        discovered: List[Dict[str, Any]] = []
        seen_dirs = set()
        candidate_roots: List[str] = []

        user_profile = os.environ.get("USERPROFILE", "")
        if user_profile:
            for sub in ["Desktop", "Downloads", "Documents"]:
                p = os.path.join(user_profile, sub)
                if os.path.exists(p):
                    candidate_roots.append(p)

        for letter in string.ascii_uppercase:
            drive = f"{letter}:\\"
            if os.path.exists(drive):
                candidate_roots.append(drive)

        skip_names = {
            "windows", "program files", "program files (x86)", "programdata",
            "$recycle.bin", "system volume information", "appdata", "node_modules", ".git"
        }

        def _matches_any_signature(folder_path: str) -> bool:
            for sig in signatures:
                if os.path.exists(os.path.join(folder_path, sig)):
                    return True
            return False

        for root in candidate_roots:
            try:
                lvl1 = os.scandir(root)
            except Exception:
                continue
            for entry1 in lvl1:
                if not entry1.is_dir(follow_symlinks=False):
                    continue
                if entry1.name.lower() in skip_names or entry1.name.startswith("."):
                    continue
                p1 = os.path.abspath(entry1.path)
                if p1 not in seen_dirs and _matches_any_signature(p1):
                    seen_dirs.add(p1)
                    info = ToolInspector.inspect_directory(p1)
                    if info.get("valid"):
                        discovered.append(info)
                    continue

                try:
                    lvl2 = os.scandir(p1)
                except Exception:
                    continue
                for entry2 in lvl2:
                    if not entry2.is_dir(follow_symlinks=False):
                        continue
                    if entry2.name.lower() in skip_names or entry2.name.startswith("."):
                        continue
                    p2 = os.path.abspath(entry2.path)
                    if p2 not in seen_dirs and _matches_any_signature(p2):
                        seen_dirs.add(p2)
                        info = ToolInspector.inspect_directory(p2)
                        if info.get("valid"):
                            discovered.append(info)

        return discovered

    @staticmethod
    def read_tool_config(tool: Any, instance_id: str = "", sequence_key: str = "") -> Dict[str, Any]:
        """通过工具绑定的适配器读取其统一配置契约/配置数据"""
        aid = tool.get("adapter_id", "generic") if isinstance(tool, dict) else getattr(tool, "adapter_id", "generic")
        adapter = adapter_registry.get_adapter(aid)
        return adapter.read_config(tool, instance_id=instance_id, sequence_key=sequence_key)

    @staticmethod
    def write_tool_config(tool: Any, payload: Dict[str, Any]) -> Dict[str, Any]:
        """通过工具绑定的适配器写回配置"""
        aid = tool.get("adapter_id", "generic") if isinstance(tool, dict) else getattr(tool, "adapter_id", "generic")
        adapter = adapter_registry.get_adapter(aid)
        return adapter.write_config(tool, payload)
