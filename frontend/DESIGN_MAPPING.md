# GAB Design Mapping — Vercel × Optical Lens v3.0

Engineering mapping for the GAB next-generation desktop/mobile console onto the
vendored `Vercel × Optical Lens v3.0` foundation (`frontend/src/optical/`). This document is
the implementation contract for layout, borderless solid-block surface/elevation tokens, theme
defaults, semantic color, GPU budget, and the consolidated issues `#45`, `#46`, and `#47`
(finalized Optical-Lens-native borderless solid-block visual baseline; vendored foundation untouched).

## 1. Borderless Solid Tonal Block Elevation

GAB expresses hierarchy with **calibrated Z0–Z3 tonal surface contrast alone** — no 1px outer contour
borders on cards, KPI tiles, subpanels, buttons, badges, inputs, or modals.

- The vendored foundation `frontend/src/optical/` stays **untouched** (never edit `optical-tokens.css`,
  `tailwind-theme.css`, or `optical-engine.ts`).
- GAB applies its visual language from `frontend/src/styles/app.css`: it overrides the vendored
  `--opt-*` variables and defines GAB semantic `--gab-*` variables as **unlayered** rules
  (outside `@layer`), so they win over the vendored layered tokens without modifying the vendor tree.
- All four themes (`oled`, `white`, `deep-cyan`, `eclipse-red`) carry their own calibrated Z0–Z3
  surface/text/semantic token sets so switching never breaks or loses contrast.
- **Borderless solid-block principle**: distinct surfaces rely on calibrated Z0–Z3 tonal contrast,
  optical radii (`rounded-opt-sm/md/lg/xl` mapped from `--gab-radius-sm/md/lg` = `8px / 10px / 14px`),
  and high-contrast WCAG AA typography. `--gab-border`, `--gab-border-subtle`, and
  `--gab-border-hover` are `transparent`; never add contour outlines, and never dim rows or text
  with `opacity-45` / `opacity-50` (disabled-state dimming is the only allowed opacity exception).

### 1.1 Calibrated 4-Theme Token Palette

| Token | `oled` (default) | `white` | `deep-cyan` | `eclipse-red` |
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
| Accent (`--gab-primary` / accent fg) | `#3b82f6` / `#60a5fa` | `#004bb0` | `#22d3ee` | `#fb7185` |
| `--opt-btn-primary-bg` / fg | `#ffffff` / `#09090b` | `#090b10` / `#ffffff` | `#f0f9ff` / `#030609` | `#faf6f6` / `#060405` |
| `--gab-bg-input` | `#25252e` | `#e6eaf2` | `#1d2b38` | `#2b2024` |
| `--gab-bg-terminal` / fg | `#0a0a0e` / `#e4e4ec` | `#12141a` / `#e4e4ec` | `#060b10` / `#e2eff7` | `#0b0708` / `#f3e8ea` |

- `--opt-divider` uses a subtle alpha rule per theme (`rgba(255,255,255,0.08)` on `oled`,
  `rgba(15,23,42,0.08)` on `white`, `rgba(203,224,240,0.08)` on `deep-cyan`,
  `rgba(244,226,228,0.08)` on `eclipse-red`) for hairline table/dividers only — never a box contour.
- Primary button on `oled` is a monochrome solid block (`#ffffff` bg / `#09090b` fg, hover `#e4e4e7`);
  on `white` it is `#090b10` bg / `#ffffff` fg (hover `#272d3a`); `deep-cyan` / `eclipse-red` use
  their light solid block with dark ink as listed above.
- Focus feedback comes from `--gab-focus-ring` (`0 0 0 2px` theme-matched ring) and hover from
  `--opt-surface-hover`; no contour border is ever drawn on focus or hover.

### 1.2 Borderless Component Strategy

- **Surfaces**: `.gab-card` = `--opt-surface-2` + `border: none` + `--gab-radius-lg` (`14px`);
  `.gab-subpanel` = `--opt-surface-3` + `border: none` + `--gab-radius-md` (`10px`);
  `.gab-inset` = `--opt-surface-1` + `border: none` + `--gab-radius-md`. Shadows are `none` on `oled`
  cards; overlays use `--gab-shadow-popover` / `--gab-shadow-modal` only.
- **Nested tonal-container redline ($\le 2$ surface layers)**: at most a primary card (Z2 surface block)
  $\rightarrow$ one child tonal region (`OpticalCollapse` / `.gab-subpanel`, Z3). Any third level or
  deeper (inside collapsed sections, drawers, sub-rows) **must not add another card-like surface** —
  separate with horizontal dividers, spacing, and typography hierarchy instead.
- **Tables**: header separation uses `--opt-surface-3` / alpha divider rule; hover rows use
  `--opt-surface-hover`; never dim sibling rows or cells on hover.
- **Inputs / selects / textareas**: borderless solid well (`--gab-bg-input`), radius `--gab-radius-md`,
  hover `--opt-surface-hover`, focus `box-shadow: var(--gab-focus-ring)`; terminal input keeps
  `--gab-bg-terminal` with `--gab-terminal-fg`.
- **Buttons**: `.optical-btn-primary`, `.optical-btn-tonal`, `.optical-btn-ghost` and `.gab-btn*`
  are borderless solid tonal blocks (`min-height: 32px`, `--gab-radius-md`, `8px/10px` optical radii);
  `.gab-btn-primary` consumes `--opt-btn-primary-bg/fg/hover`, tonal consumes `--opt-btn-tonal-*`,
  ghost is transparent until hover `--opt-surface-hover`.
- **Badges**: `.gab-badge*` are borderless solid tonal pills (`height: 22px`, `6px` radius, `12px`
  text); `.gab-badge-blue/green/red/amber` use theme `--gab-*-soft` backgrounds with `--gab-*-fg`
  text; `.gab-badge-gray` uses `--opt-surface-3` + `--opt-text-secondary`.
- **Overlays**: `.optical-popover`, `.optical-dialog`, `.optical-drawer` are borderless surfaces
  (`border: none`) distinguished by elevation shadows and Z-level backdrop.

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
  localStorage; its token values are calibrated to the Obsidian Pure Neutral scale
  (`#050507` canvas, `#111115` / `#1a1a20` / `#25252e` surfaces); `<meta name="theme-color">` is
  synced to `#050507`.
- The other three themes (`white`, `deep-cyan`, `eclipse-red`) each carry full calibrated
  surface/text/accent/button/semantic token definitions in `app.css` so themed surfaces, buttons,
  and badges remain legible.
- **Prism & Ambient toggles were removed from the Settings UI** (`GeneralSettingsTab.tsx`) because
  their effects are disabled; only effective options remain: theme, font, reduced motion, density,
  and terminal font size. Legacy persisted `prism: "on"` / `ambient: "on"` values are safely neutralized
  by the `app.css` overrides; no forced migration.
- `data-optical-reduced` honors the user/system reduced-motion preference and remains orthogonal to the
  4D state.
- Runtime changes flow through `useOpticalConfig().updateConfig()` → `setOpticalConfig()` and update
  `<html>` attributes plus localStorage in one write.

### 2.1 Button & Semantic Color System

- **Primary button**: `.optical-btn-primary` / `.gab-btn-primary` consume `--opt-btn-primary-bg/fg/hover`
  and are borderless solid blocks with `--gab-radius-md`. On `oled` this is monochrome `#ffffff` bg /
  `#09090b` fg (hover `#e4e4e7`); on `white` it is `#090b10` bg / `#ffffff` fg (hover `#272d3a`);
  `deep-cyan` and `eclipse-red` use their calibrated light solid blocks. Disabled primary falls back
  to `--opt-surface-3` + `--opt-text-muted` (no opacity fade).
- **Four-color semantic roles** (single site-wide mapping; do not mix roles):

| Role | Base | Soft / Text | Assigned UI |
| --- | --- | --- | --- |
| Primary blue | `#3b82f6` (OLED; theme accent overrides: `white #004bb0`, `deep-cyan #22d3ee`, `eclipse-red #fb7185`) | `rgba(50,145,255,0.22)` / `#93c5fd` (OLED) | Primary actions, active nav/tab accents, strategy mode badges, tool play buttons, links |
| Success emerald | `#34d399` | `rgba(52,211,153,0.20)` / `#6ee7b7` (OLED) | Switch on state, running/online status, version badge when current, preset/blackbox progress badges, watchdog active summary, success logs |
| Danger red | `#fb7185` | `rgba(251,113,133,0.22)` / `#fda4af` (OLED) | Error counts, error-type tags, cleanup/power-off warning, error log text, delete hover |
| Warning amber | `#fbbf24` | `rgba(251,191,36,0.20)` / `#fde68a` (OLED) | Warning logs, available-update highlight (`最新: vY`), amber metadata |

  Info stays `#38bdf8` (`--gab-info-soft: rgba(56,189,248,0.20)` / `--gab-info-fg: #7dd3fc` on OLED).
  Each non-default theme defines matching `--gab-*-soft` / `--gab-*-fg` overrides in `app.css`.

- **GAB semantic utilities** (defined unlayered in `app.css`; all borderless solid tonal blocks):
  - Buttons: `.gab-btn` base (`min-height: 32px`, `--gab-radius-md`, `13px`, `font-weight: 500`,
    `border: none`) with `.gab-btn-primary`, `.gab-btn-blue-outline`, `.gab-btn-success-outline`,
    `.gab-btn-danger-outline`, `.gab-btn-neutral`, and size modifiers `.gab-btn-sm` (`28px`) /
    `.gab-btn-lg` (`36px`). Legacy `*-outline` class names are retained for compatibility but render as
    borderless soft-tonal solid blocks (no border).
  - Badges: `.gab-badge` base (`22px` height, `6px` radius, `12px`, `font-weight: 500`,
    `border: none !important`) with `.gab-badge-blue`, `.gab-badge-green`, `.gab-badge-red`,
    `.gab-badge-amber`, `.gab-badge-gray`, and `.gab-badge-sm` (`20px` height, `11px`).
  - Prefer tokens / `.gab-*` classes over arbitrary hex values in components; use only valid Tailwind
    tokens mapped from `optical/core/tailwind-theme.css` plus `rounded-opt-sm/md/lg/xl`.
- **Radii**: buttons `--gab-radius-md` (`10px`), badges `6px` (no `rounded-full` pills except
  switch tracks / status dots), cards `--gab-radius-lg` (`14px`), sub-panels/inputs `--gab-radius-md`
  (`10px`).
- **Control heights**: `sm 28px / md 32px / lg 36px`; controls in the same toolbar/card-header row
  must be equal height (`h-8` typical).
- **Desktop typography scale**: `11px` (rare auxiliary glyphs only) / `12px` (badges, metadata, table
  headers, small buttons) / `13px` (body, inputs, standard buttons, nav items, log lines) / `14px`
  (card & section titles) / `16–18px` (page titles); KPI numbers `26–28px` with `tabular-nums`.
  Retire `text-[10px]` and low-contrast `text-[11px]` body copy. `.gab-text-body` (`13px/20px`) and
  `.gab-text-meta` (`12px/16px`) provide the shared helpers.

### 2.2 Adopted Vendored Optical Lens v3.0 Primitives

The console fully adopts the vendored v3.0 primitive set from `frontend/src/optical/` (render-only
consumption; the vendored tree remains untouched):

- React/engine primitives: `OpticalProvider`, `OpticalCollapse` (card workbench disclosure),
  `OpticalSegmentedControl` (theme/policy/window mode pickers), `OpticalSelect` (portal-anchored
  combobox), `OpticalScrollArea` (log/history/drawer scroll containers).
- Optical-Lens-native styled primitives/classes: `.optical-btn-primary` / `.optical-btn-tonal` /
  `.optical-btn-ghost`, `.optical-switch`, `.optical-file-tab`, `.optical-display` /
  `.optical-display-cjk` / `.optical-tabular`, `.optical-backdrop-frosted`, `.optical-popover`,
  `.optical-drawer`, and `.optical-field-error`.
- GAB only calibrates their tokens and borderless solid-block presentation in `app.css`
  (transparent `--gab-border*`, calibrated tonal scales, optical radii, high-contrast text).
- Distracting vendored motion effects stay neutralized in `app.css` (see Section 3): no prism
  spotlight pseudo-elements, no `.optical-ca-text` chromatic aberration, no DOF blur/dimming, and no
  table/luma sibling dimming.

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
  blur filters, text aberration, contour borders, or `opacity-45/50` row/text dimming. Keep the
  Single Focus Mechanism concept only as a semantic guideline (prism/luma/DOF classes remain inert
  by contract); do not stack competing emphasis markers.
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
- **Metadata contrast rule (OLED defaults)**: `text-ink-primary` (`#ffffff`) for primary copy,
  `text-ink-secondary` (`#d8d8e0`) for secondary text, `text-ink-muted` (`#a8a8b5`) is the minimum
  contrast for explanatory/metadata copy, `text-ink-subtle` (`#8e8e9c`) is reserved for
  disabled/placeholder states only and never body copy. The other themes map their own calibrated
  text tokens (`white`: `#090b10 / #263143 / #455266 / #5a677c`; `deep-cyan`:
  `#f5fafe / #c9d8e3 / #98aebf / #8299ab`; `eclipse-red`: `#fcf8f8 / #ddd0d2 / #b3a1a5 / #9b888c`).
  The old low-contrast `text-[10px]` / unlit `text-[11px]` metadata demotion is retired in favor of
  this scale; secondary metadata uses borderless tonal badges (`.gab-badge-gray` / semantic badges)
  or `12px` `text-ink-secondary/muted` mono labels rather than filled high-saturation pills.
- **Action button grouping**: group actions into one visual cluster using the standard primitives —
  `.optical-btn-primary` / `.gab-btn-primary` (single primary action, theme monochrome/accent solid
  block), `.optical-btn-tonal` / `.gab-btn-neutral` (secondary tonal block), `.optical-btn-ghost` /
  soft-tonal variants (tertiary/icon), with uniform `32px` height, `--gab-radius-md`, and no contour
  borders. No one-off button colors; fixed-width toggle pills prevent layout shift when labels change.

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

- **Borderless solid blocks**: no 1px outer contour borders on cards, KPI tiles, subpanels, buttons,
  badges, inputs, or modals; rely on Z0–Z3 tonal contrast, optical radii, and WCAG AA typography.
  Never dim rows or body text with `opacity-45` / `opacity-50`.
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
- **No hover motion / scale**: interactive cards and buttons use background/color transitions only;
  no hover translate/scale/blur.
- Reduced motion: respect `data-optical-reduced="true"` and `prefers-reduced-motion` (collapse/popover/dock
  transitions disabled, glass falls back to solid `--opt-surface-2`).
