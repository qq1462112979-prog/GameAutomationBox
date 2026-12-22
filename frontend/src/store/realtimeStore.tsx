import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ApiError,
  fetchAppState,
  fetchRemoteAuthStatus,
  fetchSelfUpdateStatus,
  fetchSystemInstanceInfo,
  getRemoteAuthToken,
  loginRemotePin,
  pollRealtimeEvents,
  setRemoteAuthToken,
  setUnauthorizedHandler,
} from "../api/client.js";
import type {
  AppStatePayload,
  AnomalyReport,
  QueueState,
  RealtimeConnectionState,
  RemoteAuthStatus,
  ScheduleState,
  SelfUpdateStatus,
  SystemInstanceInfo,
  WsEventMessage,
} from "../api/types.js";
import {
  createToastStackController,
  type OpticalToastController,
  type OpticalToastPayload,
} from "../optical/core/optical-engine.js";

export type ToastInput = OpticalToastPayload;

export type GabToastFn = (input: ToastInput) => number;

export interface UnlockResult {
  success: boolean;
  error?: string;
}

export interface GabStoreValue {
  authStatus: RemoteAuthStatus | null;
  authLocked: boolean;
  unlockWithPin: (pin: string, remember?: boolean) => Promise<UnlockResult>;
  state: AppStatePayload;
  stateLoaded: boolean;
  instanceInfo: SystemInstanceInfo | null;
  selfUpdate: SelfUpdateStatus | null;
  connectionState: RealtimeConnectionState;
  processRefreshSeq: number;
  shutdownRemaining: number;
  refreshState: () => Promise<void>;
}

const EMPTY_QUEUE_STATE: QueueState = { running: false };

const EMPTY_STATE: AppStatePayload = {
  config: {},
  adapters: [],
  running_tools: {},
  queue_state: EMPTY_QUEUE_STATE,
  schedule_states: {},
  shutdown_remaining_seconds: 0,
  history: [],
  anomalies: [],
  logs: [],
  tray_status: { supported: false, active: false },
};

const MAX_LOG_LINES = 500;
const MAX_ANOMALIES = 30;
const RECONNECT_DELAY_MS = 2500;
const POLL_INTERVAL_MS = 3000;
const STATUS_REFRESH_DEBOUNCE_MS = 300;

const GabStoreContext = createContext<GabStoreValue | null>(null);
const GabToastContext = createContext<GabToastFn | null>(null);

export interface GabRealtimeProviderProps {
  children: ReactNode;
}

export function GabRealtimeProvider({ children }: GabRealtimeProviderProps) {
  const [authStatus, setAuthStatus] = useState<RemoteAuthStatus | null>(null);
  const [authLocked, setAuthLocked] = useState(false);
  const [state, setState] = useState<AppStatePayload>(EMPTY_STATE);
  const [stateLoaded, setStateLoaded] = useState(false);
  const [instanceInfo, setInstanceInfo] = useState<SystemInstanceInfo | null>(null);
  const [selfUpdate, setSelfUpdate] = useState<SelfUpdateStatus | null>(null);
  const [connectionState, setConnectionState] =
    useState<RealtimeConnectionState>("connecting");
  const [processRefreshSeq, setProcessRefreshSeq] = useState(0);
  const [shutdownRemaining, setShutdownRemaining] = useState(0);
  const [connectNonce, setConnectNonce] = useState(0);

  const toastStackRef = useRef<HTMLDivElement | null>(null);
  const toastControllerRef = useRef<OpticalToastController | null>(null);

  const applyAppState = useCallback((next: AppStatePayload) => {
    setState(next);
    setStateLoaded(true);
    setShutdownRemaining(
      typeof next.shutdown_remaining_seconds === "number"
        ? next.shutdown_remaining_seconds
        : 0
    );
  }, []);

  const refreshState = useCallback(async () => {
    try {
      const next = await fetchAppState();
      applyAppState(next);
    } catch {
      // Transient refresh failures are retried by the realtime channel.
    }
  }, [applyAppState]);

  const unlockWithPin = useCallback(
    async (pin: string, remember = true): Promise<UnlockResult> => {
      try {
        const res = await loginRemotePin(pin, remember);
        if (!res.success) {
          return { success: false, error: "口令验证失败" };
        }
        try {
          const status = await fetchRemoteAuthStatus();
          setAuthStatus(status);
        } catch {
          // Token is already stored; proceed to reconnect.
        }
        setAuthLocked(false);
        setConnectNonce((n) => n + 1);
        return { success: true };
      } catch (error) {
        const message =
          error instanceof ApiError
            ? error.message
            : error instanceof Error
              ? error.message
              : "口令验证失败";
        return { success: false, error: message };
      }
    },
    []
  );

  // Local 1-second countdown for the shutdown banner.
  const countdownActive = shutdownRemaining > 0;
  useEffect(() => {
    if (!countdownActive) return;
    const timer = window.setInterval(() => {
      setShutdownRemaining((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [countdownActive]);

  // Toast controller lifecycle (portal host lives outside #optical-viewport).
  useEffect(() => {
    const el = toastStackRef.current;
    if (!el) return;
    const controller = createToastStackController(el, { maxVisible: 3 });
    toastControllerRef.current = controller;
    return () => {
      controller.destroy();
      toastControllerRef.current = null;
    };
  }, []);

  const pushToast = useCallback((input: ToastInput): number => {
    const controller = toastControllerRef.current;
    if (!controller) return 0;
    return controller.push({
      type: input.type ?? "info",
      title: input.title,
      description: input.description,
      durationMs: input.durationMs,
    });
  }, []);

  useEffect(() => {
    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let statusRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    let wsFailures = 0;
    let pollInFlight = false;

    const clearReconnectTimer = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const stopPolling = () => {
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const closeSocket = () => {
      if (!ws) return;
      const socket = ws;
      ws = null;
      socket.onopen = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      try {
        socket.close();
      } catch {
        // Ignore close errors on already-closed sockets.
      }
    };

    setUnauthorizedHandler(() => {
      if (disposed) return;
      setAuthLocked(true);
      setConnectionState("disconnected");
      clearReconnectTimer();
      stopPolling();
      closeSocket();
    });

    const runPoll = async () => {
      if (disposed || pollInFlight) return;
      pollInFlight = true;
      try {
        const payload = await pollRealtimeEvents();
        if (disposed) return;
        setState((prev) => ({
          ...prev,
          logs: Array.isArray(payload.logs)
            ? payload.logs.slice(-MAX_LOG_LINES)
            : prev.logs,
          running_tools: payload.running_tools ?? prev.running_tools,
          queue_state: payload.queue_state ?? prev.queue_state,
          schedule_states: payload.schedule_states ?? prev.schedule_states,
          shutdown_remaining_seconds:
            payload.shutdown_remaining_seconds ?? prev.shutdown_remaining_seconds,
        }));
        if (typeof payload.shutdown_remaining_seconds === "number") {
          setShutdownRemaining(payload.shutdown_remaining_seconds);
        }
      } catch {
        // Keep polling; next tick retries.
      } finally {
        pollInFlight = false;
      }
    };

    const startPolling = () => {
      if (pollTimer !== null) return;
      setConnectionState("polling");
      void runPoll();
      pollTimer = setInterval(() => {
        void runPoll();
      }, POLL_INTERVAL_MS);
    };

    const scheduleStatusRefresh = () => {
      if (statusRefreshTimer !== null) return;
      statusRefreshTimer = setTimeout(() => {
        statusRefreshTimer = null;
        void refreshState();
      }, STATUS_REFRESH_DEBOUNCE_MS);
    };

    const handleMessage = (raw: string) => {
      let msg: WsEventMessage;
      try {
        msg = JSON.parse(raw) as WsEventMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== "string") return;

      switch (msg.type) {
        case "init_logs": {
          const data = msg.data;
          if (!data) break;
          const logs = Array.isArray(data.logs) ? data.logs.slice(-MAX_LOG_LINES) : [];
          setState((prev) => ({
            ...prev,
            logs,
            running_tools: data.running_tools ?? prev.running_tools,
            queue_state: data.queue_state ?? prev.queue_state,
            schedule_states: data.schedule_states ?? prev.schedule_states,
            shutdown_remaining_seconds:
              data.shutdown_remaining_seconds ?? prev.shutdown_remaining_seconds,
          }));
          if (typeof data.shutdown_remaining_seconds === "number") {
            setShutdownRemaining(data.shutdown_remaining_seconds);
          }
          break;
        }
        case "log": {
          const line = msg.data?.line;
          if (typeof line !== "string") break;
          setState((prev) => {
            const nextLogs =
              prev.logs.length >= MAX_LOG_LINES
                ? [...prev.logs.slice(prev.logs.length - (MAX_LOG_LINES - 1)), line]
                : [...prev.logs, line];
            return { ...prev, logs: nextLogs };
          });
          break;
        }
        case "logs_cleared":
          setState((prev) => ({ ...prev, logs: [] }));
          break;
        case "monitor_tick": {
          const running = msg.data;
          if (!running || typeof running !== "object") break;
          setState((prev) => ({ ...prev, running_tools: running }));
          break;
        }
        case "status_change": {
          if (!msg.data?.tool_id) {
            scheduleStatusRefresh();
          }
          break;
        }
        case "queue_update": {
          const queue = msg.data;
          if (!queue) break;
          setState((prev) => ({ ...prev, queue_state: queue }));
          break;
        }
        case "schedule_update": {
          const schedules: Record<string, ScheduleState> = msg.data ?? {};
          setState((prev) => ({ ...prev, schedule_states: schedules }));
          break;
        }
        case "anomaly": {
          const anomaly: AnomalyReport = msg.data;
          if (!anomaly) break;
          setState((prev) => ({
            ...prev,
            anomalies: [
              anomaly,
              ...prev.anomalies.filter((item) => item.id !== anomaly.id),
            ].slice(0, MAX_ANOMALIES),
          }));
          break;
        }
        case "process_refresh":
          setProcessRefreshSeq((n) => n + 1);
          break;
        case "shutdown_countdown": {
          const remaining = msg.data?.remaining_seconds ?? 0;
          setShutdownRemaining(remaining);
          setState((prev) => ({ ...prev, shutdown_remaining_seconds: remaining }));
          break;
        }
        default:
          break;
      }
    };

    const handleWsFailure = () => {
      if (disposed) return;
      wsFailures += 1;
      if (wsFailures >= 2) {
        startPolling();
      } else {
        setConnectionState("reconnecting");
      }
      clearReconnectTimer();
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectWs();
      }, RECONNECT_DELAY_MS);
    };

    const connectWs = () => {
      if (disposed) return;
      clearReconnectTimer();
      if (wsFailures >= 2) {
        if (pollTimer === null) startPolling();
      } else {
        setConnectionState(wsFailures > 0 ? "reconnecting" : "connecting");
      }

      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const token = getRemoteAuthToken();
      const query = token ? `?token=${encodeURIComponent(token)}` : "";
      const url = `${protocol}//${window.location.host}/ws${query}`;

      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        ws = null;
        handleWsFailure();
        return;
      }
      ws = socket;

      socket.onopen = () => {
        if (disposed || ws !== socket) return;
        wsFailures = 0;
        stopPolling();
        setConnectionState("connected");
      };

      socket.onmessage = (event: MessageEvent) => {
        if (disposed || ws !== socket) return;
        if (typeof event.data === "string") {
          handleMessage(event.data);
        }
      };

      socket.onerror = () => {
        // `onclose` performs the retry/polling transition.
      };

      socket.onclose = (event: CloseEvent) => {
        if (disposed || ws !== socket) return;
        ws = null;
        if (event.code === 4401) {
          clearReconnectTimer();
          stopPolling();
          setRemoteAuthToken(null);
          setAuthLocked(true);
          setConnectionState("disconnected");
          return;
        }
        handleWsFailure();
      };
    };

    const bootstrap = async () => {
      setConnectionState("connecting");
      try {
        const status = await fetchRemoteAuthStatus();
        if (disposed) return;
        setAuthStatus(status);
        if (status.auth_required && !status.authenticated) {
          setAuthLocked(true);
          setConnectionState("disconnected");
          return;
        }
        setAuthLocked(false);
      } catch (error) {
        if (disposed) return;
        if (error instanceof ApiError && error.status === 401) {
          setAuthLocked(true);
          setConnectionState("disconnected");
          return;
        }
        // Non-401 auth-status failures: still try loading state and opening WS.
      }

      void fetchSystemInstanceInfo()
        .then((info) => {
          if (!disposed) setInstanceInfo(info);
        })
        .catch(() => {});

      void fetchSelfUpdateStatus()
        .then((update) => {
          if (!disposed) setSelfUpdate(update);
        })
        .catch(() => {});

      void fetchAppState()
        .then((next) => {
          if (!disposed) applyAppState(next);
        })
        .catch(() => {});

      connectWs();
    };

    void bootstrap();

    return () => {
      disposed = true;
      setUnauthorizedHandler(null);
      clearReconnectTimer();
      stopPolling();
      closeSocket();
      if (statusRefreshTimer !== null) {
        clearTimeout(statusRefreshTimer);
        statusRefreshTimer = null;
      }
    };
  }, [connectNonce, applyAppState, refreshState]);

  const storeValue = useMemo<GabStoreValue>(
    () => ({
      authStatus,
      authLocked,
      unlockWithPin,
      state,
      stateLoaded,
      instanceInfo,
      selfUpdate,
      connectionState,
      processRefreshSeq,
      shutdownRemaining,
      refreshState,
    }),
    [
      authStatus,
      authLocked,
      unlockWithPin,
      state,
      stateLoaded,
      instanceInfo,
      selfUpdate,
      connectionState,
      processRefreshSeq,
      shutdownRemaining,
      refreshState,
    ]
  );

  const toastHost =
    typeof document !== "undefined"
      ? createPortal(
          <div ref={toastStackRef} className="optical-toast-stack" />,
          document.body
        )
      : null;

  return (
    <GabStoreContext.Provider value={storeValue}>
      <GabToastContext.Provider value={pushToast}>
        {children}
        {toastHost}
      </GabToastContext.Provider>
    </GabStoreContext.Provider>
  );
}

export function useGabStore(): GabStoreValue {
  const ctx = useContext(GabStoreContext);
  if (!ctx) {
    throw new Error("useGabStore must be used within GabRealtimeProvider");
  }
  return ctx;
}

export function useGabToast(): GabToastFn {
  const ctx = useContext(GabToastContext);
  if (!ctx) {
    throw new Error("useGabToast must be used within GabRealtimeProvider");
  }
  return ctx;
}
