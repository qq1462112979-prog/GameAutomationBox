# GAB 新前端（React / Vite）静态视觉与排版重塑 · 工程交接执行手册

> **完成状态（Finalized Baseline）**：本轮静态视觉重塑已完成并收敛为 **Optical-Lens-native 无边框纯实心色块（Borderless Solid Tonal Block）基线**。vendored `frontend/src/optical/` 保持零改动，全部覆盖落在 `frontend/src/styles/app.css`（unlayered）：4 套主题校准色阶（`oled` / `white` / `deep-cyan` / `eclipse-red`）、无 1px 外轮廓边框、光学圆角与高对比 WCAG AA 字阶、全套 Optical Lens v3.0 原语采用、以及干扰性 hover 兄弟压暗 / DOF / CA 动效全局中和。下方 Wave 1–5 的施工清单保留为历史执行记录；凡与「1px 边框 / 冷蓝灰 `#0b0f19` 旧目标色」冲突之处，均以本完成状态与第 4 节最终基线为准。
>
> 本文档是可直接投递给全新对话窗口的**自包含施工规格**（历史规格 + 最终基线）。目标：在不改动 `frontend/src/optical/` vendored 基础层的前提下，把新前端（`frontend/`，Vercel × Optical Lens v3.0 外壳）的**静态视觉语言、色阶、无边框纯色块、语义色、字阶与各模块信息架构**系统性校准，并保留 4D 主题与现有功能契约。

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

### 1.3 静态视觉重塑已解决（最终基线）

新端静态视觉差距已在最终 Optical-Lens-native 基线中全部关闭：

1. **4 套主题色阶校准完成**：`oled` canvas `#050507` / s1 `#111115` / s2 `#1a1a20` / s3 `#25252e` / hover `#30303b`；`white` / `deep-cyan` / `eclipse-red` 各自完整定义表面、文本、语义与按钮 Token。
2. **无边框纯实心色块（Borderless Solid Tonal Block）**：卡片、KPI 瓦片、子面板、按钮、徽章、输入框与弹窗均不加 1px 外轮廓边框，仅靠 Z0–Z3 色阶对比、光学圆角（`rounded-opt-sm/md/lg/xl`）与高对比字阶区分层级；`--gab-border*` 均为 `transparent`。
3. **语义色体系统一**：accent / success / danger / warning / info 的分工与 `--gab-*-soft` / `--gab-*-fg` 语义变量按主题校准，禁止行/文本使用 `opacity-45/50` 压暗。
4. **主按钮去眩光**：按主题使用单色/强调实心块——`oled` 为 `#ffffff` 底 / `#09090b` 字（纯单色块），`white` 为 `#090b10` 底 / `#ffffff` 字；`deep-cyan` accent `#22d3ee`，`eclipse-red` accent `#fb7185`。
5. **字阶与对比度达标**：淘汰 `text-[10px]` 与低对比次级文案，正文 13px / 元信息 12px / 标题 14px / 页面标题 16–18px / KPI 26–28px（`tabular-nums`），文本 Token 达到 WCAG AA。
6. **vendored Optical Lens v3.0 原语全量采用**：`OpticalProvider`、`OpticalSegmentedControl`、`OpticalSelect`、`OpticalCollapse`、`OpticalScrollArea`、`.optical-btn-primary/tonal/ghost`、`.optical-switch`、`.optical-file-tab`、`.optical-display/.optical-tabular`、`.optical-backdrop-frosted`、`.optical-popover`、`.optical-drawer`、`.optical-field-error`，且 `frontend/src/optical/` 底层保持零改动；干扰性 hover 兄弟压暗 / DOF / CA 动效继续在 `app.css` 中全局中和。

本手册后续各节保留为完整施工规格与历史记录；最终落地值以第 4 节为准。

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

### 决策 1：默认暗色基底取向（最终定稿：Borderless Solid Tonal Block）

- **最终定稿**：在 `frontend/src/styles/app.css` 中以 unlayered 规则校准 4 套 Optical Lens v3.0 主题 Token，默认暗色主题 `html[data-theme="oled"]` 采用 **Obsidian Pure Neutral 高对比纯色块阶梯、无 1px 外轮廓边框**：
  - `oled`：canvas `#050507`、surface-1 `#111115`、surface-2 `#1a1a20`、surface-3 `#25252e`、hover `#30303b`；文本 `#ffffff / #d8d8e0 / #a8a8b5 / #8e8e9c`；主按钮单色块 `#ffffff` 底 / `#09090b` 字。
  - `white`：canvas `#edf0f5`、surface-1 `#e2e6ef`、surface-2 `#ffffff`、surface-3 `#dce1ec`、hover `#cfd6e5`；文本 `#090b10 / #263143 / #455266 / #5a677c`；主按钮 `#090b10` 底 / `#ffffff` 字。
  - `deep-cyan`：canvas `#030609`、surface-1 `#0b1218`、surface-2 `#131e28`、surface-3 `#1d2b38`、hover `#273848`、accent `#22d3ee`。
  - `eclipse-red`：canvas `#060405`、surface-1 `#130e10`、surface-2 `#1e1619`、surface-3 `#2b2024`、hover `#382a30`、accent `#fb7185`。
  - **无边框原则**：卡片、KPI 瓦片、子面板、按钮、徽章、输入框与弹窗均不得加 1px 外轮廓边框；`--gab-border*` 保持 `transparent`，层级仅由 Z0–Z3 色调对比、光学圆角与 WCAG AA 字阶表达，禁止 `opacity-45/50` 行/文本压暗。保留 `frontend/index.html` 中 `<meta name="theme-color">` 同步为 `#050507` 与 `main.tsx` 默认主题。
- **历史备选（已弃用）**：早期冷蓝灰 `#0b0f19` 阶梯 + 1px 边框方案已由上述校准 4 主题无边框纯色块基线取代。

> 实施说明：`data-theme` 取值仍保留 `oled`，继续复用该属性名作为“默认暗色”，仅覆盖其色值；无需重命名枚举值，避免破坏 `optical-engine.ts` 与 localStorage 兼容性。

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

## 4. 最终静态视觉基线（Borderless Solid Tonal Block · 已完成）

> 最终事实源：`frontend/src/styles/app.css` 的 unlayered 覆盖规则；`frontend/src/optical/` 保持零改动。最终口径为 **Optical-Lens-native 无边框纯实心色块**，已取代早期 Wave 1 的「冷蓝灰 `#0b0f19` + 1px 边框」草案。

### 4.0 校准后的 4 主题 Token 表

| Token | `oled`（默认） | `white` | `deep-cyan` | `eclipse-red` |
| --- | --- | --- | --- | --- |
| `--opt-canvas` (Z0) | `#050507` | `#edf0f5` | `#030609` | `#060405` |
| `--opt-surface-1` (Z1) | `#111115` | `#e2e6ef` | `#0b1218` | `#130e10` |
| `--opt-surface-2` (Z2) | `#1a1a20` | `#ffffff` | `#131e28` | `#1e1619` |
| `--opt-surface-3` (Z3) | `#25252e` | `#dce1ec` | `#1d2b38` | `#2b2024` |
| `--opt-surface-hover` | `#30303b` | `#cfd6e5` | `#273848` | `#382a30` |
| `--opt-text-primary` | `#ffffff` | `#090b10` | `#f5fafe` | `#fcf8f8` |
| `--opt-text-secondary` | `#d8d8e0` | `#263143` | `#c9d8e3` | `#ddd0d2` |
| `--opt-text-muted` | `#a8a8b5` | `#455266` | `#98aebf` | `#b3a1a5` |
| `--opt-text-subtle` | `#8e8e9c` | `#5a677c` | `#8299ab` | `#9b888c` |
| Accent (`--gab-primary` / fg) | `#3b82f6` / `#60a5fa` | `#004bb0` | `#22d3ee` | `#fb7185` |
| 主按钮 `--opt-btn-primary-bg` / `fg` | `#ffffff` / `#09090b` | `#090b10` / `#ffffff` | `#f0f9ff` / `#030609` | `#faf6f6` / `#060405` |
| 输入槽 `--gab-bg-input` | `#25252e` | `#e6eaf2` | `#1d2b38` | `#2b2024` |
| 终端槽 `--gab-bg-terminal` / fg | `#0a0a0e` / `#e4e4ec` | `#12141a` / `#e4e4ec` | `#060b10` / `#e2eff7` | `#0b0708` / `#f3e8ea` |

- `--gab-border`、`--gab-border-subtle`、`--gab-border-hover` 全部为 `transparent`；`--opt-divider` 仅保留低透明度细线（`rgba(255,255,255,0.08)` 等）用于表格/分隔，不作容器外框。
- 焦点态统一 `box-shadow: var(--gab-focus-ring)`；hover 使用 `--opt-surface-hover`，不新增轮廓描边。

### 4.1 无边框纯实心色块（Borderless Solid Tonal Block）

- **全局红线**：卡片、KPI 瓦片、子面板、按钮、徽章、输入框与弹窗均**不加 1px 外轮廓边框**；层级仅由 Z0–Z3 色调对比、光学圆角（`rounded-opt-sm/md/lg/xl`，映射 `--gab-radius-sm 8px / md 10px / lg 14px`）与高对比 WCAG AA 字阶承担。禁止 `opacity-45/50` 行/文本压暗（仅禁用态允许透明度弱化）。
- **容器类**（`app.css` unlayered）：
  - `.gab-card { background: var(--opt-surface-2); border: none; border-radius: var(--gab-radius-lg); }`
  - `.gab-subpanel { background: var(--opt-surface-3); border: none; border-radius: var(--gab-radius-md); }`
  - `.gab-inset { background: var(--opt-surface-1); border: none; border-radius: var(--gab-radius-md); }`
- **嵌套色调容器红线（≤ 2 层表面）**：主卡片（Z2）→ 子面板（Z3）为上限；第 3 层及以下仅用水平分隔线、留白与标题层级区分，严禁再套色块卡片。
- **表格**：表头/行分隔用低透明度细线或色调块，悬停行 `--opt-surface-hover`，严禁兄弟行压暗。
- **输入/下拉/文本域**：无边框凹槽底 `--gab-bg-input` + `--gab-radius-md`，hover `--opt-surface-hover`，focus `--gab-focus-ring`；终端输入区例外保持 `--gab-bg-terminal` 与 `--gab-terminal-fg`。
- **浮层**：`.optical-popover` / `.optical-dialog` / `.optical-drawer` 均 `border: none`，仅靠 `--gab-shadow-popover` / `--gab-shadow-modal` 与层级背景区分（`oled` 卡片阴影为 `none`）。

### 4.2 按钮、语义色、圆角与控件高度

- **主按钮**：`.optical-btn-primary` / `.gab-btn-primary` 为无边框纯色块，按主题取下表主按钮色：`oled` 为单色 `#ffffff` 底 / `#09090b` 字（hover `#e4e4e7`），`white` 为 `#090b10` 底 / `#ffffff` 字（hover `#272d3a`），`deep-cyan` / `eclipse-red` 使用各自浅色实心块；禁用态回落 `--opt-surface-3` + `--opt-text-muted`。
- **按钮族**：`.optical-btn-primary / tonal / ghost` 与 `.gab-btn` 系列均 `border: none`、`min-height: 32px`、`--gab-radius-md`、`transition` 仅背景/颜色/焦点阴影；`.gab-btn-blue-outline` / `-success-outline` / `-danger-outline` 保留兼容类名但渲染为无边框柔和语义色块。
- **徽章族**：`.gab-badge` 无边框色块（高 22px、圆角 6px、12px、`font-weight: 500`），`.gab-badge-sm` 20px / 11px；蓝/绿/红/琥珀/灰分别消费 `--gab-*-soft` 与 `--gab-*-fg`，`gab-badge-gray` 用 `--opt-surface-3` + `--opt-text-secondary`。
- **语义色分工（OLED 默认；其余主题在各自选择器内覆盖）**：

| 语义色 | 基准/文本 | Soft 背景 | 归属 UI |
| --- | --- | --- | --- |
| 强调蓝 | `#3b82f6` / `#93c5fd` | `rgba(50,145,255,0.22)` | 主操作、导航激活、策略徽章、链接 |
| 翠绿 | `#34d399` / `#6ee7b7` | `rgba(52,211,153,0.20)` | Switch 启用、运行/在线、成功日志、Watchdog 生效 |
| 危险红 | `#fb7185` / `#fda4af` | `rgba(251,113,133,0.22)` | 异常计数、错误标签、清理/删除警示 |
| 警告琥珀 | `#fbbf24` / `#fde68a` | `rgba(251,191,36,0.20)` | 警告日志、待更新高亮 |
| 信息蓝 | `#38bdf8` / `#7dd3fc` | `rgba(56,189,248,0.20)` | 信息提示/元信息 |

- **圆角与高度**：按钮/输入 `--gab-radius-md`（10px）、徽章 6px（除 Switch 轨道/状态圆点外禁用 `rounded-full` 药丸）、卡片 `--gab-radius-lg`（14px）；控件高度阶梯 `sm 28 / md 32 / lg 36`，同行控件等高（通常 `h-8`）。

### 4.3 字体、字阶与文本对比度

- **字体栈**（`app.css` unlayered 覆盖 `--opt-font-sans` / `--opt-font-mono`）：
  - sans：`"Geist Variable", "Inter Variable", "Noto Sans SC", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Source Han Sans SC", system-ui, -apple-system, "Segoe UI", sans-serif`；`html[data-font="inter"]` 将首选切为 `"Inter Variable", "Inter"` 并保留中文回退顺序。
  - mono：`"Geist Mono Variable", "JetBrains Mono Variable", "Cascadia Code", "JetBrains Mono", "Consolas", "Noto Sans SC", "Microsoft YaHei UI", ui-monospace, monospace`。
- **统一字阶**：11px 仅限极次要角标；12px 徽章/元信息/表头/小按钮；13px 正文/输入/标准按钮/日志；14px 卡片与分组标题；16–18px 页面标题；26–28px KPI 数字（`text-[13px]`、`.gab-text-body` 13px/20px、`.gab-text-meta` 12px/16px；数字一律 `.optical-tabular` 或 `tabular-nums`）。
- **文本对比度**：`oled` 为 `#ffffff / #d8d8e0 / #a8a8b5 / #8e8e9c`；`white` 为 `#090b10 / #263143 / #455266 / #5a677c`；`deep-cyan` 为 `#f5fafe / #c9d8e3 / #98aebf / #8299ab`；`eclipse-red` 为 `#fcf8f8 / #ddd0d2 / #b3a1a5 / #9b888c`。正文最低 `text-ink-muted`，`text-ink-subtle` 仅限禁用/占位。
- **输入控件**：`.optical-input / .optical-select / select.optical-select / textarea.optical-input / button[role="combobox"].optical-prism` 统一无边框凹槽（`--gab-bg-input`、`--gab-radius-md`、13px、`min-height: 32px`），placeholder 使用 `--opt-text-muted`。

### 4.4 Optical Lens v3.0 原语全量采用与动效中和

- **采用清单**：`OpticalProvider`、`OpticalCollapse`、`OpticalSegmentedControl`、`OpticalSelect`、`OpticalScrollArea`；`.optical-btn-primary / tonal / ghost`、`.optical-switch`、`.optical-file-tab`、`.optical-display / .optical-display-cjk / .optical-tabular`、`.optical-backdrop-frosted`、`.optical-popover`、`.optical-drawer`、`.optical-field-error`。
- **vendored 边界**：`frontend/src/optical/` 完全未改动；GAB 仅在 `app.css` 校准 Token 与无边框纯色块表现，并在上层组件按 Token 使用。
- **动效中和**：`.optical-prism` / `.prism-focus-within` / `.prism-hover` / `.prism-active` 聚光伪元素、`.optical-ca-text` 色散、`.optical-dof-*` 景深模糊/压暗、`.optical-table` 兄弟行压暗、`.optical-luma-list` 兄弟项 `opacity: 0.36` 压暗均在 `app.css` unlayered 中全局中和；新组件不得重新引入。

---

## 5. 分模块精确改造清单（含文件与行号锚点）

> **最终基线优先**：以下 Wave 2–5 清单为历史施工记录；其中凡出现「1px 边框 / 描边 / `#0b0f19` 旧冷蓝灰 / 旧边框色」的表述，均已被第 4 节最终 **Borderless Solid Tonal Block** 基线取代（组件已改为无边框纯色块 + 4 主题校准 Token + Optical Lens 原语）。实际组件落地以 `frontend/src/styles/app.css` 与各组件现状为准。改动一律使用语义 Token / `.gab-*` 类，不引入任意色号。

> 所有行号锚点基于提交 `552c902` 的当前工作区；动手前先读对应文件确认实际上下文，行号可能因后续改动有漂移。**改动一律使用语义 Token / `.gab-*` 类，不引入任意色号。**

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
  - `index.html` 防 FOUC 默认对象：`prism: "apo"`（保留 `ambient: "off"`、`theme: "oled"`、`font: "geist"`）；同时将 `<meta name="theme-color" content="#050507" />` 同步为最终暗色画布色。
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
   - **Wave 1（静态视觉基底，已按第 4 节最终基线完成）**：`frontend/src/styles/app.css` 落地 4 主题校准 `--opt-*` / `--gab-*` Token、无边框纯色块 `.gab-card/.gab-subpanel/.gab-inset`、无边框按钮/徽章/输入凹槽与浮层、光学圆角与字体栈；保留末尾已有的焦点特效屏蔽段（并新增加强）。同步完成 `frontend/index.html`、`frontend/src/main.tsx`、`frontend/src/components/settings/GeneralSettingsTab.tsx`（决策 2）；运行 `npm --prefix frontend run typecheck` 确认基底无误（同时 grep 自检无新增无效 Token 类名）。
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
  - 无边框纯色块红线：`app.css` 中卡片/子面板/按钮/徽章/输入/浮层均为 `border: none` / 无外轮廓 1px 边框，`--gab-border*` 为 `transparent`；grep 确认无 `opacity-45`/`opacity-50` 行/文本压暗（仅允许 `disabled:` 状态）；
  - 4 主题校准 Token 与 `frontend/src/styles/app.css` 一致（`oled #050507`、`white #edf0f5`、`deep-cyan #030609`、`eclipse-red #060405` 等）；
  - Optical Lens v3.0 原语已采用（`OpticalProvider` / `OpticalSegmentedControl` / `OpticalSelect` / `OpticalCollapse` / `OpticalScrollArea` 及 `.optical-*` 类）；
  - 干扰动效仍被 `app.css` unlayered 规则中和（Prism 聚光、`.optical-ca-text`、DOF、表格/Luma 兄弟压暗）；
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
