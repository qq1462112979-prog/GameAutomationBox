/**
 * Typography persona preference (3-Track Semantic Font System: Display x UI Sans x Tech Mono).
 * Persists independently in localStorage and applies `data-gab-cjk-font` on <html>
 * while mapping onto upstream Optical Lens typography helpers (`editorial` <-> `editorial`,
 * `optical` <-> `technical`) via `applyOpticalTypography`.
 *
 * Two focused presets:
 * - `editorial` (default, inspired by BBChannel-plus Chaldea): Serif Display titles
 *   (Source Han Serif / Noto Serif SC) x Clean Sans UI body x Technical Mono data.
 * - `optical` (refined original): Geometric Sans Display titles x Clean Sans UI body x Mono data.
 */

import {
  applyOpticalTypography,
  readOpticalTypography,
  type OpticalTypographyMode,
} from "../optical/core/optical-typography.js";

export type CjkFontTheme = "editorial" | "optical";

export interface CjkFontOption {
  id: CjkFontTheme;
  label: string;
  hint: string;
}

export const CJK_FONT_STORAGE_KEY = "gab_font_style_v2";
export const DEFAULT_CJK_FONT_THEME: CjkFontTheme = "editorial";

export const CJK_FONT_OPTIONS: readonly CjkFontOption[] = [
  {
    id: "editorial",
    label: "典雅编排",
    hint: "宋体标题 · 无衬线正文",
  },
  {
    id: "optical",
    label: "光学精密",
    hint: "全无衬线极简风格",
  },
] as const;

const VALID_THEMES = new Set<string>(CJK_FONT_OPTIONS.map((o) => o.id));

const THEME_TO_OPTICAL: Record<CjkFontTheme, OpticalTypographyMode> = {
  editorial: "editorial",
  optical: "technical",
};

const OPTICAL_TO_THEME: Record<OpticalTypographyMode, CjkFontTheme> = {
  editorial: "editorial",
  technical: "optical",
};

export function isCjkFontTheme(value: unknown): value is CjkFontTheme {
  return typeof value === "string" && VALID_THEMES.has(value);
}

export function getStoredCjkFontTheme(): CjkFontTheme {
  try {
    const raw = window.localStorage.getItem(CJK_FONT_STORAGE_KEY);
    if (isCjkFontTheme(raw)) {
      return raw;
    }
  } catch {
    // Ignore restricted storage access.
  }
  return OPTICAL_TO_THEME[readOpticalTypography()] ?? DEFAULT_CJK_FONT_THEME;
}

export function applyCjkFontTheme(theme: CjkFontTheme, persist = true): CjkFontTheme {
  const normalized: CjkFontTheme = isCjkFontTheme(theme)
    ? theme
    : DEFAULT_CJK_FONT_THEME;
  applyOpticalTypography(THEME_TO_OPTICAL[normalized], persist);
  if (typeof document !== "undefined") {
    document.documentElement.dataset.gabCjkFont = normalized;
  }
  if (persist) {
    try {
      window.localStorage.setItem(CJK_FONT_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota or privacy restrictions.
    }
  }
  return normalized;
}
