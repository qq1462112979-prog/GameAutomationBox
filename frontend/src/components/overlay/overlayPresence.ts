import { useEffect, useState } from "react";

/**
 * Returns true when CSS transitions/animations are active in the current runtime.
 * Returns false in reduced-motion mode or headless jsdom environments so overlays
 * and disclosures never stall behind un-fired CSS transitions.
 */
export function supportsCssMotion(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (document.documentElement.dataset.opticalReduced === "true") {
    return false;
  }
  if (/jsdom/i.test(window.navigator.userAgent)) {
    return false;
  }
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return false;
  }
  return true;
}

export interface PresenceState {
  /** Whether the animated surface should remain mounted in the DOM. */
  mounted: boolean;
  /** Whether `data-open="true"` should be applied to trigger CSS enter/exit transitions. */
  visible: boolean;
}

export interface UsePresenceOptions {
  /**
   * When true (default, e.g. modals/drawers/sheets), mounting while `open` is already
   * true still starts from `visible=false` for one paint frame so CSS entrance runs.
   * Set false for layout panels (like the docked rail) that should settle silently on load.
   */
  animateOnMount?: boolean;
}

/**
 * Two-phase mount/visibility hook for Optical Lens CSS transitions.
 * - Enter: mounts with `data-open="false"` then flips `data-open="true"` on the next
 *   paint frame so `transform`, `opacity`, and `backdrop-filter` interpolate smoothly.
 * - Exit: flips `data-open="false"` immediately and keeps DOM mounted for `exitDurationMs`
 *   so the full reverse exit transition completes before unmounting.
 */
export function usePresence(
  open: boolean,
  exitDurationMs = 360,
  options: UsePresenceOptions = {},
): PresenceState {
  const { animateOnMount = true } = options;
  const animated = supportsCssMotion();

  const [mounted, setMounted] = useState<boolean>(open);
  const [visible, setVisible] = useState<boolean>(
    open && (!animated || !animateOnMount),
  );

  // Keep mounted synchronously when opening so first render already places DOM at data-open="false".
  if (open && !mounted) {
    setMounted(true);
  }

  useEffect(() => {
    if (!animated) {
      setMounted(open);
      setVisible(open);
      return;
    }

    if (open) {
      setMounted(true);
      let raf2 = 0;
      const raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          setVisible(true);
        });
      });
      return () => {
        window.cancelAnimationFrame(raf1);
        if (raf2) window.cancelAnimationFrame(raf2);
      };
    }

    setVisible(false);
    if (!mounted) return;

    const timer = window.setTimeout(() => {
      setMounted(false);
    }, exitDurationMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open, animated, exitDurationMs, mounted]);

  if (!animated) {
    return { mounted: open, visible: open };
  }

  return {
    mounted: open || mounted,
    visible: open && visible,
  };
}
