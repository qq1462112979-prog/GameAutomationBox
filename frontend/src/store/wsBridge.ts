import {
  ApiError,
  fetchRemoteAuthStatus,
  getApiBaseUrl,
  getRemoteAuthToken,
  getRemoteClientWsMeta,
  setRemoteAuthToken,
  setUnauthorizedHandler,
} from "../api/client.js";
import type {
  AnomalyReport,
  QueueState,
  RunHistoryRecord,
  RunningToolSnapshot,
  ScheduleState,
  ToolInstallTaskSnapshot,
  ToolUpdateProgressResponse,
} from "../api/types.js";
import { configStore } from "./configStore.js";
import {
  extractLogBatchItems,
  logStore,
  type LogIngestInput,
} from "./logStore.js";
import { processMonitorStore } from "./processMonitorStore.js";
import { remoteInfoStore } from "./remoteInfoStore.js";
import { runtimeStore } from "./runtimeStore.js";
import { toolInstallStore } from "./toolInstallStore.js";
import { toolUpdateStore } from "./toolUpdateStore.js";

export interface WsBridgeOptions {
  /** Optional explicit WebSocket URL (otherwise derived from `window.location`). */
  url?: string;
  /** Initial reconnect delay in milliseconds (default: 1000ms). */
  baseReconnectDelayMs?: number;
  /** Maximum exponential backoff delay in milliseconds (default: 30000ms). */
  maxReconnectDelayMs?: number;
  /** Consecutive WS failures before starting `/api/events/poll` fallback (default: 2). */
  fallbackAfterFailures?: number;
  /** Polling fallback interval in milliseconds (default: 3000ms). */
  pollIntervalMs?: number;
  /** Debounce delay before re-fetching `/api/state` after `status_change` (default: 300ms). */
  statusRefreshDebounceMs?: number;
  /** Enable HTTP polling fallback after repeated WS drops (default: true). */
  enablePollingFallback?: boolean;
}

const DEFAULT_BASE_RECONNECT_MS = 1000;
const DEFAULT_MAX_RECONNECT_MS = 30000;
const DEFAULT_FALLBACK_AFTER_FAILURES = 2;
const DEFAULT_POLL_INTERVAL_MS = 3000;
const DEFAULT_STATUS_REFRESH_DEBOUNCE_MS = 300;
const WS_CLOSE_UNAUTHORIZED = 4401;

export type WsCustomEventCallback = (payload: Record<string, unknown>) => void;

const wsCustomListeners = new Map<string, Set<WsCustomEventCallback>>();

/**
 * Lightweight decoupled listener for raw WS message types (e.g.
 * `remote_inbox_updated`, `status_change`) without importing store internals.
 */
export function onWsCustomEvent(
  eventType: string,
  cb: WsCustomEventCallback,
): () => void {
  let bucket = wsCustomListeners.get(eventType);
  if (!bucket) {
    bucket = new Set();
    wsCustomListeners.set(eventType, bucket);
  }
  bucket.add(cb);
  return () => {
    const current = wsCustomListeners.get(eventType);
    if (!current) return;
    current.delete(cb);
    if (current.size === 0) wsCustomListeners.delete(eventType);
  };
}

function emitWsCustomEvent(
  eventType: string,
  payload: Record<string, unknown>,
): void {
  const bucket = wsCustomListeners.get(eventType);
  if (!bucket || bucket.size === 0) return;
  for (const cb of Array.from(bucket)) {
    try {
      cb(payload);
    } catch {
      // Listener errors must never break the WS message pipeline.
    }
  }
}

function resolveDefaultWsUrl(): { url: string; useFrameAuth: boolean } {
  const token = getRemoteAuthToken();
  const useFrameAuth = Boolean(token);
  const params = new URLSearchParams();
  if (useFrameAuth) {
    params.set("auth", "frame");
  }
  const explicitBase = getApiBaseUrl();
  if (explicitBase) {
    const meta = getRemoteClientWsMeta();
    if (meta) {
      params.set("device_id", meta.deviceId);
      params.set("client_type", meta.clientType);
      if (meta.deviceName) params.set("device_name", meta.deviceName);
      if (meta.appVersion) params.set("app_version", meta.appVersion);
    }
  }
  const queryStr = params.toString();
  const query = queryStr ? `?${queryStr}` : "";

  if (explicitBase) {
    try {
      const parsed = new URL(explicitBase);
      const protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
      return { url: `${protocol}//${parsed.host}/ws${query}`, useFrameAuth };
    } catch {
      // fall through
    }
  }
  if (typeof window === "undefined") {
    return { url: `ws://127.0.0.1:8765/ws${query}`, useFrameAuth };
  }
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return { url: `${protocol}//${window.location.host}/ws${query}`, useFrameAuth };
}

export class WsBridge {
  private socket: WebSocket | null = null;
  private running = false;
  private options: Required<Omit<WsBridgeOptions, "url">> & { url?: string };
  private failureCount = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private statusRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private statusRefreshController: AbortController | null = null;

  constructor(options: WsBridgeOptions = {}) {
    this.options = {
      url: options.url,
      baseReconnectDelayMs:
        options.baseReconnectDelayMs ?? DEFAULT_BASE_RECONNECT_MS,
      maxReconnectDelayMs:
        options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_MS,
      fallbackAfterFailures:
        options.fallbackAfterFailures ?? DEFAULT_FALLBACK_AFTER_FAILURES,
      pollIntervalMs: options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
      statusRefreshDebounceMs:
        options.statusRefreshDebounceMs ?? DEFAULT_STATUS_REFRESH_DEBOUNCE_MS,
      enablePollingFallback: options.enablePollingFallback ?? true,
    };
  }

  isRunning(): boolean {
    return this.running;
  }

  getFailureCount(): number {
    return this.failureCount;
  }

  /**
   * Computes exponential backoff delay for a 1-indexed failure attempt.
   * Example (base=1000, max=30000): 1000, 2000, 4000, 8000, 16000, 30000.
   */
  computeBackoffMs(attempt: number): number {
    const exp = Math.max(0, attempt - 1);
    const delay = this.options.baseReconnectDelayMs * Math.pow(2, exp);
    return Math.min(this.options.maxReconnectDelayMs, delay);
  }

  /**
   * High-level app bootstrap: checks remote auth status, hydrates initial
   * config + runtime + logs via `/api/state`, and starts the WS bridge.
   * When `strict` is true (used by standalone MobileAppShell), throws if
   * initial state hydration fails due to network/CORS/HTTP errors instead
   * of pretending the host connection is healthy.
   */
  async bootstrap(
    options?: WsBridgeOptions & { strict?: boolean },
  ): Promise<boolean> {
    if (options) {
      this.configure(options);
    }

    let bootstrapError: unknown = null;
    let stateLoaded = false;

    runtimeStore.setWsStatus("connecting");
    try {
      const authStatus = await fetchRemoteAuthStatus();
      runtimeStore.setAuthStatus(authStatus);
      if (authStatus.auth_required && !authStatus.authenticated) {
        runtimeStore.setAuthRequired(true);
        runtimeStore.setWsStatus("disconnected");
        return false;
      }
      runtimeStore.setAuthRequired(false);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        this.handleUnauthorized();
        return false;
      }
      bootstrapError = error;
    }

    try {
      const payload = await configStore.refreshConfig();
      if (payload) {
        stateLoaded = true;
        const maxLines = payload.config?.settings?.max_log_lines;
        if (typeof maxLines === "number" && Number.isFinite(maxLines)) {
          logStore.setMaxLogLines(maxLines);
        }
        runtimeStore.applyRuntimeSnapshot(payload);
        if (payload.tool_updates) {
          toolUpdateStore.hydrateActiveTasks(payload.tool_updates);
        }
        if (payload.tool_installs) {
          toolInstallStore.hydrateActiveTasks(payload.tool_installs);
        }
        if (Array.isArray(payload.logs)) {
          logStore.replaceLogs(payload.logs);
        }
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        this.handleUnauthorized();
        return false;
      }
      bootstrapError = error;
    }

    if (options?.strict && !stateLoaded && bootstrapError !== null) {
      runtimeStore.setWsStatus("disconnected");
      throw bootstrapError;
    }

    void configStore.refreshAppMeta().catch(() => {});
    this.start();
    return true;
  }

  configure(options: WsBridgeOptions): void {
    this.options = {
      url: options.url !== undefined ? options.url : this.options.url,
      baseReconnectDelayMs:
        options.baseReconnectDelayMs ?? this.options.baseReconnectDelayMs,
      maxReconnectDelayMs:
        options.maxReconnectDelayMs ?? this.options.maxReconnectDelayMs,
      fallbackAfterFailures:
        options.fallbackAfterFailures ?? this.options.fallbackAfterFailures,
      pollIntervalMs: options.pollIntervalMs ?? this.options.pollIntervalMs,
      statusRefreshDebounceMs:
        options.statusRefreshDebounceMs ?? this.options.statusRefreshDebounceMs,
      enablePollingFallback:
        options.enablePollingFallback ?? this.options.enablePollingFallback,
    };
  }

  start(options?: WsBridgeOptions): void {
    if (options) {
      this.configure(options);
    }
    if (this.running) return;
    this.running = true;
    this.failureCount = 0;

    setUnauthorizedHandler(() => {
      this.handleUnauthorized();
    });

    this.connect();
  }

  stop(): void {
    this.running = false;
    this.failureCount = 0;
    setUnauthorizedHandler(null);
    this.clearReconnectTimer();
    this.stopPollingFallback();
    this.clearStatusRefreshTimer();
    this.closeSocket();
    runtimeStore.setWsStatus("disconnected", { pollingFallback: false });
  }

  reconnect(): void {
    if (!this.running) {
      this.start();
      return;
    }
    this.clearReconnectTimer();
    this.closeSocket();
    this.failureCount = 0;
    this.connect();
  }

  /**
   * Routes a parsed or raw JSON WebSocket frame to the appropriate external
   * stores (`logStore`, `runtimeStore`, `configStore`, `processMonitorStore`).
   */
  handleRawMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    this.handleMessage(parsed);
  }

  handleMessage(payload: unknown): void {
    if (!payload || typeof payload !== "object") return;
    const msg = payload as Record<string, unknown>;
    const type = typeof msg.type === "string" ? msg.type : "";
    if (!type) return;

    runtimeStore.recordHeartbeat();

    switch (type) {
      case "init_logs": {
        const data = (msg.data ?? msg) as Record<string, unknown>;
        if (Array.isArray(data.logs)) {
          logStore.replaceLogs(data.logs as LogIngestInput[]);
        }
        runtimeStore.applyRuntimeSnapshot({
          running_tools:
            data.running_tools && typeof data.running_tools === "object"
              ? (data.running_tools as Record<string, RunningToolSnapshot>)
              : undefined,
          queue_state:
            data.queue_state && typeof data.queue_state === "object"
              ? (data.queue_state as QueueState)
              : undefined,
          schedule_states:
            data.schedule_states && typeof data.schedule_states === "object"
              ? (data.schedule_states as Record<string, ScheduleState>)
              : undefined,
          shutdown_remaining_seconds:
            typeof data.shutdown_remaining_seconds === "number"
              ? data.shutdown_remaining_seconds
              : undefined,
        });
        break;
      }

      case "log": {
        const data =
          msg.data && typeof msg.data === "object"
            ? (msg.data as Record<string, unknown>)
            : msg;
        if (
          typeof data.line === "string" ||
          typeof data.text === "string" ||
          typeof data.message === "string"
        ) {
          logStore.appendLog({
            line:
              typeof data.line === "string"
                ? data.line
                : typeof data.text === "string"
                  ? data.text
                  : (data.message as string),
            tool_id:
              typeof data.tool_id === "string"
                ? data.tool_id
                : typeof data.toolId === "string"
                  ? data.toolId
                  : undefined,
            source:
              typeof data.source === "string" ? data.source : undefined,
            timestamp:
              typeof data.timestamp === "string"
                ? data.timestamp
                : typeof msg.timestamp === "string"
                  ? msg.timestamp
                  : undefined,
            level: typeof data.level === "string" ? data.level : undefined,
          });
        }
        break;
      }

      case "log_batch": {
        const items = extractLogBatchItems(msg);
        if (items.length > 0) {
          logStore.appendLogBatch(items);
        }
        break;
      }

      case "logs_cleared": {
        logStore.clearLogs();
        break;
      }

      case "remote_devices_changed": {
        if (remoteInfoStore.getSnapshot().info !== null) {
          void remoteInfoStore.refresh({ silent: true }).catch(() => undefined);
        }
        break;
      }

      case "monitor_tick": {
        const data = msg.data;
        if (data && typeof data === "object" && !Array.isArray(data)) {
          runtimeStore.setToolStates(
            data as Record<string, RunningToolSnapshot>,
          );
        }
        break;
      }

      case "status_change": {
        const data =
          msg.data && typeof msg.data === "object"
            ? (msg.data as Record<string, unknown>)
            : null;
        if (data) {
          const toolId = typeof data.tool_id === "string" ? data.tool_id : "";
          const nextStatus =
            typeof data.status === "string" ? data.status : undefined;
          const nextWebUiUrl =
            typeof data.web_ui_url === "string" ? data.web_ui_url : undefined;
          const record = data.record;
          const recordObj =
            record && typeof record === "object"
              ? (record as RunHistoryRecord)
              : null;
          if (toolId && (nextStatus !== undefined || nextWebUiUrl !== undefined || recordObj)) {
            configStore.applyProcessStatusChange(toolId, {
              ...(nextStatus !== undefined ? { status: nextStatus } : {}),
              ...(recordObj
                ? {
                    lastRunTime:
                      recordObj.end_time || recordObj.start_time || null,
                  }
                : {}),
              ...(nextWebUiUrl !== undefined
                ? { webUiUrl: nextWebUiUrl }
                : {}),
            });
          }
          if (
            record &&
            typeof record === "object" &&
            typeof (record as RunHistoryRecord).run_id === "string"
          ) {
            runtimeStore.upsertHistoryRecord(record as RunHistoryRecord);
          }
        }
        this.scheduleStatusRefresh();
        break;
      }

      case "queue_update": {
        const data = msg.data;
        if (data && typeof data === "object") {
          runtimeStore.setQueueState(data as QueueState);
        }
        break;
      }

      case "schedule_update": {
        const data = msg.data;
        if (data && typeof data === "object" && !Array.isArray(data)) {
          runtimeStore.setScheduleStates(data as Record<string, ScheduleState>);
        }
        break;
      }

      case "anomaly":
      case "watchdog_alert": {
        const data = msg.data;
        if (data && typeof data === "object") {
          runtimeStore.pushWatchdogAlert(data as AnomalyReport);
        }
        break;
      }

      case "process_refresh": {
        runtimeStore.bumpProcessRefreshSeq();
        if (processMonitorStore.getSnapshot().activeSubscribers > 0) {
          void processMonitorStore.refreshNow(false);
        }
        break;
      }

      case "shutdown_countdown": {
        const data =
          msg.data && typeof msg.data === "object"
            ? (msg.data as Record<string, unknown>)
            : msg;
        const remaining =
          typeof data.remaining_seconds === "number"
            ? data.remaining_seconds
            : 0;
        runtimeStore.setShutdownRemainingSeconds(remaining);
        break;
      }

      case "tool_update_progress": {
        const data = msg.data;
        if (data && typeof data === "object" && !Array.isArray(data)) {
          toolUpdateStore.applyProgressEvent(data as ToolUpdateProgressResponse);
        }
        break;
      }

      case "tool_install_progress": {
        const data = msg.data;
        if (data && typeof data === "object" && !Array.isArray(data)) {
          toolInstallStore.applyProgressEvent(data as ToolInstallTaskSnapshot);
        }
        break;
      }

      case "config_updated":
      case "state_refresh": {
        this.scheduleStatusRefresh();
        break;
      }

      case "auth_required":
      case "unauthorized": {
        this.handleUnauthorized();
        break;
      }

      case "error": {
        const code =
          typeof msg.code === "number"
            ? msg.code
            : msg.data &&
                typeof msg.data === "object" &&
                typeof (msg.data as Record<string, unknown>).code === "number"
              ? ((msg.data as Record<string, unknown>).code as number)
              : 0;
        if (code === 401 || code === WS_CLOSE_UNAUTHORIZED) {
          this.handleUnauthorized();
        }
        break;
      }

      case "auth_ok":
      case "ping":
      case "pong":
      case "heartbeat":
      default:
        break;
    }

    const customPayload =
      msg.data &&
      typeof msg.data === "object" &&
      !Array.isArray(msg.data)
        ? (msg.data as Record<string, unknown>)
        : msg;
    emitWsCustomEvent(type, customPayload);
  }

  private handleUnauthorized(): void {
    setRemoteAuthToken(null);
    runtimeStore.setAuthRequired(true);
    this.running = false;
    this.failureCount = 0;
    this.clearReconnectTimer();
    this.stopPollingFallback();
    this.clearStatusRefreshTimer();
    this.closeSocket();
    runtimeStore.setWsStatus("disconnected", { pollingFallback: false });
  }

  private connect(): void {
    if (!this.running) return;
    this.clearReconnectTimer();

    runtimeStore.setWsStatus(
      this.failureCount > 0 ? "reconnecting" : "connecting",
    );

    const resolved = this.options.url
      ? { url: this.options.url, useFrameAuth: false }
      : resolveDefaultWsUrl();
    let socket: WebSocket;
    try {
      socket = new WebSocket(resolved.url);
    } catch {
      this.socket = null;
      this.handleFailure();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (!this.running || this.socket !== socket) return;
      if (resolved.useFrameAuth) {
        const token = getRemoteAuthToken();
        if (token) {
          try {
            socket.send(JSON.stringify({ type: "auth", token }));
          } catch {
            // let close handler retry
          }
        }
      }
      this.failureCount = 0;
      this.stopPollingFallback();
      runtimeStore.setWsStatus("connected", { pollingFallback: false });
      runtimeStore.recordHeartbeat();
    };

    socket.onmessage = (event: MessageEvent) => {
      if (!this.running || this.socket !== socket) return;
      if (typeof event.data === "string") {
        this.handleRawMessage(event.data);
      }
    };

    socket.onerror = () => {
      // Transition & backoff are handled uniformly in `onclose`.
    };

    socket.onclose = (event: CloseEvent) => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (!this.running) return;

      if (event.code === WS_CLOSE_UNAUTHORIZED) {
        this.handleUnauthorized();
        return;
      }

      this.handleFailure();
    };
  }

  private handleFailure(): void {
    if (!this.running) return;
    this.failureCount += 1;

    const shouldPoll =
      this.options.enablePollingFallback &&
      this.failureCount >= this.options.fallbackAfterFailures;
    if (shouldPoll) {
      this.startPollingFallback();
    }

    runtimeStore.setWsStatus("reconnecting", { pollingFallback: shouldPoll });

    const delay = this.computeBackoffMs(this.failureCount);
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private startPollingFallback(): void {
    if (this.pollTimer !== null) return;
    const runTick = () => {
      if (!this.running) return;
      void runtimeStore
        .refreshRuntime()
        .then((payload) => {
          if (payload && payload.tool_updates) {
            toolUpdateStore.hydrateActiveTasks(payload.tool_updates);
          }
          if (payload && payload.tool_installs) {
            toolInstallStore.hydrateActiveTasks(payload.tool_installs);
          }
          if (payload && Array.isArray(payload.logs)) {
            logStore.replaceLogs(payload.logs);
          }
        })
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 401) {
            this.handleUnauthorized();
          }
        });
    };
    runTick();
    this.pollTimer = setInterval(runTick, this.options.pollIntervalMs);
  }

  private stopPollingFallback(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private scheduleStatusRefresh(): void {
    if (this.statusRefreshTimer !== null) return;
    this.statusRefreshTimer = setTimeout(() => {
      this.statusRefreshTimer = null;
      this.statusRefreshController?.abort();
      const controller = new AbortController();
      this.statusRefreshController = controller;
      void configStore
        .refreshConfig({ signal: controller.signal })
        .then((payload) => {
          if (payload && !controller.signal.aborted) {
            runtimeStore.applyRuntimeSnapshot(payload);
            if (payload.tool_updates) {
              toolUpdateStore.hydrateActiveTasks(payload.tool_updates);
            }
            if (payload.tool_installs) {
              toolInstallStore.hydrateActiveTasks(payload.tool_installs);
            }
          }
        })
        .catch((error: unknown) => {
          if (error instanceof ApiError && error.status === 401) {
            this.handleUnauthorized();
          }
        });
    }, this.options.statusRefreshDebounceMs);
  }

  private clearStatusRefreshTimer(): void {
    if (this.statusRefreshTimer !== null) {
      clearTimeout(this.statusRefreshTimer);
      this.statusRefreshTimer = null;
    }
    if (this.statusRefreshController) {
      this.statusRefreshController.abort();
      this.statusRefreshController = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private closeSocket(): void {
    if (!this.socket) return;
    const sock = this.socket;
    this.socket = null;
    sock.onopen = null;
    sock.onmessage = null;
    sock.onerror = null;
    sock.onclose = null;
    try {
      sock.close();
    } catch {
      // Ignore already-closed sockets.
    }
  }
}

export const wsBridge = new WsBridge();
