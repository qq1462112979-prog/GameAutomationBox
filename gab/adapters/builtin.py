# -*- coding: utf-8 -*-
"""
GameAutomationBox (GAB) - 内置通用基础适配器与 YAML 声明式扩展适配器
"""

import os
from typing import Any, Dict

import yaml

from gab.adapters.base import BaseAdapter
from gab.adapters.schema import AdapterSpec

GENERIC_BUILTIN_YAML = """# ==============================================================================
# GAB 内置通用标准脚本适配器 (Built-in Generic Script Adapter)
# 零黑箱、全通用基准实现，适用于任意 .exe / .py / .bat / .cmd / .ahk 脚本
# ==============================================================================
adapter_id: "generic"
name: "通用标准脚本适配器"
version: "1.0.0"
author: "GAB Core"
description: "零黑箱通用基准适配器：通过标准进程管道、--help 参数探测、可选外部日志及 Git/版本文件探测适配任意脚本。"

detection:
  signature_files: []
  cli_candidates: []
  gui_candidates: []
  script_extensions:
    - ".exe"
    - ".py"
    - ".bat"
    - ".cmd"
    - ".ahk"
  require_admin_hint: false

cli_parameters:
  default_args: ""
  supports_help_probe: true
  help_flags:
    - "--help"
    - "-h"
  presets: []
  flags: []

observation:
  default_external_log_path: ""
  candidate_log_paths:
    - "logs/*.log"
    - "*.log"
  log_encoding: "auto"
  complete_keywords: []
  blocked_keywords: []
  noise_keywords: []
  default_watchdog:
    max_duration_minutes: 45
    log_idle_minutes: 10
    min_runtime_seconds: 5
    on_stuck_policy: "terminate_and_next"
    max_retries: 1

config_schema:
  supports_schema_edit: false
  config_files: []

versioning:
  probe_order:
    - "git_tag"
    - "file_field"
    - "cli_version"
    - "git_head"
  version_files:
    - "version.txt"
    - "package.json"
  version_field: "version"
  cli_version_flag: "--version"
  update_method: "github_release"
  github_repo: ""
  branch: "main"

runtime:
  execution_mode: "auto"
  associated_processes: []
"""


class GenericScriptAdapter(BaseAdapter):
    """内置通用基准适配器 (零硬编码、零特定脚本黑箱)"""

    is_builtin = True

    def __init__(self):
        spec = AdapterSpec(**yaml.safe_load(GENERIC_BUILTIN_YAML))
        super().__init__(spec=spec, raw_yaml=GENERIC_BUILTIN_YAML, file_path="(builtin)")

    def match_directory(self, root_dir: str) -> Dict[str, Any]:
        if not root_dir or not os.path.exists(root_dir):
            return {
                "matched": False,
                "score": 0,
                "matched_signatures": [],
                "total_signatures": [],
                "found_cli_executables": [],
                "found_gui_executables": [],
                "diagnostics": f"目录不存在: {root_dir}",
            }
        cli_p, gui_p = self._discover_generic_entries(root_dir)
        matched = bool(cli_p or gui_p)
        return {
            "matched": matched,
            "score": 1 if matched else 0,
            "matched_signatures": [],
            "total_signatures": [],
            "found_cli_executables": [cli_p] if cli_p else [],
            "found_gui_executables": [gui_p] if gui_p else [],
            "diagnostics": (
                f"通用扫描发现可执行入口: {os.path.basename(cli_p)}"
                if matched
                else "未在该目录发现常见可执行入口 (.exe / .py / .bat / .cmd / .ahk)。"
            ),
        }


class YamlDeclarativeAdapter(BaseAdapter):
    """基于 YAML 规范文件实例化的数据驱动适配器"""

    is_builtin = False

    def __init__(self, spec: AdapterSpec, raw_yaml: str, file_path: str):
        super().__init__(spec=spec, raw_yaml=raw_yaml, file_path=file_path)

