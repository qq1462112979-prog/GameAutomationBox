/**
 * ============================================================================
 * VERCEL x OPTICAL LENS — Typography Persona Helper (v3.1)
 *
 * Framework-agnostic, zero-dependency, SSR-safe helper that switches the
 * 3-track semantic typography persona on <html> via `data-optical-typography`:
 * - `editorial` (default): Songti/Serif display titles & subheads x clean sans
 *   body x tabular mono instrument data.
 * - `technical`: Geometric sans display & body throughout x tabular mono data.
 * ============================================================================
 */

export type OpticalTypographyMode = 'editorial' | 'technical';

export const OPTICAL_TYPOGRAPHY_STORAGE_KEY = 'optical-typography-mode';
export const OPTICAL_TYPOGRAPHY_ATTR = 'data-optical-typography';
export const DEFAULT_OPTICAL_TYPOGRAPHY: OpticalTypographyMode = 'editorial';

const VALID_MODES: ReadonlySet<string> = new Set<OpticalTypographyMode>([
  'editorial',
  'technical',
]);

export function isOpticalTypographyMode(value: unknown): value is OpticalTypographyMode {
  return typeof value === 'string' && VALID_MODES.has(value);
}

function getRootElement(): HTMLElement | null {
  return typeof document !== 'undefined' ? document.documentElement : null;
}

function readStoredMode(): OpticalTypographyMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(OPTICAL_TYPOGRAPHY_STORAGE_KEY);
    return isOpticalTypographyMode(raw) ? raw : null;
  } catch {
    return null;
  }
}

function readDomMode(): OpticalTypographyMode | null {
  const root = getRootElement();
  if (!root) return null;
  const raw = root.getAttribute(OPTICAL_TYPOGRAPHY_ATTR);
  return isOpticalTypographyMode(raw) ? raw : null;
}

/**
 * Reads the active typography persona from persisted storage, falling back to
 * the current DOM attribute and finally the default `editorial` mode.
 */
export function readOpticalTypography(): OpticalTypographyMode {
  return readStoredMode() ?? readDomMode() ?? DEFAULT_OPTICAL_TYPOGRAPHY;
}

/**
 * Applies a typography persona to `document.documentElement` and optionally
 * persists the choice to localStorage. Returns the normalized mode.
 */
export function applyOpticalTypography(
  mode: OpticalTypographyMode,
  persist = true,
): OpticalTypographyMode {
  const normalized: OpticalTypographyMode = isOpticalTypographyMode(mode)
    ? mode
    : DEFAULT_OPTICAL_TYPOGRAPHY;

  const root = getRootElement();
  if (root) {
    root.setAttribute(OPTICAL_TYPOGRAPHY_ATTR, normalized);
  }

  if (persist && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(OPTICAL_TYPOGRAPHY_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota or privacy restrictions.
    }
  }

  return normalized;
}

/**
 * Initializes the typography persona from persisted storage (or an existing
 * inline DOM attribute), falling back to `defaultMode`. Safe during SSR.
 */
export function initOpticalTypography(
  defaultMode: OpticalTypographyMode = DEFAULT_OPTICAL_TYPOGRAPHY,
): OpticalTypographyMode {
  const fallback: OpticalTypographyMode = isOpticalTypographyMode(defaultMode)
    ? defaultMode
    : DEFAULT_OPTICAL_TYPOGRAPHY;
  const resolved = readStoredMode() ?? readDomMode() ?? fallback;
  return applyOpticalTypography(resolved, true);
}
