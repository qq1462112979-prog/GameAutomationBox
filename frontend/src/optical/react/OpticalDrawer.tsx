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

export type OpticalDrawerSide = 'right' | 'left';

export interface OpticalDrawerProps {
  open: boolean;
  onClose: () => void;
  side?: OpticalDrawerSide;
  width?: number | string;
  title?: ReactNode;
  eyebrow?: ReactNode;
  subtitle?: ReactNode;
  /** Custom header node; `null` removes the default header entirely. */
  header?: ReactNode;
  /** Extra controls rendered left of the default close button. */
  headerExtra?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  hideCloseButton?: boolean;
  bodyClassName?: string;
  ariaBusy?: boolean;
  ariaLabel?: string;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  closeLabel?: string;
  initialFocusRef?: RefObject<HTMLElement | null>;
  className?: string;
  testId?: string;
}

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
 * Unified Optical Lens floating drawer rendered in a `document.body` portal.
 * Backed by `.optical-drawer` (plus `.optical-drawer-left` for the left side),
 * with reference-counted overlay lock, topmost Escape handling, backdrop click
 * dismissal, focus trap, and fixed header/footer with native body scrolling.
 */
export function OpticalDrawer({
  open,
  onClose,
  side = 'right',
  width,
  title,
  eyebrow,
  subtitle,
  header,
  headerExtra,
  footer,
  children,
  hideCloseButton = false,
  bodyClassName = '',
  ariaBusy = false,
  ariaLabel,
  closeOnBackdrop = true,
  closeOnEscape = true,
  closeLabel = 'Close drawer',
  initialFocusRef,
  className = '',
  testId,
}: OpticalDrawerProps) {
  const overlayId = useId();
  const titleId = `${overlayId}-title`;
  const descId = `${overlayId}-desc`;
  const drawerRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(Boolean(ariaBusy));
  onCloseRef.current = onClose;
  busyRef.current = Boolean(ariaBusy);

  const { mounted, visible } = usePresence(open, 380);

  useEffect(() => {
    if (!open) return;
    const release = acquireOverlayLock();
    return () => {
      release();
    };
  }, [open]);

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

  useEffect(() => {
    if (!open) return;
    const previous =
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    const target = initialFocusRef?.current;
    const drawer = drawerRef.current;
    if (target && typeof target.focus === 'function') {
      target.focus();
    } else if (drawer) {
      const focusables = getFocusableElements(drawer);
      const first = focusables[0];
      if (first) first.focus();
      else drawer.focus();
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

  const handleBackdropClick = () => {
    if (!open || !closeOnBackdrop || busyRef.current) return;
    onCloseRef.current();
  };

  const handleDrawerKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab') return;
    const drawer = drawerRef.current;
    if (!drawer) return;
    const focusables = getFocusableElements(drawer);
    if (focusables.length === 0) {
      event.preventDefault();
      drawer.focus();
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
      if (!active || active === first || !drawer.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !drawer.contains(active)) {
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

  const drawerStyle: CSSProperties | undefined =
    typeof width === 'number' && width > 0
      ? { width: `min(${width}px, calc(100vw - 24px))` }
      : typeof width === 'string' && width.trim()
        ? { width: `min(${width}, calc(100vw - 24px))` }
        : undefined;

  const drawerClasses = [
    'optical-drawer flex flex-col overflow-hidden text-ink-primary outline-none',
    side === 'left' ? 'optical-drawer-left' : '',
    'optical-prism prism-hover',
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
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <aside
        ref={drawerRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={!titleRendered ? (ariaLabel ?? 'Drawer') : undefined}
        aria-labelledby={titleRendered ? titleId : undefined}
        aria-describedby={subtitleRendered ? descId : undefined}
        aria-busy={ariaBusy || undefined}
        data-open={visible ? 'true' : 'false'}
        data-side={side}
        data-testid={testId}
        onKeyDown={handleDrawerKeyDown}
        style={drawerStyle}
        className={drawerClasses}
      >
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
                  className={`${eyebrow ? 'mt-0.5 ' : ''}optical-type-section min-w-0 truncate`}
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
      </aside>
    </>,
    document.body
  );
}

export default OpticalDrawer;
