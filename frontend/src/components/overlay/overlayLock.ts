import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import {
  acquireOverlayLock,
  getActiveOverlayCount,
  getTopEscapeHandler,
  registerEscapeHandler,
  releaseOverlayLock,
  resetOverlayLockForTests,
} from "../../optical/core/overlay-lock.js";

export {
  acquireOverlayLock,
  getTopEscapeHandler,
  registerEscapeHandler,
  releaseOverlayLock,
};

/** Returns the current active overlay lock reference count (upstream SSOT). */
export function getOverlayLockCount(): number {
  return getActiveOverlayCount();
}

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

/** Resets upstream locks, escape stack and local overlay stack entries (test cleanup). */
export function resetOverlayLocks(viewportId?: string): void {
  const hadStack = overlayStack.length > 0;
  overlayStack.length = 0;
  resetOverlayLockForTests(viewportId);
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
