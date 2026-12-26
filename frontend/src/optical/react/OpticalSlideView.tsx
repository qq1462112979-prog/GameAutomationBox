import { useEffect, useState, type ReactNode } from 'react';

export type OpticalSlideDirection = -1 | 0 | 1;

export interface OpticalSlideViewProps {
  /** Active view / tab identifier; changing it triggers a directional horizontal slide. */
  activeKey: string | number;
  /** Optional ordered list of keys used to derive left/right slide direction automatically. */
  order?: readonly (string | number)[];
  /** Explicit direction override: `1` slides in from the right (forward), `-1` from the left (backward), `0` disables slide. */
  direction?: OpticalSlideDirection;
  /** Skip animation for the current transition (e.g. when a shared-element FLIP morph handles the motion). */
  skipAnimation?: boolean;
  children?: ReactNode;
  className?: string;
  paneClassName?: string;
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return true;
  if (document.documentElement.getAttribute('data-optical-reduced') === 'true') return true;
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

const SLIDE_SETTLE_MS = 320;

function computeSlideDirection(
  prevKey: string | number,
  nextKey: string | number,
  order?: readonly (string | number)[],
  direction?: OpticalSlideDirection,
  skipAnimation?: boolean,
): 'none' | 'forward' | 'backward' {
  if (skipAnimation || prefersReducedMotion()) return 'none';
  if (direction === 1) return 'forward';
  if (direction === -1) return 'backward';
  if (direction === 0) return 'none';
  if (order && order.length > 0) {
    const prevIdx = order.indexOf(prevKey);
    const nextIdx = order.indexOf(nextKey);
    if (prevIdx !== -1 && nextIdx !== -1 && prevIdx !== nextIdx) {
      return nextIdx > prevIdx ? 'forward' : 'backward';
    }
  }
  return 'forward';
}

/**
 * Optical Lens Directional Horizontal Slide Transition Container.
 *
 * - Slides newly active tabs/pages horizontally (`translate3d(±28px, 0, 0) -> 0` + fade)
 *   using `var(--opt-ease)` (280ms) based on tab order or explicit `direction`.
 * - Skips animation on initial mount and clears `transform` / `overflow-x: clip` once settled
 *   so fixed popovers, sticky headers, and nested FLIP transitions are never trapped.
 * - Strictly respects `prefers-reduced-motion` and `data-optical-reduced="true"`.
 */
export function OpticalSlideView({
  activeKey,
  order,
  direction,
  skipAnimation = false,
  children,
  className = '',
  paneClassName = '',
}: OpticalSlideViewProps) {
  const [slideState, setSlideState] = useState<{
    key: string | number;
    dir: 'none' | 'forward' | 'backward';
    token: number;
  }>({ key: activeKey, dir: 'none', token: 0 });

  let activeDir = slideState.dir;
  let activeToken = slideState.token;
  if (slideState.key !== activeKey) {
    const nextDir = computeSlideDirection(slideState.key, activeKey, order, direction, skipAnimation);
    activeDir = nextDir;
    activeToken = slideState.token + 1;
    setSlideState({ key: activeKey, dir: nextDir, token: activeToken });
  }

  useEffect(() => {
    if (activeDir === 'none') return;
    const timer = window.setTimeout(() => {
      setSlideState((cur) => (cur.token === activeToken ? { ...cur, dir: 'none' } : cur));
    }, SLIDE_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [activeDir, activeToken]);

  const isSliding = activeDir !== 'none';

  return (
    <div
      className={`optical-slide-stage ${className}`.trim()}
      data-sliding={isSliding ? 'true' : 'false'}
    >
      <div
        key={String(activeKey)}
        className={`optical-slide-pane ${paneClassName}`.trim()}
        data-slide-dir={activeDir}
        onAnimationEnd={() => {
          if (isSliding) {
            setSlideState((cur) => (cur.token === activeToken ? { ...cur, dir: 'none' } : cur));
          }
        }}
      >
        {children}
      </div>
    </div>
  );
}
