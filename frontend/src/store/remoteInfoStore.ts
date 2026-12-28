import { useRef, useSyncExternalStore } from "react";
import { getRemoteInfo } from "../api/client.js";
import type { RemoteInfoResponse } from "../api/types.js";
import type { EqualityFn, StoreListener } from "./configStore.js";

/**
 * Shared external store for `/api/remote/info`.
 *
 * Follows the same single-flight + stale-while-revalidate architecture as
 * `processMonitorStore.ts` so `RemotePortalTab` and `BackendControlSection`
 * share one cached snapshot with zero skeleton flash on tab switches and zero
 * stale-response overwrite during auto-save or manual refresh.
 */
export interface RemoteInfoStoreState {
  info: RemoteInfoResponse | null;
  /** True only on initial cold fetch when no snapshot exists yet. */
  loading: boolean;
  /** True whenever any refresh request is in flight (drives icon spin only). */
  refreshing: boolean;
  error: string | null;
  lastUpdatedAt: number | null;
}

export interface RefreshRemoteInfoOptions {
  /** Bypass both client stale window and backend NIC/firewall TTL caches (`?refresh=true`). */
  force?: boolean;
  /** Suppress initial loading flag (for background refresh). */
  silent?: boolean;
}

const CLIENT_STALE_MS = 15_000;

function createInitialState(): RemoteInfoStoreState {
  return {
    info: null,
    loading: false,
    refreshing: false,
    error: null,
    lastUpdatedAt: null,
  };
}

let state: RemoteInfoStoreState = createInitialState();
const listeners = new Set<StoreListener>();

interface InFlightRequest {
  seq: number;
  force: boolean;
  controller: AbortController;
  promise: Promise<RemoteInfoResponse | null>;
}

let requestSeq = 0;
let inFlight: InFlightRequest | null = null;

function clearInFlightIfMatch(seq: number): void {
  if (inFlight && inFlight.seq === seq) {
    inFlight = null;
  }
}

function notify(): void {
  listeners.forEach((listener) => {
    listener();
  });
}

function setState(
  updater:
    | RemoteInfoStoreState
    | ((prev: RemoteInfoStoreState) => RemoteInfoStoreState),
): void {
  const next = typeof updater === "function" ? updater(state) : updater;
  if (Object.is(next, state)) return;
  state = next;
  notify();
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      (error as { name?: unknown }).name === "AbortError")
  );
}

export function getRemoteInfoSnapshot(): RemoteInfoStoreState {
  return state;
}

export function subscribeRemoteInfo(listener: StoreListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Merge a server mutation response (saveRemoteConfig, generateRemotePin,
 * firewall allow/revoke, device revoke) directly into the cached snapshot.
 * Bumps `requestSeq` so any older in-flight GET cannot roll back newer state.
 */
export function applyRemoteInfoPatch(
  patch: Partial<RemoteInfoResponse>,
): RemoteInfoResponse {
  requestSeq += 1;
  if (inFlight && !inFlight.force) {
    inFlight.controller.abort();
    inFlight = null;
  }
  const merged: RemoteInfoResponse = {
    ...(state.info ?? {
      success: true,
      enabled: false,
      require_pin: true,
    }),
    ...patch,
  };
  setState((prev) => ({
    ...prev,
    info: merged,
    loading: false,
    refreshing: inFlight ? prev.refreshing : false,
    error: null,
    lastUpdatedAt: Date.now(),
  }));
  return merged;
}

/**
 * Refresh `/api/remote/info` with single-flight dedup and sequence guard.
 * Never clears `state.info` while refreshing, eliminating skeleton flicker.
 */
export async function refreshRemoteInfo(
  options: RefreshRemoteInfoOptions = {},
): Promise<RemoteInfoResponse | null> {
  const force = Boolean(options.force);
  if (inFlight) {
    if (!force || inFlight.force) {
      return inFlight.promise;
    }
    // Upgrade a non-force background fetch into an explicit forced live probe.
    inFlight.controller.abort();
    inFlight = null;
  }

  const controller = new AbortController();
  const seq = ++requestSeq;
  const isFirstLoad = state.info === null && !options.silent;

  setState((prev) => ({
    ...prev,
    loading: isFirstLoad,
    refreshing: true,
    error: null,
  }));

  const promise = (async (): Promise<RemoteInfoResponse | null> => {
    try {
      const res = force
        ? await getRemoteInfo({ refresh: true, signal: controller.signal })
        : await getRemoteInfo();

      if (controller.signal.aborted || seq !== requestSeq) {
        return state.info;
      }

      setState((prev) => ({
        ...prev,
        info: res,
        loading: false,
        refreshing: false,
        error: null,
        lastUpdatedAt: Date.now(),
      }));
      return res;
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error) || seq !== requestSeq) {
        if (seq === requestSeq) {
          setState((prev) => ({
            ...prev,
            loading: false,
            refreshing: false,
          }));
        }
        return null;
      }
      const message =
        error instanceof Error && error.message
          ? error.message
          : "无法读取远程访问状态";
      setState((prev) => ({
        ...prev,
        loading: false,
        refreshing: false,
        error: message,
      }));
      throw error;
    } finally {
      clearInFlightIfMatch(seq);
    }
  })();

  inFlight = { seq, force, controller, promise };
  return promise;
}

/**
 * Return the cached snapshot immediately when fresh within `CLIENT_STALE_MS`;
 * otherwise perform a single-flight fetch (stale-while-revalidate when cached).
 */
export async function ensureRemoteInfoLoaded(
  options: { maxAgeMs?: number; silent?: boolean } = {},
): Promise<RemoteInfoResponse | null> {
  const maxAgeMs = options.maxAgeMs ?? CLIENT_STALE_MS;
  if (
    state.info !== null &&
    state.lastUpdatedAt !== null &&
    Date.now() - state.lastUpdatedAt < maxAgeMs
  ) {
    return state.info;
  }
  return refreshRemoteInfo({
    force: false,
    silent: options.silent ?? state.info !== null,
  });
}

export function resetRemoteInfoStore(): void {
  requestSeq += 1;
  if (inFlight) {
    inFlight.controller.abort();
    inFlight = null;
  }
  setState(createInitialState());
}

export function useRemoteInfoSelector<T>(
  selector: (storeState: RemoteInfoStoreState) => T,
  isEqual: EqualityFn<T> = Object.is,
): T {
  const cacheRef = useRef<{ hasValue: boolean; value: T }>({
    hasValue: false,
    value: undefined as unknown as T,
  });

  const getSelectedSnapshot = () => {
    const nextValue = selector(getRemoteInfoSnapshot());
    if (cacheRef.current.hasValue && isEqual(cacheRef.current.value, nextValue)) {
      return cacheRef.current.value;
    }
    cacheRef.current.hasValue = true;
    cacheRef.current.value = nextValue;
    return nextValue;
  };

  return useSyncExternalStore(
    subscribeRemoteInfo,
    getSelectedSnapshot,
    getSelectedSnapshot,
  );
}

export function useRemoteInfoState(): RemoteInfoStoreState {
  return useSyncExternalStore(
    subscribeRemoteInfo,
    getRemoteInfoSnapshot,
    getRemoteInfoSnapshot,
  );
}

export const remoteInfoStore = {
  getSnapshot: getRemoteInfoSnapshot,
  subscribe: subscribeRemoteInfo,
  ensureLoaded: ensureRemoteInfoLoaded,
  refresh: refreshRemoteInfo,
  applyPatch: applyRemoteInfoPatch,
  reset: resetRemoteInfoStore,
};
