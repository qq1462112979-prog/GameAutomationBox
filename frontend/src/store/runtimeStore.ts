import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { apiGet } from "../api/client.js";
import type {
  AnomalyReport,
  AppStatePayload,
  PollEventsPayload,
  QueueState,
  RemoteAuthStatus,
  RemoteInfoResponse,
  RunHistoryRecord,
  RunningToolSnapshot,
  ScheduleState,
  TrayStatus,
} from "../api/types.js";
import {
  shallowEqual,
  type EqualityFn,
  type StoreListener,
} from "./configStore.js";

export type WsStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected";

export interface NormalizedQueueState extends QueueState {
  /** Guaranteed record keyed cleanly by `step_id -> status`. */
  stepResultsById: Record<string, string>;
  /** Exact raw payload received from backend. */
  raw: QueueState;
}

export interface WebuiServiceSnapshot {
  toolId: string;
  toolName: string;
  url?: string;
  port?: number | null;
  pid?: number | null;
  running: boolean;
  managedByGab: boolean;
  embeddable?: boolean;
  launchMode?: string;
}

export interface RuntimeStoreState {
  wsStatus: WsStatus;
  pollingFallback: boolean;
  authRequired: boolean;
  authStatus: RemoteAuthStatus | null;
  runningToolIds: string[];
  toolStates: Record<string, RunningToolSnapshot>;
  queueState: NormalizedQueueState;
  scheduleStates: Record<string, ScheduleState>;
  history: RunHistoryRecord[];
  remoteStatus: RemoteInfoResponse | null;
  watchdogAlerts: AnomalyReport[];
  webuiServices: Record<string, WebuiServiceSnapshot>;
  shutdownRemainingSeconds: number;
  trayStatus: TrayStatus;
  processRefreshSeq: number;
  lastHeartbeatAt: number | null;
  lastSyncAt: number | null;
  toolStatesSyncedAt: number | null;
}

const MAX_HISTORY_RECORDS = 100;
const MAX_WATCHDOG_ALERTS = 50;

const EMPTY_RAW_QUEUE_STATE: QueueState = { running: false };

export function normalizeQueueState(
  raw: QueueState | null | undefined,
): NormalizedQueueState {
  const source: QueueState = raw ? { ...raw } : { ...EMPTY_RAW_QUEUE_STATE };
  const stepResultsById: Record<string, string> = {};
  const rawResults = source.step_results as unknown;

  if (Array.isArray(rawResults)) {
    for (const item of rawResults) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const stepId =
        typeof rec.step_id === "string"
          ? rec.step_id
          : typeof rec.id === "string"
            ? rec.id
            : "";
      const status =
        typeof rec.status === "string"
          ? rec.status
          : typeof rec.result === "string"
            ? rec.result
            : "";
      if (stepId) {
        stepResultsById[stepId] = status;
      }
    }
  } else if (rawResults && typeof rawResults === "object") {
    for (const [stepId, status] of Object.entries(
      rawResults as Record<string, unknown>,
    )) {
      if (stepId) {
        stepResultsById[stepId] =
          typeof status === "string" ? status : String(status ?? "");
      }
    }
  }

  return {
    ...source,
    running: Boolean(source.running),
    step_results: { ...stepResultsById },
    stepResultsById,
    raw: source,
  };
}

export function extractWebuiServices(
  toolStates: Record<string, RunningToolSnapshot>,
  existing: Record<string, WebuiServiceSnapshot> = {},
): Record<string, WebuiServiceSnapshot> {
  const next: Record<string, WebuiServiceSnapshot> = {};

  for (const [toolId, svc] of Object.entries(existing)) {
    if (!svc.managedByGab && svc.running) {
      next[toolId] = svc;
    }
  }

  for (const [key, snap] of Object.entries(toolStates)) {
    const toolId = snap.tool_id || key;
    const isWebService =
      snap.run_kind === "service" ||
      (typeof snap.web_port === "number" && snap.web_port > 0);
    if (!isWebService) continue;
    const prev = existing[toolId];
    const port = typeof snap.web_port === "number" ? snap.web_port : prev?.port;
    const url =
      prev?.url ??
      (typeof port === "number" && port > 0
        ? `http://127.0.0.1:${port}`
        : undefined);
    next[toolId] = {
      toolId,
      toolName: snap.tool_name || prev?.toolName || toolId,
      url,
      port: port ?? null,
      pid: snap.pid ?? prev?.pid ?? null,
      running: true,
      managedByGab: true,
      embeddable: prev?.embeddable,
      launchMode: prev?.launchMode,
    };
  }

  return next;
}

function deriveRunningToolIds(
  toolStates: Record<string, RunningToolSnapshot>,
  prevIds: string[],
): string[] {
  const nextIds = Object.keys(toolStates);
  if (
    nextIds.length === prevIds.length &&
    nextIds.every((id, index) => id === prevIds[index])
  ) {
    return prevIds;
  }
  return nextIds;
}

function createInitialRuntimeState(): RuntimeStoreState {
  return {
    wsStatus: "disconnected",
    pollingFallback: false,
    authRequired: false,
    authStatus: null,
    runningToolIds: [],
    toolStates: {},
    queueState: normalizeQueueState(EMPTY_RAW_QUEUE_STATE),
    scheduleStates: {},
    history: [],
    remoteStatus: null,
    watchdogAlerts: [],
    webuiServices: {},
    shutdownRemainingSeconds: 0,
    trayStatus: { supported: false, active: false },
    processRefreshSeq: 0,
    lastHeartbeatAt: null,
    lastSyncAt: null,
    toolStatesSyncedAt: null,
  };
}

let state: RuntimeStoreState = createInitialRuntimeState();
const listeners = new Set<StoreListener>();

interface InFlightRuntimePoll {
  promise: Promise<PollEventsPayload | null>;
  controller: AbortController;
}

let runtimePollInFlight: InFlightRuntimePoll | null = null;

function emit(): void {
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

function setState(updater: (prev: RuntimeStoreState) => RuntimeStoreState): void {
  const next = updater(state);
  if (Object.is(next, state)) return;
  state = next;
  emit();
}

export function getRuntimeSnapshot(): RuntimeStoreState {
  return state;
}

export function subscribeRuntime(listener: StoreListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// ---------------------------------------------------------------------------
// Pure Snapshot Update Helpers & Store Actions
// ---------------------------------------------------------------------------

export function setWsStatus(
  wsStatus: WsStatus,
  options?: { pollingFallback?: boolean },
): void {
  setState((prev) => {
    const pollingFallback =
      options?.pollingFallback !== undefined
        ? options.pollingFallback
        : wsStatus === "connected" || wsStatus === "disconnected"
          ? false
          : prev.pollingFallback;
    if (
      prev.wsStatus === wsStatus &&
      prev.pollingFallback === pollingFallback
    ) {
      return prev;
    }
    return {
      ...prev,
      wsStatus,
      pollingFallback,
    };
  });
}

export function setAuthRequired(authRequired: boolean): void {
  setState((prev) => {
    if (prev.authRequired === authRequired) return prev;
    return { ...prev, authRequired };
  });
}

export function setAuthStatus(authStatus: RemoteAuthStatus | null): void {
  setState((prev) => {
    if (Object.is(prev.authStatus, authStatus)) return prev;
    const authRequired = authStatus
      ? Boolean(authStatus.auth_required && !authStatus.authenticated)
      : prev.authRequired;
    return { ...prev, authStatus, authRequired };
  });
}

export function setRemoteStatus(remoteStatus: RemoteInfoResponse | null): void {
  setState((prev) => {
    if (Object.is(prev.remoteStatus, remoteStatus)) return prev;
    return { ...prev, remoteStatus };
  });
}

export function setToolStates(
  runningTools: Record<string, RunningToolSnapshot>,
): void {
  setState((prev) => {
    const nextToolStates = runningTools ? { ...runningTools } : {};
    const nextIds = deriveRunningToolIds(nextToolStates, prev.runningToolIds);
    const nextServices = extractWebuiServices(
      nextToolStates,
      prev.webuiServices,
    );
    const now = Date.now();
    return {
      ...prev,
      toolStates: nextToolStates,
      runningToolIds: nextIds,
      webuiServices: nextServices,
      lastSyncAt: now,
      toolStatesSyncedAt: now,
    };
  });
}

export function setQueueState(queueState: QueueState): void {
  setState((prev) => ({
    ...prev,
    queueState: normalizeQueueState(queueState),
    lastSyncAt: Date.now(),
  }));
}

export function setScheduleStates(
  scheduleStates: Record<string, ScheduleState>,
): void {
  setState((prev) => ({
    ...prev,
    scheduleStates: scheduleStates ? { ...scheduleStates } : {},
    lastSyncAt: Date.now(),
  }));
}

export function setHistory(records: RunHistoryRecord[]): void {
  setState((prev) => ({
    ...prev,
    history: Array.isArray(records) ? records.slice(0, MAX_HISTORY_RECORDS) : [],
    lastSyncAt: Date.now(),
  }));
}

export function upsertHistoryRecord(record: RunHistoryRecord): void {
  if (!record || typeof record.run_id !== "string" || !record.run_id) return;
  setState((prev) => {
    const idx = prev.history.findIndex((item) => item.run_id === record.run_id);
    let nextHistory: RunHistoryRecord[];
    if (idx >= 0) {
      nextHistory = prev.history.slice();
      nextHistory[idx] = record;
    } else {
      nextHistory = [record, ...prev.history].slice(0, MAX_HISTORY_RECORDS);
    }
    return {
      ...prev,
      history: nextHistory,
      lastSyncAt: Date.now(),
    };
  });
}

export function pushWatchdogAlert(alert: AnomalyReport): void {
  if (!alert || typeof alert.id !== "string") return;
  setState((prev) => ({
    ...prev,
    watchdogAlerts: [
      alert,
      ...prev.watchdogAlerts.filter((item) => item.id !== alert.id),
    ].slice(0, MAX_WATCHDOG_ALERTS),
    lastSyncAt: Date.now(),
  }));
}

export function setWatchdogAlerts(alerts: AnomalyReport[]): void {
  setState((prev) => ({
    ...prev,
    watchdogAlerts: Array.isArray(alerts)
      ? alerts.slice(0, MAX_WATCHDOG_ALERTS)
      : [],
    lastSyncAt: Date.now(),
  }));
}

export function clearWatchdogAlerts(): void {
  setState((prev) => {
    if (prev.watchdogAlerts.length === 0) return prev;
    return { ...prev, watchdogAlerts: [] };
  });
}

export function upsertWebuiService(service: WebuiServiceSnapshot): void {
  if (!service.toolId) return;
  setState((prev) => ({
    ...prev,
    webuiServices: {
      ...prev.webuiServices,
      [service.toolId]: service,
    },
  }));
}

export function removeWebuiService(toolId: string): void {
  setState((prev) => {
    if (!Object.prototype.hasOwnProperty.call(prev.webuiServices, toolId)) {
      return prev;
    }
    const next = { ...prev.webuiServices };
    delete next[toolId];
    return { ...prev, webuiServices: next };
  });
}

export function setShutdownRemainingSeconds(seconds: number): void {
  const normalized = Number.isFinite(seconds)
    ? Math.max(0, Math.trunc(seconds))
    : 0;
  setState((prev) => {
    if (prev.shutdownRemainingSeconds === normalized) return prev;
    return { ...prev, shutdownRemainingSeconds: normalized };
  });
}

export function tickShutdownCountdown(): void {
  setState((prev) => {
    if (prev.shutdownRemainingSeconds <= 0) return prev;
    return {
      ...prev,
      shutdownRemainingSeconds: prev.shutdownRemainingSeconds - 1,
    };
  });
}

export function bumpProcessRefreshSeq(): void {
  setState((prev) => ({
    ...prev,
    processRefreshSeq: prev.processRefreshSeq + 1,
  }));
}

export function recordHeartbeat(timestamp = Date.now()): void {
  setState((prev) => ({
    ...prev,
    lastHeartbeatAt: timestamp,
  }));
}

export function applyRuntimeSnapshot(
  payload: Partial<AppStatePayload & PollEventsPayload>,
): void {
  setState((prev) => {
    const nextToolStates =
      payload.running_tools !== undefined
        ? { ...payload.running_tools }
        : prev.toolStates;
    const nextIds =
      payload.running_tools !== undefined
        ? deriveRunningToolIds(nextToolStates, prev.runningToolIds)
        : prev.runningToolIds;
    const nextServices =
      payload.running_tools !== undefined
        ? extractWebuiServices(nextToolStates, prev.webuiServices)
        : prev.webuiServices;
    const nextQueueState =
      payload.queue_state !== undefined
        ? normalizeQueueState(payload.queue_state)
        : prev.queueState;
    const nextScheduleStates =
      payload.schedule_states !== undefined
        ? { ...payload.schedule_states }
        : prev.scheduleStates;
    const nextHistory =
      Array.isArray(payload.history)
        ? payload.history.slice(0, MAX_HISTORY_RECORDS)
        : prev.history;
    const nextAlerts =
      Array.isArray(payload.anomalies)
        ? payload.anomalies.slice(0, MAX_WATCHDOG_ALERTS)
        : prev.watchdogAlerts;
    const nextShutdown =
      typeof payload.shutdown_remaining_seconds === "number" &&
      Number.isFinite(payload.shutdown_remaining_seconds)
        ? Math.max(0, Math.trunc(payload.shutdown_remaining_seconds))
        : prev.shutdownRemainingSeconds;
    const nextTray = payload.tray_status ?? prev.trayStatus;

    const now = Date.now();
    return {
      ...prev,
      toolStates: nextToolStates,
      runningToolIds: nextIds,
      webuiServices: nextServices,
      queueState: nextQueueState,
      scheduleStates: nextScheduleStates,
      history: nextHistory,
      watchdogAlerts: nextAlerts,
      shutdownRemainingSeconds: nextShutdown,
      trayStatus: nextTray,
      lastSyncAt: now,
      toolStatesSyncedAt:
        payload.running_tools !== undefined ? now : prev.toolStatesSyncedAt,
    };
  });
}

function clearRuntimePollIfMatch(controller: AbortController): void {
  if (runtimePollInFlight?.controller === controller) {
    runtimePollInFlight = null;
  }
}

export async function refreshRuntime(options?: {
  signal?: AbortSignal;
}): Promise<PollEventsPayload | null> {
  if (runtimePollInFlight) {
    return runtimePollInFlight.promise;
  }

  const controller = new AbortController();
  let unlink = () => {};
  if (options?.signal) {
    if (options.signal.aborted) {
      controller.abort(options.signal.reason);
    } else {
      const onAbort = () => controller.abort(options.signal?.reason);
      options.signal.addEventListener("abort", onAbort, { once: true });
      unlink = () => options.signal?.removeEventListener("abort", onAbort);
    }
  }

  const promise = (async (): Promise<PollEventsPayload | null> => {
    try {
      const payload = await apiGet<PollEventsPayload>("/api/events/poll", {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return null;
      applyRuntimeSnapshot(payload);
      return payload;
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof Error && error.name === "AbortError")
      ) {
        return null;
      }
      throw error;
    } finally {
      unlink();
      clearRuntimePollIfMatch(controller);
    }
  })();

  runtimePollInFlight = { controller, promise };
  return promise;
}

export function cancelPendingRuntimeRefresh(): void {
  if (runtimePollInFlight) {
    runtimePollInFlight.controller.abort();
    runtimePollInFlight = null;
  }
}

export function resetRuntimeStore(): void {
  cancelPendingRuntimeRefresh();
  state = createInitialRuntimeState();
  emit();
}

// ---------------------------------------------------------------------------
// React 19 useSyncExternalStore Selector Hooks
// ---------------------------------------------------------------------------

export function useRuntimeSelector<T>(
  selector: (snapshot: RuntimeStoreState) => T,
  isEqual: EqualityFn<T> = Object.is,
): T {
  const lastSnapshotRef = useRef<RuntimeStoreState | null>(null);
  const lastSelectorRef = useRef<((snapshot: RuntimeStoreState) => T) | null>(
    null,
  );
  const lastSelectedRef = useRef<T>(undefined as unknown as T);
  const hasSelectedRef = useRef(false);

  const getSelectedSnapshot = useCallback((): T => {
    const nextSnapshot = getRuntimeSnapshot();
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
    subscribeRuntime,
    getSelectedSnapshot,
    getSelectedSnapshot,
  );
}

export function useWsStatus(): WsStatus {
  return useRuntimeSelector((s) => s.wsStatus);
}

export function useAuthRequired(): boolean {
  return useRuntimeSelector((s) => s.authRequired);
}

export function useRunningToolIds(): string[] {
  return useRuntimeSelector((s) => s.runningToolIds);
}

export function useToolStates(): Record<string, RunningToolSnapshot> {
  return useRuntimeSelector((s) => s.toolStates);
}

/**
 * 本地 1s 平滑计时补偿：当存在运行中任务且后端短暂未推送 monitor_tick（如准备/收尾/WS静默）时，
 * 按距离最近一次 toolStates 同步的时间差平滑递增耗时，并在停滞 >= 8s 时触发主动拉齐回调。
 */
export function useLiveToolDelta(
  active: boolean,
  onStale?: () => void,
  staleThresholdSeconds = 8,
): number {
  const syncedAt = useRuntimeSelector((s) => s.toolStatesSyncedAt);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const lastStaleTriggerRef = useRef(0);

  useEffect(() => {
    if (!active) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [active]);

  const deltaSec =
    active && syncedAt != null
      ? Math.max(0, Math.floor((nowMs - syncedAt) / 1000))
      : 0;

  useEffect(() => {
    if (!active || !onStale || deltaSec < staleThresholdSeconds) return;
    const now = Date.now();
    if (now - lastStaleTriggerRef.current < staleThresholdSeconds * 1000) return;
    lastStaleTriggerRef.current = now;
    onStale();
  }, [active, deltaSec, onStale, staleThresholdSeconds]);

  return deltaSec;
}

export function useQueueState(): NormalizedQueueState {
  return useRuntimeSelector((s) => s.queueState);
}

export function useRunHistory(): RunHistoryRecord[] {
  return useRuntimeSelector((s) => s.history);
}

export function useWatchdogAlerts(): AnomalyReport[] {
  return useRuntimeSelector((s) => s.watchdogAlerts);
}

export function useWebuiServices(): Record<string, WebuiServiceSnapshot> {
  return useRuntimeSelector((s) => s.webuiServices);
}

export function useShutdownRemaining(): number {
  return useRuntimeSelector((s) => s.shutdownRemainingSeconds);
}

export { shallowEqual };

export const runtimeStore = {
  getSnapshot: getRuntimeSnapshot,
  subscribe: subscribeRuntime,
  normalizeQueueState,
  extractWebuiServices,
  setWsStatus,
  setAuthRequired,
  setAuthStatus,
  setRemoteStatus,
  setToolStates,
  setQueueState,
  setScheduleStates,
  setHistory,
  upsertHistoryRecord,
  pushWatchdogAlert,
  setWatchdogAlerts,
  clearWatchdogAlerts,
  upsertWebuiService,
  removeWebuiService,
  setShutdownRemainingSeconds,
  tickShutdownCountdown,
  bumpProcessRefreshSeq,
  recordHeartbeat,
  applyRuntimeSnapshot,
  refreshRuntime,
  cancelPendingRefresh: cancelPendingRuntimeRefresh,
  reset: resetRuntimeStore,
};
