# GAB 迭代进展与工程红线看板 (PROGRESS)

> 当前版本基线：`v0.7.3`（2026-12-22）。本文件为滚动状态板，详细变更见 [`CHANGELOG.md`](../CHANGELOG.md)，产品边界见 [`PRD.md`](./PRD.md)。

## 1. 当前交付状态（v0.7.3）

| 领域 | 状态 | 说明 |
| :--- | :--- | :--- |
| 声明式适配器体系 | 已稳定 | 7 大契约维度、YAML 覆盖层、目录探测草稿与 CLI 参数实测核实红线 |
| 两级模型与非破坏性沙盒 | 已稳定 | `GameEntry -> ToolConfig`、`task_overrides` 快照覆写与 `finally` 还原、同目录互斥锁 |
| Watchdog 闭环 | 已稳定 | `Monitor -> Judge -> Action`，stdout 完整闭环，外部日志选填 |
| 多周期定时调度 | 已稳定 | `daily` / `weekly` / `interval` / `monthly` / `once`，同步 Windows 任务计划 `\GAB` 目录 |
| PC / 模拟器窗口控制 | 已稳定 | 引擎指纹与窗口参数注入、多品牌模拟器驱动与冷启动分辨率同步 |
| 系统托盘与远程 PWA | 已稳定 | 托盘保活、配对码/口令鉴权、`/m` 移动端与二维码配对 |
| 版本根启动器与自更新 | 已稳定 | `versions/vX.Y.Z/` + `current.txt` 无锁切换、校验摘要、旧版本自动清理 |
| 本地 `tools/` 发现导入 | 已稳定 | 启动摘要探测、批量导入弹窗重做、便携相对路径规范化 |
| 开源仓库与文档卫生 | 已稳定 | 根目录文档白名单、LICENSE、个人路径禁令与 `audit_repo.py` 自动守卫 |

## 2. 活跃优先级（下一迭代候选）

1. **Frontend Refactor Phase 0（Vercel × Optical Lens v3.0）**：搭建 `frontend/`（Vite 6 + React 19 + TypeScript + Tailwind v4）+ 内置底座 `frontend/src/optical/`（上游 `@optical-lens/template v3.0.0`）+ OpenAPI TS codegen + FastAPI `/next` 预览路由；旧原生前端 `gab/web/` 冻结为 bugfix-only；Issue `#45` / `#46` / `#47` 并入新前端里程碑实施，不再在旧 DOM 栈重复投入。
2. **P0 Notification Hook & Adapter Ecosystem**：在调度终局与 Watchdog 节点补齐通用通知推送出口；扩展经实测核实的 `specs/*.yml` 适配器生态，保持内核零特判。
3. **可观测性与诊断**：持续增强日志脱敏、异常归因与运行历史追溯体验。
4. **测试覆盖**：围绕新服务 / 新路由补充隔离型单元测试与 Playwright 冒烟用例，保持 CI 全绿。
5. **文档同步**：模块增删、拆分或目录调整时同步更新根目录 `AGENTS.md` 第 1 节代码地图与相关文档。

## 3. 不可逆工程铁律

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
| 10 | 前端双轨过渡：旧 `gab/web/` 冻结维护（仅 bugfix，继续遵守原生 ES Modules + `tokens.css`、禁止静态内联样式与 Tailwind）；新 `frontend/` 采用 `Vercel × Optical Lens v3.0` + React + TS + Tailwind v4，构建产物输出至 `gab/web/dist/`（`/next` 预览） | 旧 `gab/web/` 由 `check_frontend.py --strict` 强制校验；新 `frontend/` 遵循 `frontend/DESIGN_MAPPING.md` |
