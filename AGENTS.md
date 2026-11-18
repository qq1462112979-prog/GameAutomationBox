# GameAutomationBox (GAB) - 项目级工作区规则 (Workspace Rule)

> **适用范围**：仅限本项目 (`j:\二游自动化日常`)。任何处理本项目任务的 Agent 均必须无条件严格遵守以下规则。  
> **单一事实源原则**：本规则基于当前仓库实际代码结构与运行机制编写；历史阶段规范归档于 [`docs/archive/`](./docs/archive/)，不再作为当前开发依据。  
> **架构同步红线**：当发生模块新增、拆解、废弃、目录布局调整或核心运行契约变更（全面重构/架构演进）时，必须在任务收尾前同步更新本文件第 1 节架构地图，确保规则与仓库实际源码严格一致。

---

## 1. 项目架构与目录布局 (Actual Codebase Map)

GAB 采用 **「Python (FastAPI + Uvicorn) 后端引擎 + Web 前端 (PC 控制台 / 移动端 PWA) + Tauri v2 原生桌面壳」** 三位一体架构：

* **启动入口**：
  * [`start_gab.bat`](./start_gab.bat)：纯 ASCII 批处理跳板，探测 `pythonw`/`python` 并静默提权启动 [`run_gab.py`](./run_gab.py)。
  * [`run_gab.py`](./run_gab.py)：主入口（支持 `--elevate`、`--silent`、`--headless`），负责编码与静默 stdio 重定向、UAC 提权、启动 FastAPI 服务，优先拉起 `bin/GameAutomationBox.exe`（Tauri 原生壳），缺失时回退 Chromium `--app` 模式。
* **核心层 (`gab/core/`)**：
  * [`models.py`](./gab/core/models.py)：Pydantic 核心数据模型（`GameEntry`、`ToolConfig`、`WatchdogConfig`、`TaskQueueConfig`、`SequenceStep`、`ScheduleItem`、`ProcessControlPolicy` 等）。
  * [`config.py`](./gab/core/config.py)：线程安全 `ConfigManager`，持久化 `data/gab_config.json`、`data/run_history.json`、`data/anomalies.json`。
  * [`instance_guard.py`](./gab/core/instance_guard.py)：Windows 全局单实例互斥锁控制、同源窗口激活与残留/卡死/跨目录 GAB 后端进程自动清理接管。
  * [`win_utils.py`](./gab/core/win_utils.py)：Windows 底层公共工具单一事实源（`get_app_base_dir()`、`NO_WINDOW_FLAGS` / `DETACHED_FLAGS`、`GENERIC_SHELL_EXES`、`decode_console_bytes()`、`is_gui_executable()` PE 头校验、`is_user_admin()`、解释器与 `.lnk` 快捷方式解析、以及 Uvicorn 优雅退出回调注册 `register_shutdown_callback()` / `request_graceful_shutdown()`）。
* **适配器层 (`gab/adapters/`)**：
  * [`base.py`](./gab/adapters/base.py)、[`config_engine.py`](./gab/adapters/config_engine.py)（通用 JSON/YAML/INI 配置读写与多实例任务序列探测引擎）、[`registry.py`](./gab/adapters/registry.py)、[`tool_inspector.py`](./gab/adapters/tool_inspector.py)、[`ADAPTER_SPEC.md`](./gab/adapters/ADAPTER_SPEC.md) 及 [`specs/*.yml`](./gab/adapters/specs/)。
* **业务服务层 (`gab/services/`)**（按单一职责解耦，后续新增业务能力须独立成模块，禁止向 `runner.py` 或 `server.py` 堆砌）：
  * [`runner.py`](./gab/services/runner.py)：轻量任务执行编排门面（占位防重入、命令/环境变量构造、异常报告与事件广播）。
  * [`config_snapshot.py`](./gab/services/config_snapshot.py)：第三方工具运行前配置快照备份、临时序列覆写、保证还原与启动崩溃自愈恢复。
  * [`web_takeover.py`](./gab/services/web_takeover.py)：第三方工具本地 WebUI 端口预回收、HTTP/CSP 就绪探针、异步端口嗅探与服务接管。
  * [`game_env.py`](./gab/services/game_env.py)：游戏与模拟器环境生命周期管理（`ProcessControlPolicy` 策略解析、PC 客户端与模拟器统一拉起、任务前后置进程管控）。
  * [`emulator_driver.py`](./gab/services/emulator_driver.py)：多品牌模拟器 CLI 驱动抽象（雷电 / MuMu12 / 夜神 / 逍遥 / 通用回退）与通用 ADB 工具集（引导就绪探测、包名存活监控、单停游戏）。
  * [`log_watchdog.py`](./gab/services/log_watchdog.py)：`ActiveProcessContext`（线程安全缓冲日志句柄）、stdout + 外部文件双通道日志采集与 Watchdog 三阶段闭环守护（Monitor $\rightarrow$ Judge $\rightarrow$ Action）。
  * [`scheduler.py`](./gab/services/scheduler.py)：任务流水线队列调度（`preset` / `custom` 双模传参）与内置定时轮询（含 5 分钟时间窗容错与优雅退出）。
  * [`windows_scheduler.py`](./gab/services/windows_scheduler.py)：Windows 任务计划程序 2.0 COM / `schtasks` 托管（支持离线触发、RTC 睡眠唤醒 `WakeToRun`、最高权限运行）。
  * [`process_monitor.py`](./gab/services/process_monitor.py)：基于适配器指纹的进程探测、单实例查重（`find_existing_instance_pid`）与全量/树级强杀。
  * [`remote_access.py`](./gab/services/remote_access.py)：局域网 / Tailscale / ZeroTier IP 探测、HMAC-SHA256 口令认证、5 分钟一次性配对码、防爆破限流、纯 Python QR SVG 生成与防火墙放行。
  * [`icon_extractor.py`](./gab/services/icon_extractor.py)：`resolve_tool_icon_target()` 与 `.exe` / `.dll` / `.lnk` / `.ico` / 图片透明 PNG 图标提取（带线程安全 LRU 缓存）。
  * [`window_manager.py`](./gab/services/window_manager.py)：Win32 DPI / 工作区指标探测与 `SetWindowPos` 窗口尺寸居中控制。
  * [`updater.py`](./gab/services/updater.py)：内置更新 / `git_pull` / `github_release` 更新检查与执行。
* **接口层 (`gab/api/`)**：
  * [`server.py`](./gab/api/server.py) + [`routers/`](./gab/api/routers/)（`system.py`、`games.py`、`tools.py`、`queues_schedules.py`、`adapters.py`、`remote.py`）：FastAPI 应用装配、`lifespan` 生命周期、WebSocket (`/ws`) 实时推送与远程鉴权中间件；路由按业务域拆解，具体业务逻辑下沉至 `gab/services/`。
* **自动化测试 (`tests/`)**：
  * [`test_backend_core.py`](./tests/test_backend_core.py)、[`test_services_extended.py`](./tests/test_services_extended.py)、[`test_config_schema_engine.py`](./tests/test_config_schema_engine.py)：后端核心服务单元测试与 FastAPI 冒烟测试（`py -m unittest discover -s tests -v`）；后续新增后端模块或修复核心 Bug 时须同步补充对应独立测试用例。
* **前端层 (`gab/web/`)**：
  * **共享基础**：[`tokens.css`](./gab/web/tokens.css)（PC 与移动端唯一 Design Tokens 源）。
  * **PC 控制台**：[`index.html`](./gab/web/index.html)、[`styles.css`](./gab/web/styles.css) + [`css/`](./gab/web/css/)（`base.css`、`controls.css`、`workspace.css`、`widgets.css`、`utilities.css`）与原生 ES Modules [`js/`](./gab/web/js/)（[`main.js`](./gab/web/js/main.js) 入口，`core/`、`ui/`、`views/` 三层拆分，其中脚本库视图已拆分为 `tools_cockpit.js`、`tool_cards.js`、`tool_actions.js`、`tool_modals.js`、`tool_config.js` 经 `tools.js` 聚合导出）。
  * **移动端 PWA**：[`mobile.html`](./gab/web/mobile.html)（路由 `/m`、`/mobile`）、[`mobile.js`](./gab/web/mobile.js)、[`mobile.css`](./gab/web/mobile.css)、[`manifest.webmanifest`](./gab/web/manifest.webmanifest)、[`sw.js`](./gab/web/sw.js)。
* **桌面壳、构建与工程基建 (`src-tauri/`, `scripts/`, `.github/`, `.agents/`)**：
  * [`src-tauri/`](./src-tauri/)：Tauri v2 无边框 WebView2 容器，编译产物输出至 `bin/GameAutomationBox.exe` 与 `bin/WebView2Loader.dll`。
  * [`scripts/`](./scripts/)：[`build_desktop.bat`](./scripts/build_desktop.bat)、[`build_desktop.py`](./scripts/build_desktop.py)、[`build_release.py`](./scripts/build_release.py)、[`bump_version.py`](./scripts/bump_version.py)。
  * **工程基建与守护技能**：[`README.md`](./README.md)、[`pyproject.toml`](./pyproject.toml)、[`requirements.txt`](./requirements.txt)、[`.github/workflows/ci.yml`](./.github/workflows/ci.yml)、[`gab-frontend-guard`](./.agents/skills/gab-frontend-guard/SKILL.md)、[`gab-adapter-authoring`](./.agents/skills/gab-adapter-authoring/SKILL.md)、[`gab-release-workflow`](./.agents/skills/gab-release-workflow/SKILL.md)、[`gab-architecture-audit`](./.agents/skills/gab-architecture-audit/SKILL.md)。

---

## 2. 界面设计与交互规范 (shadcn/ui Modern Dark)

* **视觉基调**：参考 `shadcn/ui (Zinc / Slate Dark)` 与现代开发者工具（Linear / Vercel / Raycast）。去除大面积高饱和色块与冗余动效，保持高信噪比与舒展留白（卡片内边距 `14px~16px`，表单栅格间距 `12px`）。
* **圆角系统 (Refined Radii)**：严禁粗糙直角嵌套（`border-radius: 0`）。
  * 顶层卡片、主容器、模态弹窗：`--radius-lg: 8px`；
  * 次级卡片、折叠面板、浮层菜单：`--radius-md: 6px`；
  * 按钮、输入框、下拉框、单选药丸组、状态微标签：`--radius-sm: 4px`；
  * 贴边标签页：游戏条目标签（`.game-tab-item`）顶部圆角、底部直角贴合边线（`var(--radius-sm) var(--radius-sm) 0 0`）；右侧栏上下贴边标签（`.right-tab-btn`）采用无圆角（`0`）。
* **Design Tokens 单一事实源**（统一定义于 [`tokens.css`](./gab/web/tokens.css)，PC 与移动端共用）：
  * 底板 `--bg-base: #0b0f19`、浮层 `--bg-surface: #0f172a`、卡片 `--bg-card: #141b2c`、细边框 `--border-subtle: #1e293b`。
  * 4 种受控功能色：主操作蓝 `#3b82f6`、运行/完成绿 `#10b981`、危险/停止红 `#ef4444`、告警黄 `#f59e0b`。状态引导优先使用 6px 小圆点或轻量微标签，禁止大面积红绿横幅。
  * 控件高度阶梯：`--control-h-sm: 28px`、`--control-h-md: 32px`、`--control-h-lg: 36px`，同行输入框、按钮、下拉框必须对齐。
* **原生 ES Modules 与样式开发规范**：
  * **禁止新增静态内联样式或重复 `:root` 色板**：样式统一收敛至 `tokens.css` + `styles.css` / `mobile.css`（无需再运行 Tailwind 构建）；修改前端静态资源后同步更新 `index.html` / `mobile.html` 的 `?v=` 查询参数与 `sw.js` 外壳清单。
  * **前端交付硬性校验**：凡修改 `gab/web/` 代码，交付前必须运行 `py .agents/skills/gab-frontend-guard/scripts/check_frontend.py`（见工作区技能 [`gab-frontend-guard`](./.agents/skills/gab-frontend-guard/SKILL.md)）通过 ES Module 语法与增量样式规范检查。
  * **严禁保留或引入已废弃前端旧文件**：不得再创建或恢复 `app.js` 或 Tailwind 构建链路；所有 PC 前端逻辑按职责放入 [`js/core/`](./gab/web/js/core/)、[`js/ui/`](./gab/web/js/ui/)、[`js/views/`](./gab/web/js/views/)；共享状态通过 `state.js` 原地合并（`Object.assign`），禁止对导入绑定重新赋值；HTML 内联事件函数须经 [`main.js`](./gab/web/js/main.js) 暴露至 `window`，动态文本插入前须经过 `escapeHtml()`。
* **控件规范**：
  * 全站下拉框统一使用定制扁平组件（`renderGabSelectHtml`），严禁使用浏览器原生未美化 `<select>`。
  * 脚本卡片上的客户端启动按钮（🖥）必须调用无参 CLI/GUI 入口（`args=""`）拉起原生客户端，严禁绕过启动器私自调用内部 Python 模块。

---

## 3. 核心架构与功能分权红线

* **严格两级管理结构**：【游戏一级条目 (`GameEntry`)】 $\rightarrow$ 【脚本二级条目 (`ToolConfig`)】。
  * 游戏级设置（平台、游戏可执行路径、模拟器路径与多开索引、游戏进程名、进程管控策略 `ProcessControlPolicy`）归属游戏标签页与控制舱；
  * 脚本卡片专精于自身启动参数、CLI 参数开关映射、外部日志路径与看门狗配置，两层职责绝不交叉堆砌。
* **脚本卡片三元职责边界（工具本体 × 适配器契约 × 用户实例）**：
  * **第三方工具本体（Artifact）**：只读消费上游发行包或源码目录，严禁魔改上游源码，允许独立版本演进。
  * **适配器契约（`AdapterSpec` / 类型级能力）**：声明工具的固有共性——如何识别（`detection`）、支持何种执行模式（`execution_mode`: `cli` / `config_driven` / `gui_observe`）、可用参数开关、接管方式（`takeover_mode`）、Web 服务端口及进程/日志指纹；**不存放本机绝对路径或用户私有账号配置**。
  * **脚本卡片实例（`ToolConfig` / 实例级编排）**：隶属于一级 `GameEntry`，同一「工具本体 + 适配器」可派生多张卡片（1:N 实例化）；负责绑定本机路径、在适配器允许的契约范围内选填运行参数/多开索引，并定义看门狗阈值与任务流水线编排。
* **Watchdog 三阶段闭环模型 (`Monitor -> Judge -> Action`)**：
  * **阶段 01 (Monitor)**：游戏进程存活感知 (`monitor_game_process`)、终端与日志事件监听 (`enable_log_events`)。
  * **阶段 02 (Judge)**：异常判定（总超时、日志静默、启动闪退、游戏重启宽限、崩溃确认、阻塞关键词处置模式 `soft_alert` / `idle_confirm`）与完成判定（完成关键词、黑盒完结兜底 `treat_game_exit_as_done`）。
  * **阶段 03 (Action)**：异常自愈重试（`max_retries` + `on_retry_game_action`）与终局动作（`on_stuck_policy`）、完成收尾（`resident_mode` 常驻解绑）。
* **任务序列双模调度 (Pipeline Dual-Mode)**：
  * `preset`（脚本库预设模式）：动态跟随脚本库全局参数，前端只读镜像并标注 `[跟随库中设置]`；
  * `custom`（自定义覆盖模式）：步骤独立覆盖参数，提供输入框与 `[复制库参数]` 快捷按钮。
* **鲁棒与白盒原则**：
  * 外部日志路径为选填增强项，留空时必须 100% 依赖标准输出管道正常运行与判定，绝不中断；
  * 远程访问与移动端 PWA（`/m`）必须严格经过 `server.py` 鉴权中间件：本机回环（`127.0.0.1` / `::1`）免密直连，非本机来源必须校验远程口令/配对会话 Cookie。

---

## 4. 适配器单一事实源与内核零特判红线

* **内核零特判红线**：
  * `runner.py`、`scheduler.py`、`server.py`、`process_monitor.py` 等通用内核**严禁编写针对具体工具 ID（如 `tool_maafgo`）或硬编码端口号的特化分支**。
  * 所有特定工具的运行逻辑、CLI 参数、端口守护、环境注入与进程指纹，必须 100% 声明在 `gab/adapters/specs/<name>.yml` 中，由内核面向 `BaseAdapter` 契约泛型调度。
* **适配器 7 大核心契约维度**：
  1. `detection`：特征文件、CLI/GUI 入口候选、提权建议；
  2. `cli_parameters`：默认参数、参数预设、Flag 开关白盒对照表、`--help` 自动探测；
  3. `observation`：双通道日志（stdout 优先 + 选填增量 Tail）、完成/阻塞关键词与默认看门狗；
  4. `config_schema`：第三方工具私有配置文件读写映射；
  5. `versioning`：Git 提交 / 文件字段 / 命令行版本探测顺序；
  6. `runtime`：关联进程名列表（`associated_processes`）与 Python 解释器特征词（`process_hints`）；
  7. `web_service`：Web 端口声明、启动前排他性回收（`reclaim_ports`）与启动后动态嗅探（`detect_ports`）。
* **进程识别单一事实源**：进程监控与防多开检索必须 100% 向适配器请求 `associated_processes` 与 `process_hints`，严禁从前端卡片临时路径猜测特征。

---

## 5. Windows 底层安全与打包发版红线

* **批处理（`.bat` / `.cmd`）纯 ASCII 跳板原则**：
  * `.bat` 文件**严禁包含任何非 ASCII 字符**（禁止中文注释、中文 echo、中文路径或标点），严禁多层嵌套引号或 PowerShell 提权命令，仅作 `cd /d` + 探测解释器 + 转交执行。
  * 所有中文提示、交互、复杂路径与 Windows 提权（`ctypes.windll.shell32.IsUserAnAdmin()` + `ShellExecuteW "runas"`）一律下沉至 `# -*- coding: utf-8 -*-` UTF-8 编码的 Python 脚本中实现。
* **无黑框与防误杀准则**：
  * 后台子进程调用统一使用 `gab.core.win_utils` 提供的 `NO_WINDOW_FLAGS` / `DETACHED_FLAGS`。
  * 后台探测 `--help` / `--version` 前必须先经 `is_gui_executable()` 校验 PE 头，严禁在后台静默拉起纯 GUI 程序（`Subsystem == 2`）。
  * 路径解析统一使用 `get_app_base_dir()`，同时兼容源码运行与 PyInstaller 冻结运行（`sys.frozen`）。
* **发版版本号 4 处同步**（详见 [`WORKFLOW_GUIDE.md`](./WORKFLOW_GUIDE.md)）：
  1. [`package.json`](./package.json) `"version"`
  2. [`src-tauri/Cargo.toml`](./src-tauri/Cargo.toml) `version`
  3. [`src-tauri/tauri.conf.json`](./src-tauri/tauri.conf.json) `"version"`
  4. [`gab/web/index.html`](./gab/web/index.html) 顶栏版本徽章
* **环境隔离**：`data/gab_config.json`、`data/logs/`、`data/reports/`、`build/`、`dist/` 均不入库，日常挂机请使用 `scripts/build_release.py --zip` 产出的独立便携目录。

---

## 6. 开发迭代与 Issue 闭环规范

* **先对齐 Issue 再开发**：当用户提出新的功能迭代或缺陷修复需求时，Agent 应先提醒并确认是否关联已有 GitHub Issue（如 `#1`）或需要先新建 Issue 明确验收标准，再动手改代码；日常小步以 `Issue → Commit (带 Close #N / Fix #N)` 推进，攒够一轮迭代后再统一执行 `Bump → Tag → Release`（完整发版步骤见 [`.agents/skills/gab-release-workflow/SKILL.md`](./.agents/skills/gab-release-workflow/SKILL.md)）。
* **多窗口并行隔离与精确提交**：多窗口并行推进不同 Issue 时，使用 `git worktree` 为各窗口分配独立隔离目录与分支（避免共目录互覆与 `server.py` / `index.html` / `styles.css` / `tools.js` / `test_backend_core.py` 等热点文件串包）；提交时按精确文件路径 `git add <files>`，严禁在存在未确认外部改动时使用 `git add -A`。

---

## 7. 代码修复与重构底层准则 (Root-Cause First)

* **根因替换，严禁叠床架屋**：定位到 Bug 或设计缺陷后，必须直接修正或删除错误源头；严禁在保留旧错误逻辑的前提下，额外叠加兜底定时器、假状态、冗余兼容分支等补丁来掩盖症状。
* **单一事实源驱动**：运行态、计时、事件契约与配置以唯一权威源为准（例如运行态与计时由后端推送权威驱动，前端不另造假计时器；协议端到端一致，不留不存在的幽灵事件分支）。
* **先核对实际契约再修改**：涉及跨层通信或模块联动（如前端 WebSocket / HTTP 对接后端广播、适配器对接口径），动笔前必须先对照两端实际源码确认字段名、数据结构与时序，确保一次性精简准确对齐。

---

## 8. 架构防腐与进度巡检红线 (Anti-Rot Audit)

* **局部快检（每个 Issue 收尾前）**：合并 Worktree 或提交前，执行 `py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope local`，确认未引入废弃文件、非 ASCII `.bat`、未声明第三方依赖或文档失步。
* **全局深度审计（每 3~5 个 Issue / 大型重构后 / 发版前）**：激活 [`gab-architecture-audit`](./.agents/skills/gab-architecture-audit/SKILL.md) 并运行 `--scope global`，主动识别体量超过 `800`/`1200` 行的膨胀模块、前端内联样式债务及 `shell=True` 残留；发现架构债务堆积时优先拆分治理 Issue，严禁在超长文件上继续堆砌补丁。


