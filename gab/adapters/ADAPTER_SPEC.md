# GameAutomationBox (GAB) - 统一脚本适配器架构规范

> 本规范定义 GAB 的单一适配器契约（Single Source of Truth，对应源码模型 `gab/adapters/schema.py` 中的 `AdapterSpec`，`gab/adapters/base.py` 统一重导出以保持兼容）。  
> 所有适配器（内置 `generic` 与 `gab/adapters/specs/*.yml` 扩展适配器）均遵循统一的目标、框架与实现逻辑，不存在私密黑箱或特化分支。

---

## 一、适配器需要完成的 7 个核心目标

1. **识别与绑定 (`detection`)**：给定本地工具目录，识别是否匹配当前适配器，并定位 CLI / GUI 入口程序及权限需求。
2. **启动契约与参数白盒化 (`cli_parameters`)**：声明默认参数、常用预设及标准 Flag 对照表，并支持通过 `--help` 实时抽取原生开关。
3. **状态感知与日志规范化 (`observation`)**：统一观测脚本运行状态。默认优先使用控制台 `stdout/stderr` 管道；外部日志路径完全选填，仅在声明或配置时按路径/通配符增量追踪，并统一合并完成/阻塞语义词供 Watchdog 裁决。
4. **通用配置映射 (`config_schema`)**：为后续特定脚本预留标准化配置文件槽位声明，不写死硬编码接口。
5. **版本与更新探测 (`versioning`)**：按声明的顺序（`git_tag` → `file_field` → `cli_version` → `git_head`）通用探测本地版本，对接统一更新服务。
6. **Web 服务与端口防漂移守护 (`web_service`)**：声明外部脚本自带的本地 Web 服务、默认端口、启动前排他性回收端口列表（`reclaim_ports`）与实际监听端口嗅探候选列表（`detect_ports`），彻底杜绝工具自动递增端口与多实例冲突。
7. **关联进程与运行特征守护 (`runtime`)**：声明该脚本运行期关联的所有原生进程名列表（`associated_processes`）以及由解释器（Python/Shell）托管时命令行中出现的特征模块/关键词（`process_hints`），使系统控制舱与看门狗能 100% 通过适配器指纹进行单实例防多开守护与全局进程纳管，绝不依赖卡片临时填写的路径或参数。

---

## 二、YAML Schema 字段完整参考

### 顶层元信息

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `adapter_id` | `str` | 必填 | 唯一英文标识（不可为 `generic`） |
| `name` | `str` | 必填 | 前端展示名称 |
| `version` | `str` | `"1.0.0"` | 适配器契约版本号 |
| `min_gab_version` | `str` | `""` | 要求的最低 GAB 主程序版本（在线目录安装时自动校验兼容） |
| `author` | `str` | `"GAB"` | 维护者 |
| `description` | `str` | `""` | 适配器说明 |
| `tags` | `list[str]` | `[]` | 游戏或工具分类标签（用于在线目录筛选） |

### 1. `detection` (`AdapterDetectionSpec`)

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `signature_files` | `list[str]` | `[]` | 目录特征文件或子目录相对路径 |
| `cli_candidates` | `list[str]` | `[]` | CLI 可执行入口候选（按优先级排序） |
| `gui_candidates` | `list[str]` | `[]` | GUI 客户端入口候选 |
| `script_extensions` | `list[str]` | `[".exe", ".py", ".bat", ".cmd", ".ahk"]` | 允许通用发现的脚本扩展名 |
| `require_admin_hint` | `bool` | `false` | 是否提示需要管理员权限 |

### 2. `cli_parameters` (`AdapterCliSpec`)

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `default_args` | `str` | `""` | 探测识别后默认填入的 CLI 参数 |
| `gui_default_args` | `str` | `""` | GUI 模式默认参数 |
| `supports_help_probe` | `bool` | `true` | 是否允许后台执行 `--help` 探测（纯 GUI 程序必须设为 `false`） |
| `help_flags` | `list[str]` | `["--help", "-h"]` | 探测参数列表使用的帮助参数 |
| `presets` | `list[object]` | `[]` | `{name, args, desc}` 一键参数预设组 |
| `flags` | `list[object]` | `[]` | `{flag, alias, takes_value, value_hint, label, description, recommended, default}` |

### 3. `observation` (`AdapterObservationSpec`)

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `default_external_log_path` | `str` | `""` | 默认外部日志路径（留空则走 stdout 管道） |
| `candidate_log_paths` | `list[str]` | `[]` | 备选日志路径或通配符 |
| `log_encoding` | `str` | `"auto"` | `auto` / `utf-8` / `gbk` |
| `complete_keywords` | `list[str]` | `[]` | 任务完成关键词 |
| `blocked_keywords` | `list[str]` | `[]` | 阻塞/致命异常关键词 |
| `noise_keywords` | `list[str]` | `[]` | 降噪过滤关键词 |
| `success_exit_codes` | `list[int]` | `[0]` | 视为正常结束的退出码 |
| `default_watchdog` | `object` | `{45, 10, 5, "terminate_and_next", 1}` | `max_duration_minutes`, `log_idle_minutes`, `min_runtime_seconds`, `on_stuck_policy`, `max_retries` |

### 4. `config_schema` (`AdapterConfigSchemaSpec`)

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `supports_schema_edit` | `bool` | `false` | 是否允许GAB对外部配置与任务序列进行**只读探测**与**运行期沙盒临时覆写**（GAB 不直接永久覆写工具源配置） |
| `config_files` | `list[object]` | `[]` | `{key, label, path, format}`（`format`: `json`/`yaml`/`ini`/`text`）；兼作黑盒配置模板的默认推荐捕获槽位 |
| `task_sequences` | `list[object]` | `[]` | 声明式任务序列与多实例映射契约（支持 `instance_mode`: `single`/`index_file`/`embedded_list`，`storage_mode`: `object_list`/`split_order_and_enabled`，`meta_format`: `auto`/`flat_kv`/`mxu_options`） |

### 5. `versioning` (`AdapterVersionSpec`)

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `probe_order` | `list[str]` | `["git_tag", "file_field", "cli_version", "git_head"]` | 本地版本探测顺序 |
| `version_files` | `list[str]` | `["version.txt", "package.json"]` | 版本文件候选 |
| `version_field` | `str` | `"version"` | JSON/YAML/TOML 中的版本字段名 |
| `cli_version_flag` | `str` | `"--version"` | CLI 版本探测参数 |
| `update_method` | `str` | `"github_release"` | `github_release` / `git_pull` / `builtin` |
| `github_repo` | `str` | `""` | 上游仓库 `owner/repo` |
| `branch` | `str` | `"main"` | Git 分支 |
| `installable` | `bool` | `false` | 是否支持在 GAB 内从上游 Release 直接拉取 `.zip` 安装 |
| `default_install_folder` | `str` | `""` | 默认在 `tools/` 下创建的便携目录名 |
| `asset_include_patterns` | `list[str]` | `[]` | 按优先级匹配的 `.zip` 资产 glob 白名单（同时服务首次安装与日常更新） |
| `asset_exclude_patterns` | `list[str]` | `[]` | 需要排除的资产 glob 规则（如 `*arm64*`、`*debug*`） |
| `strip_top_dir` | `str` | `"auto"` | 解压时单一顶层目录剥离策略：`auto` / `always` / `never` |
| `install_notes` | `str` | `""` | 安装前/后展示给用户的引导说明 |

### 6. `runtime` (`AdapterRuntimeSpec`)

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `execution_mode` | `str` | `"cli"` | 任务执行模式：`cli`（命令行驱动）/ `config_driven`（配置文件驱动/无参直起）/ `gui_observe`（纯 GUI 窗口启动与进程日志观测）/ `auto`（内置自动判定） |
| `requires_game_env` | `bool` | `true` | 是否联动所属游戏/模拟器的启停与存活监控 |
| `takeover_mode` | `str` | `"auto"` | 前端接管模式：`auto`（自动推导）/ `webui` / `native_window` / `none` |
| `window_title_hints` | `list[str]` | `[]` | 原生 GUI 窗口接管时的窗口标题匹配关键词候选（辅助多窗口排序） |
| `associated_processes` | `list[str]` | `[]` | 关联的原生进程名（如 `MaaFgo.exe`） |
| `process_hints` | `list[str]` | `[]` | 解释器托管时命令行中的特征模块/路径关键词（小写） |
| `env` | `dict[str, str]` | `{}` | 附加环境变量（支持 `{root_dir}` 占位符） |

### 7. `web_service` (`AdapterWebServiceSpec`)

| 字段 | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `enabled` | `bool` | `false` | 是否带有本地 Web 服务 |
| `default_port` | `int` | `0` | 默认监听端口 |
| `launch_mode` | `str` | `"gui"` | `gui`（宿主 GUI 附带）或 `cli`（独立 CLI 服务） |
| `single_instance` | `bool` | `true` | 单实例防冲突策略：`true` 启动前回收 `reclaim_ports`；`false` 允许同工具多开并按 PID 绑定端口 |
| `port_config_path` | `str` | `""` | 外部配置文件相对路径 |
| `port_config_field` | `str` | `""` | 端口点分字段路径（如 `settings.webServerPort`） |
| `enabled_config_field` | `str` | `""` | Web 开关点分字段路径 |
| `reclaim_ports` | `list[int]` | `[]` | 启动前排他性回收端口列表 |
| `detect_ports` | `list[int]` | `[]` | 启动后动态嗅探端口列表 |
| `auto_sync_url` | `bool` | `true` | 端口变化时是否自动同步写回 `web_ui_url` |
| `default_web_url_template` | `str` | `""` | URL 模板（如 `http://127.0.0.1:{port}`） |

---

## 三、三层加载架构与扩展方式

* **Layer 0 — 内置通用基准 (`generic`)**：主仓仅内置 `generic` 与 `specs/template_adapter.yml`，零硬编码、离线开箱即用，适用于几乎任意 `.exe` / `.py` / `.bat` / `.cmd` / `.ahk` 脚本。
* **Layer 1 — 在线适配器目录 (`data/adapters/catalog/`)**：第三方脚本适配器统一解耦托管于独立静态仓库 [`GameAutomationBox-Adapters`](https://github.com/qq1462112979-prog/GameAutomationBox-Adapters)（静态 `index.json` + `adapters/*.yml`，经 SHA256 与 `min_gab_version` 校验，零 REST API 限流）；用户在「适配器中心 → 在线目录」按需加载、升级或卸载。
* **Layer 2 — 本地覆写与自建层 (`data/adapters/*.yml`)**：优先级最高；在「适配器中心」新建或编辑 `.yml` 后即时生效，上游目录升级绝不覆盖本地手工编辑版本。

---

## 四、适配器编写与参数核实红线

### 典型工具形态与字段搭配范式

| 工具形态 | `runtime.execution_mode` | `cli_parameters.supports_help_probe` | `cli_parameters.default_args` / `flags` | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| **纯 CLI / 解释器工具**（如 CUI `.exe`、`.py`） | `"cli"` | `true`（推荐） | 填写通用默认参数与核实开关 | 允许后台 `--help` 实时抽取参数与子命令；与 YAML 声明按别名去重合并 |
| **GUI 壳 + 隐式 CLI 开关**（如 MaaFgo） | `"cli"` | `false`（**必填**） | 显式声明已核实的 `--autostart` 等开关 | PE 头为 `Subsystem=GUI`，禁止后台探测 `--help`，但可通过显式 CLI 开关直接驱动 |
| **配置文件驱动工具**（无参直起读取本地配置） | `"config_driven"` | `false`（可选） | 留空为主，可选声明 `config_schema` | 依赖工具本地配置文件驱动任务，GAB 负责环境联动、日志采集与看门狗 |
| **纯 GUI 客户端观测**（无 CLI 控制能力） | `"gui_observe"` | `false` | 留空或仅提供 `gui_default_args` | 拉起可见图形窗口，结合窗口接管与进程/外部日志进行观测；跳过 CLI 清单 |

> 若同一工具既支持 CLI 自动运行也支持无参纯观测（如混合型 GUI+CLI 工具），适配器保持声明能力上限 `"cli"`，用户可在单张脚本卡片的 **「适配器设置弹窗 → 单卡执行模式」** 中按需覆盖为 `gui_observe` 或 `config_driven`。

1. **禁止凭记忆编造 CLI 参数与别名**：
   * 仅当目标程序通过 `--help` 实测、上游官方源码/文档明确记载、或本地真实运行日志验证有效时，才可写入 `cli_parameters.flags` 与 `presets`。
   * 严禁自行脑补未核实的短参数别名（如 `-a`、`-q`）。
2. **GUI 程序严禁后台静默 `--help` 探测**：
   * 探测前必须先通过 `gab.core.win_utils.is_gui_executable()` 校验 PE 头；对于纯 GUI 程序（`Subsystem == 2`），适配器必须显式设置 `supports_help_probe: false`，防止后台拉起图形窗口或阻塞。
3. **`default_args` 保持最小通用原则**：
   * 默认启动参数仅保留已验证通用的最小开关（如 `--autostart`），不得硬编码特定用户的私有预设/实例名或未确认生效的附加参数。
4. **观测关键词以真实日志为准**：
   * `complete_keywords` 与 `blocked_keywords` 须取材于目标工具的真实运行输出；对可自愈的瞬时告警（如单节点重试警告）不得误列入 `blocked_keywords`。
