# GameAutomationBox (GAB) - 核心架构升级与里程碑规范 (Version v0.1)

> 本文档为 GAB 项目从 Version v0 迈向 Version v0.1 确立的核心架构升级与里程碑规范。  
> 本文档与 [`PROJECT_V0_SPEC.md`](./PROJECT_V0_SPEC.md) 保持统一的工程格式，共同构成 GAB 系统的完整架构基准（Single Source of Truth）。

---

## 1. 系统演进与设计基调

在 v0 确立的“轻量级、扁平工业级、极低资源占用”基调之上，v0.1.0 重点攻克了**“内核臃肿、特定脚本特化代码侵入、以及长序列执行参数死板”**三大痛点，确立了系统的两大核心铁律：
1. **单一事实源（Single Source of Truth）**：任何第三方工具的运行特性、端口守护、日志关键字与进程特征，100% 收拢于适配器系统（`gab/adapters/specs/*.yml`），系统内核面向适配器抽象接口泛型调度。
2. **内核零特判（Zero Kernel Specialization）**：调度执行器（`runner.py`）、队列调度器（`scheduler.py`）、系统监控（`process_monitor.py`）与服务端接口中，严禁存在针对具体工具 ID（如 `tool_maafgo`）或硬编码端口号的分支代码。

---

## 2. 统一脚本适配器体系 (7 大核心维度)

GAB 适配器体系现已全面覆盖 7 个标准化契约维度，任何自动化工具均通过一份几十行的 YAML 规范即可即时热插拔：

```
┌────────────────────────────────────────────────────────┐
│                   GAB 统一适配器契约                    │
├──────────────────────────┬─────────────────────────────┤
│ 1. detection             │ 目录识别、可执行文件类型与入口绑定 │
│ 2. cli_parameters        │ 参数白盒化、--help 自动抽取与预设 │
│ 3. observation           │ 日志双通道、看门狗判定与卡死处置  │
│ 4. config_schema         │ 外部配置文件插槽（预留映射）      │
│ 5. versioning            │ 本地版本通用探测与更新模式对接   │
│ 6. runtime               │ 关联进程指纹、解释器模块特征与环境 │
│ 7. web_service           │ Web 前端守护、端口防漂移与自愈   │
└──────────────────────────┴─────────────────────────────┘
```

### 2.1 目标 1：识别与入口绑定 (`detection`)
- 声明特征文件（`signature_files`）、CLI 入口优先级（`cli_candidates`）、原生 GUI 客户端入口（`gui_candidates`）；
- 支持多扩展名分流托管：原生 `.exe`、Python 源码 `.py`、批处理 `.bat`/`.cmd`、AutoHotkey `.ahk` 以及 Windows 快捷方式 `.lnk`。

### 2.2 目标 2：启动契约与参数白盒化 (`cli_parameters`)
- 声明默认启动参数（`default_args`）与一键参数组合预设（`presets`）；
- 支持 `--help` 动态白盒探测与参数 Flag 开关对照表渲染，告别黑盒拼串。

### 2.3 目标 3：状态感知与日志规范化 (`observation`)
- **双通道架构**：默认优先走标准控制台管道（`stdout/stderr`），选填支持外部日志增量文件追随（`tail -f`）；
- 统一声明正常完成关键词（`complete_keywords`）、阻塞告警关键词（`blocked_keywords`）与降噪规则（`noise_keywords`），驱动 Watchdog 超时与防卡死仲裁。

### 2.4 目标 4：通用外部配置映射 (`config_schema`)
- 预留对第三方工具本地私有配置文件的解析与修改能力，不写死私有字段。

### 2.5 目标 5：版本与更新契约 (`versioning`)
- 按声明顺序（Git 提交探测 `git_head` → 配置文件版本字段 `file_field` → 命令行版本查询 `cli_version`）自动识别当前版本；
- 通用对接 GitHub Release 与 Git Pull 统一更新管道。

### 2.6 目标 6：Web 服务与端口防漂移守护 (`web_service`)
- 声明外部工具附带的本地 Web 服务（如编队与战斗编辑器）；
- **排他性端口回收 (`reclaim_ports`)**：启动前强制排查并回收占用端口（如 12701/12702），彻底根治第三方框架自动递增端口与多开冲突；
- **端口嗅探与双向自愈 (`detect_ports`)**：启动后异步探测实际监听端口，自动自愈同步更新 GAB 配置。

### 2.7 目标 7：关联进程与运行特征守护 (`runtime`)
- 声明原生独立进程清单（`associated_processes`，如 `OneDragon-Launcher.exe`、`MaaFgo.exe`）；
- 声明通用解释器特征词（`process_hints`，如 `zzz_od`、`OneDragon`），使控制舱与看门狗能 100% 仅凭适配器指纹进行单实例接管与全局进程纳管，彻底与卡片上填写的路径解耦。

---

## 3. 任务序列双模参数调度 (Pipeline Dual-Mode)

针对集中执行序列（Pipeline），彻底重构为两档模式切换体系：
1. **脚本库预设模式 (`param_mode: "preset"`)**：
   - 调度器动态读取工具在脚本库中配置的最新参数；
   - 前端只读展示生效参数，并显示绿色 `[跟随库中设置]` 标签。后续在脚本卡片中调整参数时，序列实时同步生效。
2. **自定义覆盖模式 (`param_mode: "custom"`)**：
   - 为该步骤指定独立的覆盖参数；
   - 前端提供输入框与 `[复制库参数]` 快捷按钮，支持一键填入并微调。

---

## 4. 前端设计与 UI 规范 (Tactical Dark UI)

严格执行 [AGENTS.md](AGENTS.md) 工业级设计红线：
1. **直角矩形原则**：标签页、卡片、状态标签统一采用方块直角矩形（`border-radius: 0`），未激活深灰（`#1e293b`），激活深黑（`#0f172a`）+ 翠绿文字（`#10b981`）+ 2px 翠绿底部边框指示条。
2. **严禁原生下拉**：严禁使用浏览器原生 HTML `<select>`，统一使用定制的直角扁平下拉组件（`renderGabSelectHtml`）。
3. **冷光与容器分层**：卡片与控制舱使用实体深靛蓝（`#141b2c`）与冷光边框，与底板墨色（`#0b0f19`）形成鲜明视觉区隔度。
4. **客户端启动纯净化**：脚本卡片上的 🖥 图标按钮统一改为调用不带任何参数的 CLI 路径启动原生客户端界面。

---

## 5. Windows 运行规范与底层安全

1. **批处理文件极简跳板原则**：
   - `.bat` 文件严禁包含任何非 ASCII 字符（无中文注释、无中文路径），纯粹负责 `cd /d "%~dp0"` 与转交 Python 执行；
   - 物理底层彻底杜绝 Windows CMD (GBK/CP936) 解析 UTF-8 时的字节错位、截断及特殊符号崩溃。
2. **业务逻辑下沉 Python**：
   - 交互提示、提权（`IsUserAnAdmin` / `ShellExecuteW runas`）、进程管理均由显式标明 `# -*- coding: utf-8 -*-` 的 Python 脚本实现。

---

## 6. 交付与归档清单 (Milestone Artifacts)

| 资产类型 | 资产路径 | 说明 |
| :--- | :--- | :--- |
| **v0.0 基准规范** | [`PROJECT_V0_SPEC.md`](./PROJECT_V0_SPEC.md) | v0 初始全局设计基准与技术准则 |
| **v0.1 里程碑规范** | [`PROJECT_V0.1_SPEC.md`](./PROJECT_V0_SPEC.md) | 本文档：v0.1 核心架构升级与适配器体系规范 |
| **全局工作区规则** | [`AGENTS.md`](./AGENTS.md) | Agent 唯一必须无条件遵守的项目级开发红线 |
| **适配器架构契约** | [`gab/adapters/ADAPTER_SPEC.md`](./gab/adapters/ADAPTER_SPEC.md) | 统一适配器技术设计与规范文档 |
| **基准配置备份** | [`data/gab_config.v0.1.baseline.json`](./data/gab_config.v0.1.baseline.json) | v0.1 阶段调通的所有工具与队列基准配置 |
| **纯净里程碑归档** | [`archive/GAB_v0.1.0_milestone.zip`](./archive/GAB_v0.1.0_milestone.zip) | 588 个纯净工程源码与配置文件打包压缩档 |

