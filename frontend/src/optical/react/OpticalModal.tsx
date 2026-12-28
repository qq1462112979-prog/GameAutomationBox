'use client';

import {
  useEffect,
  useId,
  useRef,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { acquireOverlayLock, registerEscapeHandler } from '../core/overlay-lock.js';
import { usePresence } from './usePresence.js';
import { OpticalButton } from './OpticalButton.js';

export type OpticalModalSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl';

export interface OpticalModalProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  eyebrow?: ReactNode;
  subtitle?: ReactNode;
  /** Custom header node; `null` removes the default header entirely. */
  header?: ReactNode;
  /** Extra controls rendered left of the default close button. */
  headerExtra?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  size?: OpticalModalSize;
  /** Lock viewport-clamped height via `.optical-dialog-fixed` + `--opt-dialog-h`. */
  fixedHeight?: number;
  /** Apply the balanced frosted-glass dialog surface (`.optical-dialog-glass`). */
  glass?: boolean;
  /** Raise backdrop/layer stacking when opened from inside another overlay. */
  nested?: boolean;
  hideCloseButton?: boolean;
  bodyClassName?: string;
  ariaBusy?: boolean;
  ariaLabel?: string;
  role?: 'dialog' | 'alertdialog';
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  closeLabel?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  testId?: string;
}

const SIZE_CLASSES: Record<OpticalModalSize, string> = {
  sm: 'max-w-md',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  '2xl': 'max-w-6xl',
};

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
  '[contenteditable="true"]',
].join(',');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
  ).filter(
    (el) =>
      !el.hasAttribute('disabled') &&
      el.getAttribute('aria-hidden') !== 'true' &&
      !el.closest('[inert]')
  );
}

function CloseIcon() {
  return (
    <svg
      className="h-4 w-4"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

/**
 * Unified Optical Lens modal dialog rendered in a `document.body` portal.
 *
 * - Uses Stage 1 `acquireOverlayLock()` (reference-counted body scroll lock,
 *   viewport `inert`, and global overlay state) plus the topmost Escape stack.
 * - `usePresence` drives enter/exit transitions for the backdrop, layer, and dialog.
 * - Traps Tab focus inside the dialog and restores focus to the trigger on close.
 * - Supports `.optical-dialog-fixed` (`fixedHeight` -> `--opt-dialog-h`) and
 *   `.optical-dialog-glass` (`glass`).
 */
export function OpticalModal({
  open,
  onClose,
  title,
  eyebrow,
  subtitle,
  header,
  headerExtra,
  footer,
  children,
  size = 'md',
  fixedHeight,
  glass = false,
  nested = false,
  hideCloseButton = false,
  bodyClassName = '',
  ariaBusy = false,
  ariaLabel,
  role = 'dialog',
  closeOnBackdrop = true,
  closeOnEscape = true,
  closeLabel = 'Close dialog',
  initialFocusRef,
  className = '',
  testId,
}: OpticalModalProps) {
  const overlayId = useId();
  const titleId = `${overlayId}-title`;
  const descId = `${overlayId}-desc`;
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(Boolean(ariaBusy));
  onCloseRef.current = onClose;
  busyRef.current = Boolean(ariaBusy);

  const { mounted, visible } = usePresence(open, 360);

  // Reference-counted overlay lock: keeps nested overlays from unlocking prematurely.
  useEffect(() => {
    if (!open) return;
    const release = acquireOverlayLock();
    return () => {
      release();
    };
  }, [open]);

  // Topmost Escape handling via the shared nested Escape stack.
  useEffect(() => {
    if (!open || !closeOnEscape) return;
    const unregister = registerEscapeHandler((event) => {
      if (busyRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current();
    });
    return () => {
      unregister();
    };
  }, [open, closeOnEscape]);

  // Initial focus + focus restoration on close/unmount.
  useEffect(() => {
    if (!open) return;
    const previous =
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const target = initialFocusRef?.current;
    const dialog = dialogRef.current;
    if (target && typeof target.focus === 'function') {
      target.focus();
    } else if (dialog) {
      const focusables = getFocusableElements(dialog);
      const first = focusables[0];
      if (first) first.focus();
      else dialog.focus();
    }

    return () => {
      if (previous && previous.isConnected && typeof previous.focus === 'function') {
        previous.focus();
      }
    };
  }, [open, initialFocusRef]);

  if (!mounted || typeof document === 'undefined') {
    return null;
  }

  const isFixed = typeof fixedHeight === 'number' && fixedHeight > 0;

  const handleBackdropClick = () => {
    if (!open || !closeOnBackdrop || busyRef.current) return;
    onCloseRef.current();
  };

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = getFocusableElements(dialog);
    if (focusables.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (!first || !last) return;
    const active =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    if (event.shiftKey) {
      if (!active || active === first || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  };

  const hasDefaultHeader =
    header === undefined &&
    (Boolean(title) ||
      Boolean(eyebrow) ||
      Boolean(subtitle) ||
      Boolean(headerExtra) ||
      !hideCloseButton);

  const showDefaultHeader = header === undefined && hasDefaultHeader;
  const titleRendered = showDefaultHeader && Boolean(title);
  const subtitleRendered = showDefaultHeader && Boolean(subtitle);

  const innerContent = (
    <>
      {header !== undefined ? (
        <div className="shrink-0">{header}</div>
      ) : showDefaultHeader ? (
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-divider px-5 py-4">
          <div className="min-w-0 flex-1">
            {eyebrow ? (
              <div className="optical-type-eyebrow-index text-[11px] uppercase tracking-[0.12em]">
                {eyebrow}
              </div>
            ) : null}
            {title ? (
              <h2
                id={titleId}
                className={`${eyebrow ? 'mt-1 ' : ''}optical-type-section min-w-0 truncate`}
              >
                {title}
              </h2>
            ) : null}
            {subtitle ? (
              <p
                id={descId}
                className="mt-1 text-xs leading-5 text-ink-secondary"
              >
                {subtitle}
              </p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {headerExtra}
            {!hideCloseButton ? (
              <OpticalButton
                variant="ghost"
                size="md"
                iconOnly
                disabled={Boolean(ariaBusy)}
                aria-label={closeLabel}
                onClick={() => {
                  if (!busyRef.current) onCloseRef.current();
                }}
              >
                <CloseIcon />
              </OpticalButton>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div
          className={`min-h-0 flex-1 overflow-y-auto overscroll-contain optical-thin-scroll px-5 py-4 ${bodyClassName}`.trim()}
        >
          {children}
        </div>
      </div>

      {footer !== undefined && footer !== null ? (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-divider px-5 py-3.5">
          {footer}
        </div>
      ) : null}
    </>
  );

  const dialogStyle = isFixed
    ? ({ '--opt-dialog-h': `${fixedHeight}px` } as CSSProperties)
    : undefined;

  const backdropStyle: CSSProperties | undefined = nested
    ? { zIndex: 'calc(var(--opt-z-palette) + 1)' }
    : undefined;
  const layerStyle: CSSProperties | undefined = nested
    ? { zIndex: 'calc(var(--opt-z-palette) + 2)' }
    : undefined;

  const dialogClasses = [
    'optical-dialog flex max-h-[calc(100dvh-2rem)] w-full flex-col overflow-hidden rounded-opt-xl text-ink-primary outline-none',
    visible ? 'pointer-events-auto' : 'pointer-events-none',
    isFixed ? 'optical-dialog-fixed' : '',
    glass
      ? 'optical-dialog-glass optical-prism prism-hover'
      : 'bg-surface-2 optical-prism prism-hover shadow-[var(--opt-card-shadow)]',
    SIZE_CLASSES[size],
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return createPortal(
    <>
      <div
        className="optical-backdrop"
        data-open={visible ? 'true' : 'false'}
        data-overlay-backdrop={overlayId}
        style={backdropStyle}
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <div
        className="optical-dialog-layer optical-modal-layer"
        data-open={visible ? 'true' : 'false'}
        data-nested={nested ? 'true' : undefined}
        style={layerStyle}
      >
        <div
          ref={dialogRef}
          tabIndex={-1}
          role={role}
          aria-modal="true"
          aria-label={!titleRendered ? (ariaLabel ?? 'Dialog') : undefined}
          aria-labelledby={titleRendered ? titleId : undefined}
          aria-describedby={subtitleRendered ? descId : undefined}
          aria-busy={ariaBusy || undefined}
          data-open={visible ? 'true' : 'false'}
          data-testid={testId}
          onKeyDown={handleDialogKeyDown}
          style={dialogStyle}
          className={dialogClasses}
        >
          {glass ? (
            <div className="optical-dialog-surface flex min-h-0 flex-1 flex-col">
              {innerContent}
            </div>
          ) : (
            innerContent
          )}
        </div>
      </div>
    </>,
    document.body
  );
}

export default OpticalModal;
