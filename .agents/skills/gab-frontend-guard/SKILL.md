---
name: gab-frontend-guard
description: Use this skill whenever modifying or adding frontend UI in GameAutomationBox (gab/web/index.html, styles.css, tokens.css, or js/) to verify ES Module syntax, Design Token usage, and zero-inline-style compliance.
---

# GAB 前端规范与样式守卫 (Frontend Guard)

在修改或新增任何 `gab/web/` 前端代码后、向用户交付前，必须执行本技能的校验流程，确保界面严格符合 [`AGENTS.md`](../../../AGENTS.md) 第 2 节规范。

## 执行检查脚本

运行以下命令校验所有 ES Module 语法与当前 `git diff` 增量前端规范：

```powershell
# 增量校验（日常提交）
py .agents/skills/gab-frontend-guard/scripts/check_frontend.py

# 全量严格校验（CI 与全局审计，阻断任何存量静态内联样式）
py .agents/skills/gab-frontend-guard/scripts/check_frontend.py --strict
```

脚本会自动拦截以下违规项：
1. **ES Module 语法错误**（基于 `node --input-type=module --check` 扫描 `gab/web/js/**/*.js`）；
2. **静态内联样式**：在 `.html` 或 `.js` 模板中新增静态 `style="..."`（非 `${...}` 动态绑定），应收敛到 `gab/web/styles.css`；
3. **裸字体定义**：新增 `font-family: monospace` 等硬编码字体，应改用 `var(--font-mono)` 或 `var(--font-sans)`；
4. **修改废弃文件**：误改已废弃的 `gab/web/app.js`；
5. **缓存版本提醒**：修改 `styles.css` / `tokens.css` / `js/` 时提醒同步更新 `index.html` 的 `?v=` 查询参数。

## 人工复核清单 (Visual Checklist)

- 新增列表/下拉选项禁止使用 `.btn` 实心按钮堆砌，应参考 `.gab-select-option` / `.emu-pkg-item` 采用扁平无边框 + `hover` 高亮。
- 状态提示优先使用 6px 圆点或 `--c-active-soft` 等柔和微标签，禁止大面积高饱和色块或多余边框。
- **容器外框嵌套上限（`<= 2` 层）**：带边框与底色的容器只允许到「主卡片（`.collapsible-card`/`.card`）→ 子折叠区（`.collapsible-sub`）」，其内部（第 3 层及以下）严禁继续嵌套带边框圆角的盒子，须改用 `border-top` 分隔线、留白与轻标题划分区块。
- **字号与控件高度契约**：统一使用 `tokens.css` 的 `--fs-2xs/xs/sm/base/md/lg`（`10.5/11/12/13/14/15.5px`），同行表单控件高度遵循 `--control-h-sm (28px)` / `--control-h-md (32px)` / `--control-h-lg (36px)`；双列同排表单采用「上标签 + 下控件」。
- 修改 WebSocket / API 状态同步逻辑（如 `api.js`）时，必须先核对 `gab/api/server.py` 与 `gab/services/runner.py` 实际发送的事件名与数据结构，直接替换失配分支，禁止在错误逻辑上叠加定时轮询或假状态补丁。

