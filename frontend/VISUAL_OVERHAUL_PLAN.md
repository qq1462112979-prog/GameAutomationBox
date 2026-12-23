# GAB 新前端（React / Vite）静态视觉与排版重塑 · 工程交接执行手册

> 本文档是可直接投递给全新对话窗口的**自包含施工规格**。目标：在不改动 `frontend/src/optical/` vendored 基础层的前提下，把新前端（`frontend/`，Vercel × Optical Lens v3.0 外壳）的**静态视觉语言、色阶、边框、语义色、字阶与各模块信息架构**系统性校准到原版 `gab/web/` 的工程可读性水准，并保留 4D 主题与现有功能契约。

---

## 1. 交接背景与仓库当前基线

### 1.1 Git 基线

- 当前分支：`main`
- 最新本地提交：`552c902`（**尚未 `git push`**，不要擅自推送）
- 工作区已有 1 个未提交改动（本轮收尾必须一并纳入提交）：

### 1.2 已完成：动态焦点特效全局屏蔽（`frontend/src/styles/app.css` L229–L301 追加）

该段为 **unlayered（无 `@layer`）覆盖规则**，优先级高于 `@layer` 内的 vendored 样式，已全局取消所有干扰阅读的动态焦点效果：

| 被取消的动态效果 | vendored 来源 | `app.css` 覆盖方式 |
| --- | --- | --- |
| `.optical-luma-list` / `.optical-luma-item` 悬停/选中时兄弟项 `opacity: 0.36` 压暗 | `optical-tokens.css` | 强制 `opacity: 1 !important`，仅保留当前悬停行 `--opt-surface-hover` 轻底色 |
| `.optical-table` 悬停行时兄弟行/单元格压暗 | `optical-tokens.css`（`.optical-table:has(tbody tr:hover) ...`） | 行/单元格 `opacity: 1 !important`，保留原生悬停背景 |
| `.optical-dof-grid` / `.optical-dof-card` / `.optical-dof-item` 景深模糊与压暗 | `optical-tokens.css` | `opacity: 1` / `filter: none` / `transform: none` |
| `.optical-prism` / `.prism-focus-within` / `.prism-hover` / `.prism-active` 的 `::before` / `::after` 动态追踪色散聚光与旋转流光 | `optical-tokens.css` | `content: none` + `display: none` + `animation: none` |
| `.optical-ca-text` 悬停青红文字色散 | `optical-tokens.css` | `text-shadow: none` |

该改动已通过 `tsc --noEmit`（`npm --prefix frontend run typecheck`）与 `vite build`（`npm --prefix frontend run build`），并已重建 `gab/web/dist/`。

### 1.3 尚未解决的静态视觉差距

新端对比原版 `gab/web/`（`gab/web/tokens.css` + `gab/web/styles.css`），仍明显落后：

1. **全局色阶分离不足**：OLED 基底为纯黑 `#000000` / `#0b0b0d` / `#121215` / `#1a1a1f`，层级差过小，卡片“浮不起来”。
2. **零边框导致轮廓丢失**：卡片/输入/分区边界全靠细微明度差，长时阅读定位困难。
3. **语义色体系缺失**：状态色、按钮色、徽章色混用（纯白主按钮刺眼、绿/蓝/红/黄分工不清）。
4. **主按钮眩光**：`.optical-btn-primary` 为纯白底黑字（`--opt-btn-primary-bg: #ffffff`），多卡并排时形成大片白块。
5. **字阶与对比度偏低**：大量 `text-[10px]` / `text-[11px]` 与暗灰次级文本（`#b4b4bc` / `#8f8f99`），桌面端费眼。
6. **模块信息架构冗余**：重复的“添加脚本 / 新建脚本卡”“添加步骤 ×2”“Windows 同步 + Win 托管”“已停用”胶囊、默认展开的 `Command:` 原始日志黑框、`01–05` 英文序号副标等。

本手册后续各节即为系统性重塑的完整施工规格。

---

## 2. 强制工程红线（新对话必须严格遵守）

1. **禁止修改 `frontend/src/optical/` 底层文件**
   - 该目录为 vendored `@optical-lens/template v3.0.0` 基础层，**不得修改其中任何文件**。
   - 所有色阶、边框、圆角、按钮、字体覆盖统一写在 `frontend/src/styles/app.css`（利用无层级规则或 `html[data-theme="..."]` 覆盖 `--opt-*` 变量）以及上层业务组件中。
   - 完成后同步更新 `frontend/DESIGN_MAPPING.md`（见 Wave 5）。
   - 已知 vendored 关键字：`frontend/src/optical/core/optical-tokens.css`、`frontend/src/optical/core/tailwind-theme.css`、`frontend/src/optical/core/optical-engine.ts`。

2. **禁止使用无效 Tailwind Token**
   - 仅允许使用 `frontend/src/optical/core/tailwind-theme.css` 已映射的有效 Token：
     - 表面：`bg-canvas`、`bg-surface-1`、`bg-surface-2`、`bg-surface-3`
     - 文本：`text-ink-primary`、`text-ink-secondary`、`text-ink-muted`、`text-ink-subtle`
     - 边框：`border-divider`
     - 强调：`bg-accent-bg`、`text-accent-fg`、`border-accent-fg`
     - 状态：`text-status-info`、`text-status-success`、`text-status-warning`、`text-status-danger`
     - 以及 `app.css` 新增的 `--gab-*` / `.gab-*` 语义变量与类（见第 4 节）。
   - **严禁出现** `bg-surface-0`、`bg-surface-hover`、`border-border-subtle`、`text-text-*` 等无效类名；也不要在组件里堆叠任意值色号（如 `bg-[#141b2c]`），统一走 Token 或 `.gab-*` 语义类。
   - 每次改动后可用 grep 自检：`Select-String -Path frontend/src -Pattern 'bg-surface-0|bg-surface-hover|border-border-|text-text-'`。

3. **严禁调用 `browser` 子代理做视觉验收**
   - 用户明确指示：不要使用 `browser` 子代理验收或截图。
   - 统一用静态检查、Vitest、E2E 冒烟、`tsc` 与生产构建验证（命令见第 6 节）。

4. **Git 安全红线**
   - 提交必须按精确文件路径 `git add <files>`；**禁止 `git add -A` / `git add .`**。
   - **不要擅自 `git push`**。
   - 禁止 `git commit` 之外的破坏性 git 操作（`reset --hard`、`checkout -- .`、`clean -fd` 等）。

5. **仓库文档与路径卫生**
   - 不新增根目录 `.md`（本任务仅允许新建 `frontend/VISUAL_OVERHAUL_PLAN.md`，以及必要的既有文件修改）。
   - 任何被跟踪文档、代码、注释内**不得写入本地绝对路径**（如盘符路径或用户主目录路径），一律使用仓库相对正斜杠路径。
   - 收尾前必须通过 `py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope local`（0 error）。

---

## 3. 已确认的设计决策（静态视觉 + Issue #46 三层架构）

> 以下 5 项设计决策均已确认，直接按此执行。

### 决策 1：默认暗色基底取向

- **推荐默认**：在 `frontend/src/styles/app.css` 中把默认暗色主题（`html[data-theme="oled"]`，并同步覆盖 `frontend/index.html` 中 `<meta name="theme-color">` 为 `#0b0f19` 与 `main.tsx` 默认主题）校准为 **原版冷蓝灰高可读工程暗色阶梯 + 1px 细描边**：
  - Z0 画布 `#0b0f19`、Z1 `#0f172a`、Z2 `#141b2c`、Z3 `#1a2438`、Hover `#1f293d`、输入凹槽 `#080c16`、终端槽 `#070a10`；
  - 边框 `#1e293b` / `#273549` / `#334155`；
  - 保留设置页 4 套主题（`oled` / `white` / `deep-cyan` / `eclipse-red`）全部可切换，并统一补齐三套非默认主题的边框与对比度兜底，确保切主题不穿帮。
- **备选**：保留纯黑 `#000000` 画布，仅拉亮 `surface-1/2/3` 并在卡片/输入上加 1px 描边。

> 实施说明：既然 `data-theme` 取值仍保留 `oled`，可以继续复用该属性名作为“默认工程暗色”，仅覆盖其色值；无需重命名枚举值，避免破坏 `optical-engine.ts` 与 localStorage 兼容性。

### 决策 2：设置页 4D Theme Lab 中的 Prism / Ambient 开关

- **现状锚点**：
  - `frontend/src/components/settings/GeneralSettingsTab.tsx`（约 L1142–L1171）仍暴露 `APO 色散`（写 `prism`）与 `环境光晕`（写 `ambient`）两个开关；但 `prism` 的动态聚光已被 `app.css` 屏蔽成 no-op，保留开关会误导用户。
  - `frontend/index.html`（L12–L45）内联防 FOUC 脚本默认 `prism: "on"`。
  - `frontend/src/main.tsx`（L8–L13）`GAB_OPTICAL_DEFAULTS` 默认 `prism: "on"`。
  - `frontend/src/optical/core/optical-engine.ts` 在 `prism !== "apo"` 时会挂 pointermove/rAF 追踪（多余性能开销）。
- **推荐默认**：
  1. 将 `frontend/index.html` 与 `frontend/src/main.tsx` 的默认 `prism` 改为 `"apo"`（消除无意义 rAF 追踪）；
  2. 在设置页隐藏/移除已停用的「APO 色散 / Prism」与「环境光晕 / Ambient」开关（连同 `OnOffChoice` 等不再使用的局部类型/常量一并清理，避免 TS 未使用报错）；
  3. 仅保留真正生效的选项：「主题配色」「字体」「减弱动态效果（界面动效）」「界面密度」「终端字号」。
  4. 对 localStorage 中既有的 `prism: "on"` 旧配置：由 `app.css` 屏蔽规则兜底即可，不必强制迁移；`Prism`/`Ambient` 的 HTML 属性仍由 provider 写入，保持引擎兼容。

### 决策 3（Issue #46）：三层对象边界与零破坏 Tools Manager

- **Game（游戏入口）**：游戏入口与进程监控，默认启停/窗口收进编辑游戏弹窗。
- **Tool（工具本体）**：工具本体共享事实源：`root_dir` 结合 `tools/` 与自定义路径、适配器、CLI/GUI 路径、WebUI、updater 统一更新与兄弟同步。
- **Process（流程卡）**：归属工具子级，承载启动参数、执行模式覆盖、模拟器索引覆盖、外部日志、内部任务/黑盒预设、Watchdog 及启停/窗口覆写。
- **零破坏实现**：底层保留 `ToolConfig` 数组与既有 id 保证队列/定时/历史/快照零破坏；新增轻量 `gab/services/tool_manager.py` 按规范化 `root_dir` 聚合管理，并接管 `updater.py` 兄弟同步与去重探测。

### 决策 4（Issue #46）：窗口控制与启停策略归属（综合方案）

- 采用「游戏默认兜底 + 流程级可选覆写」：
  - 后端 `GameEntry` 保留 `process_policy`、`policy_custom_config`、`window_control`；
  - `ToolConfig` 新增 `process_policy_override`、`policy_custom_config_override`、`window_control_override`（`None` 时继承游戏默认）；
  - 前端脚本库主面板彻底移除游戏卡下的「起停规则」「窗口控制」折叠区（收进 `GameModal` 编辑弹窗），并在流程配置页提供「跟随游戏默认 / 本流程独立覆写」配置面板。

### 决策 5（Issue #46）：工具卡展开与流程配置页交互形态

- 工具卡展开后仅展示该工具下属的**流程卡列表**（不再展示 5 个厚重折叠表单；工具本体信息/路径/适配器/更新收进工具卡头与 `ToolSettingsModal`）。
- 点击单条流程卡后，主工作区下钻切换至二级**流程配置页（`ProcessDetailView`）**，顶部面包屑返回，清晰分栏承载启动参数、脚本内部任务/黑盒配置、Watchdog 及启停/窗口覆写。

---

## 4. 全局静态视觉系统重构方案（Wave 1：Tokens / 边框 / 语义色 / 字体 / 圆角）

### 4.0 三方对比表：现状 vs 原版 vs 目标

| 维度 / 变量 | 当前 `optical-tokens.css`（`data-theme="oled"`） | 原版 `gab/web/tokens.css` | 目标：`app.css` 中 GAB 覆盖值（`html[data-theme="oled"]`） |
| --- | --- | --- | --- |
| 画布 Z0 | `--opt-canvas: #000000` | `--bg-base: #0b0f19` | `--opt-canvas: #0b0f19` |
| 侧栏/区块底 Z1 | `--opt-surface-1: #0b0b0d` | `--bg-surface: #0f172a` | `--opt-surface-1: #0f172a` |
| 主卡片 Z2 | `--opt-surface-2: #121215` | `--bg-card: #141b2c` | `--opt-surface-2: #141b2c` |
| 抬升/子项 Z3 | `--opt-surface-3: #1a1a1f` | `--bg-card-elevated: #1c2438` / `--bg-card-alt: #1a2338` | `--opt-surface-3: #1a2438` |
| 悬停 Hover | `--opt-surface-hover: rgba(255,255,255,0.055)` | `--bg-card-hover: #1f293d` | `--opt-surface-hover: #1f293d` |
| 输入凹槽 | （无独立槽色，沿用 surface-3） | `--bg-input: #080c16` | 新增 `--gab-input-bg: #080c16`（并可用于输入控件） |
| 终端槽 | （无） | `--bg-terminal: #070a10` | 新增 `--gab-terminal-bg: #070a10` |
| 细边框 | 无边框策略；`--opt-divider: rgba(255,255,255,0.075)` | `#1e293b` / `#273549` / `#334155` | `--opt-divider: #1e293b`；新增 `--gab-border: #1e293b`、`--gab-border-hover: #273549`、`--gab-border-strong: #334155` |
| 主文本 | `--opt-text-primary: #ffffff` | `#f1f5f9` | `--opt-text-primary: #f1f5f9`（纯白仅用于数字/强标题） |
| 次级文本 | `--opt-text-secondary: #b4b4bc` | `#cbd5e1` | `--opt-text-secondary: #cbd5e1` |
| 弱化文本 | `--opt-text-muted: #8f8f99` | `#94a3b8` | `--opt-text-muted: #94a3b8` |
| Subtle 文本 | `--opt-text-subtle: #878791` | `#64748b` | `--opt-text-subtle: #64748b` |
| 主强调色 | `--opt-accent-fg: #3291ff` / `--opt-accent-bg: rgba(0,112,243,0.18)` | `--c-primary: #3b82f6` / `--c-primary-hover: #2563eb` / soft `rgba(59,130,246,0.14)` | `--opt-accent-fg: #3b82f6`（文本场景用 `#60a5fa`/`#93c5fd` 提亮）；`--opt-accent-bg: rgba(59,130,246,0.14)`；新增 `--gab-primary: #3b82f6`、`--gab-primary-hover: #2563eb`、`--gab-primary-soft: rgba(59,130,246,0.14)`、`--gab-primary-border: rgba(59,130,246,0.35)` |
| 成功/激活 | `--opt-status-success: #34d399`；无自动态 | `--c-active: #10b981` / text `#34d399` / soft `rgba(16,185,129,0.14)` | `--gab-success: #10b981`、`--gab-success-fg: #34d399`、`--gab-success-soft: rgba(16,185,129,0.14)`、`--gab-success-border: rgba(16,185,129,0.35)`；`--opt-status-success: #10b981`（小字用 `#34d399`） |
| 危险 | `--opt-status-danger: #fb7185` | `--c-danger: #ef4444` / text `#fca5a5` / soft `rgba(239,68,68,0.14)` | `--gab-danger: #ef4444`、`--gab-danger-fg: #f87171`、`--gab-danger-soft: rgba(239,68,68,0.12)`、`--gab-danger-border: rgba(239,68,68,0.35)`；`--opt-status-danger: #ef4444` |
| 警告 | `--opt-status-warning: #fbbf24` | `--c-warn: #f59e0b` / text `#fbbf24` / soft `rgba(245,158,11,0.14)` | `--gab-warning: #f59e0b`、`--gab-warning-fg: #fbbf24`、`--gab-warning-soft: rgba(245,158,11,0.14)`、`--gab-warning-border: rgba(245,158,11,0.35)`；`--opt-status-warning: #f59e0b` |
| 信息 | `--opt-status-info: #38bdf8` | `--c-info: #38bdf8` | 保留 `#38bdf8` |
| 主按钮 | `--opt-btn-primary-bg: #ffffff` / fg `#000000` / hover `#d4d4d8` | `.btn-primary` 强调蓝 `#3b82f6` + 白字，hover `#2563eb` | `--opt-btn-primary-bg: #3b82f6`、`--opt-btn-primary-fg: #ffffff`、`--opt-btn-primary-hover: #2563eb` |
| Tonal 按钮 | `--opt-btn-tonal-bg: #121215` / hover `#1c1c21` | `--c-neutral-btn: #1e2636` / hover `#283246` | `--opt-btn-tonal-bg: #1e2636`、`--opt-btn-tonal-hover: #283246` |
| 圆角 | `sm 8px / md 12px / lg 16px / xl 20px` | `lg 8px / md 6px / sm 4px` | 保持 `--opt-radius-*` 供 vendored 组件使用；新增 `--gab-radius-sm: 6px`、`--gab-radius-md: 8px`、`--gab-radius-lg: 12px`（业务层用 `rounded-md` 6px / `rounded-lg` 8px / `rounded-xl` 12px 对齐） |
| 字体 | `Geist Variable` / `Geist Mono Variable`（中文仅回退到 `PingFang SC` 等，缺少 Windows 明确中文优先项） | `Noto Sans SC` / `Microsoft YaHei` 优先；等宽 `Cascadia Code` / `JetBrains Mono` | 在 `app.css` 中重新声明 `--opt-font-sans` 与 `--opt-font-mono`（见 4.3） |
| 阴影 | 无卡片阴影 Token | `--shadow-card: 0 2px 10px rgba(0,0,0,0.24)` | 新增 `--gab-shadow-card`、`--gab-shadow-popover` |

> 注意：以上写入 `app.css` 的变量必须放在 `@layer` 之外（或使用 `!important` 无法用于变量，因此依赖 unlayered 规则在层叠顺序上高于 `@layer base`），并核对 `optical-tokens.css` 中主题选择器为 `html[data-theme="oled"]`（同权重时后加载的 `app.css` 胜出）。

### 4.1 表面阶梯与 1px 克制边框

**4.1.1 变量与默认主题覆写**

在 `frontend/src/styles/app.css` 末尾追加独立分区（建议标题：`GAB Static Visual System Overrides (unlayered)`），对 `html[data-theme="oled"]` 覆写：

```css
html[data-theme="oled"] {
  --opt-canvas: #0b0f19;
  --opt-surface-1: #0f172a;
  --opt-surface-2: #141b2c;
  --opt-surface-3: #1a2438;
  --opt-surface-hover: #1f293d;
  --opt-divider: #1e293b;
  --opt-text-primary: #f1f5f9;
  --opt-text-secondary: #cbd5e1;
  --opt-text-muted: #94a3b8;
  --opt-text-subtle: #64748b;
  --opt-accent-bg: rgba(59, 130, 246, 0.14);
  --opt-accent-fg: #3b82f6;
  --opt-status-info: #38bdf8;
  --opt-status-success: #10b981;
  --opt-status-warning: #f59e0b;
  --opt-status-danger: #ef4444;
  --opt-btn-primary-bg: #3b82f6;
  --opt-btn-primary-fg: #ffffff;
  --opt-btn-primary-hover: #2563eb;
  --opt-btn-tonal-bg: #1e2636;
  --opt-btn-tonal-hover: #283246;
}
```

并在 `:root` 定义 GAB 语义变量（全主题可用，非默认主题在各自选择器内覆盖）：

```css
:root {
  --gab-input-bg: #080c16;
  --gab-terminal-bg: #070a10;
  --gab-border: #1e293b;
  --gab-border-hover: #273549;
  --gab-border-strong: #334155;
  --gab-primary: #3b82f6;
  --gab-primary-hover: #2563eb;
  --gab-primary-fg: #ffffff;
  --gab-primary-soft: rgba(59, 130, 246, 0.14);
  --gab-primary-border: rgba(59, 130, 246, 0.35);
  --gab-success: #10b981;
  --gab-success-fg: #34d399;
  --gab-success-soft: rgba(16, 185, 129, 0.14);
  --gab-success-border: rgba(16, 185, 129, 0.35);
  --gab-danger: #ef4444;
  --gab-danger-fg: #f87171;
  --gab-danger-soft: rgba(239, 68, 68, 0.12);
  --gab-danger-border: rgba(239, 68, 68, 0.35);
  --gab-warning: #f59e0b;
  --gab-warning-fg: #fbbf24;
  --gab-warning-soft: rgba(245, 158, 11, 0.14);
  --gab-warning-border: rgba(245, 158, 11, 0.35);
  --gab-info: #38bdf8;
  --gab-info-soft: rgba(56, 189, 248, 0.14);
  --gab-radius-sm: 6px;
  --gab-radius-md: 8px;
  --gab-radius-lg: 12px;
  --gab-shadow-card: 0 2px 10px rgba(0, 0, 0, 0.24);
  --gab-focus-ring: 0 0 0 2px rgba(59, 130, 246, 0.42);
}
```

**4.1.2 1px 边框策略**

- 主卡片（Z2，`bg-surface-2`）：`border: 1px solid var(--gab-border)`；圆角 `12px`（`rounded-xl`）。
- 抬升/悬浮/子项/输入（Z3，`bg-surface-3`）：`border: 1px solid var(--gab-border-hover)`；hover 可提升到 `--gab-border-strong`。
- 数据表：表头下方 `1px solid var(--gab-border)`，行间 `1px solid rgba(148,163,184,0.12)`（或 `var(--opt-divider)`）；悬停行背景 `#1f293d`；**不做兄弟行压暗**。
- 输入/下拉/文本域：统一 `background: var(--gab-input-bg)` + `1px solid var(--gab-border)`；focus 使用 `border-color: var(--gab-primary)` + `box-shadow: var(--gab-focus-ring)`。
- **容器嵌套红线（≤ 2 层带框容器）**：主卡片（`.card` / `rounded-xl border`）→ 子折叠区（`CollapsibleSection` 容器带 1px 边）为最多带框层级；第 3 层及以下（如折叠区内部行、子面板、抽屉内部）**严禁再套带框卡片**，统一改用水平分隔线（`border-t border-divider`）、留白与标题层级区分。
- 可提供工具类（`app.css` unlayered）：
  - `.gab-card { background: var(--opt-surface-2); border: 1px solid var(--gab-border); border-radius: var(--gab-radius-lg); box-shadow: var(--gab-shadow-card); }`
  - `.gab-subpanel { background: var(--opt-surface-3); border: 1px solid var(--gab-border-hover); border-radius: var(--gab-radius-md); }`
  - `.gab-inset { background: var(--gab-input-bg); border: 1px solid var(--gab-border); border-radius: var(--gab-radius-md); }`

**4.1.3 非默认主题兜底（确保切主题不穿帮）**

在 `app.css` 中为三套非默认主题分别声明覆盖（同权重后写胜出），保持各自色相特色但补齐 `--gab-*` 变量与边框：

| 主题 | 画布/表面建议 | 边框建议 | 文本兜底 | 主按钮 |
| --- | --- | --- | --- | --- |
| `white`（浅色） | canvas `#f7f8fa` / s1 `#eef1f5` / s2 `#ffffff` / s3 `#e4e8ef`；输入槽 `#f1f5f9`（比卡片略暗） | `#cbd5e1` / `#94a3b8` | primary `#090b10`、secondary `#334155`、muted `#475569`、subtle `#576578` | 保留深色主按钮（`--opt-btn-primary-bg: #1d4ed8` 或 `#090b10` 均可，但对比度需 ≥ 4.5:1；同时把 `--gab-primary` 校准为 `#2563eb`、`--gab-primary-soft: rgba(37,99,235,0.10)`、`--gab-primary-border: rgba(37,99,235,0.35)`，绿 `#047857` / 红 `#be123c` / 黄 `#9a4406` 的 soft/border 同步给浅色值） |
| `deep-cyan`（深青） | canvas `#020305` / s1 `#090c0f` / s2 `#101419` / s3 `#171d24`；输入槽 `#05080b`；终端 `#030507` | `#1b2a33` / `#27414c` / `#355a68` | primary `#f5f8fa`、secondary `#c3d0d9`、muted `#94a3b0`、subtle `#7a8691` | `--gab-primary: #22d3ee`（暗底配深色字）、`--gab-primary-fg: #031418`、`--gab-primary-soft: rgba(34,211,238,0.13)`、`--gab-primary-border: rgba(34,211,238,0.35)`；`--opt-btn-primary-bg: #22d3ee`、`--opt-btn-primary-fg: #031418`、`--opt-btn-primary-hover: #06b6d4` |
| `eclipse-red`（暗红） | 保留 vendored canvas `#030202` / s1 `#0d0a0b` / s2 `#141011` / s3 `#1c1618`；输入槽 `#0a0708`；终端 `#060404` | `#2a1d1f` / `#3a292c` / `#4d3639` | primary `#faf5f5`、secondary `#d9c9ca`、muted `#a89597`、subtle `#7f6d6f` | `--gab-primary: #f43f5e` 或保留蓝色强调 `#3b82f6`（二选一，建议**保留强调蓝**保证操作色语义一致，仅表面/边框随主题升温）；`--opt-btn-primary-bg: #3b82f6`、fg `#ffffff`、hover `#2563eb` |

> 每个非默认主题选择器内需把 `--gab-border / --gab-border-hover / --gab-border-strong / --gab-input-bg / --gab-terminal-bg` 以及 `--gab-success/danger/warning` 四组 soft/border/fg 都显式写全；`--opt-divider` 同步设为对应边框色。不要只改表面色导致按钮/徽章对比度失效。

### 4.2 按钮与语义色体系

**4.2.1 主按钮去眩光（覆盖 `.optical-btn-primary`）**

- 通过覆盖 `--opt-btn-primary-bg/fg/hover` 实现全局生效；同时在 `app.css` 中对 `.optical-btn-primary` 追加：
  - `border-radius: var(--gab-radius-md)`（8px，工程圆角矩形）；
  - `min-height: 32px`（与 `二级/幽灵` 按钮统一高度阶梯：sm 28 / md 32 / lg 36）；
  - `:disabled`：`background: rgba(59,130,246,0.24); color: rgba(255,255,255,0.62); cursor: not-allowed;`（清晰降饱和，不再刺眼）；
  - `:focus-visible`：`box-shadow: var(--gab-focus-ring)`；移除 hover 的 `scale` 感（若 vendored 存在 `transform: scale` 需 unlayered 覆盖为 `none`，仅保留颜色过渡）。
- 次按钮 `.optical-btn-tonal` 统一 `#1e2636`（hover `#283246`）+ 1px `var(--gab-border-hover)`；幽灵/图标按钮 `.optical-btn-ghost` 透明底 + hover `rgba(148,163,184,0.10)`。
- 新增语义按钮类（`app.css`，供业务组件直接使用）：
  - `.gab-btn`（共享基类：`display:inline-flex; align-items:center; justify-content:center; gap:6px; height:32px; padding:0 12px; border-radius:var(--gab-radius-md); font-size:13px; font-weight:600; border:1px solid transparent; white-space:nowrap; transition: background-color .15s, border-color .15s, color .15s;`）
  - `.gab-btn-primary`：蓝实心 `#3b82f6` + 白字，hover `#2563eb`，disabled 降饱和。
  - `.gab-btn-blue-outline`：`color:#93c5fd; border-color: var(--gab-primary-border); background: var(--gab-primary-soft)`；hover 提高蓝底至 `rgba(59,130,246,0.22)`（用于工具卡头部播放按钮、`启动游戏` 的绿描边版见下）。
  - `.gab-btn-success-outline`：`color:#6ee7b7; border-color: var(--gab-success-border); background: var(--gab-success-soft)`（`启动游戏`、`Win 托管`）。
  - `.gab-btn-danger-outline`：`color:#fca5a5; border-color: var(--gab-danger-border); background: var(--gab-danger-soft)`（`清理残留`、关机警示）。
  - `.gab-btn-neutral`：`background:#1e2636; border-color: var(--gab-border-hover); color:#e2e8f0`；hover `#283246`。
  - `.gab-btn-sm`（h 28px, px 10px, 12px 字）/ `.gab-btn-lg`（h 36px, px 14px）。
- 徽章语义类：
  - `.gab-badge`（`inline-flex; align-items:center; gap:4px; height:22px; padding:0 8px; border-radius: var(--gab-radius-sm); font-size:12px; font-weight:600; border:1px solid transparent; line-height:1; white-space:nowrap;`）
  - `.gab-badge-blue`：`color:#93c5fd; background: var(--gab-primary-soft); border-color: var(--gab-primary-border)`。
  - `.gab-badge-green`：`color:#6ee7b7; background: var(--gab-success-soft); border-color: var(--gab-success-border)`。
  - `.gab-badge-red`：`color:#fca5a5; background: var(--gab-danger-soft); border-color: var(--gab-danger-border)`。
  - `.gab-badge-amber`：`color:#fcd34d; background: var(--gab-warning-soft); border-color: var(--gab-warning-border)`。
  - `.gab-badge-gray`：`color:#cbd5e1; background: rgba(148,163,184,0.10); border-color: rgba(148,163,184,0.22)`（仅次要元数据，避免滥用胶囊）。
  - `.gab-badge-sm`（h 20px, px 6px, 11px 字）。

**4.2.2 四色语义分工（全站唯一映射，禁止混用）**

| 语义色 | 基准值 | 半透明底 / 描边 | 明确归属的 UI 元素 |
| --- | --- | --- | --- |
| **强调蓝** | `#3b82f6`（文本提亮 `#60a5fa` / `#93c5fd`） | `rgba(59,130,246,0.14)` / `rgba(59,130,246,0.35)` | 主操作按钮（`立即执行`、`+ 新建游戏`、`+ 添加脚本`、`+ 新建定时计划`、终端 `发送`）、导航激活态、策略模式徽章（`标准闭环`、`CLI`、`自定义`）、工具卡播放按钮、`保存配置` 未保存态、可点击链接（`▸ 查看日志快照`） |
| **翠绿** | `#10b981`（文本 `#34d399` / `#6ee7b7`） | `rgba(16,185,129,0.14)` / `rgba(16,185,129,0.35)` | Switch 启用态（实心绿）、在线/运行状态、`v0.7.3` 版本徽章（浅绿描边）、游戏标签激活下划线、`启动游戏` 描边按钮、`Win 托管` 按钮/徽章、`卡片预设 X/Y`、`卡片黑盒 N 文件`、Watchdog 生效摘要（`40m/18m · 重试1次`）、`自动滚屏` 勾选态、进程活跃摘要（`N 运行 · X.X MB`）、路径 `已绑定` 状态、脚本执行成功日志前缀 |
| **警示红** | `#ef4444`（文本 `#f87171` / `#fca5a5`） | `rgba(239,68,68,0.12)` / `rgba(239,68,68,0.35)` | 异常计数、错误类型标签（`log_idle_stuck` / `start_failed`）、`清理残留` 防误触描边按钮、关机动作警示、错误日志文本、删除键 hover 态 |
| **琥珀黄** | `#f59e0b`（文本 `#fbbf24` / `#fcd34d`） | `rgba(245,158,11,0.14)` / `rgba(245,158,11,0.35)` | 警告日志、待更新版本高亮（`最新: v2.0.60` 有新版本时）、`待执行` 中的等待提示可用灰蓝（不滥用黄色） |

**4.2.3 统一圆角与控件高度**

- 按钮：`rounded-lg`（8px），与 `--gab-btn` 8px 一致；小图标按钮（28×28 / 32×32）同样 8px。
- 小徽章/标签：`rounded-md`（6px），**禁用 `rounded-full` 药丸**（除非是 Switch 轨道或状态圆点）。
- 主卡片/模态：`rounded-xl`（12px）；折叠区子面板：8px；输入/下拉：8px。
- 控件高度阶梯：sm 28 / md 32 / lg 36；同一行（toolbar / 标题栏 / 卡片头部）内所有按钮、下拉必须等高（通常 32px，`h-8`）。
- `.optical-switch` 启用态统一为翠绿实心（覆盖其 track 的 `checked` 背景为 `#10b981`，滑块白色；关闭态 `#334155`）。

### 4.3 全局字体与字阶对比度

**4.3.1 字体栈（`app.css` unlayered 覆盖 `--opt-font-sans` / `--opt-font-mono`）**

```css
:root {
  --opt-font-sans: "Geist Variable", "Inter Variable", "Noto Sans SC", "Microsoft YaHei UI",
    "Microsoft YaHei", "PingFang SC", "Source Han Sans SC", system-ui, -apple-system, "Segoe UI", sans-serif;
  --opt-font-mono: "Geist Mono Variable", "JetBrains Mono Variable", "Cascadia Code",
    "JetBrains Mono", "Consolas", "Noto Sans SC", "Microsoft YaHei UI", ui-monospace, monospace;
}
```

- 保留 `data-font="geist|inter"` 切换能力：如需让 `Inter` 选项继续生效，可在 `html[data-font="inter"]` 内重写 `--opt-font-sans` 为 `"Inter Variable", "Inter", "Noto Sans SC", ...`。中文回退顺序保持 `Noto Sans SC` → `Microsoft YaHei UI` → `PingFang SC`。
- 等宽用于：时间戳、版本号、计数、ID、日志、终端。

**4.3.2 桌面端统一字阶标尺（替换零散 `text-[10px]` / 暗灰 `text-[11px]`）**

| 层级 | 字号 / 行高 | 用途 | Tailwind 写法 |
| --- | --- | --- | --- |
| 极次要角标 | 11px / 16px | 仅限极少数辅助角标（如版本号粘贴、计数角标），**禁止正文** | `text-[11px] leading-4`（如需可保留，但需配 `text-ink-muted` 以上亮度） |
| 徽章 / 元数据 / 表头 | 12px / 16px | 语义徽章、表头、元信息、次级按钮（sm）、`+10s`、`待执行` | `text-xs`（12px）；表头 `text-xs font-medium tracking-wide` |
| 正文 / 输入 / 按钮 / 终端默认 | 13px / 20px | 正文、输入框、标准按钮、导航项、日志正文、卡片摘要 | `text-[13px] leading-5` 或 `text-base`（核对 tailwind 配置：若 `text-base` 为 16px，则用 `text-[13px]` 或新增 `.gab-text-body`） |
| 卡片标题 / 子节标题 | 14px / 20px | 卡片标题、折叠区标题、分组标题 | `text-sm font-semibold` |
| 页面主标题 | 16–18px / 24px | 页面 H1（如 `控制台`、`脚本库`） | `text-base font-semibold` / `text-lg font-semibold` |
| KPI 大数字 | 26–28px / 32px | 仪表盘 4 张 KPI 卡数字 | `text-[26px] font-semibold tabular-nums leading-8` |

- **硬约束**：
  - 淘汰 `text-[10px]` 与未提亮的 `text-[11px]`；如需 11px 须是极次要角标。
  - 所有数字型读数（时长、计数、版本、退出码、MB）加 `tabular-nums`（或 `.optical-tabular`）。
  - 次级文本亮度：`text-ink-secondary` = `#cbd5e1`、`text-ink-muted` = `#94a3b8`、`text-ink-subtle` = `#64748b`（`subtle` 仅用于禁用/占位，不用于正文说明）。
  - 禁止正文使用 `text-ink-subtle`；说明文字最低 `text-ink-muted`。
- 可提供 `.gab-text-body` / `.gab-text-meta` 工具类避免长串 arbitrary 值（可选，但保持与表一致）。

**4.3.3 输入控件统一（补齐凹槽与清晰边框）**

在 `app.css` 中对 vendored 输入/下拉类（`.optical-input`、`.optical-select`、`textarea`、以及项目 `Select` 触发器）补充：

- `background-color: var(--gab-input-bg)`；`border: 1px solid var(--gab-border)`；`border-radius: var(--gab-radius-md)`；`color: var(--opt-text-primary)`；`font-size: 13px`；`min-height: 32px`；
- `::placeholder { color: #64748b; }`
- `:hover { border-color: var(--gab-border-hover); }`；`:focus / :focus-visible { border-color: var(--gab-primary); box-shadow: var(--gab-focus-ring); outline: none; }`
- 终端输入区例外：保持终端槽 `#070a10`。

---

## 5. 分模块精确改造清单（含文件与行号锚点）

> 所有行号锚点基于提交 `552c902` 的当前工作区；动手前先读对应文件确认实际上下文，行号可能因 Wave 1 改动有 ±数行漂移。**改动一律使用语义 Token / `.gab-*` 类，不引入任意色号。**

### Wave 2：全局壳（Shell）+ 控制台（Dashboard）

#### 1. `frontend/src/components/shell/TopBar.tsx`（锚点约 L29–L32、L50、L116–L118）

- 版本号徽章（当前为暗灰小字/`10px` 风格）改为**浅绿描边高辨识风格**，对标原版 `v0.7.3`：
  - 使用 `.gab-badge .gab-badge-green`（12px、`font-mono tabular-nums`、高度 22px，`v0.7.3`）；
  - 若为可点击（检查更新），保持按钮命中区 ≥ 28px，hover 提升绿底至 `rgba(16,185,129,0.22)`。
- 顶栏内其余文字（状态、页面上下文）统一 `13px`，次级元数据 `12px text-ink-secondary`；顶栏底部分隔线 `1px solid var(--gab-border)`，背景 `var(--opt-surface-1)`。
- 检查 L50 附近的图标按钮/标题：统一 32px 高度与 8px 圆角，hover 使用 `rgba(148,163,184,0.10)`。

#### 2. `frontend/src/components/shell/LeftNav.tsx`（锚点约 L91、L133–L137、L170–L181）

- 导航激活态（尤其折叠态仅显示 icon 的按钮）改为：
  - 背景 `var(--gab-primary-soft)`（`rgba(59,130,246,0.14)`）；
  - 1px 描边 `var(--gab-primary-border)`；
  - 图标与文字 `#93c5fd` / `#bfdbfe`，字重 600；
  - 左侧可选 2px 蓝色指示条（`::before`，但仅展开态或折叠态底部短条，不影响布局）。
- 折叠态激活按钮必须有明确可见的蓝底 + 蓝边 + 亮蓝图标，确保当前页一眼可辨；未激活项 hover 使用 `rgba(148,163,184,0.08)`，文本 `text-ink-secondary`，图标 `text-ink-muted`。
- 侧栏背景 `var(--opt-surface-1)`，右边界 `1px solid var(--gab-border)`；分区标题 `11px`（仅此可保留 11px）或 `12px text-ink-muted`。

#### 3. `frontend/src/components/dashboard/DashboardView.tsx`（锚点约 L246–L320、L326–L491）

- **移除 `运行总览` 外层多余卡片**（L246–L320 区域中的外层“总览”壳与标题栏堆叠），以及右上角内部调试文案 `已同步 /api/state`（约 L271）——该调试信息不面向用户，直接删除（若需保留连接状态，由 TopBar 的全局状态点承担）。
- 页面顶部改为干净的「页面标题（16–18px 加粗）+ 一行简短副标题（13px `text-ink-secondary`）」；下方直接铺 **4 张舒展 KPI 卡**：
  - 卡片结构：`左大号数字（26–28px tabular-nums font-semibold）+ 上方 12px 标签，右侧 36–40px 图标块（圆角 10px、语义浅底）`；
  - 四张卡片：`已纳管工具`（蓝图标底）、`运行中任务`（绿图标底）、`启用中的计划`（蓝/青图标底）、`累计拦截异常`（红图标底，数字 > 0 时可红字高亮）；
  - 每张卡：`background: var(--opt-surface-2); border: 1px solid var(--gab-border); border-radius: 12px; padding: 16px`，hover 边框 `#273549`（不做位移/缩放/模糊）；
  - 栅格：桌面 `grid-cols-4 gap-3`，中屏 `grid-cols-2`，窄屏 `grid-cols-1`。
- **核对运行历史 `.optical-table`（约 L361）**：
  - 表头背景稍亮（`var(--opt-surface-3)` 或透明）且文字 `12px font-medium text-ink-secondary`；表头底边 `1px solid var(--gab-border-strong)`；
  - 行分隔线 `1px solid rgba(148,163,184,0.12)`；行高舒适（约 40–44px）；悬停行背景 `#1f293d`；
  - 时间列 `font-mono 12px text-ink-secondary tabular-nums`；脚本名 `13px text-ink-primary`；状态用 `.gab-badge`（成功绿 / 失败红 / 运行蓝 / 中止灰）；保持兄弟行不压暗（已由 `app.css` 兜底）。
  - 外层列表容器若已有卡片边框，表格内部**不再叠加第三层带框容器**。

#### 4. `frontend/src/components/dashboard/PipelineSection.tsx`（锚点约 L520–L571、L1372–L1544）

- **消除重复添加按钮**：右上角 `+ 添加步骤`（L1372–L1380）与底部整宽虚线 `+ 添加执行步骤`（L1492–L1500）只保留一处。推荐保留右上角紧凑按钮（`.gab-btn .gab-btn-blue-outline` 或 neutral + 蓝字，32px 高；若步骤为空，可保留一个紧凑左对齐按钮而不是整宽大虚线框），删除底部大虚线框及其占位。
- **精简 `队列名称` 独立占行**（L1428–L1443）：把队列名称收拢进标题栏右侧（inline 输入，`width ~160–200px`，凹槽底 + 1px 边）或改为标题旁按需编辑的铅笔图标；节省出来的垂直空间还给步骤列表。确保不破坏队列名称绑定逻辑与测试选择器（若有 `aria-label`/`data-testid` 请保留）。
- **步骤行**（L520–L571）：
  - `卡片预设 X/Y`、`卡片黑盒 N 文件` 改用 `.gab-badge .gab-badge-green`（或蓝/绿语义：预设进度用绿，黑盒文件数用绿/中性，统一不刺眼）；
  - `+10s`、`待执行` 等元信息从 `10–11px` 暗灰提到 `12px`（`text-xs text-ink-secondary`；`待执行` 用 `text-ink-muted`）；
  - `optical-switch` 启用态确保翠绿实心（Wave 1 已全局覆写，检查卡片内是否被局部样式覆盖）；
  - 步骤名 `13px font-medium text-ink-primary`；拖拽手柄 hover 提亮。
- **底部 `完成后动作` / `触发条件`**（L1503–L1544）：下拉/输入补齐 `#080c16` 凹槽底 + 1px `var(--gab-border)`，高度 32px，字号 13px；标签 12px `text-ink-secondary`；focus 态蓝边 + 焦点环。
- **`立即执行`**（L1410–L1420）：改为克制强调蓝主按钮（`.gab-btn .gab-btn-primary`），与相邻 `添加步骤` / `保存编排` 同为 32px 高、8px 圆角；`保存编排` 在有未保存改动时用蓝描边/主蓝，否则中性灰。

#### 5. `frontend/src/components/dashboard/SchedulesSection.tsx`（锚点约 L464–L666、L1215–L1222）

- **去除同义重复标签**：删除左侧 `Windows 同步` 蓝标（L650–L658），仅保留右侧翠绿 `Win 托管` 按钮/徽章（L563–L585，`.gab-btn-success-outline` 或 `.gab-badge-green`，统一 32px 按钮高度）。
- **删除冗余 `已停用` 灰胶囊**（L520–L524）：停用态直接通过最左侧 Switch 关闭 + 行文字/名称降为 `text-ink-muted` 表达。
- **行结构向原版看齐**（L528–L585 及周边）：
  1. 最左：Switch（启用翠绿实心 / 停用深灰轨道），命中区 ≥ 32px；
  2. 中：粗体计划名（`13px font-semibold text-ink-primary`）+ 单行 `12px text-ink-secondary` 副信息：`每天 15:00 · [FGO] MaaFgo (种树)`（时间用 `font-mono tabular-nums`；关机动作保留醒目红色警示文字/红标，如 `关机` 用 `.gab-badge-red` 或红字）；
  3. 右：`Win 托管` 绿标 + `立即运行`（绿/蓝描边图标按钮）、`复制`、`删除`（红 hover）紧凑等高图标按钮（32×32 或 28×28，8px 圆角）。
- **`+ 新建定时计划`**（L1215–L1222）：由纯白药丸改为克制矩形按钮——`.gab-btn .gab-btn-primary`（或蓝描边 `.gab-btn-blue-outline`，若同区已有主蓝操作则降为蓝描边），32px 高、8px 圆角、13px 字号，去 `rounded-full`。
- 定时列表容器：主卡片 1px 边 + 子项仅用分隔线（遵守 ≤2 层带框）。

### Wave 3（含 Issue #46 重构）：后端 Tools Manager + 前端三层脚本库与流程配置页

#### 6A. 后端轻量中间层与流程覆写（Issue #46）

- **`gab/core/models.py`**：
  - `GameEntry` 保留 `process_policy`、`policy_custom_config`、`window_control` 作为游戏默认兜底；
  - `ToolConfig` 新增 `process_policy_override: Optional[...]`、`policy_custom_config_override: Optional[...]`、`window_control_override: Optional[...]`（`None` 时继承游戏默认）。
- **`gab/core/config.py`**：
  - 保持 `ToolConfig` 数组与既有 id 序列化结构零破坏（兼容队列/定时/历史/快照与旧数据）；新增 override 字段默认 `None`，不破坏既有配置读取。
- **`gab/services/tool_manager.py`（新增轻量中间层）**：
  - 按规范化 `root_dir` 聚合管理 Tool 本体（`tools/` 与自定义路径、适配器、CLI/GUI 路径、WebUI、版本状态）；
  - 承接 `updater.py` 的兄弟同步与去重探测；提供托管工具查询、保存、检测更新与执行更新的服务入口。
- **`gab/services/updater.py`**：
  - 将兄弟同步与按 `root_dir` 去重探测逻辑委托给 `tool_manager.py`（统一更新与兄弟同步），保留既有单工具检测/更新调用兼容。
- **`gab/services/game_env.py` / `pc_game_launcher.py` / `emulator_env_lifecycle.py` / `runner.py`**：
  - 解析生效策略时优先读取流程级 override（`process_policy_override` / `policy_custom_config_override` / `window_control_override`），为 `None` 时回落至所属 `GameEntry` 的默认配置；`runner.py` 仍禁止硬编码工具特化分支。
- **`gab/api/routers/tools.py`**：
  - 新增/接入 `/api/tools/managed`（聚合查询托管工具与流程列表）、`/api/tools/managed/save`（保存工具本体与流程配置）、`/api/tools/managed/check-update`（统一检测更新）、`/api/tools/managed/execute-update`（执行更新与兄弟同步）。

#### 6B. 前端三层脚本库重构

- **`frontend/src/components/tools/ToolsWorkspaceView.tsx`**：
  - **页面顶栏**只保留全局/游戏级 3 个按钮：`扫描 tools/`（中性 `.gab-btn-neutral`）、`适配器中心`（中性）、`+ 新建游戏`（强调蓝 `.gab-btn-primary`），均 `h-8 rounded-lg text-[13px]`；其余操作全部下沉到对应层。
  - **游戏标签条**：激活游戏标签底部使用**清晰翠绿下划线（2px `#10b981`）**+ 高对比文字（`#f1f5f9` font-semibold）+ 数字角标（绿底/绿字 `.gab-badge-green` 或 `font-mono 12px`）；未激活标签 `text-ink-secondary`，hover `text-ink-primary` + 轻底。
  - **当前游戏信息卡**（slim game info card）：右侧放 `启动游戏`（翠绿描边 `.gab-btn-success-outline`）、`编辑游戏`（中性 `.gab-btn-neutral`）、删除图标按钮（红 hover）；左侧游戏名/平台/路径信息按 `16px 标题 + 12px 元信息（font-mono 路径）` 排列，卡片 1px 边、12px 圆角；**彻底移除游戏卡下的「起停规则」「窗口控制」折叠区**（收进 `GameModal`）与重复的 `+ 新建脚本卡`。
  - **`工具库 N` 二级标题栏**：左侧标题 `14px font-semibold` + 计数 `font-mono text-ink-secondary`；右侧紧凑操作（`单列整宽`、`收起全部`、`展开全部`、`检测更新`）与 `+ 新建流程`/`+ 添加脚本` 统一 32px 高 `.gab-btn-neutral` / `.gab-btn-primary`。
  - **流程下钻状态**：维护 `selectedProcessId`，点击流程卡后主工作区切换至二级流程配置页 `ProcessDetailView`，支持面包屑返回列表。
- **`frontend/src/components/tools/GameModal.tsx`**：
  - 承载游戏级默认配置：将「起停规则 / 启停策略」与「窗口控制」作为可折叠兜底区块收纳进编辑游戏弹窗，说明“流程未独立覆写时继承此默认值”；沿用蓝标模式（`.gab-badge-blue`）与绿标窗口/自动策略（`.gab-badge-green`）。
- **`frontend/src/components/tools/ToolGroupCard.tsx` + `ToolSettingsModal.tsx`**：
  - **工具卡头**：名称 `14px font-semibold text-ink-primary`；适配器标签用清晰蓝边小徽章（`.gab-badge-blue .gab-badge-sm`，`font-mono`）；统一版本徽章（本地版本 `本地: vX` 灰/mono，最新版本 `最新: vY` 有更新时琥珀黄 `.gab-badge-amber`，否则绿标，保留 `tabular-nums`）；右侧按钮簇统一 32×32/32px 高、8px 圆角：更新、设置（打开 `ToolSettingsModal`）、`+ 新建流程`、GUI 启动（蓝/绿描边）。
  - **卡片容器**：`rounded-xl` 12px + 1px `var(--gab-border)` + `var(--opt-surface-2)` 底；hover 边框 `#273549`（无位移、无缩放、无模糊）。
  - **展开体**：仅展示该工具下属的紧凑**流程卡列表**（不再展示 5 个厚重折叠表单）；每行流程名 + 启动参数/Watchdog 摘要徽章（蓝标模式、绿标生效 Watchdog）、运行按钮（蓝描边 `.gab-btn-blue-outline`，运行中切翠绿/loading 且等宽）、克隆、配置（进入 `ProcessDetailView`）、删除（红 hover）。
  - **`ToolSettingsModal.tsx`**：收纳工具本体信息、`root_dir` 路径绑定（`tools/` 与自定义路径）、适配器、CLI/GUI 路径、WebUI 与统一更新入口。
- **`frontend/src/components/tools/ProcessDetailView.tsx`**：
  - 顶部面包屑返回工具列表（如 `工具库 / 工具名 / 流程名`），右侧放 `运行` 与 `保存配置`（dirty 时 `.gab-btn-primary`，clean 时 `.gab-btn-neutral`/disabled），等高对齐。
  - 4 个扁平 Tab/分区（或左栏锚点导航 + 右侧表单，遵守 ≤2 层带框红线，内部仅用分隔线与留白）：
    1. `启动与运行参数`（启动参数、执行模式覆盖、模拟器索引覆盖、外部日志）；
    2. `脚本内部任务配置`（内部任务/黑盒预设）；
    3. `监控与自愈 Watchdog`；
    4. `启停策略与窗口控制`（「跟随游戏默认 / 本流程独立覆写」切换面板，覆写时编辑 `process_policy_override`、`policy_custom_config_override`、`window_control_override`）。
  - 输入统一凹槽 `#080c16` + 1px `var(--gab-border)`，标签 12px `text-ink-secondary`，说明最低 `text-ink-muted`。

### Wave 4：右侧实时监控与诊断栏（DiagnosticsRail）

#### 8. `frontend/src/components/diagnostics/ProcessMonitorPanel.tsx`（锚点约 L421、L444–L452）

- 运行态摘要改为翠绿徽章：`N 运行 · X.X MB`（`.gab-badge .gab-badge-green`，`font-mono tabular-nums`；0 运行时用灰标 `.gab-badge-gray`）。
- `清理残留` 改为克制红底红边按钮 `.gab-btn .gab-btn-danger-outline`（28–32px 高，8px 圆角），不再使用高饱和整块红或纯灰。
- 进程列表每行：进程名 `13px` + PID/内存 `12px font-mono text-ink-secondary`；悬停行 `#1f293d`；行间细分隔线；卡片底色 `var(--opt-surface-2)` + 1px 边。

#### 9. `frontend/src/components/diagnostics/TerminalPanel.tsx`（锚点约 L86–L99、L608–L618、L565–L711）

- **日志视口**：`background: var(--gab-terminal-bg)`（`#070a10`）+ `1px solid var(--gab-border)`，圆角 8px，内边距 10–12px；日志字体 `font-mono 13px / leading-5`；滚动条细样式已有则保持。
- **修复日志着色**（L86–L99 的日志行渲染/高亮函数）：
  - `[时间]` 前缀：翠绿或亮青（`#34d399` 或 `#38bdf8`，建议时间戳 `#34d399`）；
  - `[GAB系统]` 前缀：亮青 `#38bdf8`（加粗）；
  - 普通正文：高可读浅灰白 `#e2e8f0`（或信息类用亮天蓝 `#7dd3fc`），**消除整段发暗青蓝**；
  - 告警（WARN / warning）：琥珀黄 `#fbbf24`；
  - 错误（ERROR / fail / exception）：柔和红 `#f87171`；
  - 成功（success / ok / 完成）：`#34d399`。
  - 若某些日志整段目前被统一套了暗青蓝类，请找到源头类并替换为按级别/前缀分段着色。
- **`自动滚屏`**（L608–L618）：改为翠绿勾选态视觉（对标原版 `☑ 自动滚屏`）：启用时用翠绿勾选框/绿字（`.gab-badge-green` 或按钮内绿色 icon + `text-status-success`），关闭时灰态；开/关一眼可辨，点击命中区 ≥ 28px。
- **底部输入框**（L680–L695）：补齐凹槽底 `#080c16` + 1px `var(--gab-border)`（focus 蓝边 + 焦点环），高度 32–36px，`13px`、`font-mono` 可选；
- **`发送` 按钮**（L696–L708）：改为醒目强调蓝实心按钮（`.gab-btn .gab-btn-primary`，高与输入框对齐），不再用灰底或纯白。

#### 10. `frontend/src/components/diagnostics/AnomaliesPanel.tsx`（锚点约 L320、L358–L374、L443–L445）

- **取消“第 1 条默认展开原始 `Command:` 黑框”行为**：默认所有异常条目仅展示紧凑摘要（`expandedIndex` 初始值改为 `null`）；点击 `▸ 查看日志快照` 后再展开原始日志快照（建议放入 `#070a10` 终端槽 + 1px 边 + `font-mono 12px`，只读、限高滚动），或打开详情。
- **单条卡片收敛为 3 行高信噪比布局**：
  1. 第 1 行：红底错误类型标签（`.gab-badge-red .gab-badge-sm font-mono`，如 `log_idle_stuck` / `start_failed`）+ 脚本名（`13px font-semibold text-ink-primary`）+ 右对齐时间（`12px font-mono text-ink-muted tabular-nums ml-auto`）；
  2. 第 2 行：1 行高亮**诊断摘要**（`13px text-ink-primary` 或 `#e2e8f0`，截断 `truncate` 带 tooltip）；
  3. 第 3 行：1 行次级指标（时长 / 退出码 / 处置方式，`12px text-ink-secondary font-mono tabular-nums`，以 `·` 分隔）+ 右侧蓝色小链接 `▸ 查看日志快照`（`12px text-accent-fg` 或 `#93c5fd` hover 下划线）。
  - 条目间用细分隔线或 8px 间距 + 1px 边子面板（`var(--opt-surface-3)` 底，遵守 ≤2 层带框）；不要红色满底大块。
- 展开/收起无障碍：`aria-expanded` 同步维护；若测试断言依赖首条展开，需同步更新测试（见第 6 节）。

#### 11. `frontend/src/components/diagnostics/DiagnosticsRail.tsx`（锚点约 L238–L360）与 `CockpitCard.tsx`（锚点约 L401–L435）

- 侧栏 Tab 激活下划线统一：清晰翠绿 `#10b981`（或强调蓝，选中一个全站统一，推荐**侧栏 Tab 用翠绿下划线 2px**，与游戏标签条一致；激活文字 `#f1f5f9` font-semibold，未激活 `text-ink-secondary`）。
- 异常 Tab 的红标数字使用 `.gab-badge-red`（数量 > 0 时显示，`font-mono tabular-nums`），为 0 时不显示红标。
- 侧栏卡片 / `CockpitCard` 统一：`background: var(--opt-surface-2)`、`border: 1px solid var(--gab-border)`、`border-radius: 12px`；卡片标题 `14px font-semibold` + 右侧元信息 `12px`；内部子面板最多一层边框（`var(--opt-surface-3)` + `var(--gab-border-hover)`）；标题与内容间用 12px 间距或细分隔线。
- 同步检查 `CockpitCard` 被仪表盘/诊断复用时的样式一致性（不要在两处写冲突的内联样式）。

### Wave 5（收尾同步）：设置页与文档契约

#### 12. `frontend/src/components/settings/GeneralSettingsTab.tsx`（锚点约 L120–L160、L1074–L1207）、`frontend/index.html`（L12–L45）、`frontend/src/main.tsx`（L8–L13）

- 按第 3 节决策 2 执行：
  - `index.html` 防 FOUC 默认对象：`prism: "apo"`（保留 `ambient: "off"`、`theme: "oled"`、`font: "geist"`）；同时将 `<meta name="theme-color" content="#0b0f19" />` 同步为暗色新画布色。
  - `main.tsx` `GAB_OPTICAL_DEFAULTS`：`prism: "apo"`。
  - `GeneralSettingsTab.tsx`：移除 `APO 色散` / `环境光晕` 两张卡片及其 `OnOffChoice` 相关未使用常量/类型（先 grep 确认无其他引用）；保留「主题配色」「字体」「界面动效（减弱动态效果）」「界面密度」「终端字号」。
  - 设置页内卡片统一 `rounded-xl` 12px + 1px `var(--gab-border)` + `var(--opt-surface-2)`；分组说明文字 `12px text-ink-muted`；`text-[11px]` 尽量升到 `12px`。
  - 若有 Vitest 测试覆盖 Prism/Ambient 开关或默认 `prism: "on"`，同步更新断言。

#### 13. `frontend/DESIGN_MAPPING.md`

同步更新契约文档（不引入本地绝对路径）：

- 将「1. Borderless Tonal Elevation」更新为 **「表面阶梯 + 1px 克制边框」** 策略：
  - 说明 vendored 底层不动，GAB 在 `frontend/src/styles/app.css` 以 unlayered 覆盖 `--opt-*` 与新增 `--gab-*`；
  - 列出 Z0–Z3/Hover/输入槽/终端槽色值与边框色；
  - 明确 ≤2 层带框容器红线与表格分隔线策略。
- 更新 GAB 默认值表：`data-prism` 默认改为 `apo`；主题仍为 `oled`（但色值映射为 GAB 冷蓝灰阶梯）；说明设置页已移除 Prism/Ambient 开关。
- 新增 **按钮与语义色映射** 小节：`.optical-btn-primary` 改为 `#3b82f6` 强调蓝；列出蓝/绿/红/黄四色分工与 `.gab-btn-*` / `.gab-badge-*` 类；圆角规范（按钮 8 / 徽章 6 / 卡片 12）；字阶标尺（11/12/13/14/16–18）。
- 在「3. Console GPU & Density Guardrails」/「5. CSS Engine Redlines」补充：**动态焦点特效已全局停用**（Prism 聚光伪元素、`.optical-ca-text` 色散、DOF 模糊压暗、表格/Luma 兄弟压暗均在 `app.css` 末尾无层级覆盖中禁用；新组件不得重新引入 hover 压暗/模糊/色散）。
- 更新 `#45` 中“低对比 `text-[10px]`–`text-[11px]` 元数据降级”的旧表述，改为新字阶标尺与 `text-ink-secondary/muted` 对比度约定，避免文档自相矛盾。
- 清理文档中过时的“Prism spotlight 保留”表述（保留历史说明可以，但需标明已停用）。

---

## 6. 推荐执行编排（并行波次）与收口验收清单

### 6.1 串行 + 并行编排建议

1. **第 1 步（可并行）— Wave 1 + 后端 Issue #46**：
   - **Wave 1（静态视觉基底）**：修改 `frontend/src/styles/app.css`（全局 `--opt-*` / `--gab-*` 变量、边框与卡片类、按钮/徽章语义类、输入凹槽、字体栈、圆角、主题兜底；保留末尾已有的焦点特效屏蔽段不要删除）；同步完成 `frontend/index.html`、`frontend/src/main.tsx`、`frontend/src/components/settings/GeneralSettingsTab.tsx`（决策 2）；运行 `npm --prefix frontend run typecheck` 确认基底无误（同时 grep 自检无新增无效 Token 类名）。
   - **后端 Issue #46（6A，文件集与 Wave 1 互不重叠，可并行）**：实施 `gab/core/models.py`、`gab/core/config.py`、新增 `gab/services/tool_manager.py`、`gab/services/updater.py`、`gab/services/game_env.py` / `pc_game_launcher.py` / `emulator_env_lifecycle.py` / `runner.py` 的 override 解析与 `/api/tools/managed*` 接口；完成后运行 Python 相关测试与 `py -m pyrefly check --min-severity warn`。

2. **第 2 步（可并行，文件集互不重叠）— Wave 2 + Wave 4 + 前端 API 类型**：
   - **Wave 2**：`frontend/src/components/shell/TopBar.tsx`、`LeftNav.tsx`、`frontend/src/components/dashboard/DashboardView.tsx`、`PipelineSection.tsx`、`SchedulesSection.tsx`。
   - **Wave 4**：`frontend/src/components/diagnostics/ProcessMonitorPanel.tsx`、`TerminalPanel.tsx`、`AnomaliesPanel.tsx`、`DiagnosticsRail.tsx`、`CockpitCard.tsx`。
   - **前端 API 类型**：基于后端 Issue #46 的接口契约（或 `scripts/export_openapi.py` 导出）同步 `frontend/src` 中 `ToolConfig` override 字段、`GameEntry` 默认策略字段与托管工具 API 的类型/客户端调用。
   - 并行时注意：共享组件（如 `CollapsibleSection`）改动需协调；不要同时改 `app.css`（Wave 1 后仅允许在发现漏掉的全局覆盖时由单人补丁）。

3. **第 3 步（串行）— Wave 3B 前端三层脚本库与流程配置页**：
   - 在 Wave 1 基底与后端 API 类型就绪后，重构 `frontend/src/components/tools/ToolsWorkspaceView.tsx`、`GameModal.tsx`、`ToolGroupCard.tsx`、`ToolSettingsModal.tsx`、`ProcessDetailView.tsx`（6B）；
   - 运行 `npm --prefix frontend run typecheck` 校验三层组件与类型。

4. **第 4 步（收口）— Wave 5**：
   - 完成 Wave 5：`frontend/DESIGN_MAPPING.md` + `AGENTS.md` 同步；
   - 按需更新受影响的 Vitest / E2E 断言；
   - 全量跑第 6.2 节验收命令并重建 `gab/web/dist/`（`npm --prefix frontend run build` 会输出到该目录，确认 Git 状态中是否跟踪 dist——若 `dist/` 不入库则无需 `git add`，按仓库现有惯例处理）。

### 6.2 收口必跑验证命令（严禁启动 `browser` 子代理）

```powershell
# 1. 前端类型检查（0 error）
npm --prefix frontend run typecheck

# 2. 前端单元测试（Vitest 全绿；同步更新因按钮/文案/默认展开行为调整受影响的断言）
npm --prefix frontend test

# 3. 生产构建（产出 gab/web/dist/，无报错）
npm --prefix frontend run build

# 4. 仓库 Node 测试（含前端 JS 单测与 E2E 冒烟）
npm run test:unit
npm run test:e2e

# 5. Python 测试
py -m unittest discover -s tests -q

# 6. Python 静态类型（0 error / 0 warning）
py -m pyrefly check --min-severity warn

# 7. 仓库结构审计（0 error；本文件须不含本地绝对路径）
py .agents/skills/gab-architecture-audit/scripts/audit_repo.py --scope local
```

### 6.3 收口自检与提交

- **静态自检清单**：
  - `frontend/src/optical/` 下 `git diff --stat` 必须为空（未改动 vendored 底层）；
  - grep 无效 Tailwind Token：`bg-surface-0`、`bg-surface-hover`、`border-border-`、`text-text-` 在 `frontend/src` 中无新增；
  - grep 淘汰模式：英文大写作副标 `ARGS & CLI`、`WATCHDOG`、`PATHS & MODE`、`ATTRIBUTES`、`VERSION`，以及 `01`–`05` 序号副标、`已同步 /api/state`、`Windows 同步`、`+ 新建脚本卡`、`已停用` 胶囊、默认展开首条异常等均已清理；
  - grep 绝对路径：本文件以及被修改的文档中不得出现盘符路径或用户主目录路径；
  - `git status` / `git diff --stat` 人工复核，确认无意外改动文件。
- **提交方式**：
  - 严禁 `git add -A` / `git add .`；按精确文件路径逐个 `git add <files>`，至少包含：
    - `frontend/src/styles/app.css`（本轮已存在的未提交改动 + Wave 1 追加）
    - 本次新建的 `frontend/VISUAL_OVERHAUL_PLAN.md`
    - 实际修改的各组件、`frontend/index.html`、`frontend/src/main.tsx`、`frontend/DESIGN_MAPPING.md`（及测试文件，如有）
  - 不要 `git push`；提交消息建议：`style(frontend): static visual overhaul aligned with legacy GAB tokens`。
- **交付回复**：按任务要求简洁汇报改动文件、关键改动、验证结果（≤ 10 行），不粘贴大段 diff。
