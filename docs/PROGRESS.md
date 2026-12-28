# GAB 迭代进展与工程红线看板 (PROGRESS)

> 当前版本基线：`v1.1.0`（2026-12-28）。本文件为滚动状态板，详细变更见 [`CHANGELOG.md`](../CHANGELOG.md)，产品边界见 [`PRD.md`](./PRD.md)。

## 1. 当前交付状态（v1.1.0）

| 领域 | 状态 | 说明 |
| :--- | :--- | :--- |
| 声明式适配器体系 | 已稳定 | 7 大契约维度、YAML 覆盖层、目录探测草稿与 CLI 参数实测核实红线 |
| 三层模型与非破坏性沙盒 | 已稳定 | `schema_version=2` 一等公民解耦（`GameEntry -> ToolEntry -> ProcessConfig`）、0 流程工具保存、单向采集 + 运行时快照覆写与 `finally` 无损还原、同目录并发互斥 |
| Watchdog 闭环 | 已稳定 | `Monitor -> Judge -> Action`，stdout 完整闭环，外部日志选填，精简默认项折叠与一键恢复默认 |
| 多周期定时调度 | 已稳定 | `daily` / `weekly` / `interval` / `monthly` / `once`，同步 Windows 任务计划 `\GAB` 目录 |
| PC / 模拟器窗口控制 | 已稳定 | 引擎指纹与窗口参数注入、多品牌模拟器驱动与冷启动分辨率同步；仅自动化流程生效（手动启动游戏不干预）；统一 `ResolutionInput` 分段控件 |
| 系统托盘与远程 PWA | 已稳定 | 托盘保活、配对码/口令鉴权、`/m` 移动端与二维码配对 |
| 版本根启动器与自更新 | 已稳定 | `versions/vX.Y.Z/` + `current.txt` 无锁切换、校验摘要、旧版本自动清理 |
| 本地 `tools/` 发现导入 | 已稳定 | 启动摘要探测、批量导入弹窗重做、便携相对路径规范化 |
| 开源仓库与文档卫生 | 已稳定 | 根目录文档白名单、LICENSE、个人路径禁令与 `audit_repo.py` 自动守卫 |
| 新前端控制台（Optical Lens v3.0） | 已完成 | `frontend/` 默认接管 `/` 与 `/m`；三轨 CJK 典雅排印、单流瀑布 + 左侧 `VerticalAnchorNav`、统一弹层玻璃与静默无闪烁保存；旧 `gab/web/` 仅作 `/legacy` 应急回退 |

## 2. 前端重构里程碑（Frontend Refactor，已完成）

| 阶段 | 状态 | 范围与产出 |
| :--- | :--- | :--- |
| Phase 0 | 已完成 | 搭建 `frontend/`（Vite 6 + React 19 + TS + Tailwind v4）、内置底座 `frontend/src/optical/`（`@optical-lens/template v3.0.0`）、OpenAPI TS codegen、FastAPI `/next` 预览路由；旧 `gab/web/` 冻结为 bugfix-only |
| Phase 1 | 已完成 | 设计契约与 Token 映射（`frontend/DESIGN_MAPPING.md`）、API 客户端与实时同步 Store、共享 UI 原语 |
| Phase 2A | 已完成 | Dashboard 视图（流水线/调度 + 共享 `SortableList` 拖拽排序） |
| Phase 2B | 已完成 | Games & Tools 工作区（Watchdog、非破坏性沙盒配置、本地 `tools/` 发现与批量纳管；整合 `#45` / `#46` / `#47`） |
| Phase 2C | 已完成 | WebUI 接管（Tauri 原生子 WebView + iframe 回退）、设置 / 4D Theme Lab / 远程配对 / 适配器中心、`MobileApp.tsx` 移动端与 `?pair=` 自动配对 |
| Phase 3 | 已完成 | 默认切换：`/` 与 `/m` 由 `frontend/` 构建产物（`gab/web/dist/`，`base: "/static/dist/"`）承载；`/next` 保留别名，`/legacy` 与 `/legacy/m` 保留应急回退；接入 `build_desktop.py`、`build_release.py` 与 CI |
| Phase 4（Optical SSOT 收敛与实时保存） | 已完成 | 5 层 Surface 阶梯（4 主题零撞色）、6+1 语义字体、4 模正交焦点光效与 `.gab-running-beam` 常驻流光、统一原语（`GabButton`/`GabTabs`/`GabCollapsible`/`GabBadge`/`useAutoSave`）、毛玻璃单 Logo 顶栏转置、根滚槽与黑条修复、右侧栏单流与日志防抖、Pipeline 前后端 Process SSOT 清理、全站非高危配置实时保存与 4 KPI 全跳转 |

* **验证覆盖**：Vitest 136/136、Python unittest 198/198、Pyrefly 0 告警、上游 Optical Lens 模板单测 20/20（`OPTICAL_SYNC_DIFFS=0`）、`audit_repo.py` 本地审计通过。
* **下一候选**：v0.8 发版；推送后关闭 `#45` / `#46` / `#47`；P0 Notification Hook 与适配器生态扩展。

## 3. 活跃优先级（下一迭代候选）

1. **v0.8 发版与 Issue 收口**：推送后关闭 `#45` / `#46` / `#47`，按发版流程完成 v0.8 打包。
2. **P0 Notification Hook & Adapter Ecosystem**：在调度终局与 Watchdog 节点补齐通用通知推送出口；扩展经实测核实的 `specs/*.yml` 适配器生态，保持内核零特判。
3. **可观测性与诊断**：持续增强日志脱敏、异常归因与运行历史追溯体验。
4. **测试覆盖**：围绕新服务 / 新路由补充隔离型单元测试与 Playwright 冒烟用例，保持 CI 全绿。
5. **文档同步**：模块增删、拆分或目录调整时同步更新根目录 `AGENTS.md` 第 1 节代码地图与相关文档。

## 4. 不可逆工程铁律

| # | 红线 | 强制校验 |
| :--- | :--- | :--- |
| 1 | 内核（`runner.py`、`scheduler.py`、`server.py`、`process_monitor.py`）严禁针对具体工具 ID 或硬编码端口写特化分支 | 适配器只经 `gab/adapters/specs/*.yml` 声明，修改前走适配器编写规范 |
| 2 | 进程监控与防多开检索 100% 向适配器请求 `associated_processes` / `process_hints` | 禁止前端按卡片临时路径猜测进程特征 |
| 3 | 运行期修改上游配置必须走「快照 → 临时覆写 → `finally` 无损还原」 | 禁止永久写回工具源盘；同目录并发互斥 |
| 4 | Watchdog 留空外部日志时必须仅凭 stdout 完整闭环 | 任何新增判定不得强依赖可选外部日志 |
| 5 | 非回环请求（含 `/m` 与 `/ws`）必须经过远程鉴权中间件 | 新增敏感接口默认本机限制 `require_local_request` |
| 6 | `.bat` / `.cmd` 纯 ASCII，仅做 `cd /d` 与转交 | `audit_repo.py` 的 `check_batch_ascii` |
| 7 | Python 静态类型 Pyrefly `--min-severity warn` 零告警；依赖声明版本上界 | CI `pyrefly`、`audit_repo.py` 依赖检查 |
| 8 | 发版同步 5 处版本号文件及 `CHANGELOG.md` | `bump_version.py`、`audit_repo.py` 版本一致性检查 |
| 9 | 根目录仅保留 `README.md`、`AGENTS.md`、`CHANGELOG.md` 与 `LICENSE` 等基础文件；文档禁止个人机器绝对路径 | `audit_repo.py --scope global --ci` |
| 10 | 前端默认由 `frontend/`（`Vercel × Optical Lens v3.0` + React + TS + Tailwind v4）接管 `/` 与 `/m`，构建产物输出至 `gab/web/dist/`（`base: "/static/dist/"`）；旧 `gab/web/` 冻结维护，仅作 `/legacy` 与 `/legacy/m` 应急回退（仅 bugfix，继续遵守原生 ES Modules + `tokens.css`、禁止静态内联样式与 Tailwind） | 旧 `gab/web/` 由 `check_frontend.py --strict` 强制校验；新 `frontend/` 遵循 `frontend/DESIGN_MAPPING.md` |
