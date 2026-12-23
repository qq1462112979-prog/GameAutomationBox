# GAB Design Mapping — Vercel × Optical Lens v3.0

Engineering mapping for the GAB next-generation desktop/mobile console (Phase 0–3) onto the
vendored `Vercel × Optical Lens v3.0` foundation (`frontend/src/optical/`). This document is
the implementation contract for layout, surface/elevation tokens, theme defaults, semantic color,
GPU budget, and the consolidated issues `#45`, `#46`, and `#47` (updated after the Wave 1–4
static visual overhaul).

## 1. Surface Elevation + 1px Restrained Borders

GAB expresses hierarchy with **tonal surface steps plus restrained 1px borders** — not borderless
surfaces alone.

- The vendored foundation `frontend/src/optical/` stays **untouched** (never edit `optical-tokens.css`,
  `tailwind-theme.css`, or `optical-engine.ts`).
- GAB applies its visual language from `frontend/src/styles/app.css`: it overrides the vendored
  `--opt-*` variables and defines GAB semantic `--gab-*` variables as **unlayered** rules
  (outside `@layer`), so they win over the vendored layered tokens without modifying the vendor tree.
- Default dark theme is `html[data-theme="oled"]`, remapped to GAB's cold-slate engineering dark scale
  (high-readability surface steps + 1px outlines). The other three themes (`white`, `deep-cyan`,
  `eclipse-red`) keep full surface/border/text/semantic fallbacks of their own so switching never breaks.

### 1.1 Surface & Border Hex Scale

| Token | Hex | Role |
| --- | --- | --- |
| `--opt-canvas` (Z0) | `#0b0f19` | Page canvas, root scroll background (`html/body`) |
| `--opt-surface-1` (Z1) | `#0f172a` | Sidebar, top bar, viewport shell |
| `--opt-surface-2` (Z2) | `#141b2c` | Cards, panels, popovers, select triggers |
| `--opt-surface-3` (Z3) | `#1a2438` | Nested controls/rows inside Z2 cards, mini readout tiles |
| `--opt-surface-hover` | `#1f293d` | Row / card / control hover background |
| `--gab-input-bg` | `#080c16` | Input / select / textarea recessed well |
| `--gab-terminal-bg` | `#070a10` | Log & terminal viewport well |
| `--opt-divider` / `--gab-border` | `#1e293b` | Primary 1px border (cards, inputs, dividers) |
| `--gab-border-hover` | `#273549` | Elevated/sub-panel border, hover border lift |
| `--gab-border-strong` | `#334155` | Strong borders (table header rule, switch off track, focus-adjacent) |

Text tokens on the default dark scale: primary `#f1f5f9` (pure white reserved for strong numbers),
secondary `#cbd5e1`, muted `#94a3b8`, subtle `#64748b`.

### 1.2 Border Strategy

- **Cards (Z2, `bg-surface-2`)**: `1px solid var(--gab-border)`, radius `12px` (`rounded-xl`), plus
  `--gab-shadow-card`. Never add `border border-divider` on top of unstyled surfaces.
- **Sub-panels / nested rows / inputs (Z3, `bg-surface-3`)**: `1px solid var(--gab-border-hover)`;
  hover may lift to `--gab-border-strong`.
- **Inputs / selects / textareas**: `background: var(--gab-input-bg)` + `1px solid var(--gab-border)`;
  focus uses `border-color: var(--gab-primary)` + `var(--gab-focus-ring)`. Terminal input keeps
  `--gab-terminal-bg`.
- **Hairline table dividers**: table header bottom rule `1px solid var(--gab-border)` (`#334155` in table
  header), row separators `1px solid rgba(148,163,184,0.12)`; hover rows use `#1f293d`.
  Never dim sibling rows on hover.
- **Nested bordered-container redline ($\le 2$ bordered layers)**: at most a primary card
  (Z2 card / `rounded-xl border`) $\rightarrow$ one child framed region (`CollapsibleSection` /
  `.gab-subpanel`, Z3). Any third level or deeper (inside collapsed sections, drawers, sub-rows)
  **must not add another bordered card** — separate with horizontal dividers (`border-t border-divider`),
  spacing, and typography hierarchy instead.
- Optional unlayered utility classes in `app.css`: `.gab-card` (Z2 + 1px border + `12px` radius + shadow),
  `.gab-subpanel` (Z3 + `--gab-border-hover` + `8px` radius), `.gab-inset` (input well + 1px border).

## 2. 4D Orthogonal Defaults

GAB ships a quiet console default, persisted under localStorage key `optical-lens-config-v3`
and applied synchronously in `frontend/index.html` before first paint (anti-FOUC):

| Dimension | GAB Default | Runtime Options | Toggle Surface |
| --- | --- | --- | --- |
| `data-theme` | `oled` | `oled`, `white`, `deep-cyan`, `eclipse-red` | Settings → theme picker (reusable `OpticalSegmentedControl`) |
| `data-prism` | `apo` | `on`, `apo` | Removed from Settings UI (engine compatibility only) |
| `data-ambient` | `off` | `on`, `off` | Removed from Settings UI (engine compatibility only) |
| `data-font` | `geist` | `geist`, `inter` | Settings → font picker |

- `data-prism` defaults to `apo` (in both `frontend/index.html` FOUC script and
  `frontend/src/main.tsx`) to avoid pointless pointermove/rAF spotlight tracking, since spotlight
  effects are globally disabled in `app.css`.
- `data-theme="oled"` remains the attribute value for compatibility with `optical-engine.ts` and
  localStorage, but its token values are remapped in `app.css` to GAB's cold-slate dark scale
  (`#0b0f19` canvas, etc.); `<meta name="theme-color">` is synced to `#0b0f19`.
- The other three themes (`white`, `deep-cyan`, `eclipse-red`) each carry full contrast/border fallback
  definitions in `app.css` so themed surfaces, buttons, and badges remain legible.
- **Prism & Ambient toggles were removed from the Settings UI** (`GeneralSettingsTab.tsx`) because
  their effects are disabled; only effective options remain: theme, font, reduced motion, density,
  and terminal font size. Legacy persisted `prism: "on"` / `ambient: "on"` values are safely neutralized
  by the `app.css` overrides; no forced migration.
- `data-optical-reduced` honors the user/system reduced-motion preference and remains orthogonal to the
  4D state.
- Runtime changes flow through `useOpticalConfig().updateConfig()` → `setOpticalConfig()` and update
  `<html>` attributes plus localStorage in one write.

### 2.1 Button & Semantic Color System

- **Primary button de-glare**: `.optical-btn-primary` is driven by `--opt-btn-primary-bg: #3b82f6`
  (primary blue, white text), hover `#2563eb`, disabled desaturated; never pure-white solid primary.
- **Four-color semantic roles** (single site-wide mapping; do not mix roles):

| Role | Base | Soft / Border | Assigned UI |
| --- | --- | --- | --- |
| Primary blue | `#3b82f6` (text `#60a5fa` / `#93c5fd`) | `rgba(59,130,246,0.14)` / `rgba(59,130,246,0.35)` | Primary actions, active nav/tab accents, strategy mode badges, tool play buttons, links |
| Success emerald | `#10b981` (text `#34d399` / `#6ee7b7`) | `rgba(16,185,129,0.14)` / `rgba(16,185,129,0.35)` | Switch on state, running/online status, version badge when current, preset/blackbox progress badges, watchdog active summary, success logs |
| Danger red | `#ef4444` (text `#f87171` / `#fca5a5`) | `rgba(239,68,68,0.12)` / `rgba(239,68,68,0.35)` | Error counts, error-type tags, cleanup/power-off warning outlines, error log text, delete hover |
| Warning amber | `#f59e0b` (text `#fbbf24` / `#fcd34d`) | `rgba(245,158,11,0.14)` / `rgba(245,158,11,0.35)` | Warning logs, available-update highlight (`最新: vY`), amber metadata |

  Info stays `#38bdf8`.

- **GAB semantic utilities** (defined unlayered in `app.css`):
  - Buttons: `.gab-btn` base (`32px` height, `8px` radius, `13px` semi-bold) with
    `.gab-btn-primary`, `.gab-btn-blue-outline`, `.gab-btn-success-outline`, `.gab-btn-danger-outline`,
    `.gab-btn-neutral`, and size modifiers `.gab-btn-sm` (`28px`) / `.gab-btn-lg` (`36px`).
  - Badges: `.gab-badge` base (`22px` height, `6px` radius, `12px` semi-bold) with
    `.gab-badge-blue`, `.gab-badge-green`, `.gab-badge-red`, `.gab-badge-amber`, `.gab-badge-gray`,
    and `.gab-badge-sm` (`20px` height, `11px`).
  - Prefer tokens / `.gab-*` classes over arbitrary hex values in components; use only valid Tailwind
    tokens mapped from `optical/core/tailwind-theme.css`.
- **Radii**: buttons `8px` (including small icon buttons), badges `6px` (no `rounded-full` pills except
  switch tracks / status dots), cards & modals `12px`, sub-panels/inputs `8px`.
- **Control heights**: `sm 28px / md 32px / lg 36px`; controls in the same toolbar/card-header row
  must be equal height (`h-8` typical).
- **Desktop typography scale**: `11px` (rare auxiliary glyphs only) / `12px` (badges, metadata, table
  headers, small buttons) / `13px` (body, inputs, standard buttons, nav items, log lines) / `14px`
  (card & section titles) / `16–18px` (page titles); KPI numbers `26–28px` with `tabular-nums`.
  Retire `text-[10px]` and low-contrast `text-[11px]` body copy.

## 3. Console GPU & Density Guardrails

- **No WebGL hero shaders** or canvas particle backgrounds in the console; all optical effects are CSS/DOM based.
- **Dynamic focus effects are globally disabled** in `app.css` (unlayered overrides with higher
  precedence than the vendored `@layer` rules):

| Disabled effect | Vendored source | `app.css` override |
| --- | --- | --- |
| Prism spotlight tracking pseudo-elements / dispersion glow / animated ring | `optical-tokens.css` (`::before` / `::after` on `.optical-prism`, `.prism-focus-within`, `.prism-hover`, `.prism-active`) | `content: none` + `display: none` + `animation: none` |
| `.optical-ca-text` chromatic aberration on hover | `optical-tokens.css` | `text-shadow: none` |
| `.optical-dof-grid` / `.optical-dof-card` / `.optical-dof-item` depth-of-field blur & dimming | `optical-tokens.css` | `opacity: 1` / `filter: none` / `transform: none` |
| `.optical-table` hover sibling row/cell dimming | `optical-tokens.css` | `opacity: 1 !important` (native hover background retained) |
| `.optical-luma-list` / `.optical-luma-item` sibling `opacity: 0.36` dimming | `optical-tokens.css` | `opacity: 1 !important` + `--opt-surface-hover` |

  **New components must not reintroduce** spotlight pseudo-elements, hover dimming of sibling rows,
  blur filters, or text aberration. Keep the Single Focus Mechanism concept only as a semantic
  guideline (prism/luma/DOF classes remain inert by contract); do not stack competing emphasis markers.
- **Single Focus Mechanism per container**: use at most one selection/hover emphasis pattern per list
  container (e.g., `.optical-luma-list` with `data-selected`, or hover background). Never stack prism
  borders, luma-list dimming, or DOF blur in the same container or row group.
- Large log/history panels use `.optical-scroll-viewport` / `OpticalScrollArea` with virtualization-friendly
  rows and no per-row backdrop filters.

## 4. Acceptance Mapping for Consolidated Frozen Issues

### `#45` — Typography Roles, Tabular Numerals, Contrast, Action Grouping

- **Font roles**: sans (`--opt-font-sans`, overridden unlayered in `app.css` to Geist Variable → Inter
  Variable → Noto Sans SC → Microsoft YaHei UI → PingFang SC → system fallbacks) for titles/body/controls;
  mono (`--opt-font-mono`: Geist Mono / JetBrains Mono / Cascadia Code → Noto Sans SC fallback) for
  eyebrows, IDs, timestamps, counts, logs, and machine metadata. `data-font="geist|inter"` still swaps
  the sans stack (`html[data-font="inter"]` override).
- **Desktop typography scale** replaces scattered `text-[10px]` / dim `text-[11px]`:
  `11px` only for rare auxiliary glyphs; `12px` badges/metadata/table headers/small buttons; `13px`
  body/inputs/standard buttons/nav/log lines; `14px` card & section titles; `16–18px` page titles;
  `26–28px` KPI numbers (`tabular-nums`).
- **`.optical-tabular`** (or `tabular-nums`) is mandatory on counters, elapsed times, version strings,
  queue positions, and other changing numeric readouts.
- **Metadata contrast rule**: `text-ink-secondary` (`#cbd5e1`) for secondary text,
  `text-ink-muted` (`#94a3b8`) is the minimum contrast for explanatory/metadata copy,
  `text-ink-subtle` (`#64748b`) is reserved for disabled/placeholder states only and never body copy.
  The old low-contrast `text-[10px]` / unlit `text-[11px]` metadata demotion is retired in favor of
  this scale; secondary metadata uses badges (`.gab-badge-gray` / semantic badges) or `12px`
  `text-ink-secondary/muted` mono labels rather than filled high-saturation pills.
- **Action button grouping**: group actions into one visual cluster using the standard primitives —
  `.optical-btn-primary` / `.gab-btn-primary` (single primary action, blue `#3b82f6`),
  `.optical-btn-tonal` / `.gab-btn-neutral` (secondary), `.optical-btn-ghost` / outline variants
  (tertiary/icon), with uniform `32px` height and `8px` radius. No one-off button colors; fixed-width
  toggle pills prevent layout shift when labels change.

### `#46` — Card Workbench via `OpticalCollapse` + `.optical-spatial-dock`; 3-Tier Game / Tool / Process Separation

- **Card workbench**: cards collapse to a summary line and expand into the working surface with
  `OpticalCollapse` ("折叠即摘要，展开即工作台"). Spacing between the header and the collapsed body lives
  inside the child (`pt-4`); zero `gap-*` or `space-y-*` on the collapse wrapper or its immediate parent chain.
- **Spatial dock**: persistent card actions use `.optical-spatial-dock` so controls glide cleanly between
  collapsed and expanded anchors without teleporting or layout jumps.
- **3-tier architecture (Game → Tool → Process)**:
  - **Game (`GameEntry`)**: launch entry and process-monitoring targets (platform, game/emulator path,
    default index), plus the fallback default process-control policy (`process_policy`,
    `policy_custom_config`, `window_control`) tucked inside `GameModal` as the inherited default when a
    process does not override it.
  - **Tool (`tool_manager.py`, grouped by normalized `root_dir`)**: shared tool metadata — local `tools/`
    discovery and custom paths, adapter, CLI/GUI paths, WebUI, unified updater/version state with sibling
    sync (`updater.py` delegates sibling sync & dedup probing to `tool_manager.py`). Rendered as
    `ToolGroupCard` (expanding to its process list only) plus `ToolSettingsModal` for tool-body fields.
    Backend keeps the existing `ToolConfig` array and ids intact (non-breaking for queues/schedules/
    snapshots).
  - **Process (`ToolConfig`)**: individual workflow presets — arguments, execution-mode override,
    emulator index override, internal task/blackbox sequence presets (`task_overrides`), external log,
    Watchdog, plus optional `process_policy_override` / `policy_custom_config_override` /
    `window_control_override` (`None` inherits the Game default). Edited in the drill-down
    `ProcessDetailView` (breadcrumb back to tool list; distinct from the OS Process Monitor in
    `DiagnosticsRail`).
  - The card workbench must not merge process controls into game config fields; process monitoring
    consumes adapter `associated_processes` / `process_hints` only.

### `#47` — Unified Drag-Sort Interaction + `.optical-luma-list`

- **Unified drag-sort**: one shared drag-sort interaction model across queue, schedule, and task-sequence
  ordering (same handle, insertion indicator, keyboard move fallback, optimistic order with server
  confirmation). Do not fork per-view drag implementations.
- **`.optical-luma-list`**: rows are `.optical-luma-item` with `data-selected="true|false"`; the
  vendored sibling `opacity: 0.36` dimming is globally disabled in `app.css` (rows stay at full opacity,
  selected/hover rows use `--opt-surface-hover`). No text blur, no left accent bar, and never combined
  with `.optical-prism` inside the same list container.

## 5. CSS Engine Redlines

- **Dynamic focus effects stay disabled**: never remove or weaken the `app.css` unlayered overrides that
  kill Prism spotlight pseudo-elements, `.optical-ca-text` aberration, DOF blur/dimming, and
  table/luma sibling opacity dimming. New components must not reintroduce them; no new hover-driven
  dimming, blur filters, or neon dispersion.
- **Vendor boundary**: `frontend/src/optical/` is read-only. All GAB visual overrides belong in
  `frontend/src/styles/app.css` (unlayered) and upper-layer components using valid tokens / `.gab-*`.
- **Zero-CLS scrollbar**: keep `html { scrollbar-gutter: stable; }` as the only root gutter reservation
  (never add a second gutter on `body` or scroll containers).
- **Backdrop Root rule**: never animate or set `opacity < 1` (or add filter/clip transforms) on ancestors
  of elements using `backdrop-filter` — `.optical-toast-slot`, `.optical-backdrop`, `.optical-dialog`,
  `.optical-dialog-layer`, `.optical-flat-nav` stay `opacity: 1`; animate transform/height and let child
  surfaces fade.
- **`.optical-popover` positioning**: animate only `opacity`, `transform`, and `visibility`; never use
  `transition-all` and never transition `top` / `left` / `width` (portal coordinates must land instantly
  at the measured anchor).
- Modal/drawer open state must call `setOverlayOpen(true)` so `#optical-viewport` and sibling
  `.optical-flat-nav` receive `inert` + `aria-hidden` while `.optical-toast-stack` remains interactive
  above overlays.
- **No hover motion / scale**: interactive cards and buttons use border/background color transitions only;
  no hover translate/scale/blur.
- Reduced motion: respect `data-optical-reduced="true"` and `prefers-reduced-motion` (collapse/popover/dock
  transitions disabled, glass falls back to solid `--opt-surface-2`).
