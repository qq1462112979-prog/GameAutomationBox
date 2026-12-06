# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 通用工具探测门面 (Tool Inspector)
完全基于统一适配器注册表 (adapter_registry) 工作，不含任何硬编码工具黑箱。
"""

import os
from typing import Any, Dict, Optional

from gab.adapters.registry import adapter_registry
from gab.core.win_utils import resolve_tool_root_dir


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

        norm_dir = resolve_tool_root_dir(root_dir)
        if os.path.isfile(norm_dir):
            norm_dir = os.path.dirname(norm_dir)
        if not norm_dir or not os.path.exists(norm_dir):
            return {"valid": False, "error": f"目录不存在: {norm_dir or root_dir}"}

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
    def read_tool_config(tool: Any, instance_id: str = "", sequence_key: str = "") -> Dict[str, Any]:
        """通过工具绑定的适配器读取其统一配置契约/配置数据"""
        aid = tool.get("adapter_id", "generic") if isinstance(tool, dict) else getattr(tool, "adapter_id", "generic")
        adapter = adapter_registry.get_adapter(aid)
        return adapter.read_config(tool, instance_id=instance_id, sequence_key=sequence_key)
