/**
 * ============================================================================
 * VERCEL x OPTICAL LENS — Reference-Counted Overlay Lock (v3.1)
 *
 * SSR-safe overlay coordinator that manages:
 * 1. Global overlay state (`data-optical-overlay-open` + upstream DOF state)
 * 2. Keyboard/AT `inert` + `aria-hidden` isolation on `#optical-viewport`
 *    (configurable ID or CSS selector)
 * 3. Body scroll lock with scrollbar-width compensation
 * 4. Nested Escape handler stack (topmost handler wins)
 *
 * Zero framework or external runtime dependencies.
 * ============================================================================
 */

import { setViewportOverlayState } from './optical-engine.js';

export type OpticalEscapeHandler = (event: KeyboardEvent) => void;

interface EscapeEntry {
  token: number;
  handler: OpticalEscapeHandler;
}

const DEFAULT_VIEWPORT_SELECTOR = '#optical-viewport';
const OVERLAY_ATTR = 'data-optical-overlay-open';

let overlayRefCount = 0;
let activeViewportSelector: string | undefined;
let scrollLocked = false;
let savedBodyOverflow: string | null = null;
let savedBodyPaddingRight: string | null = null;

let nextEscapeToken = 1;
const escapeStack: EscapeEntry[] = [];
const handledEvents = new WeakSet<Event>();
let escapeListenersAttached = false;

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function resolveViewportElement(selector?: string): HTMLElement | null {
  if (!isBrowser()) return null;
  const raw = (selector ?? DEFAULT_VIEWPORT_SELECTOR).trim() || DEFAULT_VIEWPORT_SELECTOR;
  if (raw.startsWith('#')) {
    return document.getElementById(raw.slice(1));
  }
  const byId = document.getElementById(raw);
  if (byId) return byId;
  try {
    return document.querySelector<HTMLElement>(raw);
  } catch {
    return null;
  }
}

function setViewportInert(el: HTMLElement, inert: boolean): void {
  if (inert) {
    el.setAttribute('inert', '');
    el.setAttribute('aria-hidden', 'true');
  } else {
    el.removeAttribute('inert');
    el.removeAttribute('aria-hidden');
  }
  const vpWithInert = el as HTMLElement & { inert: boolean };
  vpWithInert.inert = inert;
}

function lockBodyScroll(): void {
  if (!isBrowser() || scrollLocked) return;
  const body = document.body;
  if (!body) return;

  savedBodyOverflow = body.style.overflow;
  savedBodyPaddingRight = body.style.paddingRight;

  const viewportWidth = window.innerWidth || 0;
  const clientWidth = document.documentElement.clientWidth || 0;
  const scrollbarWidth = clientWidth > 0 ? Math.max(0, viewportWidth - clientWidth) : 0;

  body.style.overflow = 'hidden';
  if (scrollbarWidth > 0) {
    const parsed = Number.parseFloat(savedBodyPaddingRight || '0');
    const currentPadding = Number.isFinite(parsed) ? parsed : 0;
    body.style.paddingRight = `${currentPadding + scrollbarWidth}px`;
  }
  scrollLocked = true;
}

function unlockBodyScroll(): void {
  if (!isBrowser() || !scrollLocked) return;
  const body = document.body;
  if (body) {
    body.style.overflow = savedBodyOverflow ?? '';
    body.style.paddingRight = savedBodyPaddingRight ?? '';
  }
  savedBodyOverflow = null;
  savedBodyPaddingRight = null;
  scrollLocked = false;
}

function handleDocumentKeydown(event: KeyboardEvent): void {
  if (handledEvents.has(event)) return;
  const isEscape =
    event.key === 'Escape' || event.key === 'Esc' || event.keyCode === 27;
  if (!isEscape || event.defaultPrevented) return;
  handledEvents.add(event);
  const top = escapeStack[escapeStack.length - 1];
  if (top) {
    top.handler(event);
  }
}

function attachEscapeListeners(): void {
  if (escapeListenersAttached || !isBrowser()) return;
  document.addEventListener('keydown', handleDocumentKeydown);
  window.addEventListener('keydown', handleDocumentKeydown);
  escapeListenersAttached = true;
}

function detachEscapeListeners(): void {
  if (!escapeListenersAttached || !isBrowser()) return;
  document.removeEventListener('keydown', handleDocumentKeydown);
  window.removeEventListener('keydown', handleDocumentKeydown);
  escapeListenersAttached = false;
}

function applyOverlayState(open: boolean, selector?: string): void {
  if (!isBrowser()) return;
  const root = document.documentElement;
  const vp = resolveViewportElement(selector);

  // Keep upstream viewport DOF / flat-nav isolation in sync when we can resolve an id.
  const engineViewportId = vp?.id ?? (selector ? undefined : 'optical-viewport');
  if (engineViewportId) {
    setViewportOverlayState(open, engineViewportId);
  }

  if (open) {
    root.setAttribute(OVERLAY_ATTR, 'true');
    root.setAttribute('data-overlay-open', 'true');
    if (vp) {
      vp.setAttribute(OVERLAY_ATTR, 'true');
      vp.setAttribute('data-overlay-open', 'true');
      setViewportInert(vp, true);
    }
    lockBodyScroll();
  } else {
    root.removeAttribute(OVERLAY_ATTR);
    root.removeAttribute('data-overlay-open');
    if (vp) {
      vp.removeAttribute(OVERLAY_ATTR);
      vp.removeAttribute('data-overlay-open');
      setViewportInert(vp, false);
    }
    unlockBodyScroll();
  }
}

/**
 * Acquires a reference-counted overlay lock. On the 0 -> 1 transition it locks
 * the viewport, body scroll, and marks the document overlay-open. Returns an
 * idempotent release function safe for React StrictMode double-cleanups.
 */
export function acquireOverlayLock(viewportSelector?: string): () => void {
  let released = false;
  const previousCount = overlayRefCount;
  overlayRefCount += 1;
  if (previousCount === 0) {
    activeViewportSelector = viewportSelector;
    applyOverlayState(true, viewportSelector);
  }

  return () => {
    if (released) return;
    released = true;
    releaseOverlayLock(viewportSelector ?? activeViewportSelector);
  };
}

/**
 * Decrements the reference count (clamped at 0) and releases the lock on the
 * 1 -> 0 transition.
 */
export function releaseOverlayLock(viewportSelector?: string): void {
  if (overlayRefCount <= 0) {
    overlayRefCount = 0;
    return;
  }
  overlayRefCount -= 1;
  if (overlayRefCount === 0) {
    applyOverlayState(false, viewportSelector ?? activeViewportSelector);
    activeViewportSelector = undefined;
  }
}

/** Returns the current active overlay lock reference count. */
export function getActiveOverlayCount(): number {
  return overlayRefCount;
}

/**
 * Pushes an Escape handler onto the nested escape stack (topmost wins).
 * Accepts either a handler or an optional id + handler for diagnostics.
 * Returns an idempotent unregister function.
 */
export function registerEscapeHandler(handler: OpticalEscapeHandler): () => void;
export function registerEscapeHandler(id: string, handler: OpticalEscapeHandler): () => void;
export function registerEscapeHandler(
  idOrHandler: string | OpticalEscapeHandler,
  maybeHandler?: OpticalEscapeHandler,
): () => void {
  const handler = typeof idOrHandler === 'function' ? idOrHandler : maybeHandler;
  if (!handler) return () => undefined;

  const token = nextEscapeToken;
  nextEscapeToken += 1;
  escapeStack.push({ token, handler });
  attachEscapeListeners();

  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const index = escapeStack.findIndex((entry) => entry.token === token);
    if (index !== -1) {
      escapeStack.splice(index, 1);
    }
    if (escapeStack.length === 0) {
      detachEscapeListeners();
    }
  };
}

/** Returns the topmost registered Escape handler, or null when the stack is empty. */
export function getTopEscapeHandler(): OpticalEscapeHandler | null {
  const top = escapeStack[escapeStack.length - 1];
  return top ? top.handler : null;
}

/** Resets all overlay locks, body scroll, state attributes, and escape stack (test cleanup). */
export function resetOverlayLockForTests(viewportSelector?: string): void {
  const selector = viewportSelector ?? activeViewportSelector;
  const wasLocked = overlayRefCount > 0 || scrollLocked;
  overlayRefCount = 0;
  activeViewportSelector = undefined;
  escapeStack.length = 0;
  detachEscapeListeners();

  if (wasLocked) {
    applyOverlayState(false, selector);
  } else {
    unlockBodyScroll();
  }

  if (isBrowser()) {
    document.documentElement.removeAttribute(OVERLAY_ATTR);
    const vp = resolveViewportElement(selector);
    if (vp) {
      vp.removeAttribute(OVERLAY_ATTR);
    }
  }
}
