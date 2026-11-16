---
name: gab-adapter-authoring
description: >-
  Use this skill when creating, auditing, or updating a GameAutomationBox (GAB)
  script adapter in gab/adapters/specs/*.yml. Enforces PE safety checks,
  anti-hallucination verification of CLI flags, and full validation against
  ADAPTER_SPEC.md.
---

# GameAutomationBox (GAB) 适配器编写与审查 SOP

新增或优化 `gab/adapters/specs/<name>.yml` 适配器时，严格遵循本流程，确保所有声明均有客观依据且符合 [`gab/adapters/ADAPTER_SPEC.md`](../../../gab/adapters/ADAPTER_SPEC.md) 契约。

## 1. 勘察目标工具目录与入口类型

1. 检查目标工具根目录的特征文件（`signature_files`）、CLI/GUI 入口（`cli_candidates` / `gui_candidates`）以及配置文件路径（`config_schema.config_files`）。
2. 对每个候选 `.exe` 调用 `gab.core.win_utils.is_gui_executable(path)` 检查 PE 头：
   - **纯 GUI 程序（`is_gui == True`，`Subsystem == 2`）**：必须设置 `cli_parameters.supports_help_probe: false`，严禁在后台静默拉起 `--help` / `--version`。
   - **CLI / Python 程序**：可设 `supports_help_probe: true`，并通过 `ToolInspector.inspect_cli_options(..., run_probe=True)` 获取真实 `--help` 输出。

## 2. 核实 CLI 参数与默认行为（严禁凭记忆编造）

1. **CLI / Python 工具**：以 `--help` 真实输出为准。
2. **GUI 工具**：必须核对上游官方源码/文档或本地真实运行日志（`data/logs/`），并在适配器顶部注释或参数 `description` 中标明出处或未实测状态；**严禁脑补未核实的短别名**。
3. **`default_args` 最小通用原则**：只填已验证通用有效的最小参数，不硬编码特定用户的私有实例名或未确认生效的参数。

## 3. 按 7 大契约补齐 YAML 结构

以 [`gab/adapters/specs/template_adapter.yml`](../../../gab/adapters/specs/template_adapter.yml) 为模板，逐段核对：
1. `detection`：特征文件、入口候选、后缀、提权提示。
2. `cli_parameters`：`default_args`、`supports_help_probe`、`presets`、`flags`。
3. `observation`：日志通道、`complete_keywords` / `blocked_keywords`（须取材真实日志，避免把可自愈警告误标为阻塞）、`success_exit_codes`、`default_watchdog`。
4. `config_schema`：声明工具的主要配置文件槽位（即使 `supports_schema_edit: false` 也建议显式列出）。
5. `versioning`：`probe_order`、`version_files`、`github_repo`。
6. `runtime`：`associated_processes`、`process_hints`、`env`。
7. `web_service`：若工具自带本地 WebUI，声明 `default_port`、`reclaim_ports`、`detect_ports`。

## 4. 校验与测试闭环

修改完成后，必须执行以下命令验证适配器加载、参数探测与后端测试全部通过：

```powershell
py -c "from gab.adapters.registry import adapter_registry; adapter_registry.reload(); print([a['adapter_id'] for a in adapter_registry.list_adapters()])"
py -m unittest discover -s tests -v
```

