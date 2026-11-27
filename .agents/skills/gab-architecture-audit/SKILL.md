---
name: gab-architecture-audit
description: Use this skill after completing a feature/issue, before merging large refactors, when files grow oversized, or before a release to run local or global architecture, doc-parity, dead-asset, and security hygiene audits in GameAutomationBox (GAB).
---

# GAB 架构健康度与防腐审计 (Architecture & Anti-Rot Audit)

用于从源头遏制 Vibe Coding 迭代过程中的“屎山堆积”、死代码残留、文档与源码脱节以及安全/规范回退。

## 何时触发（进度驱动）

1. **局部快速审计（`--scope local`）**：
   - 每次完成单个 Issue、合并 Worktree 前，或修改核心模块后执行。
   - 检查本次变更集是否引入新废弃资产、`.bat` 非 ASCII 字符、`shell=True` 风险、超大文件膨胀或缺失 `AGENTS.md` 地图同步提醒。
2. **全局深度审计（`--scope global`）**：
   - 每完成 **3~5 个 Issue**、执行跨模块重构后，或执行 **`/release` 发版前**（`gab-release-workflow`）必须执行一次。
   - 全面体检模块行数阈值、存量静态内联样式债务、Python 依赖清单对齐度、5 处版本号一致性、文档失效链接、以及 Tauri 原生桌面壳二进制新鲜度。

## 执行命令

```powershell
# 局部增量审计（日常开发/Issue 收尾）
py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope local

# 全局仓库审计（里程碑/重构收尾/发版前）
py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope global

# CI 门禁模式（忽略本地未构建产物提示，仅针对硬红线阻断）
py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope global --ci
```

## 审计红线与处置原则

- **硬阻断项（Error）**：
  1. 存在已废弃的旧资产（如 `gab/web/app.js`、Tailwind 残留文件）；
  2. `.bat` / `.cmd` 脚本出现任何非 ASCII 字符；
  3. 五处版本号（`package.json`、`pyproject.toml`、`Cargo.toml`、`tauri.conf.json`、`index.html`）不一致；
  4. `AGENTS.md` 第 1 节相对路径链接失效；
  5. `gab/` 中引入了未在 `pyproject.toml` 声明的第三方 Python 依赖。
- **架构债务告警（Warning）**：
  1. 单文件代码超过 `800` 行（提示关注）或 `1200` 行（建议拆分子模块）；
  2. 前端存量静态 `style="..."` 数量未清零；
  3. 后端存在 `shell=True` 子进程调用；
  4. 本地 `src-tauri/` 源码修改时间晚于 `bin/GameAutomationBox.exe`。

发现 Warning 持续增长时，应优先新建专项重构 Issue 并切出独立 Worktree 治理，而非继续向大文件叠加补丁。
