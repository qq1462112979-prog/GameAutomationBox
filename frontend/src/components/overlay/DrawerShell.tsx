import { X } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  getNestedOverlayZIndices,
  isTopOverlay,
  useOverlayLock,
  useOverlayStackDepth,
} from "./overlayLock.js";
import { usePresence } from "./overlayPresence.js";
import { ScrollEdgeFade } from "../ui/ScrollEdgeFade.js";

export type DrawerSide = "right" | "left";

export interface DrawerShellProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  eyebrow?: ReactNode;
  description?: ReactNode;
  /** Custom header element; replaces default title/close header when provided. */
  header?: ReactNode;
  headerActions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  side?: DrawerSide;
  ariaLabel?: string;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  hideCloseButton?: boolean;
  busy?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Optional width/style overrides applied to `.optical-drawer`. */
  className?: string;
  bodyClassName?: string;
  panelTestId?: string;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "summary",
  "[tabindex]:not([tabindex='-1'])",
  "[contenteditable='true']",
].join(",");

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true",
  );
}

/**
 * Unified Optical Lens floating drawer primitive backed by upstream `.optical-drawer` (`z-index: 75`).
 * - Renders via `document.body` portal and returns `null` when `!open`.
 * - Reference-counted `overlayLock`, topmost Escape stack, backdrop click close, focus trap,
 *   and fixed header/footer with natively scrollable body (`min-h-0 flex-1 overflow-y-auto overscroll-contain`).
 */
export function DrawerShell({
  open,
  onClose,
  title,
  eyebrow,
  description,
  header,
  headerActions,
  footer,
  children,
  side = "right",
  ariaLabel,
  closeOnBackdrop = true,
  closeOnEscape = true,
  hideCloseButton = false,
  busy = false,
  initialFocusRef,
  className = "",
  bodyClassName = "",
  panelTestId,
}: DrawerShellProps) {
  const overlayId = useId();
  const titleId = `${overlayId}-title`;
  const descId = `${overlayId}-desc`;
  const drawerRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const { mounted, visible } = usePresence(open, 380);

  useOverlayLock(open);
  const depth = useOverlayStackDepth(overlayId, open);
  const { backdropZIndex, surfaceZIndex } = getNestedOverlayZIndices(depth);

  useEffect(() => {
    if (!open || !closeOnEscape) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (busy || !isTopOverlay(overlayId)) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, closeOnEscape, busy, overlayId]);

  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    previousFocusRef.current = active instanceof HTMLElement ? active : null;

    const target = initialFocusRef?.current;
    if (target && typeof target.focus === "function") {
      target.focus();
    } else if (drawerRef.current) {
      const focusables = getFocusableElements(drawerRef.current);
      const firstFocusable = focusables[0];
      if (firstFocusable) {
        firstFocusable.focus();
      } else {
        drawerRef.current.focus();
      }
    }

    return () => {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === "function") {
        prev.focus();
      }
    };
  }, [open, initialFocusRef]);

  if (!mounted || typeof document === "undefined") {
    return null;
  }

  const handleBackdropClick = () => {
    if (!closeOnBackdrop || busy || !isTopOverlay(overlayId)) return;
    onCloseRef.current();
  };

  const handleDrawerKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab" || !drawerRef.current) return;
    const focusables = getFocusableElements(drawerRef.current);
    if (focusables.length === 0) {
      event.preventDefault();
      drawerRef.current.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey) {
      if (!active || active === first || !drawerRef.current.contains(active)) {
        event.preventDefault();
        last?.focus();
      }
    } else if (!active || active === last || !drawerRef.current.contains(active)) {
      event.preventDefault();
      first?.focus();
    }
  };

  const hasDefaultHeader =
    header === undefined && (Boolean(title) || Boolean(eyebrow) || Boolean(description) || !hideCloseButton);

  return createPortal(
    <>
      <div
        className="optical-backdrop"
        data-open={visible ? "true" : "false"}
        data-overlay-backdrop={overlayId}
        style={backdropZIndex !== undefined ? { zIndex: backdropZIndex } : undefined}
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <aside
        ref={drawerRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={!title ? ariaLabel : undefined}
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={description ? descId : undefined}
        aria-busy={busy || undefined}
        data-open={visible ? "true" : "false"}
        data-side={side}
        data-testid={panelTestId}
        style={surfaceZIndex !== undefined ? { zIndex: surfaceZIndex } : undefined}
        onKeyDown={handleDrawerKeyDown}
        className={[
          "optical-drawer gab-drawer-glass optical-prism prism-hover flex flex-col overflow-hidden outline-none",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {header !== undefined ? (
          <div className="shrink-0">{header}</div>
        ) : hasDefaultHeader ? (
          <div className="flex shrink-0 items-start justify-between gap-3 border-b border-divider px-5 py-4">
            <div className="min-w-0 flex-1">
              {eyebrow ? <div className="gab-eyebrow">{eyebrow}</div> : null}
              {title ? (
                <h2
                  id={titleId}
                  className={`${eyebrow ? "mt-0.5 " : ""}truncate text-sm font-medium text-ink-primary optical-display-cjk`}
                >
                  {title}
                </h2>
              ) : null}
              {description ? (
                <p id={descId} className="mt-1 text-xs leading-5 text-ink-secondary">
                  {description}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {headerActions}
              {!hideCloseButton ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (!busy) onCloseRef.current();
                  }}
                  aria-label="关闭抽屉"
                  className="optical-btn-ghost inline-flex h-8 w-8 items-center justify-center rounded-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <div
            ref={bodyRef}
            className={`min-h-0 flex-1 overflow-y-auto overscroll-contain gab-scroll-thin px-5 py-4 ${bodyClassName}`.trim()}
          >
            {children}
          </div>
          <ScrollEdgeFade targetRef={bodyRef} topHeight={32} bottomHeight={32} />
        </div>

        {footer !== undefined && footer !== null ? (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-divider px-5 py-3.5">
            {footer}
          </div>
        ) : null}
      </aside>
    </>,
    document.body,
  );
}

export default DrawerShell;
