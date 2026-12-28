'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

export type OpticalPopoverAlign = 'left' | 'right';
export type OpticalPopoverPlacement = 'auto' | 'bottom' | 'top';
export type OpticalPopoverSplit = 'none' | 'x' | 'y';

export interface OpticalPopoverRect {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface OpticalPopoverProps {
  open: boolean;
  onClose: () => void;
  anchorRef?: RefObject<HTMLElement | null>;
  anchorRect?: OpticalPopoverRect | null;
  point?: { x: number; y: number } | null;
  align?: OpticalPopoverAlign;
  placement?: OpticalPopoverPlacement;
  offset?: number;
  /** Lock popover width strictly equal to the trigger rect width (clamped to viewport margins). */
  matchTriggerWidth?: boolean;
  /** Minimum popover width when `matchTriggerWidth` is false (e.g. context menus). */
  minWidth?: number;
  /** Structural split hint (`x` for left/right split, `y` for top/bottom split, `none` default). */
  split?: OpticalPopoverSplit;
  role?: 'dialog' | 'menu' | 'listbox';
  ariaLabel?: string;
  className?: string;
  testId?: string;
  children: ReactNode;
}

interface PopoverCoords {
  top: number;
  left: number;
  width?: number;
  placement: 'top' | 'bottom';
}

const VIEWPORT_MARGIN = 8;
const EXIT_UNMOUNT_MS = 200;

function resolveAnchorRect(
  anchorRef?: RefObject<HTMLElement | null>,
  anchorRect?: OpticalPopoverRect | null,
  point?: { x: number; y: number } | null
): { rect: OpticalPopoverRect; isPoint: boolean } | null {
  if (anchorRef?.current) {
    const r = anchorRef.current.getBoundingClientRect();
    return {
      rect: {
        top: r.top,
        left: r.left,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      },
      isPoint: false,
    };
  }
  if (anchorRect) {
    return { rect: anchorRect, isPoint: false };
  }
  if (point) {
    return {
      rect: {
        top: point.y,
        left: point.x,
        right: point.x,
        bottom: point.y,
        width: 0,
        height: 0,
      },
      isPoint: true,
    };
  }
  return null;
}

/**
 * Canonical anchored floating glass popover primitive backed by `.optical-popover`
 * and `.optical-prism.prism-hover`.
 *
 * - Keeps the portal mounted during the `0.18s var(--opt-ease)` close fade-out with last
 *   measured coordinates preserved so open/close transitions always play smoothly in place.
 * - Strictly locks width equal to the trigger rect when `matchTriggerWidth` is enabled.
 * - Uses the template's borderless frosted glass material (`backdrop-filter: var(--opt-glass-filter)`)
 *   with automatic opaque fallback under `data-optical-reduced="true"` / `prefers-reduced-motion`.
 */
export function OpticalPopover({
  open,
  onClose,
  anchorRef,
  anchorRect,
  point,
  align = 'left',
  placement = 'auto',
  offset = 6,
  matchTriggerWidth = false,
  minWidth,
  split = 'none',
  role = 'dialog',
  ariaLabel,
  className = '',
  testId,
  children,
}: OpticalPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const computePosition = useCallback(() => {
    const resolved = resolveAnchorRect(anchorRef, anchorRect, point);
    if (!resolved) return;

    const { rect, isPoint } = resolved;
    const el = popoverRef.current;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
    const maxViewportWidth = Math.max(0, vw - VIEWPORT_MARGIN * 2);

    const lockedWidth =
      matchTriggerWidth && !isPoint && rect.width > 0
        ? Math.round(Math.min(rect.width, maxViewportWidth))
        : undefined;

    const measuredWidth = el ? el.offsetWidth : 0;
    const measuredHeight = el ? el.offsetHeight : 0;
    const effectiveWidth =
      lockedWidth ?? Math.max(measuredWidth || 200, minWidth ?? 0);
    const effectiveHeight = measuredHeight || 180;
    const gap = isPoint ? 0 : offset;

    let resolvedPlacement: 'top' | 'bottom';
    if (placement === 'top') {
      resolvedPlacement = 'top';
    } else if (placement === 'bottom') {
      resolvedPlacement = 'bottom';
    } else {
      const spaceBelow = vh - rect.bottom - gap - VIEWPORT_MARGIN;
      const spaceAbove = rect.top - gap - VIEWPORT_MARGIN;
      resolvedPlacement =
        spaceBelow < effectiveHeight && spaceAbove > spaceBelow
          ? 'top'
          : 'bottom';
    }

    let top =
      resolvedPlacement === 'bottom'
        ? rect.bottom + gap
        : rect.top - gap - effectiveHeight;

    const maxTop = Math.max(
      VIEWPORT_MARGIN,
      vh - effectiveHeight - VIEWPORT_MARGIN
    );
    top = Math.min(Math.max(VIEWPORT_MARGIN, top), maxTop);

    let left =
      align === 'right' && !isPoint
        ? rect.right - effectiveWidth
        : rect.left;

    const maxLeft = Math.max(
      VIEWPORT_MARGIN,
      vw - effectiveWidth - VIEWPORT_MARGIN
    );
    left = Math.min(Math.max(VIEWPORT_MARGIN, left), maxLeft);

    setCoords({
      top: Math.round(top),
      left: Math.round(left),
      width: lockedWidth,
      placement: resolvedPlacement,
    });
  }, [
    anchorRef,
    anchorRect,
    point,
    align,
    placement,
    offset,
    matchTriggerWidth,
    minWidth,
  ]);

  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    setVisible(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, EXIT_UNMOUNT_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !mounted) return;
    computePosition();

    // Defer flipping data-open="true" by one animation frame after initial mount
    // so CSS transitions from closed (opacity: 0, translate3d(0, ±4px, 0) scale(0.985))
    // to open smoothly on the very first paint.
    let rafId = 0;
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      rafId = window.requestAnimationFrame(() => {
        computePosition();
        setVisible(true);
      });
    } else {
      setVisible(true);
    }

    const el = popoverRef.current;
    const anchorEl = anchorRef?.current ?? null;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && (el || anchorEl)) {
      ro = new ResizeObserver(() => {
        computePosition();
      });
      if (el) ro.observe(el);
      if (anchorEl) ro.observe(anchorEl);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, [open, mounted, computePosition, anchorRef]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: Event) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorRef?.current?.contains(target)) return;
      onCloseRef.current();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };

    const handleResize = () => {
      onCloseRef.current();
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleResize);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleResize);
    };
  }, [open, anchorRef]);

  if (!mounted || typeof document === 'undefined') {
    return null;
  }

  const fallback = resolveAnchorRect(anchorRef, anchorRect, point);
  const lockedWidth =
    coords?.width ??
    (matchTriggerWidth && fallback && !fallback.isPoint && fallback.rect.width > 0
      ? Math.round(fallback.rect.width)
      : undefined);

  const style: CSSProperties = {
    top: `${coords ? coords.top : Math.round(fallback?.rect.bottom ?? VIEWPORT_MARGIN)}px`,
    left: `${coords ? coords.left : Math.round(fallback?.rect.left ?? VIEWPORT_MARGIN)}px`,
    ...(lockedWidth ? { width: `${lockedWidth}px`, maxWidth: `${lockedWidth}px` } : {}),
    ...(!matchTriggerWidth && minWidth ? { minWidth: `${minWidth}px` } : {}),
  };

  const isVisible = open && visible;

  return createPortal(
    <div
      ref={popoverRef}
      role={role}
      aria-label={ariaLabel}
      aria-hidden={!isVisible}
      {...(!isVisible ? { inert: true } : {})}
      data-open={isVisible ? 'true' : 'false'}
      data-placement={coords?.placement ?? (placement === 'top' ? 'top' : 'bottom')}
      data-split={split}
      data-testid={testId}
      style={style}
      className={[
        'optical-popover optical-prism prism-hover max-h-[calc(100dvh-16px)] overflow-y-auto overscroll-contain optical-thin-scroll p-1.5 text-ink-primary',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {children}
    </div>,
    document.body
  );
}

export default OpticalPopover;
