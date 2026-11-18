---
name: gab-issue-workflow
description: >-
  Use this skill when creating, scoping, verifying, or closing a GitHub Issue
  in GameAutomationBox (GAB), especially before acting on older open issues
  whose file paths, symbols, or assumptions may have drifted from current main.
---

# GAB GitHub Issue 全周期工作流 (Issue Workflow & Stale-Check)

Issue 是开发协作的索引与验收锚点，但**历史 Issue 只反映立项当时的代码快照**。在 GAB 中立项、接单、复核与闭环均遵循以下 SOP。

## 1. 立项与去重 (Scope & Align)

1. 接到新需求或故障反馈时，先检索存量未关闭单据，避免重复建单：
   ```powershell
   gh issue list --state open --limit 30
   ```
2. 若无匹配单据，先建单明确「背景根因 + 涉及层级 + 可验证验收标准」再动手编码（可用 `gh issue create`）。

## 2. 旧 Issue 开工前四步复核门禁 (Stale-Issue Verification Gate)

**严禁直接把早期 Issue 正文当成“施工图纸”。** 正式改代码前，必须对照当前 `main` 主干源码完成以下 4 项核查：

1. **路径与符号漂移校验**：
   - 使用 `Select-String` 或文件读取核实 Issue 点名的文件路径、路由、函数、前端模块是否已被重构或拆解。
   - 典型历史演进参考：`gab/api/server.py` 业务路由已拆至 `gab/api/routers/*.py`；旧 `tools.js` 已拆为 `tools_cockpit.js`、`tool_cards.js`、`tool_actions.js`、`tool_modals.js`、`tool_config.js`；原大文件行数统计也可能已大幅变动。
2. **现状复现与覆盖检查**：
   - 验证缺陷或需求缺口在当前最新主干上是否仍然成立，是否已在其他提交或关联 Issue 中被部分修复、迁移或改变了触发路径。
3. **现行架构契约校验**：
   - 对照根目录 `AGENTS.md` 重判原定方案是否仍符合当前规范：严格两级管理（`GameEntry -> ToolConfig`）、卡片预设完整性（`ToolConfig` 自包含参数与非破坏性 `task_overrides` + 同 `root_dir` 并发互斥）、适配器零特判与单一事实源。
4. **先刷新契约再写码**：
   - 若发现文件定位过时、指标变化或技术方案需要修正，先用 `gh issue edit <N>` / `gh issue comment <N>` 更新事实与新方案并对齐验收标准，再动手改代码。
   - 若确认需求已完全被现状覆盖或失效，附上代码依据并直接关闭该 Issue，禁止重复实现。

## 3. 实施、验证与闭环 (Implement, Verify & Close)

1. **并行隔离**：多窗口并行推进不同 Issue 时，使用全局 `git-worktree-workflow` 按「一窗口一目录一分支」隔离改造。
2. **根因修复**：直改问题源头，同步清理失效分支，补充/更新 `tests/` 独立单测。
3. **收尾校验**：
   - 后端编译与单测：`py -m compileall -q gab run_gab.py tests && py -m unittest discover -s tests -v`
   - 若修改 `gab/web/`：运行 `gab-frontend-guard`（`check_frontend.py`）并更新 `?v=` 缓存参数
   - 本地架构审计：`py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope local`（若涉及模块增删/拆分，同步更新 `AGENTS.md` 第 1 节）
4. **精确提交与自动关单**：
   - 先查 `git status -s`，只 `git add <本任务精确文件>`（禁止 `git add -A` 误吞无关改动）。
   - Commit Message 附带 `Close #N` 或 `Fix #N` 并 `git push origin main`，确认对应 Issue 状态变为 `CLOSED`。阶段性统一发版请切换至 `gab-release-workflow`。

