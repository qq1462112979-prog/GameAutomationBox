import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";

let overlayRefCount = 0;
const overlayStack: string[] = [];
const stackListeners = new Set<() => void>();

function notifyStackListeners(): void {
  stackListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // Isolate subscriber errors.
    }
  });
}

/**
 * Acquires a reference-counted viewport overlay lock.
 * Calls upstream `setViewportOverlayState(true)` only on the 0 -> 1 transition.
 * Returns an idempotent release function safe for unmount & React StrictMode double-cleanup.
 */
export function acquireOverlayLock(viewportId?: string): () => void {
  let released = false;
  const prevCount = overlayRefCount;
  overlayRefCount += 1;
  if (prevCount === 0) {
    setViewportOverlayState(true, viewportId);
  }

  return () => {
    if (released) return;
    released = true;
    releaseOverlayLock(viewportId);
  };
}

/**
 * Decrements the reference count (clamped at 0) and releases the viewport lock
 * via `setViewportOverlayState(false)` only on the 1 -> 0 transition.
 */
export function releaseOverlayLock(viewportId?: string): void {
  if (overlayRefCount <= 0) {
    overlayRefCount = 0;
    return;
  }
  overlayRefCount -= 1;
  if (overlayRefCount === 0) {
    setViewportOverlayState(false, viewportId);
  }
}

/** Returns the current active overlay lock reference count (useful for tests & diagnostics). */
export function getOverlayLockCount(): number {
  return overlayRefCount;
}

/**
 * Registers an overlay ID on the active overlay stack so Escape, backdrop clicks,
 * and nested z-index stacking respect overlay order.
 * Returns an idempotent removal callback.
 */
export function pushOverlayEntry(id: string): () => void {
  let removed = false;
  const existing = overlayStack.indexOf(id);
  if (existing !== -1) {
    overlayStack.splice(existing, 1);
  }
  overlayStack.push(id);
  notifyStackListeners();

  return () => {
    if (removed) return;
    removed = true;
    const index = overlayStack.lastIndexOf(id);
    if (index !== -1) {
      overlayStack.splice(index, 1);
      notifyStackListeners();
    }
  };
}

/** Returns true when `id` is currently the topmost active overlay. */
export function isTopOverlay(id: string): boolean {
  return overlayStack.length > 0 && overlayStack[overlayStack.length - 1] === id;
}

/**
 * Returns the 0-based stacking depth of `id` in the active overlay stack,
 * or `-1` if `id` is not currently active.
 */
export function getOverlayDepth(id: string): number {
  return overlayStack.indexOf(id);
}

/** Subscribes to overlay stack membership/order changes. */
export function subscribeOverlayStack(listener: () => void): () => void {
  stackListeners.add(listener);
  return () => {
    stackListeners.delete(listener);
  };
}

/**
 * Computes optional inline z-index overrides for nested overlays (`depth > 0`)
 * while keeping top-level overlays (`depth <= 0`) on pure upstream tokens
 * (`--opt-z-backdrop: 70`, `--opt-z-drawer: 75`, `--opt-z-palette: 80`).
 * Nested overlays stay strictly below `.optical-popover` (`85`) and `.optical-toast-stack` (`90`).
 */
export function getNestedOverlayZIndices(depth: number): {
  backdropZIndex?: number;
  surfaceZIndex?: number;
} {
  if (depth <= 0) return {};
  return {
    backdropZIndex: Math.min(83, 80 + depth * 2 - 1),
    surfaceZIndex: Math.min(84, 80 + depth * 2),
  };
}

/** Resets all locks and overlay stack entries (intended for test cleanup). */
export function resetOverlayLocks(viewportId?: string): void {
  const wasLocked = overlayRefCount > 0;
  const hadStack = overlayStack.length > 0;
  overlayRefCount = 0;
  overlayStack.length = 0;
  if (wasLocked) {
    setViewportOverlayState(false, viewportId);
  }
  if (hadStack) {
    notifyStackListeners();
  }
}

/** React hook binding a reference-counted viewport overlay lock to `active`. */
export function useOverlayLock(active: boolean, viewportId?: string): void {
  useEffect(() => {
    if (!active) return;
    return acquireOverlayLock(viewportId);
  }, [active, viewportId]);
}

/**
 * Registers an overlay entry synchronously before paint and returns its live 0-based depth.
 */
export function useOverlayStackDepth(id: string, active: boolean): number {
  useLayoutEffect(() => {
    if (!active) return;
    return pushOverlayEntry(id);
  }, [active, id]);

  return useSyncExternalStore(
    subscribeOverlayStack,
    () => (active ? getOverlayDepth(id) : -1),
    () => -1,
  );
}
