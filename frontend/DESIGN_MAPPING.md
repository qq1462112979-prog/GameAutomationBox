# GAB Design Mapping — Vercel × Optical Lens v3.0

Engineering mapping for the GAB next-generation desktop/mobile console (Phase 0–3) onto the
vendored `Vercel × Optical Lens v3.0` foundation (`frontend/src/optical/`). This document is
the implementation contract for layout, theme defaults, GPU budget, and the consolidated
issues `#45`, `#46`, and `#47`.

## 1. Borderless Tonal Elevation

GAB uses tonal surface steps instead of borders to express hierarchy:

| Layer | Token / Utility | Usage in GAB console |
| --- | --- | --- |
| Z0 Canvas | `--opt-canvas` (`bg-canvas`, `html/body`) | Page background, root scroll canvas |
| Z1 Surface-1 | `--opt-surface-1` (`bg-surface-1`) | Main content shell / viewport workspace container |
| Z2 Surface-2 | `--opt-surface-2` (`bg-surface-2`) | Cards, panels, sticky nav content, select triggers, popovers |
| Z3 Surface-3 | `--opt-surface-3` (`bg-surface-3`) | Nested controls/rows inside Z2 cards, input wells, mini readout tiles |

- Cards and panels have **zero default borders** — never add `border border-divider` to cards, panels, or drawers.
- 1px hairlines (`--opt-divider`) are reserved for **data tables** (`.optical-table` row separators) and **group dividers** only.
- Do not nest more than two framed surfaces; inside a Z2 card use `bg-surface-3`, spacing, or hairline dividers instead of another bordered card.

## 2. 4D Orthogonal Defaults

GAB ships a quiet console default, persisted under localStorage key `optical-lens-config-v3`
and applied synchronously in `frontend/index.html` before first paint (anti-FOUC):

| Dimension | GAB Default | Runtime Options | Toggle Surface |
| --- | --- | --- | --- |
| `data-theme` | `oled` | `oled`, `white`, `deep-cyan`, `eclipse-red` | `OpticalSegmentedControl` in nav |
| `data-prism` | `on` | `on`, `apo` | Fixed-width `APO` pill |
| `data-ambient` | `off` | `on`, `off` | Fixed-width `Ambient` pill |
| `data-font` | `geist` | `geist`, `inter` | Fixed-width `Geist` / `Inter` pill |

- `ambient: "off"` is the quiet-console baseline; ambient spectrum motion is opt-in.
- Runtime changes flow through `useOpticalConfig().updateConfig()` → `setOpticalConfig()` and update `<html>` attributes plus localStorage in one write.
- `data-optical-reduced` honors the user/system reduced-motion preference and remains orthogonal to the 4D state.

## 3. Console GPU & Density Guardrails

- **No WebGL hero shaders** or canvas particle backgrounds in the console; all optical effects are CSS/DOM based.
- **No `.optical-prism` on high-frequency log rows or small pill buttons.** Prism spotlight is reserved for low-frequency emphasis controls and primary cards where the 1px spot does not repaint during log streaming.
- **Single Focus Mechanism rule per container**: each container selects **exactly one** of:
  1. Prism spotlight (`.optical-prism.prism-hover` / `prism-focus-within`),
  2. Telemetry luma list (`.optical-luma-list` with `.optical-luma-item[data-selected]`), or
  3. Shallow depth-of-field (`.optical-dof-grid` / `.optical-dof-card` / `.optical-dof-item`).
- Never stack prism borders, luma-list dimming, or DOF blur in the same container or on the same row group.
- Large log/history panels use `.optical-scroll-viewport` / `OpticalScrollArea` with virtualization-friendly rows and no per-row backdrop filters.

## 4. Acceptance Mapping for Consolidated Frozen Issues

### `#45` — Typography Roles, Tabular Numerals, Metadata Demotion, Action Grouping

- **Font roles**: sans (`--opt-font-sans`) for titles/body/controls; mono (`--opt-font-mono`) for eyebrows, IDs, timestamps, counts, and machine metadata. Swap follows `data-font="geist|inter"` automatically through the token stack.
- **`.optical-tabular`** is mandatory on counters, elapsed times, version strings, queue positions, and other changing numeric readouts.
- **Metadata badge demotion**: secondary metadata uses `text-ink-subtle` / `text-[10px]`–`text-[11px]` mono labels rather than filled, high-saturation badges.
- **Action button grouping**: group actions into one visual cluster using the standard primitives — `.optical-btn-primary` (single primary action), `.optical-btn-tonal` (secondary), `.optical-btn-ghost` (tertiary/icon). No one-off button colors; fixed-width toggle pills prevent layout shift when labels change.

### `#46` — Card Workbench via `OpticalCollapse` + `.optical-spatial-dock`; Game / Tool / Process Separation

- **Card workbench**: cards collapse to a summary line and expand into the working surface with `OpticalCollapse` ("折叠即摘要，展开即工作台"). Spacing between the header and the collapsed body lives inside the child (`pt-4`); zero `gap-*` or `space-y-*` on the collapse wrapper or its immediate parent chain.
- **Spatial dock**: persistent card actions use `.optical-spatial-dock` so controls glide cleanly between collapsed and expanded anchors without teleporting or layout jumps.
- **Layer separation**: Game (`GameEntry`: platform, executable/emulator path, process control policy) → Tool (`ToolConfig`/adapter card: arguments, execution mode, task overrides, watchdog) → Process (read-only monitor/kill panel). The card workbench must not merge process controls into game config fields; process monitoring consumes adapter `associated_processes` / `process_hints` only.

### `#47` — Unified Drag-Sort Interaction + `.optical-luma-list`

- **Unified drag-sort**: one shared drag-sort interaction model across queue, schedule, and task-sequence ordering (same handle, insertion indicator, keyboard move fallback, optimistic order with server confirmation). Do not fork per-view drag implementations.
- **`.optical-luma-list`** is the single focus mechanism for dense selectable queues/tables: each row is `.optical-luma-item` with `data-selected="true|false"`; unselected rows dim to `opacity 0.36` while hovered/selected rows stay at full opacity. No text blur, no left accent bar, and never combined with `.optical-prism` inside the same list container.

## 5. CSS Engine Redlines

- **Zero-CLS scrollbar**: keep `html { scrollbar-gutter: stable; }` as the only root gutter reservation (never add a second gutter on `body` or scroll containers).
- **Backdrop Root rule**: never animate or set `opacity < 1` (or add filter/clip transforms) on ancestors of elements using `backdrop-filter` — `.optical-toast-slot`, `.optical-backdrop`, `.optical-dialog`, `.optical-dialog-layer`, `.optical-flat-nav` stay `opacity: 1`; animate transform/height and let child surfaces fade.
- **`.optical-popover` positioning**: animate only `opacity`, `transform`, and `visibility`; never use `transition-all` and never transition `top` / `left` / `width` (portal coordinates must land instantly at the measured anchor).
- Modal/drawer open state must call `setOverlayOpen(true)` so `#optical-viewport` and sibling `.optical-flat-nav` receive `inert` + `aria-hidden` while `.optical-toast-stack` remains interactive above overlays.
- Reduced motion: respect `data-optical-reduced="true"` and `prefers-reduced-motion` (collapse/popover/dock transitions disabled, glass falls back to solid `--opt-surface-2`).
