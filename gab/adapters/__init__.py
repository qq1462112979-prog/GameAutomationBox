# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) 统一适配器子系统
"""

from gab.adapters.base import (
    AdapterSpec,
    BaseAdapter,
    GenericScriptAdapter,
    YamlDeclarativeAdapter,
    parse_cli_help_text,
)
from gab.adapters.registry import AdapterRegistry, adapter_registry
from gab.adapters.tool_inspector import ToolInspector

__all__ = [
    "AdapterSpec",
    "BaseAdapter",
    "GenericScriptAdapter",
    "YamlDeclarativeAdapter",
    "AdapterRegistry",
    "adapter_registry",
    "ToolInspector",
    "parse_cli_help_text",
]
