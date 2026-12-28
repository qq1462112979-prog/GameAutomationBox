# GameAutomationBox (GAB) - 项目级工作区规则 (Workspace Rule)

> **适用范围**：本项目仓库根目录及全部子目录，所有 Agent 必须严格遵守。  
> **单一事实源与同步红线**：历史归档位于 [`docs/archive/`](./docs/archive/)，不再作为开发依据；发生模块增删、拆分或目录变更时，收尾前须同步更新第 1 节代码地图。

---

## 1. 项目架构与目录布局 (Actual Codebase Map)

GAB 采用 **「Python (FastAPI + Uvicorn) 后端 + Web 前端 (PC 控制台 / 移动端 PWA) + Tauri v2 原生桌面壳」** 架构：

* **启动入口**：[`start_gab.bat`](./start_gab.bat)（纯 ASCII 跳板，优先 `.venv`） / [`setup_env.bat`](./setup_env.bat)（源码 `.venv` 与桌面壳初始化） $\rightarrow$ [`run_gab.py`](./run_gab.py)（提权、静默 stdio、FastAPI、拉起 `bin/GameAutomationBox.exe` 或系统浏览器）。
* **核心层 (`gab/core/`)**：[`models.py`](./gab/core/models.py)（Pydantic 模型）、[`config.py`](./gab/core/config.py)（线程安全持久化）、[`instance_guard.py`](./gab/core/instance_guard.py)（单实例互斥与残留清理）、[`win_utils.py`](./gab/core/win_utils.py) + [`win_process.py`](./gab/core/win_process.py) + [`win_shortcuts.py`](./gab/core/win_shortcuts.py)（Win32 常量、`is_gui_executable()`、`run_safe_cli_probe()`、进程强杀、快捷方式与路径公共源）、[`io_utils.py`](./gab/core/io_utils.py)（原子写入、Zip Slip 安全解压、无代理本机 HTTP 与版本元数据读取）。
* **适配器层 (`gab/adapters/`)**：[`base.py`](./gab/adapters/base.py)、[`schema.py`](./gab/adapters/schema.py)、[`help_parser.py`](./gab/adapters/help_parser.py)、[`version_probe.py`](./gab/adapters/version_probe.py)、[`builtin.py`](./gab/adapters/builtin.py)、[`config_io.py`](./gab/adapters/config_io.py)（沙箱安全路径与多格式原子 IO）、[`config_engine.py`](./gab/adapters/config_engine.py)、[`draft_builder.py`](./gab/adapters/draft_builder.py)（基于本地目录探测预填 YAML 草稿）、[`registry.py`](./gab/adapters/registry.py)（内置 specs + `data/adapters/` 覆盖层）、[`tool_inspector.py`](./gab/adapters/tool_inspector.py)、[`ADAPTER_SPEC.md`](./gab/adapters/ADAPTER_SPEC.md) 及 [`specs/*.yml`](./gab/adapters/specs/)。
* **业务服务层 (`gab/services/`)**（按单一职责拆解，禁止向 `runner.py`/`server.py` 堆砌）：
  * [`runner.py`](./gab/services/runner.py)（执行编排门面与同目录冲突拦截）、[`process_launcher.py`](./gab/services/process_launcher.py)（进程启动、单轮执行与进程树清理）、[`history_store.py`](./gab/services/history_store.py)（按月分片运行历史存储、旧热历史无损回填与日历统计聚合）、[`config_snapshot.py`](./gab/services/config_snapshot.py)（配置快照与故障恢复）、[`web_takeover.py`](./gab/services/web_takeover.py)（WebUI 端口嗅探与接管）、[`tool_discovery.py`](./gab/services/tool_discovery.py)（本地 `tools/` 目录扫描、便携相对路径规范化与批量纳管）、[`tool_manager.py`](./gab/services/tool_manager.py)（Tool 本体与 Process 流程生命周期管理：支持 0 流程工具保存、工具级联删除与单流程删除保留工具）
  * [`game_env.py`](./gab/services/game_env.py) + [`pc_game_launcher.py`](./gab/services/pc_game_launcher.py) + [`emulator_env_lifecycle.py`](./gab/services/emulator_env_lifecycle.py)（游戏环境策略门面、PC 客户端启动流与模拟器生命周期）、[`pc_launch_inspector.py`](./gab/services/pc_launch_inspector.py)（PC 游戏引擎指纹自查、命令行脱敏与参数构建）、[`emulator_window_inspector.py`](./gab/services/emulator_window_inspector.py)（模拟器控制台能力探测、冷启动前分辨率同步与宿主窗口校准）、[`emulator_driver.py`](./gab/services/emulator_driver.py) + [`emulator_base.py`](./gab/services/emulator_base.py) + [`emulator_bluestacks.py`](./gab/services/emulator_bluestacks.py) + [`adb_helper.py`](./gab/services/adb_helper.py)（多模拟器驱动、BlueStacks 特化与通用 ADB）、[`log_watchdog.py`](./gab/services/log_watchdog.py)（双通道日志与 Watchdog 闭环）
  * [`scheduler.py`](./gab/services/scheduler.py)（队列与内置定时）、[`windows_scheduler.py`](./gab/services/windows_scheduler.py)（系统计划任务）、[`process_monitor.py`](./gab/services/process_monitor.py)（指纹进程探测、后台缓存快照与强杀）、[`process_matcher.py`](./gab/services/process_matcher.py)（脚本签名评分与宿主机分类）、[`process_anchors.py`](./gab/services/process_anchors.py)（多信号路径锚定与游戏进程候选探测）
  * [`remote_access.py`](./gab/services/remote_access.py)（远程鉴权与配对）、[`icon_extractor.py`](./gab/services/icon_extractor.py)、[`window_manager.py`](./gab/services/window_manager.py) + [`win32_window_ops.py`](./gab/services/win32_window_ops.py)（桌面壳控制与 Win32 窗口校准）、[`app_lifecycle.py`](./gab/services/app_lifecycle.py)（应用平滑重启、彻底退出与系统电源/终止策略）、[`tray_service.py`](./gab/services/tray_service.py) + [`tray_win32.py`](./gab/services/tray_win32.py)（系统托盘后台保活与 Win32 底层）、[`updater.py`](./gab/services/updater.py) + [`self_updater.py`](./gab/services/self_updater.py) + [`git_source_updater.py`](./gab/services/git_source_updater.py) + [`github_release_client.py`](./gab/services/github_release_client.py)（工具与 GAB 自身版本检测、GitHub 抓取、便携版无锁切换与 Git 源码自更新）
* **接口层 (`gab/api/`)**：[`server.py`](./gab/api/server.py)（装配、`lifespan`、`/ws`、鉴权） + [`routers/`](./gab/api/routers/)（`system.py`、`system_diagnostics.py`、`games.py`、`tools.py`、`processes.py`、`queues_schedules.py`、`adapters.py`、`remote.py`）。
* **自动化测试 (`tests/`)**：[`run_node_tests.mjs`](./tests/run_node_tests.mjs)（Node 原生测试运行器，按目录枚举 `*.test.mjs` / `*.e2e.mjs`）、[`test_scheduler_and_watchdog.py`](./tests/test_scheduler_and_watchdog.py)、[`test_emulator_and_game_env.py`](./tests/test_emulator_and_game_env.py)、[`test_runner_and_execution_mode.py`](./tests/test_runner_and_execution_mode.py)、[`test_takeover_and_window_control.py`](./tests/test_takeover_and_window_control.py)、[`test_updater_and_adapters.py`](./tests/test_updater_and_adapters.py)、[`test_security_and_contracts.py`](./tests/test_security_and_contracts.py)、[`test_config_schema_engine.py`](./tests/test_config_schema_engine.py)、[`test_instance_guard.py`](./tests/test_instance_guard.py)、[`test_process_monitor.py`](./tests/test_process_monitor.py)、[`test_tray_service.py`](./tests/test_tray_service.py)、[`test_api_routes_and_auth.py`](./tests/test_api_routes_and_auth.py)、[`test_pc_window_control.py`](./tests/test_pc_window_control.py)、[`test_emulator_window_control.py`](./tests/test_emulator_window_control.py)、[`test_repo_audit.py`](./tests/test_repo_audit.py)、[`test_self_updater.py`](./tests/test_self_updater.py)、[`test_local_tools_discovery.py`](./tests/test_local_tools_discovery.py)、[`test_tool_manager_and_process_overrides.py`](./tests/test_tool_manager_and_process_overrides.py)、[`test_backend_hardening_crud.py`](./tests/test_backend_hardening_crud.py)、[`test_backend_hardening_runtime.py`](./tests/test_backend_hardening_runtime.py)、[`test_history_calendar.py`](./tests/test_history_calendar.py)（`py -m unittest discover -s tests -v`），以及前端 JS 单测 [`tests/frontend/`](./tests/frontend/) 与 Playwright E2E 冒烟 [`tests/e2e/`](./tests/e2e/)（`npm test`）。
* **前端层 (`gab/web/`)**：
  * **Tokens 与共享核心**：[`tokens.css`](./gab/web/tokens.css)（PC 与移动端唯一 Design Tokens 源）、[`js/shared/`](./gab/web/js/shared/)（`formatters.js`、`api_client.js`、`realtime_sync.js`、`input_guard.js`、`ui_helpers.js`）、[`js/core/`](./gab/web/js/core/)（`api.js`、`state.js`、`utils.js`）。
  * **PC 控制台**：[`index.html`](./gab/web/index.html)、[`styles.css`](./gab/web/styles.css) + [`css/`](./gab/web/css/)、ES Modules [`js/`](./gab/web/js/)（[`main.js`](./gab/web/js/main.js) 入口，`core/`、`ui/`、`views/` 分层；共享 UI 原语含 `ui/context_menu.js`、`ui/adapter_contract.js`、`ui/flow_picker.js`、`ui/icons.js`、`ui/motion.js`、`ui/portal_utils.js`、`ui/select.js`、`ui/timepicker.js`；控制台由 `dashboard.js` 聚合 `dashboard_cockpit.js`、`dashboard_pipeline.js`、`dashboard_pipeline_dnd.js`、`dashboard_pipeline_modal.js`、`dashboard_schedules.js`、`dashboard_schedule_editor.js`；脚本库由 `tools.js` 聚合 `tools_cockpit.js`、`process_monitor_ui.js`、`game_workspace.js`、`tool_cards.js`、`tool_card_sections.js`、`tool_watchdog.js`、`tool_actions.js`、`tool_modals.js`、`game_modals.js`、`game_window_panel.js`、`game_window_shared.js`、`game_window_pc.js`、`game_window_emulator.js`、`tool_config.js`、`tool_discovery.js`；诊断与 WebUI 接管由 `views/diagnostics.js`、`views/webui.js` 承载；设置、弹窗与全局右键由 `modals_shell.js`、`settings_modals.js`、`adapter_center.js`、`remote_portal.js`、`global_context_menu.js` 协同）。
  * **移动端 PWA**：[`mobile.html`](./gab/web/mobile.html)、ES Modules [`mobile.js`](./gab/web/mobile.js)（+ [`mobile_views.js`](./gab/web/mobile_views.js)、[`mobile_panels.js`](./gab/web/mobile_panels.js)、[`js/mobile_state.js`](./gab/web/js/mobile_state.js)）、[`mobile.css`](./gab/web/mobile.css)（+ [`mobile_panels.css`](./gab/web/mobile_panels.css)）、[`manifest.webmanifest`](./gab/web/manifest.webmanifest)、[`sw.js`](./gab/web/sw.js)。**注**：`gab/web/` 旧原生前端已进入冻结维护模式（仅 bugfix）。
* **新前端工程 (`frontend/`)**：**Vite 6 + React 19 + TypeScript + Tailwind v4**，内置 100% 未改动上游基础层 `frontend/src/optical/`（vendored 自 `@optical-lens/template v3.0.0`，即 `Vercel × Optical Lens v3.0`），构建产物输出至 `gab/web/dist/`（`base: "/static/dist/"`），已接入 `build_desktop.py`、`build_release.py` 与 `.github/workflows/ci.yml`。现已**默认接管** `/` PC 控制台（Dashboard 流水线/调度 + 共享 `SortableList`、三层 Games → Tools（`ToolGroupCard` / `ToolSettingsModal`）→ Processes（`ProcessDetailView`）工作区 + Watchdog + 非破坏性沙盒配置 + 本地发现、WebUI 接管含 Tauri 原生子 WebView 与 iframe 回退、设置 / `AppearanceSection` 4D 光学控制与滑块 / 远程配对 / 适配器中心）与 `/m` 移动端 PWA（`MobileApp.tsx`，支持 `?pair=` 自动配对）；`/next` 保留为别名，冻结的 `gab/web/` 仅作 `/legacy` 与 `/legacy/m` 应急回退（`dist/` 未构建时回退原始源码）。架构采用**原生保留 Optical Lens v3.0**（`frontend/src/styles/app.css` 严格采用 Tailwind v4 `@layer`，零 `!important`、零 `--opt-*` 主题覆写，完整保留 4 套主题与玻璃/棱镜/DOF 能力，并叠加三轨 CJK 典雅排印 `lib/cjkFont.ts` 与 6 级表面色阶）、**拆分外部状态仓 (`frontend/src/store/`)**（`configStore`、`runtimeStore`、rAF 批处理 `logStore`、单飞去重 `processMonitorStore`、`uiStore`、`wsBridge`）、**统一弹层原语 (`frontend/src/components/overlay/`)**（`overlayLock` 引用计数、`ModalShell`、`DrawerShell`、`ConfirmProvider`、`PopoverShell`、`ToastProvider`）及共享表单原语/工作流 Hooks（`components/ui/FormPrimitives.tsx`、`ResolutionInput.tsx`、`VerticalAnchorNav.tsx`、`hooks/useAutoSave.ts`、`hooks/useBackendRestart.ts`、`hooks/useToolUpdateRunner.ts`）；完整设计契约见 [`frontend/DESIGN_MAPPING.md`](./frontend/DESIGN_MAPPING.md)。
* **桌面壳、脚本与工程基建**：[`src-tauri/`](./src-tauri/)（输出 `bin/GameAutomationBox.exe`）、[`src-launcher/`](./src-launcher/)（极简 Rust 双模根启动器，输出 `bin/GameAutomationBox_Launcher.exe` 与源码根目录 `GameAutomationBox.exe`，托管 `versions/<ver>/` 无锁切换与源码 `.venv`/`pythonw` 启动）、[`scripts/`](./scripts/)（[`build_desktop.bat`](./scripts/build_desktop.bat)、[`build_desktop.py`](./scripts/build_desktop.py)（同时构建 Tauri 桌面壳与 `src-launcher` 根启动器）、[`build_release.py`](./scripts/build_release.py)、[`bump_version.py`](./scripts/bump_version.py)、[`setup_source_env.py`](./scripts/setup_source_env.py)、`scripts/export_openapi.py`（导出 FastAPI OpenAPI Schema 供前端 TS 类型生成））、[`rdp-deploy.cmd`](./rdp-deploy.cmd) + [`.deployer.json`](./.deployer.json)（基于上游 `repo-deployer` 的纯 ASCII 一键部署跳板与项目级部署契约，本机路径覆写隔离于 `.deployer.local.json`）、[`README.md`](./README.md)、[`LICENSE`](./LICENSE)、[`pyproject.toml`](./pyproject.toml)、[`requirements.txt`](./requirements.txt)、[`.github/workflows/ci.yml`](./.github/workflows/ci.yml)。
* **文档 SSOT 白名单 (`docs/`)**：[`docs/PRD.md`](./docs/PRD.md)（产品需求与架构边界）、[`docs/PROGRESS.md`](./docs/PROGRESS.md)（滚动进展与工程红线看板）、[`docs/API_SPEC.md`](./docs/API_SPEC.md)（HTTP 与实时接口契约）、[`docs/WORKFLOW_GUIDE.md`](./docs/WORKFLOW_GUIDE.md)（开发、打包与发版 SOP）、[`docs/COMPETITIVE_ANALYSIS_AND_ROADMAP.md`](./docs/COMPETITIVE_ANALYSIS_AND_ROADMAP.md)（竞品对比与路线图参考）；根目录仅保留 `README.md`、`AGENTS.md`、`CHANGELOG.md` 与 `LICENSE`。
* **项目专属 Skills**：[`gab-issue-workflow`](./.agents/skills/gab-issue-workflow/SKILL.md)、[`gab-frontend-guard`](./.agents/skills/gab-frontend-guard/SKILL.md)、[`gab-adapter-authoring`](./.agents/skills/gab-adapter-authoring/SKILL.md)、[`gab-architecture-audit`](./.agents/skills/gab-architecture-audit/SKILL.md)、[`gab-legacy-governance`](./.agents/skills/gab-legacy-governance/SKILL.md)、[`gab-release-workflow`](./.agents/skills/gab-release-workflow/SKILL.md)。

---

## 2. 界面设计与交互规范（默认 `frontend/` + 旧 `gab/web/` 应急回退）

> **双轨现状**：新前端 `frontend/`（`Vercel × Optical Lens v3.0`）已默认接管 `/` 与 `/m`；旧 `gab/web/` 仅作为 `/legacy` 与 `/legacy/m` 应急回退继续冻结（仅 bugfix，保留既有原生 ESM 规则与 `check_frontend.py --strict` 校验）。所有新 UI 能力与重构一律进入 `frontend/`。

* **旧前端 `gab/web/`（冻结，bugfix-only）**：
  * **视觉与 Tokens**：继续遵循 [`tokens.css`](./gab/web/tokens.css) 字阶 `--fs-2xs/xs/sm/base/md/lg` 与高度阶梯 `--control-h-sm/md/lg`，禁止在样式中绕过 Token 写死散乱字号或大面积高饱和横幅与粗糙直角嵌套。
  * **容器外框嵌套红线（$\le 2$ 层带框容器）**：可感知的底色+边框容器仅保留至「主卡片（`.collapsible-card` / `.card`）$\rightarrow$ 子折叠区（`.collapsible-sub`）」；子面板与抽屉内部（第 3 层及以下）严禁再层层套用卡片边框，统一使用水平分隔线、留白间距与标题层级划分；双列同排字段优先采用「上标签 + 下控件」布局，单字段值与单位可使用 `.input-addon` 拼合。
  * **原生 ES Modules 与样式**：严禁引入已废弃的 `app.js` 或 Tailwind；严禁在 HTML/JS 模板新增静态内联 `style="..."` 或重复 `:root` 色板；共享状态通过 `state.js` 原地合并（`Object.assign`），HTML 内联回调经 [`main.js`](./gab/web/js/main.js) 暴露，动态文本须 `escapeHtml()`。
  * **控件与校验**：全站下拉框统一用 `renderGabSelectHtml`，严禁原生未美化 `<select>`；脚本卡片客户端启动按钮（🖥）须无参拉起原生入口（`args=""`）。修改 `gab/web/` 后须更新 `?v=`/`sw.js` 缓存标记，并运行 [`gab-frontend-guard`](./.agents/skills/gab-frontend-guard/SKILL.md)（`check_frontend.py`）。
* **新前端 `frontend/`（`Vercel × Optical Lens v3.0` + React + TS + Tailwind v4）**：
  * **设计契约单一事实源**：[`frontend/DESIGN_MAPPING.md`](./frontend/DESIGN_MAPPING.md)，严格遵循 **Route A 上游保真规范**：`frontend/src/styles/app.css` 仅使用 Tailwind v4 `@layer`，**严禁 `!important` 与 `--opt-*` 主题覆写**，完整保留上游 4 套主题（`oled`/`white`/`deep-cyan`/`eclipse-red`）、玻璃、棱镜、Filter L2 DOF 景深及原生组件类（`.optical-drawer`、`.optical-file-tab`、`.optical-slider`、`.optical-shimmer`、`.optical-popover`），同时维持 **Zero-CLS** 与离线 Latin WOFF2 + CJK 安全字体栈。
  * **焦点与弹层统一契约**：非文本控件沿用上游 `:focus-visible`（`--opt-focus-outline`），`.optical-input`/`.optical-select` 使用中性微弱描边与表面提亮；全部弹层统一经 `components/overlay/`（`overlayLock` 引用计数、`ModalShell`、`DrawerShell`、`ConfirmProvider`、`PopoverShell`、`ToastProvider`）承载并严格遵循 Z-Index 阶梯（`70/75/80`，嵌套 `81/82`，Popover `85`，Toast `90`）；状态访问一律通过 `frontend/src/store/` 拆分外部仓（`useSyncExternalStore`），禁止回归单体 Context。
  * **控制台性能红线**：控制台内严禁使用 WebGL Hero 着色器或重型装饰性动画；默认 `data-prism="apo"` / `data-ambient="off"` 并在设置页提供完整 4D 与光学滑块微调。
  * **基础层边界**：`frontend/src/optical/` 为 100% 未改动 vendored 内部基础层（上游 `@optical-lens/template v3.0.0`），严禁修改其中任何文件；业务适配与薄语义映射统一沉淀在 `frontend/DESIGN_MAPPING.md`、`app.css` `@layer` 与上层组件。

---

## 3. 核心架构与功能分权红线

* **三层管理（Game → Tool → Process，一等公民解耦，职责绝不交叉，`schema_version=2`）**：
  * 【游戏 (`GameEntry`)：启动入口与进程监控目标（平台、游戏/模拟器路径与默认索引）及默认兜底策略 `ProcessControlPolicy` / 窗口控制（收进 `GameModal` 编辑弹窗）】（流程未覆写时继承）。
  * 【工具 (`ToolEntry` / `config.tools` / `/api/tools`)：独立工具本体实体（稳定 `id`、独立 `name`、`game_id`、`adapter_id`、`root_dir`、`cli_exec_path`、`gui_exec_path`、`web_ui_url`、`require_admin`、`update`、`notes`）；支持 0 流程状态保存、跨游戏各自独立指向同一 `root_dir`、`updater.py` 直接围绕 `ToolEntry` 更新；前端由 `ToolGroupCard` + `ToolSettingsModal`（新建/编辑双模）承载】。
  * 【流程 (`ProcessConfig` / `config.processes` / `/api/processes`)：独立运行流程预设（稳定 `id` 兼容队列/定时/快照、外键 `tool_id`、独立 `name`、启动参数、执行模式覆盖、模拟器索引覆盖、内部任务/黑盒 `task_overrides` 序列预设、外部日志、Watchdog，以及可选的 `process_policy_override` / `policy_custom_config_override` / `window_control_override`）；运行时通过 `ResolvedProcess` 组合解析，删除最后一条流程保留所属 `ToolEntry`；前端在 `ProcessDetailView` 下钻编辑，与诊断栏 OS 进程监控区分】。
* **卡片 = 完整运行流程预设（三元边界）**：
  * **工具本体 (`ToolEntry`)** 单一事实源；**适配器 (`AdapterSpec`)** 仅声明工具固有共性契约，不存本地路径；**多条流程 (`ProcessConfig`)** 通过 `tool_id` 1:N 挂载于同一 `ToolEntry`（非破坏性 `task_overrides` 序列预设：运行前拍照快照 $\rightarrow$ 临时覆写 $\rightarrow$ `finally` 无损还原）。
  * **同目录并发互斥**：同规范化 `root_dir` 正在执行真实任务时（含跨游戏指向同一目录场景），禁止并发拉起另一条流程，也禁止运行时直接覆盖或还原共享磁盘源文件。
* **流水线 Process 单一事实源（SSOT）**：Pipeline 队列步骤仅保存 `step_id`、`tool_id`（指向 `ProcessConfig.id`）与可选步骤间等待 `wait_after_seconds`，直接引用 Process 预设作为唯一运行预设源（不再设步骤级启用开关与临时参数/GUI 覆盖）。
* **Watchdog 与白盒安全**：三阶段闭环 `Monitor -> Judge -> Action`；外部日志仅作选填增强，留空必须 100% 依赖 stdout 完整闭环；非回环请求（含 `/m`）必须严格经过 `server.py` 鉴权中间件。

---

## 4. 适配器单一事实源与内核零特判红线

* `runner.py`、`scheduler.py`、`server.py`、`process_monitor.py` **严禁编写针对具体工具 ID 或硬编码端口的特化分支**；全部能力按 [`ADAPTER_SPEC.md`](./gab/adapters/ADAPTER_SPEC.md) 7 大契约维度声明于 `specs/*.yml`（新增/修改须激活 [`gab-adapter-authoring`](./.agents/skills/gab-adapter-authoring/SKILL.md)）。
* 进程监控与防多开检索必须 100% 向适配器请求 `associated_processes` 与 `process_hints`，严禁从前端卡片临时路径猜测特征。

---

## 5. Windows 底层安全与打包发版红线

* `.bat` / `.cmd` **严禁任何非 ASCII 字符**或嵌套 PowerShell 提权，仅作 `cd /d` 与转交执行；中文交互与 UAC 提权（`ShellExecuteW "runas"`）一律下沉至 UTF-8 Python 脚本。
* 后台子进程统一使用 `gab.core.win_utils` 的 `NO_WINDOW_FLAGS` / `DETACHED_FLAGS`；探测 `--help` / `--version` 前必须经 `is_gui_executable()` 校验 PE 头；路径解析统一使用 `get_app_base_dir()`。
* 发版须同步 5 处版本号（[`package.json`](./package.json)、[`pyproject.toml`](./pyproject.toml)、[`src-tauri/Cargo.toml`](./src-tauri/Cargo.toml)、[`src-tauri/tauri.conf.json`](./src-tauri/tauri.conf.json)、[`gab/web/index.html`](./gab/web/index.html)，流程见 [`docs/WORKFLOW_GUIDE.md`](./docs/WORKFLOW_GUIDE.md)）；`data/`、`build/`、`dist/` 不入库，日常挂机使用 `build_release.py --zip` 便携目录。
* **环境与依赖约束**：本地构建桌面壳统一使用 [`build_desktop.py`](./scripts/build_desktop.py)（自动探测 MinGW 与 ASCII 缓存路径），避免裸跑 `cargo` 缺工具链报错；新增/调整 Python 依赖须同步 [`pyproject.toml`](./pyproject.toml) 与 [`requirements.txt`](./requirements.txt) 并显式声明主版本兼容上界（如 `<next_major>`）。

---

## 6. 迭代流程、根因修复与防腐审计红线

* **Issue 闭环与旧单复核**：操作任何 Issue 前须遵循 [`gab-issue-workflow`](./.agents/skills/gab-issue-workflow/SKILL.md) —— 接早期 Issue 开工前**先对照当前主干核查路径、现状与契约有效性**；并行开发使用 `git worktree`，提交按精确文件路径 `git add <files>`，禁 `git add -A`。
* **根因替换 (Root-Cause First)**：定位缺陷直接替换/清理错误源头，严禁保留旧错误逻辑并叠加兜底定时器或假状态；跨层对接前须先核对两端实际源码契约。
* **Python 静态类型与质量红线 (Pyrefly 零告警)**：
  * 修改 Python 代码收尾前必须执行 `py -m pyrefly check --min-severity warn`（全量或针对改动文件），确保 **0 Error / 0 Warning**（配置以根目录 [`pyrefly.toml`](./pyrefly.toml) 为单一事实源）。
  * **类型契约四严禁**：① 严禁隐式 Optional（凡默认值 `= None` 的参数必须显式标注 `Optional[T]`）；② 严禁条件导入后在 `try/except` 外靠布尔标志访问可能未绑定的模块名，须在模块入口先初始化；③ 严禁对已知静态类型的变量叠加无意义 `int()`/`str()`/`bool()` 包装；④ 严禁为压制残缺第三方类型桩满文件堆 `# type: ignore`，对无可靠类型桩的 Win32 C 扩展（`win32gui`/`win32con`、`ctypes.WinDLL` 序号导出）或失真底层接口，须在导入/调用边界统一使用 `cast(Any, ...)` 最小范围隔离。
* **跨环境与测试隔离**：测试与 CI 脚本禁止依赖特定 Shell 通配符展开（如 `*.test.mjs`，须显式枚举文件）；集成/E2E 测试必须通过临时目录隔离 `data/` 并屏蔽系统计划任务与托盘副作用。
* **防腐巡检**：每个 Issue 收尾前运行 `audit_repo.py --scope local`；每 3~5 个 Issue、大型重构后或发版前激活 [`gab-architecture-audit`](./.agents/skills/gab-architecture-audit/SKILL.md) 运行 `--scope global`，发现文件超长先建拆分治理 Issue。
