# Vendored Upstream: Vercel × Optical Lens v3.0

GAB vendors the `Vercel × Optical Lens` foundation as an internal UI foundation layer so the
Phase 1–3 React console can be built offline, reproducibly, and under GAB console discipline.

## Provenance

| Field | Value |
| --- | --- |
| Upstream package | `@optical-lens/template` |
| Upstream version | `v3.0.0` |
| Upstream commit | `46ef7be` |
| Vendored location | `frontend/src/optical/` |
| Role in GAB | Internal UI foundation layer (tokens, runtime engine, React primitives) |

## Vendored Files (17)

| File | Layer | Purpose |
| --- | --- | --- |
| `core/optical-tokens.css` | Core | 4D theme tokens, tonal surfaces, prism/glass/DOF/toast/dialog/collapsible CSS engine (including nested-prism hover exclusion & glass popover/split styles) |
| `core/optical-engine.ts` | Core | Framework-agnostic runtime: config state, anti-FOUC script, spotlight, toast stack, overlay `inert`, scrollbars, sliders |
| `core/tailwind-theme.css` | Core | Tailwind v4 `@theme` mapping from Optical tokens to utility classes |
| `core/tailwind-v3-preset.ts` | Core | Optional Tailwind v3 preset mirror from upstream `src/core/` |
| `react/index.ts` | React | Public barrel exporting primitives, hooks, and config types |
| `react/OpticalProvider.tsx` | React | Root provider binding `initOpticalEngine`, config subscription, delegated spotlights, overlay state |
| `react/OpticalAnchorNav.tsx` | React | Vertical waterfall anchor navigation with scroll-spy, smooth scroll & sliding active rail |
| `react/OpticalCollapse.tsx` | React | Measured-height zero-CLS collapse / workbench disclosure container |
| `react/OpticalCollapsibleCard.tsx` | React | Standardized borderless collapsible card with single left chevron button & plain/surface variants |
| `react/OpticalPopover.tsx` | React | Glass portal popover anchored to trigger with optional 1:1 width lock & split dividers |
| `react/OpticalSegmentedControl.tsx` | React | Gliding-pill radiogroup segmented control |
| `react/OpticalSelect.tsx` | React | Portal-anchored combobox replacing native `<select>` with editable mode, trigger-width lock & 3-tier `xs`/`sm`/`md` height parity |
| `react/OpticalSlideView.tsx` | React | Horizontal directional slide transition container for page/tab/drilldown navigation |
| `react/OpticalScrollArea.tsx` | React | Overlay floating-scrollbar container |
| `react/OpticalScrollEdgeFade.tsx` | React | Smooth-transition top/bottom edge blur-mask indicator for scrollable regions |
| `react/useOpticalConfig.ts` | React | Reactive 4D config hook (works inside or outside the provider) |
| `react/usePrismSpotlight.ts` | React | Element-scoped rAF prism spotlight binder |

## Why Vendored

- **Offline builds**: no runtime network fetch, CDN dependency, or registry access is needed to compile the Phase 0–3 console.
- **CI stability**: builds and tests are pinned to the exact `v3.0.0` / `46ef7be` snapshot, eliminating upstream drift and surprise breaking changes between GAB commits.
- **GAB-specific console discipline**: the tokens, reduced-GPU defaults (`ambient: "off"`), and primitive contracts are reviewed in-tree alongside GAB's design mapping (`frontend/DESIGN_MAPPING.md`), desktop/mobile console rules, and accessibility tests.

## Local Rules

- Treat everything under `frontend/src/optical/core/` and `frontend/src/optical/react/` as vendored upstream code: do not apply ad-hoc local edits.
- GAB application code belongs outside this directory (`frontend/src/styles/app.css`, `frontend/src/App.tsx`, `frontend/src/api/`, etc.) and consumes the barrel exports from `frontend/src/optical/react/index.ts`.
- GAB defaults (OLED, prism on, ambient off, Geist) are supplied by the application at `<OpticalProvider defaults={...}>` and mirrored in `frontend/index.html`.

## Syncing Upstream Updates

1. Identify the target upstream release/tag and commit hash for `@optical-lens/template`.
2. Diff the 14 files listed above against that upstream snapshot in a scratch checkout; ignore unrelated upstream demo pages.
3. Port upstream changes file-by-file, preserving the vendored paths under `frontend/src/optical/`.
4. Re-check GAB integration points: `getOpticalInitScript` vs `frontend/index.html`, provider defaults in `frontend/src/main.tsx`, Tailwind v4 imports in `frontend/src/styles/app.css`, and font `@font-face` declarations in `frontend/src/styles/fonts.css`.
5. Update the provenance table above (version + commit) in the same change.
6. Verify with `npm run typecheck`, `npm test`, and `npm run build` in `frontend/`.
