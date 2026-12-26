import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

export interface PopoverPoint {
  x: number;
  y: number;
}

export interface PopoverAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export type PopoverAlign = "left" | "right";
export type PopoverPlacement = "auto" | "bottom" | "top";

export interface PopoverShellProps {
  open: boolean;
  onClose: () => void;
  /** Anchor element reference (for dropdowns/popovers attached to a trigger button). */
  anchorRef?: RefObject<HTMLElement | null>;
  /** Static anchor rect alternative when no ref is available. */
  anchorRect?: PopoverAnchorRect | null;
  /** Pointer coordinate alternative (e.g. context menus). */
  point?: PopoverPoint | null;
  align?: PopoverAlign;
  placement?: PopoverPlacement;
  /** Gap in px between anchor edge and popover (default 6 for anchors, 0 for point). */
  offset?: number;
  minWidth?: number;
  matchAnchorWidth?: boolean;
  role?: "dialog" | "menu" | "listbox";
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
  testId?: string;
}

interface ComputedCoords {
  top: number;
  left: number;
  width?: number;
  placement: "top" | "bottom";
}

const VIEWPORT_MARGIN = 8;

function resolveAnchorRect(
  anchorRef?: RefObject<HTMLElement | null>,
  anchorRect?: PopoverAnchorRect | null,
  point?: PopoverPoint | null,
): { rect: PopoverAnchorRect; isPoint: boolean } | null {
  if (anchorRef?.current) {
    const domRect = anchorRef.current.getBoundingClientRect();
    return {
      rect: {
        left: domRect.left,
        top: domRect.top,
        right: domRect.right,
        bottom: domRect.bottom,
        width: domRect.width,
        height: domRect.height,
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
        left: point.x,
        top: point.y,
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
 * Portal-based popover / context-menu shell backed by upstream `.optical-popover` (`z-index: 85`).
 * - Always sits below `.optical-toast-stack` (`z-index: 90`) and never uses `z-[9990]`.
 * - Clamps coordinates inside the viewport on mount and resize.
 * - Closes on outside `pointerdown`, `Escape`, and window `resize`.
 * - NEVER closes on unrelated DOM scroll events (e.g. terminal auto-scroll) or scrolling inside itself.
 */
export function PopoverShell({
  open,
  onClose,
  anchorRef,
  anchorRect,
  point,
  align = "left",
  placement = "auto",
  offset,
  minWidth,
  matchAnchorWidth = false,
  role = "dialog",
  ariaLabel,
  children,
  className = "",
  testId,
}: PopoverShellProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [coords, setCoords] = useState<ComputedCoords | null>(null);

  const computePosition = useCallback(() => {
    const resolved = resolveAnchorRect(anchorRef, anchorRect, point);
    if (!resolved) return;

    const { rect, isPoint } = resolved;
    const gap = offset ?? (isPoint ? 0 : 6);
    const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
    const vh = window.innerHeight || document.documentElement.clientHeight || 768;
    const el = popoverRef.current;

    const measuredWidth = el ? Math.max(el.offsetWidth, el.getBoundingClientRect().width) : 0;
    const measuredHeight = el ? Math.max(el.offsetHeight, el.getBoundingClientRect().height) : 0;
    const desiredWidth = Math.max(
      measuredWidth,
      minWidth ?? 0,
      matchAnchorWidth ? rect.width : 0,
    );
    const clampedWidth = Math.min(
      desiredWidth || 200,
      Math.max(120, vw - VIEWPORT_MARGIN * 2),
    );

    let left =
      align === "right" && !isPoint
        ? rect.right - clampedWidth
        : rect.left;
    left = Math.min(
      Math.max(left, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, vw - clampedWidth - VIEWPORT_MARGIN),
    );

    const spaceBelow = vh - rect.bottom - gap - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - gap - VIEWPORT_MARGIN;
    const resolvedPlacement: "top" | "bottom" =
      placement === "top"
        ? "top"
        : placement === "bottom"
          ? "bottom"
          : measuredHeight <= spaceBelow || spaceBelow >= spaceAbove
            ? "bottom"
            : "top";

    let top =
      resolvedPlacement === "bottom"
        ? rect.bottom + gap
        : rect.top - gap - measuredHeight;
    top = Math.min(
      Math.max(top, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, vh - measuredHeight - VIEWPORT_MARGIN),
    );

    const next: ComputedCoords = {
      top: Math.round(top),
      left: Math.round(left),
      width: matchAnchorWidth && rect.width > 0 ? Math.round(clampedWidth) : undefined,
      placement: resolvedPlacement,
    };

    setCoords((prev) => {
      if (
        prev &&
        prev.top === next.top &&
        prev.left === next.left &&
        prev.width === next.width &&
        prev.placement === next.placement
      ) {
        return prev;
      }
      return next;
    });
  }, [anchorRef, anchorRect, point, align, placement, offset, minWidth, matchAnchorWidth]);

  useLayoutEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    computePosition();

    const el = popoverRef.current;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && el) {
      ro = new ResizeObserver(() => {
        computePosition();
      });
      ro.observe(el);
    }

    return () => {
      ro?.disconnect();
    };
  }, [open, computePosition]);

  // Outside pointerdown, Escape, and window resize close the popover.
  // Deliberately does NOT listen to scroll events so unrelated scrolling
  // (like TerminalPanel auto-scroll) or scrolling inside the popover never dismisses it.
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
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };

    const handleResize = () => {
      onCloseRef.current();
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleResize);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleResize);
    };
  }, [open, anchorRef]);

  if (!open || typeof document === "undefined") {
    return null;
  }

  const fallback = resolveAnchorRect(anchorRef, anchorRect, point);
  const style: CSSProperties = {
    top: `${coords ? coords.top : Math.round(fallback?.rect.bottom ?? VIEWPORT_MARGIN)}px`,
    left: `${coords ? coords.left : Math.round(fallback?.rect.left ?? VIEWPORT_MARGIN)}px`,
    ...(coords?.width ? { width: `${coords.width}px` } : {}),
    ...(minWidth ? { minWidth: `${minWidth}px` } : {}),
  };

  return createPortal(
    <div
      ref={popoverRef}
      role={role}
      aria-label={ariaLabel}
      data-open="true"
      data-placement={coords?.placement ?? (placement === "top" ? "top" : "bottom")}
      data-testid={testId}
      style={style}
      className={[
        "optical-popover gab-popover-glass max-h-[calc(100dvh-16px)] overflow-y-auto overscroll-contain gab-scroll-thin p-1.5 text-ink-primary",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </div>,
    document.body,
  );
}

export default PopoverShell;
