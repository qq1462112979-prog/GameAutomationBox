# GameAutomationBox (GAB)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

面向 Windows 平台的二次元手游自动化脚本**统一调度、窗口校准与防卡死监控控制台**。

采用 **FastAPI + Uvicorn 后端、原生 ES Modules Web 控制台 / 移动端 PWA（`/m`）与 Tauri v2 原生桌面壳** 架构，将多款第三方自动化脚本、游戏/模拟器生命周期与系统计划任务收口到一个可观测、可恢复的统一面板中。

---

## 核心能力

- **两级职责解耦与非破坏性预设**
  - **游戏与环境层（`GameEntry`）**：统一管理 PC 游戏与安卓模拟器路径、多实例索引、多信号进程锚定（PID / 路径 / 进程树传播）以及游戏起停策略（标准闭环 / 流水线 / 保持运行 / 自定义）。
  - **脚本流程卡（`ToolConfig`）**：支持同目录 `1:N` 派生独立流程卡，内置同目录并发互斥锁；提供只读配置槽位、任务序列覆写与黑盒配置模板三类沙盒机制，运行前自动快照、结束或异常时 `finally` 无损还原，不污染上游工具配置。
- **可视化任务序列与多周期定时调度**
  - 任务序列支持拖拽排序、分栏游戏/脚本选择器、「库预设参数」与单步「覆盖参数」切换、步间等待及终局动作。
  - 定时计划支持 `daily`（每日）、`weekly`（每周指定日）、`interval`（间隔循环，可选每日生效时段）、`monthly`（每月固定日 / 月底）与 `once`（单次执行）五类周期模式，支持同步写入 Windows 任务计划程序实现定时静默唤醒。
- **PC 与安卓模拟器双端窗口控制**
  - **PC 游戏**：静态探测 Unity / Unreal 引擎目录指纹与命令行参数，按策略注入窗口化 / 无边框 / 分辨率启动参数，并在进程就绪后通过 Win32 API 校准客户区尺寸、多显示器归属及焦点状态（`normal` / `focus` / `no_activate` / `minimize`）。
  - **安卓模拟器**：兼容雷电（`ldconsole`）、MuMu 12（`MuMuManager`）、夜神（`NoxConsole`）、逍遥（`memuc`），支持冷启动前无损写入内部分辨率与 DPI，以及按实例 PID 隔离的宿主窗口定位缩放。
- **三阶段防卡死 Watchdog 与界面接管**
  - `Monitor -> Judge -> Action` 闭环：聚合 `stdout` 管道、可选外部日志文件与关联进程健康探测，支持超时/静默判定、阻塞关键词拦截、重连重启重试与安全终止推进。
  - 支持在 Tauri v2 原生子窗口或外部浏览器中嗅探并接管内置 WebUI，兼容端口防多开回收。
- **系统托盘保活与移动端远程控台**
  - 支持关闭主窗口最小化至 Windows 系统托盘、快速菜单调度与后台让位；内置配对码与令牌鉴权，可在局域网或移动端 PWA（`/m`）实时查看终端日志与远程启停任务。

---

## 声明式脚本适配器

GAB 通过 [`gab/adapters/specs/*.yml`](./gab/adapters/specs/) 声明工具目录特征、CLI 参数、日志完成/异常规则、WebUI 端口与关联进程指纹（契约规范详见 [`gab/adapters/ADAPTER_SPEC.md`](./gab/adapters/ADAPTER_SPEC.md)），内核零硬编码特判。

| 适配器 | 说明 |
| :--- | :--- |
| `maafgo.yml` | 适配 MaaFgo / MXU 主程序（支持 `--autostart` 与内置 WebUI `12701` 端口守护） |
| `maafgo_battle_editor.yml` | 适配 MaaFgo 本地编队与战斗编辑器（`18765` 端口纳管与 `service.log` 观测） |
| `maagf2.yml` | 适配 MaaGF2Exilium（少女前线2：追放自动化助手 / MXU，支持 `--autostart` 与内置 WebUI `12701` 端口守护） |
| `zzzauto.yml` | 适配 ZenlessZoneZero-OneDragon（绝区零一条龙命令行调度与 `stdout` 观测） |
| `template_adapter.yml` | 自定义适配器模板，可在 `data/adapters/` 中扩展或覆盖内置配置 |

---

## 快速开始

### 方式一：绿色便携版（推荐日常挂机）

1. 前往 [GitHub Releases](https://github.com/qq1462112979-prog/GameAutomationBox/releases) 下载最新的便携压缩包（如 `GameAutomationBox_vX.Y.Z.zip`）。
2. 解压至独立文件夹（与开发仓库隔离），双击根目录 `GameAutomationBox.exe` 启动即可。
   - 便携版采用版本子目录布局：根启动器读取 `current.txt` 指向 `versions/vX.Y.Z/` 对应版本，由内部 `GameAutomationBox_Server.exe` 提供服务；自更新时原子切换 `current.txt` 实现无锁升级与回退。
   - 程序默认申请 UAC 管理员权限，监听本地 `8765` 端口（端口被占用时自动切换可用端口）。
   - 版本升级时仅需保留或迁移原目录下的 `data/gab_config.json`（`data/` 与 `tools/` 锚定根目录，不随版本目录覆盖）。

### 方式二：从源码运行（Windows · Python >= 3.10）

```powershell
# 1. 一键初始化环境：自动创建 .venv、安装 requirements.txt 并准备桌面壳/根启动器
setup_env.bat

# 2. 启动 GAB（任选其一）
start_gab.bat
# 或双击根目录 GameAutomationBox.exe / 运行 py run_gab.py

# 手动安装依赖（备选方式）
# py -m pip install -r requirements.txt
# py run_gab.py
```

---

## 目录结构

| 路径 | 职责说明 |
| :--- | :--- |
| [`run_gab.py`](./run_gab.py) / [`start_gab.bat`](./start_gab.bat) / [`setup_env.bat`](./setup_env.bat) | 启动入口与环境初始化：UAC 按需提权、单实例互斥与残留清理、Uvicorn 服务与桌面窗口拉起 |
| [`gab/core/`](./gab/core/) | Pydantic 数据模型、线程安全配置持久化、单实例守卫与 Win32 底层工具 |
| [`gab/adapters/`](./gab/adapters/) | 适配器契约引擎、YAML 注册表、沙盒多格式配置 IO 与命令行帮助探测 |
| [`gab/services/`](./gab/services/) | 任务编排与进程树管控、双通道 Watchdog、多周期调度器、PC/模拟器驱动、窗口校准、托盘保活与远程鉴权 |
| [`gab/api/`](./gab/api/) | FastAPI 路由装配、WebSocket 事件推流与远端鉴权中间件 |
| [`gab/web/`](./gab/web/) | PC 控制台（原生 ES Modules + `tokens.css` Design Tokens）与移动端 PWA（`mobile.html` / `/m`） |
| [`src-tauri/`](./src-tauri/) | Tauri v2 原生桌面壳源码（输出 `bin/GameAutomationBox.exe`） |
| [`src-launcher/`](./src-launcher/) | 极简 Rust 双模根启动器（输出 `bin/GameAutomationBox_Launcher.exe` 与根目录 `GameAutomationBox.exe`，托管 `versions/` 与 `current.txt`） |
| [`scripts/`](./scripts/) | 版本号同步、桌面壳/启动器构建（`build_desktop.py`）与绿色便携版打包脚本（`build_release.py`） |
| [`docs/`](./docs/) | 产品边界与架构、接口契约、进度看板、发版 SOP（`WORKFLOW_GUIDE.md`）与竞品/路线图参考 |
| `tools/` | 本地第三方脚本托管目录（运行时自动创建，`.gitignore` 忽略，不随源码入库） |
| [`tests/`](./tests/) | 自动化单元测试套件（Python `unittest` + Node 前端单测 + Playwright E2E 冒烟） |

---

## 开发校验与打包命令

```powershell
# 运行全量单元测试与编译检查
py -m compileall -q gab run_gab.py tests
py -m unittest discover -s tests -v

# Python 静态类型检查（零诊断门禁）
py -m pyrefly check --min-severity warn

# 前端 ES Module 语法与 Design Token / 零内联样式严格校验
py .agents/skills/gab-frontend-guard/scripts/check_frontend.py --all-js --strict

# 仓库架构与防腐一致性审计
py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope global

# 构建桌面壳 / 同步版本号 / 生成绿色便携压缩包
py scripts/build_desktop.py
py scripts/bump_version.py X.Y.Z --dry-run
py scripts/build_release.py --zip
```

---

## 相关文档

- 版本更新记录：[`CHANGELOG.md`](./CHANGELOG.md)
- 产品需求与架构边界：[`docs/PRD.md`](./docs/PRD.md)
- 滚动进展与工程红线：[`docs/PROGRESS.md`](./docs/PROGRESS.md)
- HTTP 与实时接口契约：[`docs/API_SPEC.md`](./docs/API_SPEC.md)
- 开发、打包与发版 SOP：[`docs/WORKFLOW_GUIDE.md`](./docs/WORKFLOW_GUIDE.md)
- 适配器编写规范：[`gab/adapters/ADAPTER_SPEC.md`](./gab/adapters/ADAPTER_SPEC.md)
- 项目架构约束与开发红线：[`AGENTS.md`](./AGENTS.md)

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
