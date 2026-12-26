import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { apiGet, type GetApiPathWithQuery } from "../api/client.js";
import type { GameProcessesPayload } from "../api/types.js";
import type { EqualityFn, StoreListener } from "./configStore.js";

export interface ProcessMonitorStoreState {
  snapshot: GameProcessesPayload;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  lastUpdatedAt: number | null;
  activeSubscribers: number;
  isPolling: boolean;
  cached: boolean | null;
  stale: boolean | null;
  backendRefreshing: boolean | null;
  backendUpdatedAt: number | null;
  snapshotAgeSeconds: number | null;
}

export interface ProcessMonitorHookResult extends ProcessMonitorStoreState {
  /** Alias for `snapshot` for ergonomic consumption. */
  data: GameProcessesPayload;
  refreshNow: (forceBackendRefresh?: boolean) => Promise<GameProcessesPayload | null>;
}

const DEFAULT_POLL_INTERVAL_MS = 3000;

const EMPTY_PROCESS_SNAPSHOT: GameProcessesPayload = {
  summary: {
    total_running: 0,
    total_memory_mb: 0,
  },
  emulators: [],
  games: [],
  tools: [],
  others: [],
};

function createInitialProcessMonitorState(): ProcessMonitorStoreState {
  return {
    snapshot: EMPTY_PROCESS_SNAPSHOT,
    loading: false,
    refreshing: false,
    error: null,
    lastUpdatedAt: null,
    activeSubscribers: 0,
    isPolling: false,
    cached: null,
    stale: null,
    backendRefreshing: null,
    backendUpdatedAt: null,
    snapshotAgeSeconds: null,
  };
}

let state: ProcessMonitorStoreState = createInitialProcessMonitorState();
const listeners = new Set<StoreListener>();

let pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;
let activeSubscriberCount = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let visibilityBound = false;

interface InFlightScan {
  promise: Promise<GameProcessesPayload | null>;
  controller: AbortController;
}

let inFlight: InFlightScan | null = null;
let queuedForceRefresh = false;

function emit(): void {
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

function setState(
  updater: (prev: ProcessMonitorStoreState) => ProcessMonitorStoreState,
): void {
  const next = updater(state);
  if (Object.is(next, state)) return;
  state = next;
  emit();
}

function isDocumentHidden(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.hidden);
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  return false;
}

type RawGameProcessesResponse = Partial<GameProcessesPayload> & {
  success?: boolean;
  data?: Partial<GameProcessesPayload>;
  active_count?: number;
  total_memory_mb?: number;
  cached?: boolean;
  stale?: boolean;
  refreshing?: boolean;
  updated_at?: number;
  age_seconds?: number;
};

function normalizeGameProcesses(res: RawGameProcessesResponse): {
  payload: GameProcessesPayload;
  cached: boolean | null;
  stale: boolean | null;
  backendRefreshing: boolean | null;
  backendUpdatedAt: number | null;
  ageSeconds: number | null;
} {
  const data = (res.data ?? res) as Partial<GameProcessesPayload>;
  const summary: Partial<GameProcessesPayload["summary"]> = data.summary ?? {};
  const totalRunning =
    summary.total_running !== undefined
      ? summary.total_running
      : res.active_count ?? 0;
  const totalMemory =
    summary.total_memory_mb !== undefined
      ? summary.total_memory_mb
      : res.total_memory_mb ?? 0;

  return {
    payload: {
      summary: {
        total_running: totalRunning,
        total_memory_mb: totalMemory,
      },
      emulators: Array.isArray(data.emulators) ? data.emulators : [],
      games: Array.isArray(data.games)
        ? data.games
        : Array.isArray(res.games)
          ? res.games
          : [],
      tools: Array.isArray(data.tools) ? data.tools : [],
      others: Array.isArray(data.others) ? data.others : [],
      tool_presence: data.tool_presence ?? res.tool_presence,
    },
    cached: typeof res.cached === "boolean" ? res.cached : null,
    stale: typeof res.stale === "boolean" ? res.stale : null,
    backendRefreshing:
      typeof res.refreshing === "boolean" ? res.refreshing : null,
    backendUpdatedAt:
      typeof res.updated_at === "number" && Number.isFinite(res.updated_at)
        ? res.updated_at
        : null,
    ageSeconds:
      typeof res.age_seconds === "number" && Number.isFinite(res.age_seconds)
        ? res.age_seconds
        : null,
  };
}

function clearPollTimer(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function stopPollingLoop(abortInFlight: boolean): void {
  clearPollTimer();
  queuedForceRefresh = false;
  if (abortInFlight && inFlight) {
    inFlight.controller.abort();
    inFlight = null;
  }
  setState((prev) =>
    prev.isPolling || (abortInFlight && (prev.refreshing || prev.loading))
      ? {
          ...prev,
          isPolling: false,
          refreshing: abortInFlight ? false : prev.refreshing,
          loading: abortInFlight ? false : prev.loading,
        }
      : prev,
  );
}

function startPollingLoop(triggerImmediate: boolean): void {
  if (activeSubscriberCount <= 0) return;
  if (isDocumentHidden()) {
    stopPollingLoop(false);
    return;
  }

  if (pollTimer === null) {
    pollTimer = setInterval(() => {
      if (activeSubscriberCount <= 0 || isDocumentHidden()) {
        stopPollingLoop(false);
        return;
      }
      void refreshProcessMonitorNow(false);
    }, pollIntervalMs);
  }

  setState((prev) => (prev.isPolling ? prev : { ...prev, isPolling: true }));

  if (triggerImmediate) {
    void refreshProcessMonitorNow(false);
  }
}

function handleVisibilityChange(): void {
  if (activeSubscriberCount <= 0) return;
  if (isDocumentHidden()) {
    stopPollingLoop(false);
  } else {
    startPollingLoop(true);
  }
}

function attachVisibilityListener(): void {
  if (visibilityBound || typeof document === "undefined") return;
  document.addEventListener("visibilitychange", handleVisibilityChange);
  visibilityBound = true;
}

function detachVisibilityListener(): void {
  if (!visibilityBound || typeof document === "undefined") return;
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  visibilityBound = false;
}

function clearInFlightIfMatch(controller: AbortController): void {
  if (inFlight?.controller === controller) {
    inFlight = null;
  }
}

/**
 * Single-flight fetch against `GET /api/system/game-processes`.
 * Never stacks overlapping requests. If `forceBackendRefresh` is requested
 * while a regular poll is in flight, queues one sequential follow-up refresh
 * after the current request settles.
 */
export async function refreshProcessMonitorNow(
  forceBackendRefresh = false,
): Promise<GameProcessesPayload | null> {
  if (inFlight) {
    if (forceBackendRefresh) {
      queuedForceRefresh = true;
    }
    return inFlight.promise;
  }

  const controller = new AbortController();
  const path = (
    forceBackendRefresh
      ? "/api/system/game-processes?refresh=true"
      : "/api/system/game-processes"
  ) as GetApiPathWithQuery;

  const isFirstLoad = state.lastUpdatedAt === null;
  setState((prev) => ({
    ...prev,
    loading: isFirstLoad,
    refreshing: true,
    error: null,
  }));

  const promise = (async (): Promise<GameProcessesPayload | null> => {
    try {
      const raw = await apiGet<RawGameProcessesResponse>(path, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        return null;
      }
      const {
        payload,
        cached,
        stale,
        backendRefreshing,
        backendUpdatedAt,
        ageSeconds,
      } = normalizeGameProcesses(raw);
      setState((prev) => ({
        ...prev,
        snapshot: payload,
        loading: false,
        refreshing: false,
        error: null,
        lastUpdatedAt: Date.now(),
        cached,
        stale,
        backendRefreshing,
        backendUpdatedAt,
        snapshotAgeSeconds: ageSeconds,
      }));
      return payload;
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        setState((prev) => ({
          ...prev,
          loading: false,
          refreshing: false,
        }));
        return null;
      }
      const message =
        error instanceof Error && error.message
          ? error.message
          : "进程监控拉取失败";
      setState((prev) => ({
        ...prev,
        loading: false,
        refreshing: false,
        error: message,
      }));
      return null;
    } finally {
      clearInFlightIfMatch(controller);
      if (
        queuedForceRefresh &&
        activeSubscriberCount > 0 &&
        !controller.signal.aborted
      ) {
        queuedForceRefresh = false;
        void refreshProcessMonitorNow(true);
      }
    }
  })();

  inFlight = { controller, promise };
  return promise;
}

/**
 * Increments the active process-monitor subscriber ref-count and returns a
 * release function. Polling starts on 0 -> 1 and aborts/stops cleanly on 1 -> 0.
 */
export function acquireProcessMonitor(): () => void {
  let released = false;
  activeSubscriberCount += 1;
  setState((prev) => ({
    ...prev,
    activeSubscribers: activeSubscriberCount,
  }));

  if (activeSubscriberCount === 1) {
    attachVisibilityListener();
    startPollingLoop(true);
  }

  return () => {
    if (released) return;
    released = true;
    activeSubscriberCount = Math.max(0, activeSubscriberCount - 1);
    setState((prev) => ({
      ...prev,
      activeSubscribers: activeSubscriberCount,
    }));

    if (activeSubscriberCount === 0) {
      detachVisibilityListener();
      stopPollingLoop(true);
    }
  };
}

export function configureProcessMonitor(options: {
  pollIntervalMs?: number;
}): void {
  if (
    typeof options.pollIntervalMs === "number" &&
    Number.isFinite(options.pollIntervalMs) &&
    options.pollIntervalMs >= 250
  ) {
    pollIntervalMs = Math.trunc(options.pollIntervalMs);
    if (activeSubscriberCount > 0 && !isDocumentHidden()) {
      clearPollTimer();
      startPollingLoop(false);
    }
  }
}

export function getProcessMonitorSnapshot(): ProcessMonitorStoreState {
  return state;
}

export function subscribeProcessMonitor(listener: StoreListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetProcessMonitorStore(): void {
  detachVisibilityListener();
  stopPollingLoop(true);
  activeSubscriberCount = 0;
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;
  state = createInitialProcessMonitorState();
  emit();
}

// ---------------------------------------------------------------------------
// React 19 useSyncExternalStore Hooks
// ---------------------------------------------------------------------------

export function useProcessMonitorSelector<T>(
  selector: (snapshot: ProcessMonitorStoreState) => T,
  isEqual: EqualityFn<T> = Object.is,
): T {
  const lastSnapshotRef = useRef<ProcessMonitorStoreState | null>(null);
  const lastSelectorRef = useRef<
    ((snapshot: ProcessMonitorStoreState) => T) | null
  >(null);
  const lastSelectedRef = useRef<T>(undefined as unknown as T);
  const hasSelectedRef = useRef(false);

  const getSelectedSnapshot = useCallback((): T => {
    const nextSnapshot = getProcessMonitorSnapshot();
    if (
      hasSelectedRef.current &&
      Object.is(lastSnapshotRef.current, nextSnapshot) &&
      Object.is(lastSelectorRef.current, selector)
    ) {
      return lastSelectedRef.current;
    }
    const nextSelected = selector(nextSnapshot);
    if (hasSelectedRef.current && isEqual(lastSelectedRef.current, nextSelected)) {
      lastSnapshotRef.current = nextSnapshot;
      lastSelectorRef.current = selector;
      return lastSelectedRef.current;
    }
    lastSnapshotRef.current = nextSnapshot;
    lastSelectorRef.current = selector;
    lastSelectedRef.current = nextSelected;
    hasSelectedRef.current = true;
    return nextSelected;
  }, [selector, isEqual]);

  return useSyncExternalStore(
    subscribeProcessMonitor,
    getSelectedSnapshot,
    getSelectedSnapshot,
  );
}

export function useProcessMonitor(enabled = true): ProcessMonitorHookResult {
  useEffect(() => {
    if (!enabled) return;
    return acquireProcessMonitor();
  }, [enabled]);

  const snap = useSyncExternalStore(
    subscribeProcessMonitor,
    getProcessMonitorSnapshot,
    getProcessMonitorSnapshot,
  );

  return {
    ...snap,
    data: snap.snapshot,
    refreshNow: refreshProcessMonitorNow,
  };
}

export const refreshNow = refreshProcessMonitorNow;

export const processMonitorStore = {
  getSnapshot: getProcessMonitorSnapshot,
  subscribe: subscribeProcessMonitor,
  acquire: acquireProcessMonitor,
  refreshNow: refreshProcessMonitorNow,
  configure: configureProcessMonitor,
  reset: resetProcessMonitorStore,
};
