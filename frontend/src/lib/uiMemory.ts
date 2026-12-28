import { useCallback, useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

/**
 * Unified localStorage persistence layer for the GAB UI.
 * Key names and value formats are compatible with the legacy `gab/web` console.
 */

export const STORAGE_SIDEBAR_COLLAPSED = "gab_sidebar_collapsed";
export const STORAGE_RIGHT_COLLAPSED = "gab_ui_right_sidebar_collapsed";
export const STORAGE_RIGHT_WIDE = "gab_ui_right_sidebar_wide";
export const STORAGE_RIGHT_WIDTH = "gab_ui_right_sidebar_width";
export const STORAGE_RIGHT_TAB = "gab_ui_right_tab_mode";
export const STORAGE_COLLAPSE_MEMORY = "gab_ui_collapse_memory";
/** Legacy pre-rename collapse memory key migrated on first read. */
export const STORAGE_COLLAPSE_MEMORY_LEGACY = "gab_collapse_memory";
export const STORAGE_TOOLS_VIEW_MODE = "gab_tools_view_mode";
export const STORAGE_ACTIVE_GAME = "gab_active_game_id";
export const STORAGE_DISCOVERY_DISMISSED = "gab_discovery_dismissed";
/** Signature key actually written by legacy `tool_discovery.js`. */
export const STORAGE_DISCOVERY_DISMISSED_LEGACY = "gab_dismissed_local_tools_sig";

export type ToolsViewMode = "grid" | "list";

const COLLAPSE_EVENT = "gab:ui-collapse-memory";
const collapseListeners = new Set<() => void>();

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof localStorage !== "undefined") {
      return localStorage;
    }
  } catch {
    // Storage can be blocked by privacy settings; fall back to no-op.
  }
  return null;
}

export function readStorageString(key: string): string | null {
  const storage = getStorage();
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorageString(key: string, value: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // Ignore quota / security errors.
  }
}

export function readStorageBool(key: string, defaultValue = false): boolean {
  const raw = readStorageString(key);
  if (raw === null) return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "1" || normalized === "true") return true;
  if (normalized === "0" || normalized === "false") return false;
  return defaultValue;
}

export function writeStorageBool(key: string, value: boolean): void {
  writeStorageString(key, value ? "1" : "0");
}

function parseCollapseMap(raw: string | null): Record<string, boolean> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const result: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "boolean") {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return null;
  }
}

export function getCollapseMemoryMap(): Record<string, boolean> {
  const current = parseCollapseMap(readStorageString(STORAGE_COLLAPSE_MEMORY));
  if (current) return current;

  const legacy = parseCollapseMap(readStorageString(STORAGE_COLLAPSE_MEMORY_LEGACY));
  if (legacy) {
    // Migrate legacy key once so both consoles stay in sync.
    writeStorageString(STORAGE_COLLAPSE_MEMORY, JSON.stringify(legacy));
    return legacy;
  }
  return {};
}

function saveCollapseMemoryMap(map: Record<string, boolean>): void {
  writeStorageString(STORAGE_COLLAPSE_MEMORY, JSON.stringify(map));
}

function notifyCollapseMemory(): void {
  for (const listener of Array.from(collapseListeners)) {
    try {
      listener();
    } catch {
      // Keep notifying other subscribers.
    }
  }
  try {
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent(COLLAPSE_EVENT));
    }
  } catch {
    // CustomEvent unavailable (older runtimes) or SSR.
  }
}

export function getCollapseState(id: string, defaultCollapsed = false): boolean {
  const map = getCollapseMemoryMap();
  const stored = map[id];
  return typeof stored === "boolean" ? stored : defaultCollapsed;
}

export function setCollapseState(id: string, collapsed: boolean): void {
  const map = getCollapseMemoryMap();
  map[id] = Boolean(collapsed);
  saveCollapseMemoryMap(map);
  notifyCollapseMemory();
}

export function setCollapseStatesBatch(entries: Record<string, boolean>): void {
  const map = getCollapseMemoryMap();
  let changed = false;
  for (const [id, collapsed] of Object.entries(entries)) {
    const next = Boolean(collapsed);
    if (map[id] !== next) {
      map[id] = next;
      changed = true;
    }
  }
  if (!changed) return;
  saveCollapseMemoryMap(map);
  notifyCollapseMemory();
}

export function subscribeCollapseMemory(listener: () => void): () => void {
  collapseListeners.add(listener);
  return () => {
    collapseListeners.delete(listener);
  };
}

export function useCollapseMemory(
  id: string,
  defaultOpen: boolean,
): [boolean, (next: boolean | ((prev: boolean) => boolean)) => void] {
  const readOpen = useCallback(
    () => !getCollapseState(id, !defaultOpen),
    [id, defaultOpen],
  );
  const [isOpen, setIsOpenState] = useState<boolean>(readOpen);

  useEffect(() => {
    setIsOpenState(readOpen());
    const unsubscribe = subscribeCollapseMemory(() => {
      setIsOpenState(readOpen());
    });
    return unsubscribe;
  }, [readOpen]);

  const setIsOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const prevOpen = !getCollapseState(id, !defaultOpen);
      const nextOpen = typeof next === "function" ? next(prevOpen) : next;
      setCollapseState(id, !nextOpen);
      setIsOpenState(nextOpen);
    },
    [id, defaultOpen],
  );

  return [isOpen, setIsOpen];
}

export function usePersistedBoolean(
  key: string,
  defaultValue: boolean,
): [boolean, Dispatch<SetStateAction<boolean>>] {
  const [value, setValue] = useState<boolean>(() =>
    readStorageBool(key, defaultValue),
  );

  const setPersisted = useCallback<Dispatch<SetStateAction<boolean>>>(
    (next) => {
      setValue((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        writeStorageBool(key, resolved);
        return resolved;
      });
    },
    [key],
  );

  return [value, setPersisted];
}

export function usePersistedString<T extends string>(
  key: string,
  defaultValue: T,
  allowed?: readonly T[],
): [T, Dispatch<SetStateAction<T>>] {
  const isValid = useCallback(
    (candidate: string | null): candidate is T => {
      if (candidate === null) return false;
      if (!allowed || allowed.length === 0) return true;
      return (allowed as readonly string[]).includes(candidate);
    },
    [allowed],
  );

  const resolveValue = useCallback(
    (candidate: string | null): T => {
      if (!isValid(candidate)) return defaultValue;
      return allowed && allowed.length > 0 ? candidate : (candidate as T);
    },
    [allowed, defaultValue, isValid],
  );

  const [value, setValue] = useState<T>(() =>
    resolveValue(readStorageString(key)),
  );

  const setPersisted = useCallback<Dispatch<SetStateAction<T>>>(
    (next) => {
      setValue((prev) => {
        const candidate = typeof next === "function" ? next(prev) : next;
        const resolved = resolveValue(candidate);
        writeStorageString(key, resolved);
        return resolved;
      });
    },
    [key, resolveValue],
  );

  return [value, setPersisted];
}
