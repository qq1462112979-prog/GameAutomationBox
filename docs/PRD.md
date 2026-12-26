# GameAutomationBox (GAB) 产品需求与架构边界 (PRD)

> 版本基线：`v0.7.3`（与 `package.json` / `pyproject.toml` 保持一致）。竞品对比与路线图取舍见 [`COMPETITIVE_ANALYSIS_AND_ROADMAP.md`](./COMPETITIVE_ANALYSIS_AND_ROADMAP.md)。

## 1. 产品目标

GAB 是面向 Windows 平台的二次元手游自动化脚本**统一调度、窗口校准与防卡死监控控制台**：

* 将多款异构第三方自动化脚本、PC 游戏 / 安卓模拟器生命周期与 Windows 系统计划任务收口到一个可观测、可恢复的统一面板。
* 通过声明式 YAML 适配器契约降低新工具接入成本，内核对具体工具 ID 与端口零特判。
* 以非破坏性运行态沙盒保证共享磁盘上的上游工具配置不被永久污染。

## 2. 目标用户与核心场景

* 同时维护多款自动化脚本与多实例模拟器的日常挂机玩家。
* 需要在后台静默运行、异常卡死自愈、定时唤醒以及通过局域网 / 移动端 PWA 远程查看日志与启停任务的用户。
* 需要按自身脚本目录结构新增或微调适配器契约的高级用户。

## 3. Non-Goals（明确不做）

* 不内置、不分发、不托管任何第三方游戏或自动化脚本本体，外部工具由用户本地准备并通过 `tools/` 纳管。
* 不做账号代管、云端多租户或远程数据中心；远程访问仅限用户自有局域网 / 组网入口。
* 不实现跨平台后端，桌面壳、Win32 窗口校准、托盘与任务计划均以 Windows 为目标平台。
* 不做脚本业务逻辑的深度逆向特判（如针对单一脚本私有字段的代码级 Adapter），个性化能力优先下沉到 YAML 契约与沙盒配置模板。
* 不在同一时间并发执行多条任务队列（底层 `runner.py` 支持不同 `root_dir` 并行，但队列调度保持全局单活动队列）。

## 4. 架构与两级模型

采用 **FastAPI + Uvicorn 后端、原生 ES Modules PC 控制台 / 移动端 PWA（`/m`）与 Tauri v2 原生桌面壳 + Rust 版本根启动器** 架构。

### 4.1 严格两级管理

`GameEntry`（游戏一级条目） → `ToolConfig`（脚本流程卡）：

* **`GameEntry`**：管理平台（PC / 安卓模拟器）、游戏或模拟器路径、默认实例索引、多信号进程锚定以及 `ProcessControlPolicy` 进程管控策略。
* **`ToolConfig`**：管理单张脚本流程卡的启动参数、执行模式覆盖、模拟器索引覆盖、外部日志、Watchdog 规则与卡片级任务序列预设。
* 两层职责绝不交叉；同一工具目录可派生 `1:N` 独立流程卡，并以规范化 `root_dir` 建立同目录并发互斥锁。

### 4.2 卡片 = 完整运行流程预设（三元边界）

* **工具本体**：只读消费，GAB 不永久改写源配置。
* **`AdapterSpec`**：声明工具固有共性契约（检测、CLI 参数、观测、配置槽位、版本、Web 服务、运行特征），不保存本地路径。
* **`ToolConfig`**：自包含启动参数、模式覆盖、外部日志与看门狗，并支持非破坏性 `task_overrides` 任务序列预设：运行前拍照快照 → 临时覆写 → `finally` 无损还原。
* 流水线调度：步骤仅引用 `ToolConfig` 流程卡作为唯一事实源（启动参数、执行模式与任务序列预设均以流程卡为准），支持可选步间等待 `wait_after_seconds`；不提供步骤级启停开关或参数/GUI 覆写。

### 4.3 Watchdog 三阶段闭环

`Monitor -> Judge -> Action`：

* **Monitor**：聚合 `stdout/stderr` 管道与可选外部日志文件，并关联进程健康探测。
* **Judge**：按运行总超时、日志静默、启动闪退、进程崩溃宽限、阻塞关键词与完成关键词判定异常或完成。
* **Action**：按判定进入自愈重试（重试环境处置、次数受控）或终局动作（终止并推进 / 保留窗口等）。
* 外部日志仅为选填增强；留空时必须 100% 依赖 stdout 完整闭环。

## 5. 交付形态

* **绿色便携版**：`build_release.py --zip` 生成 `dist/GameAutomationBox_vX.Y.Z/`；根目录固定 `GameAutomationBox.exe` 启动器读取 `current.txt` 并拉起 `versions/vX.Y.Z/GameAutomationBox_Server.exe`，自更新原子切换、无文件锁覆盖并保留回退版本；`data/` 与 `tools/` 锚定根目录不随版本覆盖。
* **源码运行**：`setup_env.bat` 创建 `.venv` 并安装依赖，随后 `start_gab.bat` / `run_gab.py` 启动，支持桌面壳或系统浏览器回退。
* **PC 控制台**：原生 ES Modules + `tokens.css` Design Tokens，覆盖脚本库、任务流水线、定时计划、进程监控、适配器中心与设置。
* **移动端 PWA (`/m`)**：配对码 / 口令鉴权、WebSocket 实时日志与降级 HTTP 轮询、远程启停与任务队列查看。
* **系统托盘与远程入口**：托盘保活、快速调度、Windows 计划任务同步以及按需启用的远程监听、防火墙放行与二维码配对。

## 6. 非功能约束

* **安全**：适配器 YAML 与配置路径均做沙箱校验；GitHub 外链仅允许 `https://github.com/<owner>/<repo>`；后台探测前校验 PE 头防止误拉 GUI；远程请求与 WebSocket 握手严格校验来源与令牌；敏感写接口仅限本机回环。
* **质量门禁**：Python 单元测试 + Pyrefly 静态类型零告警 + Ruff + 前端严格语法/零内联样式检查 + Node/Playwright 前端与 E2E 测试 + `audit_repo.py --scope global --ci` 仓库防腐审计。
* **可移植性**：`tools/` 下路径自动规范化为相对 GAB 根目录的便携路径；仓库文档禁止写入个人机器绝对路径。

## 7. 演进路线

同类项目（AUTO-MAS、OK-Manager / ok-script、MAA / MaaFramework）对比、GAB 护城河与短板复盘、后续迭代优先级见 [`COMPETITIVE_ANALYSIS_AND_ROADMAP.md`](./COMPETITIVE_ANALYSIS_AND_ROADMAP.md)；当前滚动状态与不可逆工程红线见 [`PROGRESS.md`](./PROGRESS.md)。
