'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

export interface UsePersistedStateOptions<T> {
  /** Custom storage backend (pass `null` to disable persistence). Defaults to `window.localStorage`. */
  storage?: Storage | null;
  /** Custom serializer (defaults to `JSON.stringify`). */
  serialize?: (value: T) => string;
  /** Custom deserializer (defaults to `JSON.parse`). */
  deserialize?: (raw: string) => T;
  /** Optional guard rejecting malformed stored values before they reach state. */
  validate?: (value: unknown) => boolean;
  /** Sync state across tabs via the window `storage` event (default `true`). */
  syncTabs?: boolean;
}

export type UsePersistedStateOptionsInput<T> =
  | UsePersistedStateOptions<T>
  | Storage
  | null;

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Storage may be blocked by privacy settings (SecurityError).
  }
  return null;
}

function isStorageLike(value: unknown): value is Storage {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<Storage>;
  return (
    typeof candidate.getItem === 'function' &&
    typeof candidate.setItem === 'function' &&
    typeof candidate.removeItem === 'function'
  );
}

function normalizeOptions<T>(
  options?: UsePersistedStateOptionsInput<T>
): UsePersistedStateOptions<T> {
  if (options === undefined) return {};
  if (options === null) return { storage: null };
  if (isStorageLike(options)) return { storage: options };
  return options;
}

function resolveStorage(
  storageOption: Storage | null | undefined
): Storage | null {
  if (storageOption === null) return null;
  if (storageOption !== undefined) return storageOption;
  return getDefaultStorage();
}

function resolveFallback<T>(fallback: T | (() => T)): T {
  return typeof fallback === 'function'
    ? (fallback as () => T)()
    : fallback;
}

/**
 * SSR/jsdom-safe JSON storage reader. Returns `fallback` when storage is
 * unavailable, the key is missing, or the stored payload is malformed.
 */
export function readStoredJson<T>(
  key: string,
  fallback: T,
  storage?: Storage | null
): T {
  const target = resolveStorage(storage);
  if (!target) return fallback;
  let raw: string | null;
  try {
    raw = target.getItem(key);
  } catch {
    return fallback;
  }
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * SSR/jsdom-safe JSON storage writer. Returns `true` on success and swallows
 * quota / security / serialization failures without throwing.
 */
export function writeStoredJson<T>(
  key: string,
  value: T,
  storage?: Storage | null
): boolean {
  const target = resolveStorage(storage);
  if (!target) return false;
  try {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== 'string') return false;
    target.setItem(key, serialized);
    return true;
  } catch {
    return false;
  }
}

/**
 * Persistent React state backed by `localStorage` (or a custom `Storage`).
 *
 * - Reads synchronously inside the initializer with try/catch guards so SSR and
 *   restricted privacy modes fall back safely to `fallback`.
 * - Writes JSON on every state update through the functional-updater-safe ref value.
 * - Optionally synchronizes across browser tabs via the `storage` event.
 */
export function usePersistedState<T>(
  key: string,
  fallback: T | (() => T),
  options?: UsePersistedStateOptionsInput<T>
): [T, Dispatch<SetStateAction<T>>] {
  const normalized = normalizeOptions(options);
  const storageOption = normalized.storage;
  const syncTabs = normalized.syncTabs !== false;

  const fallbackRef = useRef(fallback);
  const storageOptionRef = useRef(storageOption);
  const serializeRef = useRef(normalized.serialize);
  const deserializeRef = useRef(normalized.deserialize);
  const validateRef = useRef(normalized.validate);
  fallbackRef.current = fallback;
  storageOptionRef.current = storageOption;
  serializeRef.current = normalized.serialize;
  deserializeRef.current = normalized.deserialize;
  validateRef.current = normalized.validate;

  const readCurrent = useCallback((): T => {
    const fallbackValue = resolveFallback(fallbackRef.current);
    const target = resolveStorage(storageOptionRef.current);
    if (!target) return fallbackValue;
    let raw: string | null;
    try {
      raw = target.getItem(key);
    } catch {
      return fallbackValue;
    }
    if (raw === null) return fallbackValue;
    try {
      const parsed: unknown = deserializeRef.current
        ? deserializeRef.current(raw)
        : JSON.parse(raw);
      if (validateRef.current && !validateRef.current(parsed)) {
        return fallbackValue;
      }
      return parsed as T;
    } catch {
      return fallbackValue;
    }
  }, [key]);

  const [value, setValue] = useState<T>(() => readCurrent());
  const valueRef = useRef(value);
  valueRef.current = value;

  const writeCurrent = useCallback(
    (nextValue: T): void => {
      const target = resolveStorage(storageOptionRef.current);
      if (!target) return;
      try {
        const serialized = serializeRef.current
          ? serializeRef.current(nextValue)
          : JSON.stringify(nextValue);
        if (typeof serialized !== 'string') return;
        target.setItem(key, serialized);
      } catch {
        // Ignore quota / security / serialization failures.
      }
    },
    [key]
  );

  const lastKeyRef = useRef(key);
  useEffect(() => {
    if (lastKeyRef.current === key) return;
    lastKeyRef.current = key;
    const nextValue = readCurrent();
    valueRef.current = nextValue;
    setValue(nextValue);
  }, [key, readCurrent]);

  const setPersisted = useCallback<Dispatch<SetStateAction<T>>>(
    (next) => {
      const prev = valueRef.current;
      const resolved =
        typeof next === 'function'
          ? (next as (previous: T) => T)(prev)
          : next;
      valueRef.current = resolved;
      setValue(resolved);
      writeCurrent(resolved);
    },
    [writeCurrent]
  );

  useEffect(() => {
    if (!syncTabs || typeof window === 'undefined') return;

    const handleStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== key) return;

      if (event.key === null) {
        const fallbackValue = resolveFallback(fallbackRef.current);
        valueRef.current = fallbackValue;
        setValue(fallbackValue);
        return;
      }

      const target = resolveStorage(storageOptionRef.current);
      if (target && event.storageArea && event.storageArea !== target) {
        return;
      }

      if (event.newValue === null) {
        const fallbackValue = resolveFallback(fallbackRef.current);
        valueRef.current = fallbackValue;
        setValue(fallbackValue);
        return;
      }

      try {
        const parsed: unknown = deserializeRef.current
          ? deserializeRef.current(event.newValue)
          : JSON.parse(event.newValue);
        if (validateRef.current && !validateRef.current(parsed)) return;
        const nextValue = parsed as T;
        valueRef.current = nextValue;
        setValue(nextValue);
      } catch {
        // Ignore malformed cross-tab payloads.
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [key, syncTabs]);

  return [value, setPersisted];
}

export default usePersistedState;
