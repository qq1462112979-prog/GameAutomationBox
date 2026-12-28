'use client';

import { useEffect, useState, type CSSProperties, type RefObject } from 'react';

export interface OpticalScrollEdgeFadeProps {
  /** Scrollable element ref whose scrollTop / scrollHeight drives the edge blur intensity. */
  targetRef: RefObject<HTMLElement | null>;
  /** Render the top 3-layer progressive blur edge (default: `true`). */
  top?: boolean;
  /** Render the bottom 1-layer progressive blur edge (default: `true`). */
  bottom?: boolean;
  /** Height of the top edge fade overlay in px (default: `44`). */
  topHeight?: number;
  /** Height of the bottom edge fade overlay in px (default: `40`). */
  bottomHeight?: number;
  /** Top offset inside the relative scroll wrapper in px (default: `0`). */
  topOffset?: number;
  /** Right inset in px so the blur overlay stays clear of native scrollbars (default: `0`). */
  rightInset?: number;
  /** Scroll distance in px over which edge blur smoothly ramps from 0 to 1 (default: `24`). */
  fadeDistance?: number;
  className?: string;
}

interface EdgeFadeState {
  topOpacity: number;
  bottomOpacity: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 1;
  return Math.round(value * 100) / 100;
}

/**
 * Container-scoped progressive scroll-edge blur backed by `.optical-pb-scoped` and
 * `.optical-pb-layer` leaves.
 *
 * IMPORTANT (Chromium Backdrop-Root Safety):
 * Never animate `opacity` on the `.optical-pb-top` / `.optical-pb-bottom` wrapper itself,
 * because an ancestor with `opacity < 1` creates a Chromium Backdrop Root that prevents
 * descendant `backdrop-filter` layers from sampling outside content until opacity hits `1`
 * (causing a sudden 0-transition snap). Instead, `--opt-pb-opacity` and `data-visible`
 * drive opacity directly on each leaf `.optical-pb-layer`.
 */
export function OpticalScrollEdgeFade({
  targetRef,
  top = true,
  bottom = true,
  topHeight = 44,
  bottomHeight = 40,
  topOffset = 0,
  rightInset = 0,
  fadeDistance = 24,
  className = '',
}: OpticalScrollEdgeFadeProps) {
  const [state, setState] = useState<EdgeFadeState>({
    topOpacity: 0,
    bottomOpacity: 0,
  });

  useEffect(() => {
    const el = targetRef.current;
    if (!el) return;
    const ramp = Math.max(1, fadeDistance);

    const update = () => {
      const scrollTop = el.scrollTop;
      const remaining = el.scrollHeight - (scrollTop + el.clientHeight);
      const nextTop = top ? clamp01(scrollTop / ramp) : 0;
      const nextBottom = bottom ? clamp01(remaining / ramp) : 0;
      setState((prev) =>
        prev.topOpacity === nextTop && prev.bottomOpacity === nextBottom
          ? prev
          : { topOpacity: nextTop, bottomOpacity: nextBottom }
      );
    };

    update();
    el.addEventListener('scroll', update, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(el);
    }

    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, [targetRef, top, bottom, fadeDistance]);

  const extra = className.trim();
  const topVisible = state.topOpacity > 0;
  const bottomVisible = state.bottomOpacity > 0;

  const topStyle = {
    top: topOffset,
    height: topHeight,
    '--opt-pb-opacity': String(state.topOpacity),
    ...(rightInset > 0 ? { '--opt-pb-right-inset': `${rightInset}px` } : {}),
  } as CSSProperties;

  const bottomStyle = {
    height: bottomHeight,
    '--opt-pb-opacity': String(state.bottomOpacity),
    ...(rightInset > 0 ? { '--opt-pb-right-inset': `${rightInset}px` } : {}),
  } as CSSProperties;

  return (
    <>
      {top ? (
        <div
          className={`optical-pb-top optical-pb-scoped${extra ? ` ${extra}` : ''}`}
          data-visible={topVisible ? 'true' : 'false'}
          style={topStyle}
          aria-hidden="true"
        >
          <div className="optical-pb-layer optical-pb-t1" />
          <div className="optical-pb-layer optical-pb-t2" />
          <div className="optical-pb-layer optical-pb-t3" />
          <div className="optical-pb-layer optical-pb-top-scrim" />
        </div>
      ) : null}
      {bottom ? (
        <div
          className={`optical-pb-bottom optical-pb-scoped${extra ? ` ${extra}` : ''}`}
          data-visible={bottomVisible ? 'true' : 'false'}
          style={bottomStyle}
          aria-hidden="true"
        >
          <div className="optical-pb-layer optical-pb-b1" />
          <div className="optical-pb-layer optical-pb-bot-scrim" />
        </div>
      ) : null}
    </>
  );
}

export default OpticalScrollEdgeFade;
