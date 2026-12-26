# GAB Design Mapping — Vercel × Optical Lens v3.0 (Route A Faithful Architecture)

Engineering contract for the GAB desktop and mobile console built faithfully on the vendored
`Vercel × Optical Lens v3.0` foundation (`frontend/src/optical/`). This document defines the
styling boundary, 4D theme & optical tuning controls, focus contract, unified overlay & z-index
stack, split external store architecture, and console engineering redlines.

---

## 1. Upstream Fidelity & Thin `@layer` Styling Boundary

GAB follows **Route A (Upstream-Faithful Optical Lens v3.0)**: consume the vendored design engine
as-is instead of fighting or overriding its token system.

- **Unmodified vendor tree**: `frontend/src/optical/` is 100% unmodified upstream
  `@optical-lens/template v3.0.0` (`optical-tokens.css`, `tailwind-theme.css`, `optical-engine.ts`,
  and `optical/react/*`). Never edit files inside `frontend/src/optical/`.
- **Minimal `@layer` application CSS**: `frontend/src/styles/app.css` uses Tailwind v4
  `@layer base` and `@layer components` exclusively, with **zero `!important`** and **zero `--opt-*`
  theme overrides** (plus the top-level `@property --gab-beam-angle` / `@keyframes gab-beam-spin`
  definition for the running border-beam).
- **Full upstream feature preservation**: all 4 upstream themes (`oled`, `white`, `deep-cyan`,
  `eclipse-red`), glass surfaces (`.optical-glass` / `.optical-glass-refract`), prism
  (`data-prism="on|apo"`, `.optical-prism`), continuous Filter L2 DOF backdrop (`.optical-backdrop`
  + `setViewportOverlayState`), `.optical-drawer`, `.optical-file-tab`, `.optical-slider`,
  `.optical-shimmer`, and `.optical-popover` work natively without neutralization hacks.
- **Derived GAB semantic tokens**: `--gab-status-running/info/success/warning/danger/muted-*`,
  `--gab-bg-terminal`, `--gab-terminal-fg`, `--gab-shadow-modal`, and `--gab-shadow-popover` are
  derived directly from upstream `--opt-status-*`, `--opt-accent-*`, `--opt-surface-*`, and
  `--opt-card-shadow` / `--opt-toast-shadow` (via `color-mix()`), so switching across all 4 themes
  requires zero per-theme CSS overrides.
- **5-Level Surface Elevation (zero same-color collision)**:
  - `L0` Canvas → `var(--opt-canvas)`
  - `L1` Panel (`.gab-card` / `.gab-panel`) → `var(--opt-surface-1)` + `1px solid var(--opt-divider)`
  - `L2` Sub-card / Row (`.gab-subpanel` / `.gab-row-card`) → `var(--opt-surface-2)` + `1px solid var(--opt-divider)`
  - `L3` Input Well (`--gab-input-bg` / `--gab-input-border` / `--gab-input-border-hover`)
  - `.gab-inset` → `var(--opt-surface-3)` + `var(--opt-radius-sm)` (legacy tonal inset)
  - **Nested tonal-container redline ($\le 2$ layers)**: primary panel (`L1`) may contain one child
    tonal `L2` sub-card. Deeper sections separate with `border-divider`, spacing, and typography
    hierarchy rather than nested boxed borders.
- **Desktop shell viewport lock**: `html[data-gab-shell="desktop"]` (set by `App.tsx`) locks
  `height: 100%; overflow: hidden; scrollbar-gutter: auto;` and `#root` to `100dvh`, eliminating any
  outer document scrollbar or black bottom bar. Mobile `/m` is unaffected. Inner scroll viewports use
  `.gab-scroll-thin` + `.gab-scroll-stable { scrollbar-gutter: stable; }` so expand/collapse never
  shifts layout width.
- **Density & terminal scale**: `html[data-ui-density="compact"]` scales `--gab-work-pad-x/y` and
  `--gab-work-gap` (`16px` → `10px`); `--gab-terminal-font-size` (`13px` default) scales terminal
  and run-history log viewports.

---

## 2. 4D Orthogonal Controls, Optical Tuning & Shared Primitives

### 2.1 4D State & Anti-FOUC Bootstrap

`frontend/index.html` applies persisted 4D attributes synchronously before first paint from
`localStorage["optical-lens-config-v3"]`, matching `GAB_OPTICAL_DEFAULTS` in `frontend/src/main.tsx`:

| Dimension | GAB Default | Runtime Options | Control Surface |
| --- | --- | --- | --- |
| `data-theme` | `oled` | `oled`, `white`, `deep-cyan`, `eclipse-red` | `AppearanceSection.tsx` theme cards |
| `data-prism` | `apo` | `on` (full-spectrum), `apo` (achromatic) | `AppearanceSection.tsx` `OpticalSegmentedControl` |
| `data-ambient` | `off` | `on` (soft ambient), `off` (quiet/low-GPU) | `AppearanceSection.tsx` `OpticalSegmentedControl` |
| `data-font` | `geist` | `geist`, `inter` (offline Latin WOFF2 + CJK fallback) | `AppearanceSection.tsx` `OpticalSegmentedControl` |
| `data-optical-reduced` | OS preference / `false` | `true`, `false` | `AppearanceSection.tsx` motion control |

### 2.2 Live Optical Surface Tuning

`frontend/src/components/settings/AppearanceSection.tsx` exposes three upstream `.optical-slider`
controls persisted under `localStorage["gab_optical_tuning_v3"]` (and resets cleanly by removing
inline CSS variables so upstream defaults take over):

- **Glass blur (`8–32px`, default `22px`)**: updates `--opt-glass-filter` & `--opt-glass-filter-refract`.
- **Prism intensity (`20–120%`, default `86%`)**: updates `--opt-ca-intensity`.
- **Overlay DOF blur (`0–10px`, default `4px`)**: updates `--opt-dof-viewport-filter`.

### 2.3 Adopted Upstream & GAB Shared Primitives

- **Vendored React/CSS primitives** (`frontend/src/optical/`): `OpticalProvider`,
  `useOpticalConfig`, `OpticalCollapse`, `OpticalSegmentedControl`, `OpticalSelect`,
  `OpticalScrollArea`, `.optical-switch`, `.optical-btn-primary/tonal/ghost`, `.optical-file-tab`,
  `.optical-slider`, `.optical-shimmer`, `.optical-popover`, `.optical-drawer`, `.optical-dialog`,
  `.optical-backdrop`, `.optical-tabular`, and `.optical-field-error`.
- **GAB form & utility primitives** (`frontend/src/components/ui/FormPrimitives.tsx`):
  `OpticalCheckbox`, `OpticalToggle`, `SwitchRow`, `Field`, `SectionGroup`, `describeError`,
  `openExternalUrl` (Tauri opener → `/api/system/open-url` → `window.open` fallback), plus shared
  `GAB_INPUT_CLASS` / `GAB_TEXTAREA_CLASS` (L3 Input Well class names for Wave 2 forms).
- **GAB semantic button, badge, chip & form-shell helpers** (`app.css` `@layer components`):
  `.gab-btn` (`sm 28px / md 32px / lg 36px`, border-box) with `.gab-btn-primary`, `.gab-btn-neutral`,
  `.gab-btn-blue-outline`, `.gab-btn-success-outline`, `.gab-btn-danger-outline`; `.gab-badge`
  (`22px`, `sm 20px`) with `.gab-badge-blue/green/red/amber/gray`; `.gab-form-shell`
  (`max-width: 780px` comfortable reading/editing cap for settings forms, paired with semantic width
  tiers `max-w-md` / `max-w-lg` / `max-w-2xl` for inputs, grids and editor bodies); `.gab-chip`
  (static, shimmer-free interactive option pill with `aria-pressed="true"` / `data-active="true"`
  selected state and 1.5px `:focus-visible` outline); `.gab-eyebrow` and `.gab-chevron`.
- **Keyboard-only `:focus-visible` ring**: restored globally in upstream `optical-tokens.css`
  (`1.5px solid var(--opt-focus-outline)`, `outline-offset: 2px`) and inherited by plain buttons,
  links, switches, sliders, `.gab-chip`, `.gab-btn`, `.gab-focus-text`, and `.gab-checkbox-box`.
- **Wave 1A unified primitives** (`frontend/src/components/ui/index.ts`): `GabButton`, `GabTabs`,
  `GabCollapsible`, `GabBadge`, `OpticalCheckbox`, `OpticalToggle`, `OpticalInput`, `OpticalTextarea`;
  hook `frontend/src/hooks/useAutoSave.ts` (`useAutoSave`). See §7 for the complete SSOT contract.
  Non-existent ghost classes (`.optical-card`, `.optical-pill`, `.optical-glass`) must not be relied
  upon.

---

## 3. Unified Upstream-Faithful Focus & Scroll Contract

- **Keyboard-only `:focus-visible` on non-text controls**: the global `1.5px solid
  var(--opt-focus-outline)` outline (offset `2px`) is restored in upstream `optical-tokens.css` and
  inherited directly by plain buttons, links, switches, sliders, `.gab-chip`, `.gab-btn`,
  `.gab-focus-text`, and `.gab-checkbox-box`.
- **Orthogonal Mutually-Exclusive Focus System (never combine brightness lift + edge glow)**:
  - `.optical-prism.prism-hover`: local pointer-tracking hover edge spotlight (`::before` border-mask
    radial gradient via `--gab-mx` / `--gab-my`, updated by a single delegated `pointermove` rAF
    handler in `App.tsx` with zero React re-renders). **Restricted strictly to primary cards/inputs,
    with no background-color change on hover.**
  - `.optical-prism.prism-active.gab-running-prism` (and `.prism-active[data-open="true"]` for open
    pickers): persistent rotating prism border beam, independent of `data-ambient="off"`; falls back
    to a static crisp accent border under `prefers-reduced-motion: reduce` or
    `html[data-optical-reduced="true"]`. `.gab-running-prism` is reserved for active running tasks
    (running schedules, active queue/tool steps) — no solid blue background fill.
  - `.gab-focus-text`: pure text luminance gradient (`--opt-text-muted` → hover
    `--opt-text-secondary` → `[data-active="true"]` / `[aria-selected="true"]` /
    `[aria-current="page"]` `--opt-text-primary`), zero background pill/fill, used for borderless
    text navigation and text tabs; pairs with the `1.5px` `:focus-visible` ring.
- **Unified `.optical-input` / `.optical-select` contract** (`app.css` `@layer components`):
  - Idle: borderless solid tonal `background-color: var(--opt-surface-2)`, `border: 0`,
    `border-radius: var(--opt-radius-md)`, `font-size: 13px`, `min-height: 32px`; holds `.gab-chip`
    and `.gab-form-shell` layout constraints (780px form cap / `max-w-md` / `max-w-lg` tiers).
  - Focus: `outline: none` on inner field, background shifts to `var(--opt-surface-3)` (no heavy
    brightness jump or outer glow), theme-neutral across all 4 themes.
  - Invalid (`[aria-invalid="true"]` / `[data-invalid="true"]`): danger rim.
  - Disabled: `opacity: 0.5; cursor: not-allowed`.
- **Wheel-scroll non-hijacking**: `.gab-scroll-thin` intentionally omits `overscroll-behavior`
  containment so horizontal table wrappers (such as Dashboard Run History) never trap vertical
  mouse-wheel scrolling meant for the main viewport. Scrollable modal/drawer bodies explicitly use
  `min-h-0 flex-1 overflow-y-auto overscroll-contain`.

---

## 4. Unified Overlay Stack & Strict Z-Index Ladder

All dialogs, drawers, confirmations, popovers, and toasts are consolidated under
`frontend/src/components/overlay/`:

| Primitive | File | Responsibility |
| --- | --- | --- |
| Reference-counted lock & stack | `overlayLock.ts` | `acquireOverlayLock` / `releaseOverlayLock` / `useOverlayLock` invoke upstream `setViewportOverlayState(true/false)` strictly on `0 → 1` and `1 → 0` transitions (StrictMode & nested-overlay safe). Tracks ordered stack (`useOverlayStackDepth`, `isTopOverlay`, `getNestedOverlayZIndices`). |
| Modal dialog | `ModalShell.tsx` | Renders into `document.body` portal and returns `null` when `!open` (zero zombie portals). Uses upstream `.optical-backdrop` + `.optical-dialog-layer.gab-modal-layer` + `.optical-dialog[data-open="true"]` with `pointer-events-auto`, fixed header/footer, natively scrollable body, focus trap/restoration, and topmost Escape/backdrop handling. |
| Floating drawer | `DrawerShell.tsx` | Portal wrapper over upstream `.optical-drawer` (`side="right" | "left"`), sharing `overlayLock`, topmost Escape, backdrop close, and focus trap. |
| Imperative confirmation | `ConfirmProvider.tsx` | Root `useConfirm()` promise queue backed by a single `<ModalShell>` with async `onConfirm` busy-lock and inline error display. Replaces legacy per-view confirm dialogs. |
| Popover / context menu | `PopoverShell.tsx` | Portal wrapper over upstream `.optical-popover` with viewport clamping on mount & resize. Closes on outside `pointerdown`, `Escape`, and `resize` — never on unrelated DOM scroll events (e.g. terminal auto-scroll). |
| Toast notifications | `ToastProvider.tsx` | Portal `.optical-toast-stack` driven by upstream `createToastStackController` + imperative `toast()` helper. |

### Strict Z-Index Ladder

All layers align to upstream `--opt-z-*` tokens; never introduce ad-hoc `z-[9990]` overrides:

| Layer | Z-Index | Token / Source |
| --- | --- | --- |
| Fixed Navigation (TopBar / Mobile bottom nav) | `50` | `--opt-z-nav` (mobile bottom nav renders outside `#optical-viewport` so DOF/inert never detaches it) |
| Top-level Overlay Backdrop | `70` | `--opt-z-backdrop` |
| Floating Drawer (`.optical-drawer`) | `75` | `--opt-z-drawer` |
| Top-level Modal / Palette (`.optical-dialog-layer`) | `80` | `--opt-z-palette` |
| Nested Overlay (`depth = 1`, e.g., Confirm over Modal) | `81` / `82` | `getNestedOverlayZIndices(depth)` (backdrop `81`, surface `82`; clamped max `83` / `84`) |
| Popover / Context Menu / `OpticalSelect` dropdown | `85` | `--opt-z-popover` |
| Toast Stack (`.optical-toast-stack`) | `90` | `--opt-z-toast` |

---

## 5. Split External Store Architecture (`frontend/src/store/`)

The former monolithic React Context (`realtimeStore.tsx`) has been replaced by domain-split external
stores backed by `useSyncExternalStore` (all re-exported via `frontend/src/store/index.ts`) so
high-frequency log/process updates never re-render unrelated views:

| Module | Scope & Performance Contract |
| --- | --- |
| `configStore.ts` | Persistent configuration & discovery: `games`, `tools`, `managedTools`, `queues`, `schedules`, `adapters`, `settings`, `appMeta`, `localDiscovery`; abortable refreshes + optimistic CRUD mutations. |
| `runtimeStore.ts` | Live execution state: `toolStates`, `queueState`, `scheduleStates`, `runHistory`, `watchdogAlerts`, `webuiServices`, `wsStatus`, `authRequired`, `shutdownRemaining`. |
| `logStore.ts` | High-throughput terminal logs: monotonic `lineId`, single-pass `stripAnsi()` on ingest (never in render), `requestAnimationFrame`-batched subscriber commits (16ms fallback), bounded ring buffer (`maxLines`, default `2000`). |
| `processMonitorStore.ts` | OS process monitor snapshots: subscriber-counted polling (`acquireProcessMonitor`), single-flight in-flight request deduplication with `AbortController`, tab-visibility pause, and backend cache/staleness metadata. |
| `uiStore.ts` | Pure UI navigation & layout state: `activeTab`, 3-tier tools hierarchy (`selectedGameId` / `selectedManagedToolKey` / `selectedProcessId`), right diagnostics rail state (`rightRailOpen` / `rightRailWide` / `rightRailTab` + monotonic `focusRailSeq` / `focusRailTarget`), sidebar compat state, `settingsSubTab`, and `opticalSync`. |
| `wsBridge.ts` | Transport bridge: WebSocket connection lifecycle, exponential backoff (`1s → 30s`), automatic `/api/events/poll` fallback after 2 failures, `300ms` debounced status refresh, and `4401` remote-auth handling. |

Shared async workflow orchestration lives in `frontend/src/hooks/`:
- `useBackendRestart.ts`: triggers backend restart and polls `/api/state` with abortable exponential backoff until healthy.
- `useToolUpdateRunner.ts`: manages per-group & batch tool update checks and abortable progress polling.

---

## 6. Console Domain & Rendering Redlines

- **3-Tier Separation (Game → Tool → Process)**:
  - **Game (`GameEntry`)**: launch target, platform/emulator defaults, and fallback default
    `process_policy` / `window_control` (edited in `GameModal`).
  - **Tool (`tool_manager.py`, grouped by normalized `root_dir`)**: shared tool metadata, adapter
    binding, CLI/GUI/WebUI paths, unified update/sibling sync, and managed-group deletion (rendered
    by `ToolGroupCard` + `ToolSettingsModal`).
  - **Process (`ToolConfig`)**: individual workflow presets (args, execution mode/emulator index
    overrides, non-destructive `task_overrides` snapshot presets, external log, Watchdog, optional
    `process_policy_override` / `window_control_override`) edited in `ProcessDetailView`.
- **Card Workbench & Shared Drag-Sort**: cards collapse to summary and expand via `OpticalCollapse`
  (inner padding only, zero parent `gap-*` on the collapse wrapper); queue, schedule, and task-sequence
  reordering share one `SortableList` component.
- **Typography & Tabular Numerals**: use `.optical-tabular` (`tabular-nums`) on all counters, timers,
  versions, and queue positions; prefer the 6+1 `.gab-type-*` scale in §7.
- **Desktop Shell & TopBar**: `App.tsx` sets `document.documentElement.dataset.gabShell = "desktop"`
  and renders a single-row `h-12` `.optical-flat-nav.optical-liquid-glass` TopBar (logo-only brand,
  left-aligned pure-text nav `任务序列 / 脚本库 / WebUI / 全局设置 / 安卓入口`, no persistent online
  pill, Tauri window controls) above a locked `h-dvh overflow-hidden` shell with no left sidebar.
- **Right Diagnostics Rail**: no tab switcher; a single vertical stream (`CockpitCard` →
  `ProcessMonitorPanel` → `TerminalPanel` → `AnomaliesPanel`) inside
  `.gab-scroll-thin.gab-scroll-stable`, with `data-rail-section` wrappers and programmatic
  jump + expand + pulse driven by `focusRightRail()` / `focusRailSeq`. `TerminalPanel` uses
  `GabCollapsible` + memoized `TerminalLogRow` rows, a fixed `h-[280px]` scroll viewport, and
  timestamp/flag-guarded auto-follow scrolling.
- **Zero-CLS Inner Scrollbars**: root gutter is disabled on the desktop shell; inner scroll viewports
  use `.gab-scroll-stable` (`scrollbar-gutter: stable`) so expand/collapse never shifts layout width.
- **Backdrop Root Rule**: never set `opacity < 1` or transform/filter wrappers on ancestors of
  `backdrop-filter` elements (`.optical-backdrop`, `.optical-dialog`, `.optical-dialog-layer`,
  `.optical-toast-slot`, `.optical-flat-nav`).
- **Popover Placement**: `.optical-popover` animates only `opacity`, `transform`, and `visibility`
  (never `transition-all` or `top`/`left`/`width` transitions).
- **Console GPU Budget**: no WebGL hero shaders or canvas particle backgrounds in the console; respect
  `data-optical-reduced="true"` and `prefers-reduced-motion`.

---

## 7. Wave 1A Design System Foundation SSOT (Wave 2 Reference)

### 7.1 5-Level Surface Elevation (4-Theme Parity)

| Level | Role | Token / Class | oled / deep-cyan / eclipse-red | white |
| --- | --- | --- | --- | --- |
| L0 | Canvas | `bg-canvas` / `--opt-canvas` | `#000000` / `#020305` / `#030202` | `#f7f8fa` |
| L1 | Panel | `.gab-panel` / `.gab-card` | `--opt-surface-1` + `1px solid --opt-divider` | `#eef1f5` + divider |
| L2 | Sub-card / Row | `.gab-subpanel` / `.gab-row-card` | `--opt-surface-2` + `1px solid --opt-divider` | `#ffffff` + divider |
| L3 | Input Well | `.optical-input` / `.optical-select` / `--gab-input-bg` | `color-mix(in srgb, var(--opt-canvas) 62%, var(--opt-surface-1))` | `#ffffff` |
| L3 border | Input rim | `--gab-input-border` | `color-mix(in srgb, var(--opt-text-primary) 16%, transparent)` | `rgba(15, 23, 42, 0.18)` |
| L3 border hover | Input hover rim | `--gab-input-border-hover` | `color-mix(in srgb, var(--opt-text-primary) 32%, transparent)` | `rgba(15, 23, 42, 0.34)` |

### 7.2 6+1 Typography Scale

| Class | Size / Line-height | Weight | Family | Extra |
| --- | --- | --- | --- | --- |
| `.gab-type-page` | `20px / 28px` | `600` | `--opt-font-sans` | — |
| `.gab-type-section` | `15px / 22px` | `600` | `--opt-font-sans` | — |
| `.gab-type-card` | `14px / 20px` | `500` | `--opt-font-sans` | — |
| `.gab-type-body` | `13px / 20px` | `400` | `--opt-font-sans` | — |
| `.gab-type-meta` | `12px / 18px` | `400` | `--opt-font-sans` | — |
| `.gab-type-code` | `12px / 18px` | `400` | `--opt-font-mono` | `font-variant-numeric: tabular-nums` |
| `.gab-type-kpi` | `28px / 32px` | `600` | `--opt-font-mono` | `font-variant-numeric: tabular-nums` |

### 7.3 Orthogonal Focus Modes (Mutually Exclusive)

| Mode | Class | Trigger | Rule |
| --- | --- | --- | --- |
| Hover edge spotlight | `.optical-prism.prism-hover` | pointer hover (`--gab-mx` / `--gab-my`) | Border-mask radial glow only; **restricted strictly to primary cards/inputs**, **no** background change |
| Active / running prism | `.optical-prism.prism-active.gab-running-prism` (+ `[data-open="true"]` pickers) | active running task / open picker | Ambient-independent prism `::after` border beam; `.gab-running-prism` reserved for active running tasks; reduced-motion static fallback |
| Text luminance | `.gab-focus-text` | hover / `data-active` / `aria-selected` / `aria-current="page"` | muted → secondary → primary color only; zero pill/fill for borderless text navigation |
| Global keyboard ring | `:focus-visible` (restored) | keyboard focus | `1.5px solid var(--opt-focus-outline)` + `2px` offset inherited by buttons, links, switches, sliders, `.gab-chip` and `.gab-btn` |

### 7.4 Button, Badge, Tabs, Collapsible & Auto-Save Contracts

- **`GabButton`** (`components/ui/GabButton.tsx`): locked tiers `sm` `h-7 px-3 text-xs` (28px),
  `md` `h-8 px-3.5 text-[13px]` (32px), `lg` `h-9 px-4 text-[13px]` (36px); all tiers enforce
  `leading-none` (`line-height: 1`) so CJK fallback glyphs (`HarmonyOS Sans SC` / `Microsoft YaHei`)
  and Lucide SVG icons stay optically centered inside `inline-flex items-center` boxes (never mix
  literal `+`/`←` glyphs with SVG icons); `iconOnly` forces exact square `w-7 h-7` / `w-8 h-8` /
  `w-9 h-9` + `p-0`; variants `primary | secondary | tonal | ghost | danger`. Dense card/row action
  strips converge to `iconOnly` ghost/semantic buttons with descriptive `title` + `aria-label`
  tooltips. Legacy `.gab-btn` / `.gab-btn-sm` / `.gab-btn-lg` are height-aligned to `32 / 28 / 36px`
  with `box-sizing: border-box` and `line-height: 1`.
- **`ModalShell` Two-Tier Height Contract** (`components/overlay/ModalShell.tsx`):
  `heightMode="fixed"` (`.optical-dialog-fixed`: `height: min(640px, calc(100dvh - 3rem))` +
  `gab-scroll-stable` body) is mandatory for multi-mode / tabbed editor modals (`ScheduleEditorModal`,
  `GameModal`, `ToolSettingsModal`, `ToolDiscoveryModal`) so mode switches never cause vertical
  window jumps; compact confirmation/prompt dialogs (`ConfirmProvider`, `RemoteAuthModal`) retain
  `heightMode="auto"` (content-fit).
- **`GabBadge`** (`components/ui/GabBadge.tsx`): low-saturation restrained pill; `tone` `running |
  success | warning | danger | neutral`, `size` `sm` (20px) | `md` (22px), optional `dot` and `mono`.
  Use sparingly for status/counts — never as saturated pills or nav count bubbles.
- **`GabTabs` (SSOT universal tabs component)** (`components/ui/GabTabs.tsx`): props
  `items` (`id`, `label`, optional `icon` / `count` / `disabled` / `badgeDot` / `onClose` /
  `closeAriaLabel`), `value`, `onChange`, `variant: "browser" | "segmented" | "underline"`,
  `size: "sm" | "md"`, `trailing`, `className`, `ariaLabel`.
  - `browser`: Chrome/Edge-inspired folder tabs (`.gab-browser-tabs-bar` + `.gab-browser-tab`) with
    rounded top corners, 10px concave bottom fillets (`--opt-seg-bg`), subtle vertical separators
    between inactive tabs, optional inline `×` close button, and a full-width lightweight bottom
    hairline divider (`--opt-divider`). Used globally for entity/document tab strips (Game Tabs,
    WebUI Takeover Tabs, Config File Slots).
  - `segmented`: Optical `.optical-seg-group` pill track (`--opt-seg-track`) + gliding pill
    (`--opt-seg-bg` + `--opt-seg-shadow`). Used for Settings sections, Process Detail sections,
    Config sub-sections, and mode switches.
  - Full `tablist` / `tab` roles + Left/Right/Home/End keyboard nav.
- **`GabCollapsible`** (`components/ui/GabCollapsible.tsx`, thin wrapper over upstream
  `OpticalCollapsibleCard`): single left-aligned chevron inside `.optical-collapsible-chevron-btn`
  (`-90deg` collapsed / `0deg` open, `220ms var(--opt-ease)`).
  - `surface: "panel" (surface-1) | "card" (surface-2)`: outer `<section>` carries
    `.optical-prism.prism-hover` (and `.prism-active` when `running`).
  - `surface: "plain"`: transparent canvas section separated by hairline dividers; outer `<section>`
    omits `.optical-prism.prism-hover` / `.prism-active` completely, keeping the entire header row
    clickable while concentrating hover/focus onto the left 26px circular `.optical-collapsible-chevron-btn`
    with symmetric compact vertical spacing.
  - Body animates via `.optical-collapsible-grid` (`grid-template-rows 0fr → 1fr`, `280ms var(--opt-ease)`)
    with `inert` on collapsed content and zero ResizeObserver jitter.
- **`useAutoSave<T>`** (`hooks/useAutoSave.ts`): options `{ save, debounceMs?, validate?, onRollback?,
  onError? }`; returns `{ schedule(value), flush(value), status: "idle" | "saving" | "saved" | "error",
  errorMessage, clearStatus() }`. Monotonic sequence counter drops out-of-order stale completions,
  validates before saving, rolls back via `onRollback` on validation/save failure, and clears timers
  on unmount. Wave 2 editors should use this for non-destructive auto-saved forms instead of ad-hoc
  debounce/rollback state.
