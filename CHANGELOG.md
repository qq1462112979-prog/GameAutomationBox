# GameAutomationBox (GAB) - 版本迭代更新日志 (Changelog)

> 本文档遵循 [Keep a Changelog](https://keepachangelog.com/) 规范，记录 GAB 从 v0.0.0 基准到各版本的核心技术变更与架构演进。  
> 对应各阶段历史规范归档详见：[`docs/archive/PROJECT_V0_SPEC.md`](./docs/archive/PROJECT_V0_SPEC.md)、[`docs/archive/PROJECT_V0.1_SPEC.md`](./docs/archive/PROJECT_V0.1_SPEC.md) 与 [`docs/archive/PROJECT_V0.11_SPEC.md`](./docs/archive/PROJECT_V0.11_SPEC.md)。

---

## [Unreleased]

### 新增与优化
* **三层适配器目录解耦与独立静态仓库支持**：将 4 个第三方游戏适配器（`maafgo`、`maafgo_battle_editor`、`maagf2`、`zzzauto`）迁出主仓（主仓仅保留内置 `generic` 与 `template_adapter.yml`），升级 `AdapterRegistry` 为三层加载优先级（`builtin` < `data/adapters/catalog/` 目录订阅 < `data/adapters/` 本地覆写）；新增 `gab/services/adapter_catalog.py`（默认对接 `qq1462112979-prog/GameAutomationBox-Adapters` 静态 `index.json`，支持 ETag 缓存、SHA256 完整性与 `min_gab_version` 校验，零 REST API 限流）及 `scripts/build_adapter_catalog.py`、`scripts/export_adapters_repo.py` 独立仓脚手架；前端适配器中心新增「在线目录」面板（`AdapterCatalogPanel`）。
* **适配器 × 更新器联动：上游 GitHub Release `.zip` 一键安装与自动纳管**：扩展 `AdapterVersionSpec` 声明式资产匹配与安装契约（`installable`、`default_install_folder`、`asset_include_patterns` / `asset_exclude_patterns`、`strip_top_dir`、`install_notes`，同时反哺日常更新）；新增 `gab/services/tool_installer.py`、`/api/tools/install*` 路由、`tool_install_progress` WS 广播及前端 `toolInstallStore` + `ToolInstallModal`，支持预览上游 Release 资产（仅原生 `.zip`，非 `.zip` 如 `.7z`/安装器明确引导跳转 Release 页）、事务化下载解压、随时取消清理并自动经 `ToolInspector` 纳管至 `tools/` 或自定义路径。
* **GitHub 防限流加固与设置页只读令牌**：在 `github_release_client.py` 新增 300s Release 元数据缓存、`If-None-Match` ETag 304 条件请求与 403 限流熔断冷却（冷却期直接跳过 API 走网页回退）；设置页「路径与网络代理」新增自定义 `adapter_catalog_url` 与可选只读 `github_token`（接口与 `/api/state` 恒定脱敏，无关设置自动保存不误清令牌）。
* **工具更新器全链路重构与可取消机制**：重构 `gab/services/updater.py` 与 `github_release_client.py`，严格按 `UpdateMethod` 分派更新策略（支持 `git_pull` 分支参数与 `builtin` 守护态追踪）、按规范化 `root_dir` 防止跨游戏同目录并发覆盖并自动同步兄弟工具版本号、将进程占用释放延后至下载校验与临时解压完成后执行，并在流式下载/解压前与子进程执行期注入可中断取消信号；新增 `POST /api/tools/{tool_id}/update/cancel`、`GET /api/tools/update-tasks` 与 `tool_update_progress` WS 广播（`/api/state` 与 `/api/events/poll` 同步附带 `tool_updates`）。
* **前端全局更新状态仓与圆环进度中止控件**：新增 `frontend/src/store/toolUpdateStore.ts`（接入 WS 实时进度与刷新恢复）并将 `useToolUpdateRunner` 收敛为全局 Store 薄封装，彻底消除 `ToolGroupCard` 与 `ToolSettingsModal` 状态割裂；新增 `ToolUpdateActionButton` 控件，工具更新期间自动禁用并平滑过渡替换原更新按钮为带 SVG 圆环进度条的居中暂停/中止按钮（遵循 Route A 与减动效规范）。

### 修复与体验优化
* **Windows 进程树清理与管道读取防死锁**：为 `taskkill_by_pid` / `taskkill_by_image` 补充超时保护，新增递归子孙进程快照与防 PID 复用安全清理（`snapshot_descendant_processes` / `cleanup_descendant_snapshot`），杜绝根进程先退出导致的孤儿进程漏杀；Windows 管道读取改用 `PeekNamedPipe` 非阻塞探测与停止信号退出，避免孙进程持有 stdout 写端时 `close()` 内核死锁，并在 Watchdog 收尾阶段主动广播 `finishing` 状态。
* **运行态平滑计时与非队列任务状态对齐**：在 `runtimeStore` 新增 `useLiveToolDelta` 本地 1s 平滑计时补偿（并在同步停滞 >= 8s 时主动拉齐运行快照），接入 PC 驾驶舱（`CockpitCard`）与移动端监控页（`MobileMonitorTab`）；修复单任务/定时计划在流水线外运行时 `DashboardView` 顶部状态与 KPI 副标题仍显示「空闲待命」的问题。

---

## [v1.2.0] - 2026-12-29 (独立 Android 远端控制 App、运行汇总日历、离线日报同步与分层光学玻璃交互)

### 1. 独立 Android 远端控制应用（Capacitor 7）与多线路互联协议
* **纯远端 Android 壳工程 (`mobile/`)**：基于 Capacitor 7 复用 `frontend/dist-mobile/` 构建产物，零内核打包；新增 [`scripts/build_android.py`](./scripts/build_android.py) 支持一键构建 APK 与 USB/Wi-Fi ADB 直装，配套纯正 GAB 极简三角矢量启动图标与启动页资源。
* **多主机与多线路并发择优**：新增 `hostStore.ts` 多主机持久化、`endpointRacer.ts` 多线路（LAN / Tailscale / Astral 等虚拟局域网 / 自定义公网地址）并发探测与自动故障转移、`pairUri.ts` + ZXing 无 GMS 离线扫码及 `gab://pair` 聚合配对深链；支持主机端监听端口与网卡范围配置、Windows 防火墙规则一键切换放行/清理、5 分钟一次性免输 PIN 聚合扫码与持久化设备会话识别/吊销。
* **离线通知箱与按月 ETag 运行历史同步**：后端新增 `gab/services/remote_inbox.py` 与增量序号同步协议，每日定时生成并投递当日运行日报；`gab/services/history_store.py` 扩展按月 ETag 清单与增量拉取，移动端经 `offlineSyncStore.ts`（IndexedDB）实现离线查看历史日历与日报。

### 2. 移动端 5 大视图重构、主机端 SSOT 复用与分层光学玻璃
* **与主机端对齐的 5 页架构**：重构移动端为「总览（KPI + 流水线只读预览 + 多周期定时计划）」「脚本库（平铺全部流程 + 主机端工具图标）」「监控（运行中任务 / 托管进程 / 实时终端单流顺排）」「历史（运行汇总日历 + 复用主机端 `RunHistoryRecordList` 的 20 条分页记录列表 + 切入切出整页详情）」「通知（日报离线箱）」，支持左右滑动切页与 Android 原生返回手势 LIFO 路由栈（`backNavigation.ts`）。
* **上游 Optical Lens 分层玻璃与单行融顶**：全站图标统一为无框扁平规范（`frontend/src/lib/icons.tsx` 与 `GabLogo.tsx`），分隔线全量收敛至 `border-divider` / `divide-divider`；移动端顶栏采用 `.optical-flat-nav`、底栏采用 `.optical-liquid-glass` 叠层渲染（`100dvh` 滚动内容自顶栏与底栏玻璃下方流过），并通过 `MobileSectionHeader` React Portal 实现 iOS 风格分区标题滚动吸顶与顶栏单行融合。

### 3. 运行汇总日历、桌面体验增强与工程基建
* **运行汇总日历与按月分片存储**：`history_store.py` 支持按月分片与旧热历史无损回填，主机端与移动端同步上线月/年汇总日历热力图、按游戏筛选、异常筛选与单日明细抽屉；抽取共享 `RunHistoryRecordList` 消除双端重复实现。
* **桌面端快捷体验与一键部署**：`ToolGroupCard` 新增工具 GUI 直接启动与 WebUI 快捷跳转入口；同步 Optical Lens v3.1.0 原语并集成 `repo-deployer v0.3.0` 纯 ASCII 部署跳板（`rdp-deploy.cmd` + `.deployer.json`）。
* **测试沙箱隔离**：补充 `tests/__init__.py` 默认 `GAB_DATA_DIR` 隔离及 `test_remote_inbox_and_history_sync.py`、`test_remote_port_and_android_protocol.py` 等完整前后端单测，彻底杜绝测试污染工作区 `data/`。

---

## [v1.1.0] - 2026-12-28 (Tool/Process 三层实体彻底解耦、典雅排印体系与 Optical Lens 交互精修)

### 1. 后端 Schema v2：Game → Tool → Process 一等公民彻底解耦
* **独立实体与自动迁移**：在 `gab/core/models.py` 与 `gab/core/config.py` 中将 `ToolEntry`（工具本体：`id`、`name`、`game_id`、`adapter_id`、`root_dir`、`cli_exec_path`、`gui_exec_path`、`web_ui_url`、`require_admin`、`update`、`notes`）与 `ProcessConfig`（运行流程预设：外键 `tool_id`、独立 `name`、启动参数、内部任务覆写、Watchdog、启停与窗口覆盖）彻底拆分为一等公民，运行时统一解析为 `ResolvedProcess`；旧版配置启动时自动备份 `.v1.bak` 并无损保留全部原流程 ID。
* **路由分权与服务治理**：新增 `gab/api/routers/processes.py` 承接 `/api/processes/*` 全量流程与运行接口；`/api/tools/*` 回归纯粹的 `ToolEntry` CRUD 与统一更新；`tool_manager.py` 支持 0 流程新建保存、跨游戏各自指向同一 `root_dir`、工具级联删除与删除最后一条流程保留工具本体；同步重新导出 `frontend/src/api/openapi.json` 与 TS 类型。
* **窗口控制生效范围与沙盒配置收敛**：移除冗余的「生效范围」选项，改为永远仅在自动化运行流程时生效（从 GAB 直接手动启动游戏本体绝不触发窗口干预，旧 `always` 自动迁移至 `automation_only`）；内部任务/附属配置文件收敛为单向只读采集 + 运行时快照覆写 + `finally` 无损还原的统一体验。

### 2. 前端排版体系、颜色层级与 Optical Lens 组件深度收敛
* **三轨语义排印与 CJK 典雅编排**：新增 `frontend/src/lib/cjkFont.ts` 与双排版风格切换（默认「典雅编排」：宋体大标题与小标题 × 干净无衬线 UI × 等宽表格数字；备选「光学精密」），全局禁用伪粗体并校准 Windows 混合中英文基线对齐。
* **多级表面色阶与阅读宽度约束**：建立 6 级无描边表面阶梯与 Split-Slab 割块式分区；收敛主视图阅读宽度上限（`--gab-view-max-width: 960px`），保持 WebUI 满宽豁免与外层滚动槽贴边。
* **上游 Optical Lens v3.0 组件拓展与同步**：将 `OpticalAnchorNav`（左侧瀑布流锚点导航 + 滚动监听）、`OpticalPopover`（玻璃悬浮面板与 1:1 触发器等宽锁）、`OpticalScrollEdgeFade`（带平滑过渡动画的滚动边缘渐隐）、`OpticalSelect`（可编辑组合框 + 上下/左右分隔扩展）与 `OpticalCollapsibleCard` 收敛写回上游模板并保持 17/17 文件 SHA-256 一致。
* **核心业务表单与弹窗原语**：新增 `ResolutionInput`（宽高/DPI 分段输入框 + 玻璃预设下拉）、`CliArgsCombobox`（快捷参数多选开关 + 单列预设菜单）、`InlinePairGrid`（双列对称行与中置短竖线分隔）、`ModalShell` 固定高度支持（`fixedHeight` 消除切换跳动）及均衡磨砂玻璃弹层（`.gab-dialog-glass`）。

### 3. 全站界面重构与交互稳定性修复
* **工作区与编辑器单流瀑布化**：重构 `ProcessDetailView`（5 大自动编号分区 + 左侧锚点导航 + 单流任务覆写与原文档玻璃预览 + 可折叠精简 Watchdog + 恢复默认）、`GameModal`（3 大分区合并 + 左侧锚点导航 + 内部独立滚动）与 `GeneralSettingsTab`（6 大分区瀑布流 + 精简文案与强对比度副标题）；游戏/工具整行点击展开编辑，右侧诊断栏支持自由拖拽边界调宽。
* **窗口控制与静默保存防闪烁**：将「窗口控制」开关整合进模式下拉首项（「不启用」），探测与测试结果改为规范弹窗报告；修复全站 `useAutoSave` 同步时因状态位回写导致的窗口闪烁问题；流水线「添加步骤」改为底部低亮度虚线占位行。

### 4. 品牌视觉与测试覆盖
* **纯白透明 Split Beam 图标与构建修复**：全套 SVG/ICO/PWA 图标升级为透明底纯白矢量并修复 Tauri/Launcher `build.rs` 图标变更重编译触发。
* **验证基线**：Python `unittest` **201/201** 通过、`pyrefly check --min-severity warn` **0 告警**、前端 Vitest **12 套 / 151 项**通过、TypeScript 零错误、Route A 样式检查零违规（`!important=0`, `--opt-*` 覆写 `0`）。

---

## [v1.0.0] - 2026-12-27 (Optical Lens v3.0 新一代控制台、三层架构重塑与极简三角光学 Logo)

### 1. 全新一代 Optical Lens v3.0 前端控制台与移动端 PWA 默认上线
* **默认路由全面切换**：基于 Vite 6 + React 19 + TypeScript + Tailwind v4 与上游 `Vercel × Optical Lens v3.0` 构建的 `frontend/` 正式接管 `/` PC 控制台与 `/m` 移动端 PWA（支持 `?pair=` 自动配对）；`/next` 保留为别名，冻结版旧原生前端退居 `/legacy` 与 `/legacy/m` 应急回退。
* **光学视觉体系与工程底座**：完整保留 4 套官方无描边实色层级主题（OLED / Pure White / Deep Cyan / Eclipse Red）、APO / Prism 光学调节、弹层 L2 DOF 景深与滚动边缘渐进模糊；采用拆分外部状态仓（`configStore` / `runtimeStore` / rAF 批处理 `logStore` / 单飞去重 `processMonitorStore` / `uiStore` / `wsBridge`）与统一弹层原语（`overlayLock` 引用计数、`ModalShell` / `DrawerShell` / `PopoverShell` / `ConfirmProvider` / `ToastProvider`）。

### 2. Game → Tool → Process 三层管理架构与体验精修
* **三层职责收拢与交互收敛**：清晰划分 Game（入口、进程监控与默认启停/窗口兜底）、Tool（按规范化 `root_dir` 聚合本体、适配器与统一更新）、Process（运行参数、适配器 CLI 声明、Watchdog 闭环、内部任务/黑盒 `task_overrides` 序列预设及流程级启停/窗口覆写）三层体验，流水线步骤直接以 Process 为单一事实源。
* **界面密度与细节打磨**：重设计内部任务配置、Watchdog 看门狗与启停/窗口策略页并收敛游戏/流程两处配置面板；实现无闪烁纯静默自动保存、内部任务序列与 Pipeline 统一样式、全站精简文案、CJK 控件文字垂直居中校准、通透浮层玻璃以及收紧的文件夹式页签凹圆角。
* **后端契约与运行时加固**：修复自定义启停策略中 `pre_wait_sec=0` 边界持久化问题，完善后端 CRUD 与运行时加固测试，接入 OpenAPI Schema 静态类型契约与端到端冒烟验证。

### 3. 全新 Split Beam 极简三角光学应用 Logo
* **全平台视觉焕新**：启用 60° 等边三角「Split Beam」单道平行光缝矢量 Logo，顶栏改用随主题自适应的纯内联 SVG，同步更新 `logo.svg`、`icon.ico`、`pwa-192.png`、`pwa-512.png`、系统托盘图标以及 Tauri 桌面壳与根启动器全套原生图标。

---

## [v0.7.3] - 2026-12-22 (MIT 开源协议、后端安全并发加固与开源文档规范化)

### 1. MIT 开源协议与工程合规
* **新增 MIT 开源许可证**：新增根目录 `LICENSE` 文件，并在 `pyproject.toml`、`package.json`、`src-tauri/Cargo.toml`、`src-launcher/Cargo.toml`、`README.md` 及 `scripts/build_release.py` 便携发布包中同步声明与随包分发。

### 2. 后端安全、并发与更新链路加固
* **接口与鉴权安全**：`gab/api/server.py` 补充状态变更 `/api/*` 请求的 CSRF `Sec-Fetch-Site`/`Origin`/`Referer` 校验与 `/ws` 精确同源端口校验；非回环访问禁用 `/docs`、`/redoc`、`/openapi.json` 并实现 `require_pin=True` 空口令 fail-closed；`run_gab.py` 在监听非回环地址且口令为空时自动生成随机 6 位 PIN；为 `/api/games/test-pc-window`、`/api/tools/inspect`、`/api/tools/inspect-cli` 补齐 `require_local_request`；加固计划任务删除校验、远程配置原子写回、异常报告路径沙箱、进程身份识别与适配器 YAML 原子锁写。
* **并发互斥、进程清理与自更新可靠性**：`runner.py` / `process_launcher.py` 延长同目录锁覆盖至快照还原完毕并修复准备期取消导致的孤儿进程；`scheduler.py` 保证用户停止后不触发后续关机等 `post_action`；`updater.py` / `github_release_client.py` / `self_updater.py` 加固文件备份回滚、下载字节数校验、`NO_WINDOW_FLAGS`、并发检查状态锁与切换失败回滚 `current.txt`；`web_takeover.py` 与 `process_monitor.py` 强化 PID 归属校验与进程树清理。

### 3. 前端安全同步、启动器与开源文档规范化
* **零交互变更前端安全加固**：将 `process_monitor_ui.js`、`game_modals.js`、`game_window_pc.js` 中内联点击参数替换为 `data-*` 事件委托；`realtime_sync.js` 新增轮询防并发重入与过时响应丢弃保护（不改变任何样式、动画与交互）。
* **启动器与构建脚本修复**：`src-launcher` 禁止 `current.txt` 含盘符/ADS `:` 字符并强制单段合法路径；`build_desktop.py`/`setup_source_env.py` 与 `.bat` 包装脚本修复真实非零退出码透传与 Python 3.10+ 校验。
* **开源文档体系与自动审计**：统一 `docs/PRD.md`、`docs/PROGRESS.md`、`docs/API_SPEC.md`、`docs/WORKFLOW_GUIDE.md`，清理全仓个人绝对路径并在 `audit_repo.py` 中固化仓库卫生检查。

---

## [v0.7.2] - 2026-12-06 (扫描本地 tools/ 弹窗样式重做与自更新旧版本自动清理)

### 1. 「扫描本地 tools/」弹窗与发现横幅视觉重做
* **规范化弹窗分区与选中态**：对齐 `shadcn/ui` Modern Dark 分层规范，重构 `#toolsDiscoveryModal` 顶栏、工具栏、列表区与底栏边距；移除深黑下陷选框、右缘错位与底部冗余空白，勾选条目改用柔和蓝色描边与浅蓝底色。
* **信息密度与控件对齐**：路径 `tools/` 改为可点击图标链接（直开资源管理器），收拢顶部冗余方框按钮并统一 SVG 图标；复选框并入标题行居中对齐，卡片名输入框与两个紧凑下拉框对齐至同等 `28px` 高度与 `12px` 字号。

### 2. 本体自更新旧版本自动清理与 `tools/` 双保险保护
* **自动清理历史版本目录**：将 `SelfUpdaterService.MAX_RETAINED_VERSIONS` 调整为 `1`，升级重启进入新版本后自动删除旧版本 `versions/<old>/` 目录，并在启动 `6s` 后增加一次延迟补删兜底（避免旧版本进程短时占锁导致残留）。
* **解包暂存同步剔除 `tools/`**：`prepare_portable_payload()` 在剔除更新包内空 `data/` 的同时显式剔除 `tools/`，与版本化切换形成双重隔离保护。

---

## [v0.7.1] - 2026-12-06 (内置 tools/ 本地脚本发现导入、便携相对路径与雷电 ADB 连接修复)

### 1. 内置 `tools/` 目录托管、发现提示与批量确认导入
* **标准托管目录与打包隔离**：运行启动与便携发布包自动创建 `<GAB_ROOT>/tools/` 目录（发布包附使用说明 `README.txt`，开发仓库 `.gitignore` 自动忽略）。
* **轻量发现 + 扫描确认导入**：新增 `gab/services/tool_discovery.py`、`gab/web/js/views/tool_discovery.js` 及 `/api/tools/local-discovery/{summary,scan,inspect-candidate,import,open-dir}` 接口；启动与刷新时毫秒级检测一级未纳管子目录并在脚本库展示提示徽标与横幅，弹窗内支持按适配器实时复检、编辑卡片名称、选择归属游戏及一键批量导入（含防目录穿越校验与同目录多卡派生）。
* **全链路便携相对路径支持**：`gab/core/win_utils.py` 新增 `get_local_tools_dir()`、`resolve_tool_root_dir()`、`to_portable_tool_root_dir()`、`to_portable_tool_subpath()` 与 `normalize_tool_portable_paths()`，统一同步适配层与服务层全部路径消费点；`tools/` 下导入或保存的脚本自动以相对 GAB 根目录路径落盘（如 `tools/MaaFgo`），整包换盘迁移不失效，外部绝对路径与同目录并发互斥锁完全兼容。

### 2. 雷电模拟器 ADB 连接韧性与错误透传增强
* **设备序列号双向别名映射**：`gab/services/adb_helper.py` 新增 `resolve_address_pair()`，支持 `emulator-<偶数>` 与 `127.0.0.1:<奇数>` 自动双向探测，避免对 `emulator-*` 误执行无效 `adb connect`。
* **僵尸状态自愈与底层错误透传**：`connect_with_diagnostics()` 自动识别并单次重置 `host` 自连僵尸态、清理 `offline` 残留，并输出可执行的中文诊断提示；`/api/emulators/packages` 接口透传底层连接诊断信息并在成功后返回实际解析的设备地址。

---

## [v0.7.0] - 2026-12-03 (全仓架构瘦身、高内聚模块化重构与静态类型零告警治理)

### 1. 后端核心、服务与接口高内聚拆分 (Close #36, #38, #40, #41, #43)
* **模拟器驱动与游戏环境解耦**：从 `emulator_driver.py` 提取 `adb_helper.py`、`emulator_base.py` 与 `emulator_bluestacks.py`；从 `game_env.py` 提取 `pc_game_launcher.py` 与 `emulator_env_lifecycle.py`，统一 CLI 输出/状态/分离启动原语。
* **窗口控制与生命周期收拢**：将通用 Win32 窗口枚举、校准与焦距控制从 `window_manager.py` 剥离至 `gab/services/win32_window_ops.py`；将系统取消关机与定时终止动作统一收拢至 `gab/services/app_lifecycle.py`，并在 `runner.py` 补充异步预留/完成回调供 `scheduler.py` 复用。
* **核心辅助与接口路由拆解**：从 `gab/core/win_utils.py` 提取 `win_process.py` 与 `win_shortcuts.py`；从 `gab/api/routers/system.py` 提取 `system_diagnostics.py` 诊断与历史路由；在 `gab/core/io_utils.py` 收拢原子写、无代理 HTTP 与元数据读取公共原语。
* **冗余自研替代与深度瘦身**：用标准 `segno` 库替代自研 `qr_svg.py`，大幅精简 `icon_extractor.py`、`github_release_client.py`、`web_takeover.py`、`updater.py`、`tray_service.py`、`tray_win32.py` 与 `run_gab.py`。

### 2. 前端模块化拆分、共享工具与样式 Token 统一 (Close #35, #37, #39, #42)
* **超大视图拆解与解耦**：将 `game_window_panel.js` 拆分为 `game_window_shared.js`、`game_window_pc.js`、`game_window_emulator.js`；将 `dashboard_schedules.js` 拆出 `dashboard_schedule_editor.js`；将 `dashboard_pipeline.js` 拆出 `dashboard_pipeline_dnd.js` 与 `dashboard_pipeline_modal.js`。
* **共享原语收拢与 HTML/CSS 瘦身**：将重复格式化、API 封装与 UI 辅助函数收敛至 `gab/web/js/shared/`（`formatters.js`、`api_client.js`、`ui_helpers.js`）；移除废弃 `tabs_tray.js` 与大量冗余 CSS/HTML；原 `motion.js` 在该轮移除后已于 v0.5.0 重新引入，用于统一折叠区/抽屉动效契约；统一移动端 PWA (`mobile.css` / `mobile_panels.css`) 与 PC 端 Design Tokens。

### 3. 安全加固、领域测试重组与全仓门禁 (Close #35, #44)
* **运行时缺陷与死代码清理**：修复 P0 运行时与接管/自更新边界缺陷，清理 P1 遗留死代码，并维持 Ruff 与 Pyrefly（`--min-severity warn`）零告警。
* **测试按领域重组**：将臃肿的 `test_backend_core.py` 与 `test_services_extended.py` 按领域拆分为 `test_scheduler_and_watchdog.py`、`test_emulator_and_game_env.py`、`test_runner_and_execution_mode.py`、`test_takeover_and_window_control.py`、`test_updater_and_adapters.py`、`test_security_and_contracts.py` 并并入 `test_process_monitor.py`。

---

## [v0.6.3] - 2026-12-03 (Windows 任务计划统一收拢至 `\GAB` 目录)

### 1. Windows 任务计划程序目录收拢与平滑迁移
* **统一收拢至 `\GAB` 子目录**：`WindowsSchedulerService` 新增 `task_folder = "\\GAB"`，定时唤醒任务（`\GAB\GAB_Schedule_<id>`）与开机静默自启任务（`\GAB\GAB_AutoStart_OnLogon`）统一注册至 Windows 任务计划程序库 `\GAB` 文件夹（COM 接口自动按需创建目录，`schtasks.exe` 同步写入 `\GAB\...` 完整路径）。
* **历史根目录任务无感迁移与清理**：成功注册 `\GAB\` 任务后自动清理根目录 `\` 下遗留的同名旧任务防止双份触发；启动对齐（`sync_all_configured_schedules`）在管理员权限且启用开机自启时自动迁移根目录 `GAB_AutoStart_OnLogon`；查询与卸载接口同步兼容回退检查根目录残留，并补充对应单元测试。

---

## [v0.6.2] - 2026-12-03 (版本子目录无锁自更新架构与鉴权下载修复)

### 1. GAB 本体自更新架构升级（方案 1：版本子目录 + 极简根启动器）
* **极简固定根启动器 (`src-launcher/`)**：新增零外部依赖 Rust 启动器（编译为 `bin/GameAutomationBox_Launcher.exe`，打包入口为 `GameAutomationBox.exe`），读取 `current.txt`（含路径安全校验与 `versions/` 最高语义化版本自动修复兜底）并通过 Win32 `ShellExecuteW` 无黑框透传参数与 UAC 提权。
* **版本子目录隔离与无锁切换**：`build_release.py` 改为生成 `versions/vX.Y.Z/` 版本子目录布局与 `.zip.sha256` 摘要文件；`SelfUpdaterService` 支持 `.sha256` 完整性校验、`zf.testzip()` CRC 校验与同盘原子重命名切换 `current.txt`，彻底消除旧 `.cmd` + `robocopy` 的终端闪退、文件锁半覆盖与无法回滚缺陷，并在启动后自动清理过期旧版本（默认保留当前与最近 1 个回退版本）。
* **运行目录与数据根目录解耦**：`gab/core/win_utils.py` 新增 `get_runtime_dir()` 与版本化 `get_app_base_dir()`，使 `data/`（配置、日志、适配器）永恒锚定根级目录，`window_manager.py` 与 `windows_scheduler.py` 自动适配版本化入口。

### 2. GitHub Release 鉴权下载与共享资产下载器
* **修复私有仓库 / 限流 404 下载失败**：`gab/services/github_release_client.py` 提取共享 `download_github_release_asset()` 与 `resolve_github_auth_token()`，支持环境变量 Token 与 `gh auth token` 回退，采用两段式 `302` 重定向拉取私有 Release 资产且不向预签名对象存储透传 `Authorization` 头或第三方镜像，供 `self_updater.py` 与 `updater.py` 统一复用。

---

## [v0.6.1] - 2026-12-03 (定时序列触发状态去重与改期重置修复)

### 1. 定时计划与序列调度修复
* **分离手动试跑与自动定时水位**：`QueueSchedulerService.trigger_schedule_now` 仅在 `scheduled_run=True` 时落盘 `last_triggered_date` 与 `last_triggered_ts`（及单次计划自动停用），彻底避免白天手动点击「立即执行」后导致当天后续正式定时序列被跳过。
* **按目标时间槽去重取代按整天拦截**：`_is_hhmm_due_today` 优先使用 `last_triggered_ts < target_dt.timestamp()` 判定（兼容仅含 `last_triggered_date` 的旧数据），保证同 5 分钟容错窗口不重入的同时，同日改期至更晚时间点可正常触发。
* **修改调度规则自动重置过期触发标记**：`ConfigManager.upsert_schedule` 在触发关键字段变化时自动清空 `last_triggered_date` / `last_triggered_ts`，未改动触发条件时保留后端最新水位防止前端脏数据回写；`save_schedule_item` 同步使用持久化后的模型对象响应并更新 Windows 任务计划。
* **单元测试补充**：在 `tests/test_backend_core.py` 补充手动试跑不污染定时、同日改期触发与 `upsert_schedule` 触发水位保留/重置用例。

---

## [v0.6.0] - 2026-11-30 (BlueStacks 驱动生态、GAB 本体自更新、全站交互打磨与前端/E2E 门禁体系)

### 1. 核心生态与自更新能力 (Close #33)
* **BlueStacks 模拟器多实例驱动适配**：在 `gab/services/emulator_driver.py` 与 `emulator_window_inspector.py` 新增 `BlueStacksDriver`，基于 `HD-Player.exe` 与 `bluestacks.conf` 标准契约支持多实例索引映射、按 `--instance` 隔离运行态探测/启停、ADB 端口读取与 `HD-Adb.exe` 识别，支持冷启动前无损同步 `fb_width`、`fb_height` 与 `dpi`，并由驱动单一事实源向 `process_monitor.py` 暴露进程角色。
* **GAB 本体版本检测与保留 `data/` 平滑升级**：新增 `gab/services/self_updater.py` 与 `/api/system/self-update/{check,status,apply}` 路由，在顶栏版本徽章与设置页「GAB 本体版本与升级」卡片展示新版本提示、更新日志摘要及升级入口；支持便携包 Zip Slip 越界校验、自动剥离压缩包内空置 `data/` 并通过 ASCII `.cmd` 跳板（`robocopy ... /XD data`）在退出主程序后平滑覆盖重启；同步完善 `github_release_client.py` 对 `GITHUB_TOKEN` / `gh` CLI 回退及 `403`/`404` 语义区分。

### 2. 适配器草稿探测与前端交互体验升级 (Close #19)
* **适配器中心目录探测预填草稿**：支持在创建适配器时基于本地工具目录结构自动探测入口程序、配置文件及命令行特征并预填 YAML 草稿。
* **全站统一右键菜单与防自动填充守卫**：新增 `gab/web/js/views/global_context_menu.js` 与 `gab/web/js/shared/input_guard.js`，接管全站文本框/表格/卡片自定义上下文菜单，并在桌面壳 WebView2 与浏览器环境全局禁用原生表单历史自动填充弹窗。

### 3. 测试体系、文档一致性与 CI 门禁 (Close #32, #34)
* **前端 JS 单元测试与 Playwright E2E 冒烟套件**：新增 `tests/frontend/*.test.mjs`（Node 原生 `node:test`）与 `tests/e2e/`（隔离测试后端 + Playwright 无头浏览器冒烟），覆盖 PC 控制台（`/`）、移动端 PWA（`/m`）、定制下拉/流程选择器交互闭环及 WebSocket 断线自动降级 HTTP 轮询链路，并接入 `.github/workflows/ci.yml`。
* **文档一致性守卫**：消除 `README.md` 与 `WORKFLOW_GUIDE.md` 中的版本示例与数量漂移，在 `audit_repo.py` 新增 `check_docs_consistency()` 与 `tests/test_repo_audit.py`，自动守卫适配器列表同步与 5 处版本号一致性。

---

## [v0.5.3] - 2026-11-29 (移除模拟/沙盒演练功能并精简运行链路)

### 1. 前后端模拟/沙盒演练全面移除
* **后端接口与执行链路精简**：移除 `/api/queues/{queue_id}/start` 与 `/api/tools/{tool_id}/run` 的 `dry_run` 参数；删除 `gab/services/process_launcher.py` 中的 `run_simulated_process()` 模拟执行器，并清理 `runner.py`、`log_watchdog.py`、`scheduler.py`、`tray_service.py` 中的 `dry_run` / `is_dry_run` 分支与占位特判，保留卡片级非破坏性配置快照覆写与 `finally` 无损还原能力。
* **桌面与移动端控制台界面清理**：移除 PC 控制台（任务序列顶栏、脚本卡片快捷栏、右键菜单）与移动端 PWA（序列控制、工具卡片）中的「模拟演练 / 演练」按钮及相关状态分支，同步移除未再使用的 `ICONS.flask` 图标并递增 `index.html`、`mobile.html` 与 `sw.js` 缓存版本号。
* **测试同步**：对齐 `test_backend_core.py`、`test_config_schema_engine.py`、`test_services_extended.py` 与 `test_tray_service.py` 中的执行器签名与校验用例。

---

## [v0.5.2] - 2026-11-29 (图标与适配器缓存自动刷新、移动端修复及 MaaGF2Exilium 适配器)

### 1. 新增内置适配器
* **少女前线2：追放自动化助手 (`maagf2`)**：新增 [`gab/adapters/specs/maagf2.yml`](./gab/adapters/specs/maagf2.yml)，完整适配 `DarkLingYun/MaaGF2Exilium`（PE GUI 探测防护、MXU `--autostart` / `-i` / `-q` CLI 参数、WebUI 端口探测与实例任务序列识别）。

### 2. 图标与前端缓存同步修复
* **图标保存后自动刷新**：为 `/api/tools/{tool_id}/icon` 与 `/api/games/icon` 新增 `build_icon_cache_headers()` 缓存策略（带版本签名 `v` 时走私有短缓存，无签名走 `no-cache`）；前端统一通过 `buildToolIconVersion()` / `getGameIconUrl()` 生成路径与修订签名，并由 `apiCall` 在保存工具、保存游戏或提取模拟器图标后自动递增修订号，彻底解决新建工具卡片填写路径保存后仍显示旧游戏回退图标的问题。
* **适配器 YAML 编辑即时同步**：在 `apiCall` 成功保存或删除适配器 YAML 时自动清理 `cliInspectionCache` 与 `localStorage` 中对应适配器缓存，并触发 `refreshState()` 同步最新 `effective_execution_mode`。
* **移动端渲染与静态资源缓存修复**：移除 `gab/web/mobile_views.js` 缺失 `getGameFallbackAvatarSrc` 导致的 `ReferenceError` 及死分支，恢复移动端游戏/脚本列表渲染；同步更新 `index.html` 与 `sw.js` 缓存标记。

### 3. 文档与工程完善
* 重写 `README.md` 补全 v0.5.1 全景架构与工作流说明，并修正文档中的工作区路径引用。

---

## [v0.5.1] - 2026-11-28 (定时周期扩展、分栏流程选择器与控制台交互视觉打磨)

### 1. 定时调度周期扩展与统一右键菜单
* **多周期模式与系统计划任务同步**：`ScheduleEntry`、`gab/services/scheduler.py` 与 `gab/services/windows_scheduler.py` 扩展支持 `daily` / `weekly` / `interval`（含每日生效时段限制 `interval_window_enabled`）/ `monthly`（含月底触发 `monthly_last_day`）/ `once` 五类触发模式，并补齐周期校验与调度单元测试。
* **定时计划抽屉与全局上下文菜单**：重整定时计划折叠抽屉与组合控件布局（含 `.input-addon` 数值+单位拼合）；提取统一全局上下文菜单组件 `gab/web/js/ui/context_menu.js` 与 Portal 浮层协调工具 `gab/web/js/ui/portal_utils.js`，统一脚本卡与调度项右键交互。

### 2. 分栏流程选择器、设计 Token 与控制台界面精简
* **一体化游戏/脚本流程选择器**：新增 `gab/web/js/ui/flow_picker.js` 与 `flow_picker.css`，替换原散乱嵌套选择控件，统一 Portal 下拉菜单、时间选择器与下拉选框生命周期。
* **Design Tokens 与容器边界收口**：在 `tokens.css` 新增 `--fs-2xs/xs/sm/base/md/lg` 字阶、分隔线 Token 并压深 `--bg-input`（`#080c16`）与任务卡内嵌图标/次级按钮底色；将 Watchdog 与定时计划子抽屉中的第 3 层及以下嵌套边框平铺为分隔线，并扩展工作区与卡片留白。
* **文案精简与关键交互修复**：精简「任务序列 / 定时计划」「起停规则 / 窗口控制」标题并提亮 `.collapsible-sub-header`；移除重复的「环境生效」与「生效链路」横条，将 Watchdog 规则链路整合至悬浮 `title` 提示；根治序列化步骤启用「覆盖参数」开关后被输入框失焦守卫误拦截导致 `readonly` 未切换的缺陷。

### 3. CI 门禁与环境稳定性修复
* 对齐 `.github/workflows/ci.yml` 中 `pip` 与 `Pyrefly` 的 Python 解释器路径并强制 UTF-8 标准输出；修复 `tests/test_config_schema_engine.py` 在 Windows 8.3 短路径临时目录环境下的路径比对问题。

---

## [v0.5.0] - 2026-11-28 (PC/模拟器全链路窗口控制、系统托盘保活、安全加固与全栈模块化)

### 1. PC 游戏与安卓模拟器双端窗口控制体系
* **PC 启动参数与 Win32 窗口校准**：新增 `gab/services/pc_launch_inspector.py` 与 `WindowControlConfig`，支持静态探测 Unity / Unreal 引擎目录指纹、快捷方式参数及运行态命令行脱敏复用；按 `apply_scope`（`automation_only | always | off`）安全注入无边框/窗口化/分辨率参数，并在就绪后通过 Win32 API 精确校准客户区分辨率、多显示器归属及坐标。
* **安卓模拟器参数预设与宿主定位**：新增 `gab/services/emulator_window_inspector.py`，覆盖雷电（`ldconsole`）、MuMu12（`MuMuManager`）、夜神（`NoxConsole`）、逍遥（`memuc`）驱动能力与 PE 安全探测，支持冷启动前无损写入安卓内部分辨率/DPI/窗口锁定策略，以及按实例 PID 隔离的 Win32 宿主窗口跨屏平铺与缩放。
* **启动后焦点治理与 Z 序修复**：`WindowControlConfig.post_launch_state` 新增 `focus`（保持焦点）模式（`normal | focus | no_activate | minimize`）；在 `gab/core/win_utils.py` 统一封装 `AllowSetForegroundWindow` 与显式 `STARTUPINFO`（避免静默后台进程子窗口继承 `SW_HIDE` 掉到桌面最底层），并在 `WindowManager._bring_hwnd_to_front()` 引入 `HWND_TOPMOST` $\rightarrow$ `HWND_NOTOPMOST` Z 序物理抬升、`PeekMessageW` 队列初始化及双向 `AttachThreadInput` 激活。

### 2. 系统托盘后台保活与工作台交互升级
* **系统托盘守护服务**：新增 `gab/services/tray_service.py` 与 `gab/services/tray_win32.py`，支持关闭主窗口最小化至托盘、独立菜单快速操作与异常通知，以及 Runner 执行真实任务前的后台最小化让位逻辑；同步统一平滑重启交接与进程守护。
* **游戏工作台排版与统一动效重构**：将「游戏环境策略」收归「游戏起停规则」内部，游戏管理模块全面采用与脚本卡片一致的 `.policy-summary-strip` 环境摘要条 + `.collapsible-sub` 二级记忆折叠栈；引入 `tokens.css` 与 `motion.js` 动效契约，完善看门狗卡片统一视觉并修正瀑布流列排布与滚动条抖动。

### 3. 全栈模块轻量化重构与历史契约治理 (Close #4, #23, #31)
* **前端 ES Modules Phase 4 完成与样式解耦**：彻底完成前端模块化拆解，消除旧内联脚本与死路由/废弃 Tauri 命令；下线失配的默认窗口尺寸设置项与 `resize` 接口，由原生桌面壳统一托管窗口大小。
* **后端模块化与静态类型零告警**：拆解超大核心服务并统一生命周期、调度器、签名匹配及可移植适配覆盖层；推进历史遗留字段单入口迁移并消除双头同步；全库执行 `pyrefly` 静态类型检查清零至 `0` 诊断并固化类型红线。

### 4. 安全加固、稳定性修复与 CI 门禁完善 (Close #16, #24, #25, #26, #27, #28)
* **安全边界加固**：封堵适配器路径穿越、跨工具配置快照越权、提权命令注入与前端 XSS/误杀风险；强化远程鉴权限流、本机访问守卫与 WebSocket CSWSH 防御，消除默认密钥回退。
* **核心缺陷修复与测试扩充**：根治进程指纹误匹配、激活 `default_watchdog`、修复 Runner 日志串台/互斥锁/配置回滚/定时任务边界问题，并同步修正前端 WebSocket 契约与移动端 SW 缓存（单元测试总数扩充至 117 项，补充干净检出 CI 门禁）。

---

## [v0.4.2] - 2026-11-22 (无损黑盒配置模板、WebUI 按需窗口与标签轨体验升级)

### 1. 配置沙盒升级与黑盒配置模板
* **方言解析与契约解耦**：在 `AdapterTaskSequenceSpec` 新增 `meta_format`（`auto | flat_kv | mxu_options`），在 `maafgo.yml` 显式声明 `mxu_options` 方言；移除 `_format_task_meta_summary()` 的 3 键静默截断逻辑，避免活跃级联参数被休眠默认键掩盖。
* **收拢至只读 + 沙盒覆写链路**：下线永久写回工具源盘的 HTTP 接口（`POST /task-sequence`、`/config-file`、`/adapter-settings`）及前端写回按钮，文件槽位保留只读预览、复制内容与历史快照一键回滚。
* **黑盒配置模板（兼容异构/通用脚本）**：为 `ToolConfig` 新增 `config_override_mode`（`sequence | blackbox`）与 `blackbox_profile_files`；支持只读捕获任意声明槽位或自定义相对路径配置文件，运行前自动创建快照并原子替换，结束/异常时 `finally` 无损还原。
* **状态透明度增强**：`GET /api/tools/{tool_id}/config-schema` 附带外部运行中进程 `active_pids` 与黑盒模板 `sha256` 磁盘差异比对状态；任务序列弹窗支持外部运行告警、开关/顺序差异标记与「从磁盘同步」。

### 2. WebUI 接管窗口与双端标签轨优化
* **WebUI 标签改为按需打开**：新增 `uiState.openWebuiToolIds`，不再默认全量展开并探测所有已配置 WebUI 工具；支持单标签关闭 `×`、`+` 选单及空状态工具启动台，并兼容 Tauri 原生子 WebView 弹出遮挡躲避。
* **样式统一与双端标签溢出滚动**：提取共享 `tabs.css` 与 `tabs_tray.js`，对齐 WebUI 与脚本库标签样式（含 16px 图标尺寸），支持鼠标滚轮横向滚动、`‹ / ›` 溢出滚动按钮与 `▾` 快速跳转菜单。

### 3. 前端轻量化、模块化与缺陷修复
* 将 `game_workspace.js` 从 `tool_cards.js` 拆出，消除 `workspace.css` 与 `tool_cards.js` 超 800 行告警，同步更新 `AGENTS.md`；清理脚本库与看门狗内联 `style="..."` 并统一工具图标加载失败占位；精简前端冗余开发向提示文案与非激活面板重复重绘。
* 修复脚本卡片【客户端运行中】与【Web服务】状态徽章间距贴合问题、适配器详情 `uiState.activeAdapterId` 引用遗漏与弹窗提示转换细节；统一表单控件高度与 Flex 换行布局。

---

## [v0.4.1] - 2026-11-19 (模拟器/游戏多信号进程锚定、驱动单一事实源与游戏进程一键探测)

### 1. 模拟器驱动进程单一事实源与误识别根因修复 (Close #22)
* **模拟器进程契约收拢**：将雷电 9/14（`Ld9BoxHeadless.exe` / `Ld9BoxSVC.exe`）、MuMu 12 Nx（`MuMuNxDevice.exe` / `MuMuNxMain.exe` / `MuMuVMMHeadless.exe`）、逍遥（`MEmu.exe`）、夜神（`NoxVMHandle.exe`）进程角色统一收拢至 `gab/services/emulator_driver.py` 各驱动子类，`KNOWN_EMULATOR_EXES` 改由 `EmulatorDriverManager.get_known_emulator_exes()` 聚合导出；新增 `ldconsole list2` / `NoxConsole list` 原生实例 PID 采集（5s TTL 缓存）。
* **修复进程分类与覆盖优先级倒挂**：`ProcessMonitorService.get_target_process_names()` 禁止适配器 `associated_processes`、`GameEntry.game_process_names` 或已废弃的 `tool.watchdog.game_process_names` 覆盖已知模拟器与游戏客户端名称；已绑定 `GameEntry` 的工具不再读取废弃字段；用户自定义 PC 游戏正确归入 `games` 分组，不再落入 `others`。

### 2. 多信号路径锚定、进程树传播与游戏弹窗「探测进程」
* **多信号锚定引擎**：新增 `gab/services/process_anchors.py`，结合「驱动原生 PID $\rightarrow$ 权威特征 $\rightarrow$ 安全目录/路径锚定 $\rightarrow$ 模拟器 `ppid` 进程树二次传播」自动归属跨目录共享内核与启动器分离的 PC 游戏本体，并过滤 `ldplayerservice.exe`、`adb.exe`、`CrashReporter*` 等辅助噪声；一键清理同步覆盖驱动实时 PID 与 PC 游戏入口。
* **游戏条目进程探测与覆盖**：新增 `GET /api/games/probe-processes` 接口及游戏编辑弹窗「探测进程」交互面板，支持一键探测并显式覆写候选宿主机进程。

### 3. 工程治理沉淀
* 新增定期历史遗留契约定向治理 Skill（`.agents/skills/gab-legacy-governance/SKILL.md`）并同步更新 `AGENTS.md` 第 1 节代码地图；补充 `tests/test_process_monitor.py`（单元测试总数提升至 66 项）。

---

## [v0.4.0] - 2026-11-19 (卡片级非破坏性任务预设、同目录互斥治理与全库模块化轻量化重构)

### 1. 脚本卡片级非破坏性任务序列预设与同目录并发治理 (Close #21)
* **卡片级流程预设与临时快照覆写**：`ToolConfig` 与 `/api/tools/{tool_id}/preset-sequence` 支持在脚本卡片上保存非破坏性任务序列预设；流水线 `preset` 模式自动继承卡片参数与任务序列预设，运行前创建配置快照并在结束/失败/终止后无损还原。
* **同目录兄弟流程卡并发互斥**：`RunnerService` 与工具磁盘配置写入接口增加基于规范化 `root_dir` 的冲突拦截，防止同工具目录下多流程卡并行篡改共享配置或发生进程冲突。

### 2. 全库大文件拆分与模块化架构升级
* **后端核心层拆分**：
  * 将 `gab/adapters/base.py`（1617 行）按职责拆分为 `schema.py`（契约模型）、`help_parser.py`（CLI `--help` 解析）、`version_probe.py`（本地版本探测）、`builtin.py`（内置通用/YAML 适配器）与 `base.py`（790 行）。
  * 将 `gab/services/runner.py`（1356 行）中的进程预检、命令构造、进程树清理、客户端拉起与单轮执行闭环抽离至 `gab/services/process_launcher.py`，使 `runner.py` 回归纯编排门面（793 行）。
* **前端 PC 控制台 & 移动端 PWA 拆分**：
  * `gab/web/js/views/dashboard.js` 拆分为 `dashboard_cockpit.js`、`dashboard_pipeline.js`、`dashboard_schedules.js` 并保留聚合导出；`tool_cards.js` 拆出 `tool_watchdog.js`；`tool_modals.js` 拆出 `game_modals.js`。
  * PC 样式表拆出 `dashboard.css`、`diagnostics.css`、`modals.css`、`webui.css`、`task_sequence.css`；移动端拆分为 `mobile.js` + `mobile_views.js` + `mobile_panels.js` 与 `mobile.css` + `mobile_panels.css`，同步升级 `sw.js` 缓存清单（`gab-mobile-shell-v8`）。
  * 全库 `>1200` 行架构告警清零（总告警由 16 项降至 4 项），同步更新 `AGENTS.md` 第 1 节代码地图。

### 3. 源码一致性、轻量化与运行态可靠性修复
* **并发与状态一致性**：修复 `run_tool_sync` 多轮重试间隙 `ctx.is_active` 过早置 `False` 导致的防重入空窗问题；`ConfigManager` 补齐队列/定时/设置线程安全写入接口；`/api/logs/clear` 联动广播 `logs_cleared` 事件。
* **死代码与重复逻辑清理**：提取 `_record_start_failure()`、`_record_process_item()` 等共享辅助消除重复代码；清理后端多余顶层导入、6 个无用代理包装与 14 组废弃 CSS 类；修复 `buildGameIconUrl` 跨模块导出缺失与 WebSocket 重连定时器防抖。

---

## [v0.3.1] - 2026-11-19 (Adapter 执行模式体系、原生窗口接管、config_schema 任务序列与单实例守护加固)

### 1. Adapter 执行模式区分与 CLI 参数探测升级 (Close #2)
* **四态执行模式与单卡覆盖**：在 `AdapterSpec.runtime.execution_mode` 引入 `cli` / `config_driven` / `gui_observe` / `auto` 区分，并在 `ToolConfig` 新增 `execution_mode_override`（在卡片「适配器设置弹窗」按需覆盖），由 `/api/state` 与 `POST /api/tools` 统一注入 `effective_execution_mode` 作为前后端唯一权威源。
* **多框架 `--help` 解析与 PE 安全拦截**：重构 `parse_cli_help_text()`，兼容 argparse、Click/Typer Rich、Cobra/Clap 及子命令提取；探测与版本检测前通过 `is_gui_executable()` 检查 Windows PE 头，严防后台拉起纯 GUI 窗口（同步将 `zzzauto.yml` 升级为 `supports_help_probe: true`，并在 `ADAPTER_SPEC.md` 与 `AGENTS.md` 固化典型搭配范式及三元职责边界）。
* **前端模式引导适配**：`tool_cards.js` / `tool_modals.js` / `dashboard.js` 按执行模式动态切换引导提示与参数表单，彻底消除纯 GUI 工具误导性展示 CLI 参数框的问题。

### 2. 原生 GUI 窗口接管与进程级端口绑定 (Close #1)
* **窗口探测与接管控制**：新增 `gab/services/window_manager.py` 及 `/api/tools/{tool_id}/window-takeover` 端点，支持 `native_window` 适配器关联窗口前置唤起与最小化，并支持工作区 DPI/分辨率自适应居中调整。
* **多实例进程级端口防漂移**：`web_takeover.py` 与 `process_monitor.py` 支持 `single_instance: false` 下的进程指纹精准匹配与 PID 级动态监听端口绑定，避免多开互杀与端口错配。

### 3. 第三方工具更新检测校准与单实例守护加固 (Close #18)
* **更新检测优先级修复**：`updater.py` 调整为本地优先探测 `git_tag`、远端优先爬取最新 GitHub Release，并在本地版本领先于陈旧 Release 或仓库 Tag 滞后时给出明确回退提示；同步校准官方 YAML `probe_order`。
* **单实例后端守护与僵死进程清理**：抽离 `gab/core/instance_guard.py` 与 `tests/test_instance_guard.py`（单元测试总数扩充至 40+ 项），修复残留或后台 GAB 后端进程阻塞启动入口及单实例窗口无法唤起的问题。

### 4. Adapter `config_schema` 任务序列探测与运行前快照还原 (Close #3)
* **通用配置读写与任务序列引擎**：新增 `gab/adapters/config_engine.py`，支持 JSON / YAML / INI / TEXT 相对路径安全校验、二次回读解析校验与原子写回；在 `AdapterConfigSchemaSpec` 定义声明式 `task_sequences` 契约，统一覆盖 `single` / `index_file`（ZZZAuto `_group.yml` 及旧版 `one_dragon_app.yml` 回退）与 `embedded_list`（MaaFgo `mxu-MaaFgo.json`）多实例任务序列。
* **运行前配置快照备份与崩溃自愈**：新增 `gab/services/config_snapshot.py` 并集成至 `runner.py`、`scheduler.py` 与 `server.py` 启动生命周期；支持流水线步骤临时任务序列覆写，在运行前按原始字节持久化快照并在结束/异常/强退后自动无损还原。
* **前端任务序列编辑器与槽位体检**：新增 `gab/web/js/views/tool_config.js`，支持在脚本卡片与流水线步骤中查看实例列表、勾选/调整任务顺序、编辑校验配置槽位及一键回滚备份快照；新增 `tests/test_config_schema_engine.py`（全量测试扩充至 55 项）。

---

## [v0.3.0] - 2026-11-18 (原生 WebView 接管、全栈架构重构与工程防腐体系落地)

### 1. WebUI 原生子视图接管与适配器体系升级 (Close #7, #8, #9, #10, #11, #12)
* **Tauri 原生子 WebView (`add_child`)**：`src-tauri/src/lib.rs` 与 `gab/web/js/views/webui.js` 实现统一 WebUI 服务接管与几何同步，支持 HTTP/CSP 就绪探针及端口防漂移守护。
* **适配器解耦与契约可视化**：移除遗留 `web_ui_start_cmd` 特化入口并新增 `maafgo_battle_editor.yml`；按新规范校准 `maafgo.yml`；抽离 `adapter_contract.js` 共享渲染组件展示 7 大 YAML 契约。
* **三态运行管控与进程指纹评分**：拆分任务流 / Web 服务 / GUI 客户端三态模型，引入 `process_monitor.py` 最优评分匹配与双端状态联动。

### 2. 后端模块化重构、安全加固与性能优化 (Close #14, #15)
* **路由与服务拆解**：将 Web 服务接管逻辑从 `runner.py` 抽离至 `gab/services/web_takeover.py`；将 `gab/api/server.py` 拆分为 `gab/api/routers/`（`system`、`games`、`tools`、`queues_schedules`、`adapters`、`remote`）6 个业务域路由。
* **安全与并发加固**：在 `win_utils.py` 抽取安全进程清理与命令拆分辅助函数，清零全库 12 处 `shell=True` 拼接调用；新增 `ConfigManager.patch_tool_fields()` 防止异步端口探测覆盖并发修改的配置。
* **ADB 轮询缓存与扩展测试**：为 `process_monitor.py` 补充 8 秒线程安全 ADB TTL 缓存及启停失效机制；新增 `tests/test_services_extended.py`，单元测试扩充至 33 项。

### 3. 前端模块化与工程防腐基建 (Close #13, #17)
* **前端拆分与零内联样式**：将 `tools.js` 拆分为 `tools_cockpit.js`、`tool_cards.js`、`tool_actions.js`、`tool_modals.js`；将 `styles.css` 拆分为 `gab/web/css/` 5 个样式模块；清零全库 319 处存量静态内联样式，升级 `check_frontend.py --strict` 全量守卫。
* **废弃资产清理与 CI 基建**：移除遗留 `gab/web/app.js` 与 Tailwind 残余构建链路；补齐 `pyproject.toml`、`requirements.txt`、`README.md`、`.github/workflows/ci.yml` 及 `gab-architecture-audit` 架构防腐审计技能。

---

## [v0.2.3] - 2026-11-17 (任务运行态全栈联动重构与 GitHub 版本直达)

### 1. 任务运行系统全栈联动与运行态高亮 (Close #6)
* **后端运行态与定时计划闭环**：`runner.py`、`log_watchdog.py` 与 `scheduler.py` 补充任务触发来源（`trigger_source` / `source_id` / `source_label`）及每秒监控心跳推送，`scheduler.py` 新增 `schedule_states` 实时态同步、`trigger_schedule_now()` 与 `stop_schedule()`（`/api/schedules/{sched_id}/stop`），并在 `server.py` `/api/state`、`/api/events/poll` 与 `/ws` 初始化消息中统一透出。
* **PC / 移动端运行态精确联动**：重构 `gab/web/js/core/api.js` WebSocket 事件分发以精确对齐后端契约（`init_logs` / `monitor_tick` / `status_change` / `queue_update` / `schedule_update` 等），为脚本卡片与定时计划卡片增加运行态高亮、阶段微标签与就地中止操作（同步更新 `mobile.js` / `mobile.css` 与 `sw.js` 缓存清单）。

### 2. 脚本卡片远端版本号点击跳转 GitHub (Close #5)
* **展开区版本直达与安全唤起**：脚本卡片「版本更新」展开区远端版本号改为可点击链接按钮，智能拼接 Release Tag（`/releases/tag/<tag>`）、Commit（`/commit/<sha>`）或 `/releases` 地址；新增受本机回环守卫与 `https://github.com/<owner>/<repo>...` 校验保护的 `POST /api/system/open-url` 接口在系统默认浏览器中打开页面（远程访问回退 `window.open`）。

### 3. 工程规范与单元测试补充
* `AGENTS.md` 新增第 7 节「代码修复与重构底层准则 (Root-Cause First)」，`gab-frontend-guard` Skill 补充前端状态同步契约核对规范。
* `tests/test_backend_core.py` 扩充至 20 项单元测试（涵盖定时计划运行态/中止联动与 `/api/system/open-url` 本机守卫及域名校验）。

---

## [v0.2.2] - 2026-11-16 (MaaFgo 适配器校准与接口健壮性修复)

### 1. 适配器规范与 MaaFgo 参数校准
* **MaaFgo 适配器 (`gab/adapters/specs/maafgo.yml`)**：校准实测有效参数（`--autostart`）与上游 MXU 参数说明，禁用纯 GUI 程序的后台 `--help` 探测（`supports_help_probe: false`），完善 WebUI 12701 防漂移端口守护与真实日志关键词。
* **适配器编写红线 (`gab/adapters/ADAPTER_SPEC.md` & `.agents/skills/gab-adapter-authoring`)**：补充 CLI 参数实测核实、PE 头 GUI 探测拦截与最小通用默认参数规范。

### 2. 前后端健壮性与工程流程
* **空请求体与错误解析修复**：`server.py` `/api/system/kill-all-games` 兼容空请求体调用；`api.js` / `mobile.js` 增强结构化错误详情解析，避免弹出 `[object Object]`；补充对应后端单元测试。
* **开发闭环规范 (`AGENTS.md`)**：新增第 6 节「开发迭代与 Issue 闭环规范」。

---

## [v0.2.1] - 2026-11-16 (多品牌模拟器统一驱动与 ADB 管控)

### 1. 多品牌模拟器统一驱动与 ADB 精准管控
* **新增 `gab/services/emulator_driver.py`**：抽象雷电 / MuMu12 / 夜神 / 逍遥 / 通用回退等模拟器 CLI 驱动与 `AdbHelper` 工具集（ADB 地址推导、引导就绪探测、包名存活监控、`am start` / `monkey` 启动与单停应用）。
* **游戏模型与环境生命周期扩展**：`GameEntry` 新增 `android_package` 与 `adb_address` 字段；`game_env.py` 支持等待模拟器就绪后按包名精准启动目标游戏。
* **ADB 进程监控与图标提取**：
  - `process_monitor.py` 支持探测模拟器内目标游戏进程并在控制台单独终止；`runner.py` 在配置独立 `emulator_dir` 时避免误杀宿主机模拟器进程。
  - `server.py` 新增 `/api/emulators/packages`（包名扫描）与 `/api/emulators/extract-icon`（APK 图标提取并缓存至 `data/icons/`），`icon_extractor.py` 增强透明 PNG 图标输出。

### 2. 前端交互优化与工程校验规范
* **定制时间选择器**：新增 `gab/web/js/ui/timepicker.js`，通过 Portal 悬浮菜单替代原生 `<input type="time">`。
* **模拟器包名扫描面板**：游戏编辑弹窗新增 Android 包名、ADB 地址配置与「扫描包名」交互，支持图标联动预览。
* **样式规范收敛与校验技能**：清理内联样式并收敛至 `tokens.css` / `styles.css` / `mobile.css`，同步更新静态资源 `?v=` 与 `sw.js`；新增 `.agents/skills/gab-frontend-guard` 与 6 项模拟器/ADB 单元测试。

---

## [v0.2.0] - 2026-11-16 (前后端架构全面重构里程碑)

### 1. 后端架构解耦与单元测试覆盖
* **按单一职责拆分服务层 (`gab/services/`)**：
  - 将游戏与模拟器生命周期及 `ProcessControlPolicy` 策略解析独立为 `game_env.py`；
  - 将双通道日志采集与 Watchdog 三阶段闭环守护独立为 `log_watchdog.py`；
  - 将任务流水线队列调度与内置定时轮询独立为 `scheduler.py`；
  - 将 Windows 底层公共工具（编码解码、PE 头校验、提权探测、优雅退出回调）收敛至单一事实源 `gab/core/win_utils.py`。
* **补齐自动化测试与更新器增强**：
  - 新增 `tests/test_backend_core.py`，覆盖后端核心服务单元测试与 FastAPI 冒烟测试；
  - 优化 `updater.py`，补充 GitHub 网页兜底探测与 SemVer 语义化版本比较。

### 2. 前端模块化重构与交互细节完善
* **原生 ES Modules 拆分与 Design Tokens 统一**：
  - 废弃旧版单文件 `app.js`，将 PC 控制台按 `js/core/`、`js/ui/`、`js/views/` 三层结构拆分并由 `js/main.js` 统一挂载；
  - 引入 `tokens.css` 作为 PC 与移动端 PWA 唯一 Design Tokens 源，统一视觉规范与贴边标签样式。
* **高频交互体验修复**：
  - 游戏标签头部改为单行锁定 + 路径弹性截断，防止「启动游戏 / 编辑游戏」按钮被挤到第二行；
  - 游戏进程监控面板补充展示真实进程名（如 `dnplayer.exe`）并对齐排版样式；
  - 任务流水线步骤「参数模式」由下拉框改为滑块开关（「覆盖参数」），消除切换时触发任务卡片自动折叠的问题；
  - 全局修复 `GABSelect` 与游戏环境策略下拉菜单（`.custom-policy-dropdown`）和上方选择框宽度不对齐的问题。

### 3. 工程规范与发版工作流升级
* 归档历史规范并依据当前源码结构重写根目录 [`AGENTS.md`](./AGENTS.md)。
* 新增 [`docs/WORKFLOW_GUIDE.md`](./docs/WORKFLOW_GUIDE.md) 与 `.agents/skills/gab-release-workflow` 发版全流程 Skill。

---

## [工具链] - 2026-11-14 (Git 版本管理与 GitHub 远程仓库接入)

* 初始化 Git 仓库并编写 `.gitignore`，排除 `node_modules`、`__pycache__`、运行时日志与浏览器缓存等非源码文件。
* 接入 GitHub 私有远程仓库，将本地 `main` 分支推送至 `origin`，确立「改代码 → 提交 → 推送」的日常版本管理流程。
* 统一提交署名（GitHub noreply 邮箱），后续提交将关联至项目账号。

---

## [v0.11] - 2026-11-13 (Watchdog闭环重构与shadcn/ui设计规范对齐里程碑)

### 1. Watchdog 监控核心机制三阶段闭环重构 (Monitor -> Judge -> Action)
* **控制论闭环架构确立**：彻底摒弃原有无规律平铺与参数挤压形态，将看门狗重构为三大时序工况阶段：
  - **阶段 01：监控采集 (MONITOR)**：采集运行期动态输入流（游戏进程存活感知、控制台与日志事件监听）；
  - **阶段 02：判定规则库 (JUDGE)**：规则匹配与状态产出，划分为 `🔴 异常判定`（运行总超时、日志静默、启动闪退、游戏崩溃宽限、阻塞关键词）与 `🟢 完成判定`（黑盒完结判定、完成关键词）；
  - **阶段 03：响应动作库 (ACTION)**：依据阶段 02 产出的状态结论分别响应，明确标注前置条件：
    - `🔴 响应卡死动作链`（前置条件：判定超时/假死/闪退/崩溃）：自愈重试次数、重试环境处置（保持游戏/重启游戏）与重试耗尽终局动作；
    - `🟢 响应完成收尾`（前置条件：判定完成信号或黑盒完结）：常驻保留窗口解除托管。
* **状态映射与因果绑定显式化**：建立规则库与动作链的一对一显式绑定，自愈重试明确归属异常卡死前置条件，彻底杜绝逻辑歧义。
* **级联交互智能联动**：
  - 看门狗顶层总开关关闭时，下方三阶段卡片整体置灰淡出并禁用操作；
  - 失败重试次数设为 `0` 时，重试环境处置药丸组自动置灰禁用并标注 `重试=0时不生效`；
  - 游戏存活与日志采集开关关闭时，阶段 02 依赖的对应子规则自动级联禁用。

### 2. 前端设计全面对齐 shadcn/ui (Modern Dark 规范)
* **温润适度圆角系统 (Refined Radii)**：彻底废弃粗糙生硬的多层直角嵌套（`border-radius: 0`），统一引入 `border-radius: 4px`（按钮、输入框、下拉框、药丸组、标签）与 `border-radius: 6px~8px`（卡片容器、浮层菜单、弹窗模态框）。
* **舒展留白与去除嵌套 (Breathing Room)**：
  - 彻底拆解多层厚边框 Subgroup 卡片嵌套，内边距提升至 `14px~16px`，表单控件间距拉开至 `12px`；
  - 采用轻质感极简微分割线（`rgba(255,255,255,0.04)`）划分逻辑节律，消除视觉压迫感。
* **色彩克制与无杂色原则**：
  - 彻底去除大面积红/绿横幅底色色块，底色统一为深冷灰蓝 `#111827` 与微弱边框 `#1f293d`；
  - 状态标识简化为 6px 微圆点引导词与高信噪比微标签。
* **全局 Design Tokens 体系落地**：
  - 在 `styles.css` 中落地完整的 shadcn/ui CSS 变量映射（`--radius-lg`, `--radius-md`, `--radius-sm`, `--card`, `--border`, `--muted`, `--accent` 等）；
  - 统一重写游戏标签页（Tabs）、扁平定制下拉（Select）与单选药丸组（Tactical Pills）。
* **全局工作区规范 [`AGENTS.md`](./AGENTS.md) 同步重写升级**。

---

## [v0.1.0] - 2026-11-13 (核心架构升级与适配器闭环里程碑)

### 1. 统一脚本适配器体系升级 (7 大核心维度 Single Source of Truth)
* **Web 服务与端口防漂移守护 (`web_service`)**：声明外部脚本 Web 前端端口，启动前排他性回收（如 12701/12702），启动后多端口动态嗅探与自愈同步，彻底根治第三方框架端口自动递增漂移与多开冲突。
* **关联进程与指纹特征守护 (`runtime`)**：声明独立关联进程（`associated_processes`）与 Python 解释器托管特征词（`process_hints`），使系统控制舱与看门狗 100% 仅凭适配器指纹进行单实例接管与全局进程纳管，彻底与卡片临时路径解耦。
* **白盒参数与环境自动挂载**：`build_runtime_env` 自动检测并挂载 `src/` 目录至 `PYTHONPATH`；支持 `--help` 动态白盒抽取。
* **官方适配器全面覆盖**：落地 `generic`、`maafgo`（含 12701 端口守护与 maafw.log 增量观测）、`zzzauto`（含 OneDragon 启动器入口与 `zzz_od` 模块指纹）。

### 2. 内核零特判全面重构 (Zero Kernel Specialization)
* **架构红线确立**：内核调度器（`runner.py`）、队列服务（`scheduler.py`）、系统监控（`process_monitor.py`）与服务端接口严禁编写任何针对具体工具 ID（如 `tool_maafgo`）或硬编码端口的特化代码。
* **100% 泛型调度**：所有工具个性化逻辑彻底下沉至独立适配器规范，通用内核代码特化残留完全清零。

### 3. 任务序列双模参数调度 (Pipeline Dual-Mode Execution)
* **脚本库预设模式 (Preset)**：执行步骤动态继承脚本库全局配置，只读显示生效参数与绿色 `[跟随库中设置]` 标签，库中参数变更实时生效。
* **自定义覆盖模式 (Custom)**：允许单独指定该步骤专属参数，提供输入框并附带 `[复制库参数]` 快捷按钮一键微调。

### 4. 前端直角工业级战术深色 UI 对齐 (Tactical Dark)
* **严格遵循 [AGENTS.md](AGENTS.md) 红线**：
  - 标签页与状态徽章统一直角矩形方块（`border-radius: 0`），未激活深灰（`#1e293b`），激活深黑（`#0f172a`）+ 翠绿文字（`#10b981`）+ 2px 翠绿底部边框指示条；
  - 去除所有原生 HTML `<select>`，统一切换为定制扁平下拉组件（`renderGabSelectHtml`）；
  - 脚本卡片上的客户端启动按钮（🖥）统一调整为纯净零参数拉起 CLI 路径。

---

## [v0.0.0] - 2026-11-10 (初始基准版本)

### 1. 一体化界面架构（去默认 HTML 浏览器外框）
* **参考工业级原生质感**：新增兼具应用标头与原生窗口标题功能的深色一体化控制栏，去除浏览器自带丑陋边框。
* **桌面端原生窗口操作**：顶栏右侧提供【最小化 `─`】、【最大化/还原 `□`】、【退出关闭 `✕`】原生级控件，联动底层操作系统窗口。
* **顶栏窗口拖拽支持**：为控制栏添加 `-webkit-app-region: drag`，按钮控件自动排除，实现无缝拖拽移动窗口。

### 2. 窗口启动尺寸与 DPI 缩放精准自适应
* **深层 DPI 识别体系**：引入 `WindowManager` 核心服务，向 Windows 注册 `Per-Monitor DPI Aware v2`，精准探测屏幕物理分辨率、系统 DPI 与可用工作区。
* **独立专属 Profile 启动**：在 `run_gab.py` 中为 Chromium (--app 模式) 引入专有的 `data/gab_browser_profile`，彻底解决旧有浏览器进程附着导致的窗口尺寸失效问题。
* **物理坐标精准换算与居中**：按逻辑像素自动乘算缩放系数，并在启动后通过 Win32 `SetWindowPos` 二次校准与居中，杜绝界面模糊或边缘被吞。
* **实时尺寸诊断与重设**：在【全局设置 -> 界面外观】中直观展示当前显示器硬件指标，并提供【立即应用并居中】按钮，即时动态重设窗口。

### 3. 强化终止控件（彻底查杀脚本与关联游戏/模拟器进程）
* **多层级强杀机制**：`stop_tool` 与 `stop_active_queue` 采用混合查杀架构：Windows 底层 `taskkill /F /T /PID` 强杀整棵脚本子进程树，配合 `psutil` 彻底清除死锁进程。
* **关联游戏/模拟器闭环查杀**：点击“终止”时，系统自动汇总该脚本名下所有的游戏客户端（如 `dnplayer.exe`, `LdVBoxHeadless.exe`, `ZenlessZoneZero.exe`）并执行同步强杀。

### 4. 开放式脚本适配器中心（白盒可查、可编、可测）
* **规范化适配器编写规则**：制定标准适配器规范（[`ADAPTER_SPEC.md`](./gab/adapters/ADAPTER_SPEC.md)）与标准模板（[`template_adapter.yml`](./gab/adapters/specs/template_adapter.yml)），包含特征识别、CLI 命令行映射、配置同步、防卡死看门狗及关联查杀进程配置。
* **白盒适配器中心 UI**：前端顶栏提供【🧩 适配器中心】弹窗，内置可视化规则预览、YAML 规则在线编辑即时热加载、本地路径特征实测探测等功能。

### 5. 定时模块终止行为预设与特定条件联动 (Schedule Termination Presets)
* **丰富的终止行为预设**：`无动作 (保持运行)` / `自动关闭关联游戏与模拟器` / `自动关闭 GAB 桌面窗口` / `彻底退出 GAB 全部服务` / `电脑进入节能休眠` / `电脑自动关机`（带 60 秒倒计时防误触与 `shutdown /a` 撤回支持）。
* **多维度触发条件判定**：`always` (不论成败) / `on_success` (仅当成功完成时) / `on_failure` (仅当发生异常或卡死失败时)。
* **计划卡片可视化与手动即时演练**：计划列表提供【▶ 立即手动触发】按钮，方便当场演练与测试预设行为。
