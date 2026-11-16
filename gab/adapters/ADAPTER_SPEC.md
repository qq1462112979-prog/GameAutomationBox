# GameAutomationBox (GAB) - 统一脚本适配器架构规范

> 本规范定义 GAB 的单一适配器契约（Single Source of Truth）。  
> 所有适配器（内置 `generic` 与 `gab/adapters/specs/*.yml` 扩展适配器）均遵循统一的目标、框架与实现逻辑，不存在私密黑箱或特化分支。

---

## 一、适配器需要完成的 7 个核心目标

1. **识别与绑定 (`detection`)**：给定本地工具目录，识别是否匹配当前适配器，并定位 CLI / GUI 入口程序及权限需求。
2. **启动契约与参数白盒化 (`cli_parameters`)**：声明默认参数、常用预设及标准 Flag 对照表，并支持通过 `--help` 实时抽取原生开关。
3. **状态感知与日志规范化 (`observation`)**：统一观测脚本运行状态。默认优先使用控制台 `stdout/stderr` 管道；外部日志路径完全选填，仅在声明或配置时按路径/通配符增量追踪，并统一合并完成/阻塞语义词供 Watchdog 裁决。
4. **通用配置映射 (`config_schema`)**：为后续特定脚本预留标准化配置文件槽位声明，不写死硬编码接口。
5. **版本与更新探测 (`versioning`)**：按声明的顺序（`git_head` → `file_field` → `cli_version`）通用探测本地版本，对接统一更新服务。
6. **Web 服务与端口防漂移守护 (`web_service`)**：声明外部脚本自带的本地 Web 服务、默认端口、启动前排他性回收端口列表（`reclaim_ports`）与实际监听端口嗅探候选列表（`detect_ports`），彻底杜绝工具自动递增端口与多实例冲突。
7. **关联进程与运行特征守护 (`runtime`)**：声明该脚本运行期关联的所有原生进程名列表（`associated_processes`）以及由解释器（Python/Shell）托管时命令行中出现的特征模块/关键词（`process_hints`），使系统控制舱与看门狗能 100% 通过适配器指纹进行单实例防多开守护与全局进程纳管，绝不依赖卡片临时填写的路径或参数。

---

## 二、内置基准与扩展方式

* **内置通用基准 (`generic`)**：零硬编码、开箱即用，适用于几乎任意 `.exe` / `.py` / `.bat` / `.cmd` / `.ahk` 脚本。
* **YAML 扩展 (`gab/adapters/specs/*.yml`)**：在 GAB 顶部 **「适配器中心」** 新建或直接编辑 `.yml` 文件（参考 `specs/template_adapter.yml`），保存后**即时生效**：
  * 自动出现在每张脚本卡片「基础属性 → 适配器」下拉列表中；
  * 自动参与路径「探测」、CLI 参数对照表、运行期日志定位、Watchdog 关键词与本地版本探测。

---

## 三、适配器编写与参数核实红线

1. **禁止凭记忆编造 CLI 参数与别名**：
   * 仅当目标程序通过 `--help` 实测、上游官方源码/文档明确记载、或本地真实运行日志验证有效时，才可写入 `cli_parameters.flags` 与 `presets`。
   * 严禁自行脑补未核实的短参数别名（如 `-a`、`-q`）。
2. **GUI 程序严禁后台静默 `--help` 探测**：
   * 探测前必须先通过 `gab.core.win_utils.is_gui_executable()` 校验 PE 头；对于纯 GUI 程序（`Subsystem == 2`），适配器必须显式设置 `supports_help_probe: false`，防止后台拉起图形窗口或阻塞。
3. **`default_args` 保持最小通用原则**：
   * 默认启动参数仅保留已验证通用的最小开关（如 `--autostart`），不得硬编码特定用户的私有预设/实例名或未确认生效的附加参数。
4. **观测关键词以真实日志为准**：
   * `complete_keywords` 与 `blocked_keywords` 须取材于目标工具的真实运行输出；对可自愈的瞬时告警（如单节点重试警告）不得误列入 `blocked_keywords`。
