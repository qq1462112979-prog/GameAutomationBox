---
name: gab-release-workflow
description: >-
  Use this skill when the user asks to develop a new iteration, close an issue,
  bump project version numbers, package a portable release, tag a version,
  or publish a GitHub Release for GameAutomationBox (GAB).
---

# GameAutomationBox (GAB) 开发与发版全流程 SOP

执行 GAB 项目的迭代开发、版本定版、打包或发布时，严格按以下步骤推进，确保开发环境与日常生产环境完全隔离。配套速查手册见 [`docs/WORKFLOW_GUIDE.md`](../../../docs/WORKFLOW_GUIDE.md)。

## 1. 迭代与 Issue 闭环

1. 若用户基于 GitHub Issue 修复缺陷或新增特性，确认目标 Issue 编号（如 `#3`）。
2. 代码修改遵循根目录 `AGENTS.md` 中的所有架构与界面红线。
3. 提交修复时，在 commit message 中包含 `Fix #<编号>` 或 `Close #<编号>`，推送后由 GitHub 自动关闭关联 Issue。

## 2. 发版前版本号同步（5 处单一事实源）

发版前按语义化版本 `X.Y.Z`（修订 `+0.0.1` / 新功能 `+0.1.0` / 大版本 `+1.0.0`）运行 `py scripts/bump_version.py X.Y.Z`（可加 `--dry-run` 预览，或 `--commit --tag` 一键提交并打标），自动同步以下 5 处版本号：

1. `package.json` 中的 `"version"`
2. `pyproject.toml` 中的 `version`
3. `src-tauri/Cargo.toml` 中的 `version`
4. `src-tauri/tauri.conf.json` 中的 `"version"`
5. `gab/web/index.html` 顶栏徽章（如 `v0.1.1`）

同时在 `CHANGELOG.md` 顶部补充本版本核心变更摘要。

## 3. 打包前检查与隔离确认

1. 检查 `git status -s`，确保 `dist/`、`build/`、`data/` 下私人运行时配置不会被意外提交。
2. 若本轮迭代涉及模块增删、拆分或目录调整，确认根目录 `AGENTS.md` 第 1 节代码地图已同步更新。
3. 运行后端编译、单元测试与全局架构审计套件：
   `py -m compileall -q gab run_gab.py tests && py -m unittest discover -s tests -v && py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope global`
4. 运行前端全量 ES Module 语法与样式规范检查：
   `py .agents/skills/gab-frontend-guard/scripts/check_frontend.py --strict`
5. 若改动了 `src-tauri/` Rust 源码，须通过 `py scripts/build_desktop.py` 重编桌面壳（内置 MinGW/ASCII 路径探测，勿直接裸跑无探测的 `cargo` 命令）。

## 4. Commit、Tag、打包与 GitHub Release 发布

1. **提交定版代码并推送主分支**：
   ```bash
   git add <变更文件>
   git commit -m "发布 vX.Y.Z: <简要说明>"
   git push origin main
   ```
2. **创建附注版本标签并推送**：
   ```bash
   git tag -a vX.Y.Z -m "GameAutomationBox vX.Y.Z"
   git push origin vX.Y.Z
   ```
3. **核验远端 GitHub Actions CI 全绿**：
   推送后运行 `gh run list --limit 3`（或 `gh run watch <run_id>`），确认 `python-and-frontend-checks`（含 Ruff、Pyrefly、单测、E2E）、`tauri-rust-check` 与 `launcher-rust-test` 均已 `success`。
4. **构建绿色便携封装版（默认 `--onedir --noconsole --uac-admin`）**：
   ```bash
   py scripts/build_release.py --zip
   ```
   产物输出至 `dist/GameAutomationBox_vX.Y.Z/` 与 `dist/GameAutomationBox_vX.Y.Z.zip`。
5. **上架 GitHub Release**：
   ```bash
   gh release create vX.Y.Z "dist/GameAutomationBox_vX.Y.Z.zip" --title "GameAutomationBox vX.Y.Z" --notes "<更新说明>"
   ```

## 5. 日常使用迁移提醒

提醒用户将 `dist/GameAutomationBox_vX.Y.Z/` 复制到独立目录运行，如需保留历史配置，仅复制 `data/gab_config.json` 即可，勿将开发仓库直接作为日常挂机目录。

