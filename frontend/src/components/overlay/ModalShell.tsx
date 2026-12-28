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

export type ModalSize = "sm" | "md" | "lg" | "xl";
export type ModalVariant = "solid" | "glass" | "frosted";
export type ModalHeightMode = "auto" | "fixed";

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  eyebrow?: ReactNode;
  description?: ReactNode;
  /** Custom header element; replaces default title/eyebrow/close header when provided. */
  header?: ReactNode;
  /** Optional extra controls rendered left of the default close button. */
  headerActions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  size?: ModalSize;
  /** Visual surface style matching upstream Optical Lens dialogs. */
  variant?: ModalVariant;
  /** `fixed` locks viewport-clamped height (.optical-dialog-fixed) + stable scroll gutter for multi-mode editors; `auto` content-fits compact dialogs. */
  heightMode?: ModalHeightMode;
  /** Optional custom fixed height in px (clamped by `100dvh - 2.5rem`) when `heightMode="fixed"`. */
  fixedHeight?: number;
  role?: "dialog" | "alertdialog";
  ariaLabel?: string;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  hideCloseButton?: boolean;
  busy?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  bodyClassName?: string;
  panelTestId?: string;
}

const SIZE_CLASSES: Record<ModalSize, string> = {
  sm: "max-w-md",
  md: "max-w-lg",
  lg: "max-w-2xl",
  xl: "max-w-4xl",
};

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
 * Unified Optical Lens modal primitive rendered in a `document.body` portal.
 * - Unmounts completely when `!open` (zero zombie portals).
 * - Uses upstream `.optical-backdrop` (Filter L2 continuous DOF) + `.optical-dialog-layer.gab-modal-layer`
 *   + `.optical-dialog[data-open="true"]` with `pointer-events-auto`.
 * - Fixed header/footer with natively scrollable body (`min-h-0 flex-1 overflow-y-auto overscroll-contain`).
 * - Reference-counted `overlayLock`, topmost Escape stack, focus trap, and focus restoration.
 */
export function ModalShell({
  open,
  onClose,
  title,
  eyebrow,
  description,
  header,
  headerActions,
  footer,
  children,
  size = "md",
  variant = "glass",
  heightMode = "auto",
  fixedHeight,
  role = "dialog",
  ariaLabel,
  closeOnBackdrop = true,
  closeOnEscape = true,
  hideCloseButton = false,
  busy = false,
  initialFocusRef,
  className = "",
  bodyClassName = "",
  panelTestId,
}: ModalShellProps) {
  const overlayId = useId();
  const titleId = `${overlayId}-title`;
  const descId = `${overlayId}-desc`;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const { mounted, visible } = usePresence(open, 360);

  useOverlayLock(open);
  const depth = useOverlayStackDepth(overlayId, open);
  const { backdropZIndex, surfaceZIndex } = getNestedOverlayZIndices(depth);

  // Topmost Escape handling.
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

  // Initial focus + focus restoration on close/unmount.
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    previousFocusRef.current = active instanceof HTMLElement ? active : null;

    const target = initialFocusRef?.current;
    if (target && typeof target.focus === "function") {
      target.focus();
    } else if (dialogRef.current) {
      const focusables = getFocusableElements(dialogRef.current);
      const firstFocusable = focusables[0];
      if (firstFocusable) {
        firstFocusable.focus();
      } else {
        dialogRef.current.focus();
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

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !dialogRef.current) return;
    const focusables = getFocusableElements(dialogRef.current);
    if (focusables.length === 0) {
      event.preventDefault();
      dialogRef.current.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey) {
      if (!active || active === first || !dialogRef.current.contains(active)) {
        event.preventDefault();
        last?.focus();
      }
    } else if (!active || active === last || !dialogRef.current.contains(active)) {
      event.preventDefault();
      first?.focus();
    }
  };

  const isGlassVariant = variant === "glass" || variant === "frosted";
  const backdropClass =
    variant === "frosted"
      ? "optical-backdrop optical-backdrop-frosted"
      : "optical-backdrop";

  const dialogVariantClass =
    variant === "frosted" || variant === "glass"
      ? "optical-liquid-glass optical-dialog-frosted optical-prism prism-hover"
      : "bg-surface-2 optical-prism prism-hover shadow-[var(--opt-card-shadow)]";

  const hasDefaultHeader =
    header === undefined && (Boolean(title) || Boolean(eyebrow) || Boolean(description) || !hideCloseButton);

  const innerContent = (
    <>
      {header !== undefined ? (
        <div className="shrink-0">{header}</div>
      ) : hasDefaultHeader ? (
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-divider px-5 py-4">
          <div className="min-w-0 flex-1">
            {eyebrow ? <div className="gab-eyebrow">{eyebrow}</div> : null}
            {title ? (
              <h2
                id={titleId}
                className={`${eyebrow ? "mt-1 " : ""}gab-type-section truncate`}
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
                aria-label="关闭对话框"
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
          className={`min-h-0 flex-1 overflow-y-auto overscroll-contain gab-scroll-thin ${
            heightMode === "fixed" ? "gab-scroll-stable" : ""
          } px-5 py-4 ${bodyClassName}`.trim()}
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
    </>
  );

  return createPortal(
    <>
      <div
        className={backdropClass}
        data-open={visible ? "true" : "false"}
        data-overlay-backdrop={overlayId}
        style={backdropZIndex !== undefined ? { zIndex: backdropZIndex } : undefined}
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <div
        className="optical-dialog-layer gab-modal-layer"
        data-open={visible ? "true" : "false"}
        style={surfaceZIndex !== undefined ? { zIndex: surfaceZIndex } : undefined}
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          role={role}
          aria-modal="true"
          aria-label={!title ? ariaLabel : undefined}
          aria-labelledby={title ? titleId : undefined}
          aria-describedby={description ? descId : undefined}
          aria-busy={busy || undefined}
          data-open={visible ? "true" : "false"}
          data-testid={panelTestId}
          onKeyDown={handleDialogKeyDown}
          style={
            heightMode === "fixed" && typeof fixedHeight === "number" && fixedHeight > 0
              ? { height: `min(${fixedHeight}px, calc(100dvh - 2.5rem))` }
              : undefined
          }
          className={[
            "optical-dialog flex max-h-[calc(100dvh-2rem)] w-full flex-col overflow-hidden rounded-opt-xl outline-none",
            visible ? "pointer-events-auto" : "pointer-events-none",
            heightMode === "fixed" ? "optical-dialog-fixed" : "",
            isGlassVariant ? "gab-dialog-glass" : "",
            SIZE_CLASSES[size],
            dialogVariantClass,
            className,
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {isGlassVariant ? (
            <div className="optical-dialog-surface flex min-h-0 flex-1 flex-col">
              {innerContent}
            </div>
          ) : (
            innerContent
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}

export default ModalShell;
