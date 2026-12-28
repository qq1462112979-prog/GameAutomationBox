import { X } from "lucide-react";
import {
  useEffect,
  useId,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  getNestedOverlayZIndices,
  isTopOverlay,
  registerEscapeHandler,
  useOverlayLock,
  useOverlayStackDepth,
} from "./overlayLock.js";
import { usePresence } from "./overlayPresence.js";
import {
  handleOverlayFocusTrapKeyDown,
  useOverlayFocusTrap,
} from "./ModalShell.js";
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

/**
 * Unified Optical Lens floating drawer primitive backed by upstream `.optical-drawer` (`z-index: 75`).
 * - Renders via `document.body` portal and returns `null` when `!open`.
 * - Delegates presence, reference-counted overlay lock, topmost Escape stack,
 *   backdrop dismissal, focus trap, and focus restoration.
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
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  onCloseRef.current = onClose;
  busyRef.current = busy;

  const { mounted, visible } = usePresence(open, 380);

  useOverlayLock(open);
  const depth = useOverlayStackDepth(overlayId, open);
  const { backdropZIndex, surfaceZIndex } = getNestedOverlayZIndices(depth);

  useOverlayFocusTrap(open, drawerRef, initialFocusRef);

  useEffect(() => {
    if (!open || !closeOnEscape) return;
    return registerEscapeHandler((event) => {
      if (busyRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    });
  }, [open, closeOnEscape]);

  if (!mounted || typeof document === "undefined") {
    return null;
  }

  const handleBackdropClick = () => {
    if (!closeOnBackdrop || busy || !isTopOverlay(overlayId)) return;
    onCloseRef.current();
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
        onKeyDown={(event) => handleOverlayFocusTrapKeyDown(event, drawerRef.current)}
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
                  className={`${eyebrow ? "mt-0.5 " : ""}gab-type-section truncate`}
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
