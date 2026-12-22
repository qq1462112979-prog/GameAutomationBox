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
  getLocalDiscoverySummary,
  getRemoteAuthToken,
  loginRemotePin,
  pollRealtimeEvents,
  setRemoteAuthToken,
  setUnauthorizedHandler,
} from "../api/client.js";
import type {
  AppStatePayload,
  AnomalyReport,
  NavView,
  QueueState,
  RealtimeConnectionState,
  RemoteAuthStatus,
  ScheduleState,
  SelfUpdateStatus,
  SystemInstanceInfo,
  WsEventMessage,
} from "../api/types.js";
import {
  readStorageBool,
  readStorageString,
  STORAGE_RIGHT_COLLAPSED,
  STORAGE_RIGHT_TAB,
  STORAGE_RIGHT_WIDE,
  writeStorageBool,
  writeStorageString,
} from "../lib/uiMemory.js";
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

export type SettingsSubTab = "general" | "remote" | "adapters";
export type RightRailTab = "all" | "processes" | "terminal" | "diagnostics";

export interface LocalDiscoverySummaryState {
  unmanaged_count: number;
  total_count: number;
  dir_name?: string;
  tools_dir?: string;
  unmanaged_names?: string[];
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
  gameIconRevision: number;
  toolIconRevisions: Record<string, number>;
  globalToolIconRevision: number;
  bumpGameIconRevision: () => void;
  bumpToolIconRevision: (toolId?: string) => void;
  activeView: NavView;
  setActiveView: (view: NavView) => void;
  settingsSubTab: SettingsSubTab;
  setSettingsSubTab: (tab: SettingsSubTab) => void;
  openSettingsTab: (tab: SettingsSubTab) => void;
  requestedWebuiToolId: string | null;
  openWebuiForTool: (toolId: string) => void;
  clearRequestedWebuiTool: () => void;
  rightRailTab: RightRailTab;
  rightRailCollapsed: boolean;
  rightRailWide: boolean;
  setRightRailTab: (tab: RightRailTab) => void;
  setRightRailCollapsed: (collapsed: boolean) => void;
  setRightRailWide: (wide: boolean) => void;
  focusRightSection: (tab: RightRailTab) => void;
  localDiscoveryCount: number;
  localDiscoverySummary: LocalDiscoverySummaryState | null;
  refreshLocalDiscovery: () => Promise<void>;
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

const DEFAULT_MAX_LOG_LINES = 500;
const MIN_MAX_LOG_LINES = 100;
const MAX_MAX_LOG_LINES = 5000;
const MAX_ANOMALIES = 30;
const RECONNECT_DELAY_MS = 2500;
const POLL_INTERVAL_MS = 3000;
const STATUS_REFRESH_DEBOUNCE_MS = 300;
const ACTIVE_VIEW_STORAGE_KEY = "gab_next_active_view";
const DEFAULT_TERMINAL_FONT_SIZE = 13;
const MIN_TERMINAL_FONT_SIZE = 10;
const MAX_TERMINAL_FONT_SIZE = 20;

function normalizeMaxLogLines(value: unknown): number {
  if (value === undefined || value === null || value === "") {
    return DEFAULT_MAX_LOG_LINES;
  }
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_LOG_LINES;
  return Math.min(
    MAX_MAX_LOG_LINES,
    Math.max(MIN_MAX_LOG_LINES, Math.trunc(parsed)),
  );
}

function isNavView(value: string | null): value is NavView {
  return (
    value === "dashboard" ||
    value === "tools" ||
    value === "webui" ||
    value === "settings"
  );
}

function readActiveView(): NavView {
  if (typeof window === "undefined") return "dashboard";
  const saved = readStorageString(ACTIVE_VIEW_STORAGE_KEY);
  return isNavView(saved) ? saved : "dashboard";
}

function isRightRailTab(value: string | null): value is RightRailTab {
  return (
    value === "all" ||
    value === "processes" ||
    value === "terminal" ||
    value === "diagnostics"
  );
}

function normalizeRightRailTab(value: string | null): RightRailTab {
  if (value === "procs") return "processes";
  if (value === "monitor") return "terminal";
  return isRightRailTab(value) ? value : "all";
}

function normalizeUiDensity(value: unknown): "compact" | "comfortable" | "standard" {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (raw === "compact") return "compact";
  if (raw === "comfortable") return "comfortable";
  if (raw === "standard") return "standard";
  return "comfortable";
}

function normalizeTerminalFontSize(value: unknown): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(parsed)) return DEFAULT_TERMINAL_FONT_SIZE;
  return Math.min(
    MAX_TERMINAL_FONT_SIZE,
    Math.max(MIN_TERMINAL_FONT_SIZE, Math.round(parsed)),
  );
}

function basenameFromPath(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const segments = trimmed.split(/[\\/]/);
  return segments[segments.length - 1] || "";
}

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
  const [gameIconRevision, setGameIconRevision] = useState(0);
  const [toolIconRevisions, setToolIconRevisions] = useState<
    Record<string, number>
  >({});
  const [globalToolIconRevision, setGlobalToolIconRevision] = useState(0);
  const [activeView, setActiveViewState] = useState<NavView>(readActiveView);
  const [settingsSubTab, setSettingsSubTabState] =
    useState<SettingsSubTab>("general");
  const [requestedWebuiToolId, setRequestedWebuiToolId] = useState<string | null>(
    null,
  );
  const [rightRailTab, setRightRailTabState] = useState<RightRailTab>(() =>
    normalizeRightRailTab(readStorageString(STORAGE_RIGHT_TAB)),
  );
  const [rightRailCollapsed, setRightRailCollapsedState] = useState<boolean>(
    () => readStorageBool(STORAGE_RIGHT_COLLAPSED, false),
  );
  const [rightRailWide, setRightRailWideState] = useState<boolean>(() =>
    readStorageBool(STORAGE_RIGHT_WIDE, false),
  );
  const [localDiscoveryCount, setLocalDiscoveryCount] = useState(0);
  const [localDiscoverySummary, setLocalDiscoverySummary] =
    useState<LocalDiscoverySummaryState | null>(null);

  const toastStackRef = useRef<HTMLDivElement | null>(null);
  const toastControllerRef = useRef<OpticalToastController | null>(null);
  const maxLogLines = normalizeMaxLogLines(
    state.config?.settings?.max_log_lines,
  );
  const maxLogLinesRef = useRef(maxLogLines);
  maxLogLinesRef.current = maxLogLines;

  const bumpGameIconRevision = useCallback(() => {
    setGameIconRevision((prev) => prev + 1);
  }, []);

  const bumpToolIconRevision = useCallback((toolId?: string) => {
    const trimmed = typeof toolId === "string" ? toolId.trim() : "";
    if (trimmed) {
      setToolIconRevisions((prev) => ({
        ...prev,
        [trimmed]: (prev[trimmed] ?? 0) + 1,
      }));
      return;
    }
    setGlobalToolIconRevision((prev) => prev + 1);
  }, []);

  const setActiveView = useCallback((view: NavView) => {
    setActiveViewState(view);
    writeStorageString(ACTIVE_VIEW_STORAGE_KEY, view);
  }, []);

  const setSettingsSubTab = useCallback((tab: SettingsSubTab) => {
    setSettingsSubTabState(tab);
  }, []);

  const openSettingsTab = useCallback(
    (tab: SettingsSubTab) => {
      setSettingsSubTabState(tab);
      setActiveView("settings");
    },
    [setActiveView],
  );

  const openWebuiForTool = useCallback(
    (toolId: string) => {
      setRequestedWebuiToolId(toolId);
      setActiveView("webui");
    },
    [setActiveView],
  );

  const clearRequestedWebuiTool = useCallback(() => {
    setRequestedWebuiToolId(null);
  }, []);

  const setRightRailTab = useCallback((tab: RightRailTab) => {
    const normalized = normalizeRightRailTab(tab);
    setRightRailTabState(normalized);
    writeStorageString(STORAGE_RIGHT_TAB, normalized);
  }, []);

  const setRightRailCollapsed = useCallback((collapsed: boolean) => {
    setRightRailCollapsedState(collapsed);
    writeStorageBool(STORAGE_RIGHT_COLLAPSED, collapsed);
  }, []);

  const setRightRailWide = useCallback((wide: boolean) => {
    setRightRailWideState(wide);
    writeStorageBool(STORAGE_RIGHT_WIDE, wide);
  }, []);

  const focusRightSection = useCallback(
    (tab: RightRailTab) => {
      setRightRailTab(tab);
      setRightRailCollapsed(false);
    },
    [setRightRailTab, setRightRailCollapsed],
  );

  const refreshLocalDiscovery = useCallback(async (): Promise<void> => {
    try {
      const res = await getLocalDiscoverySummary();
      const unmanaged = Number.isFinite(res.unmanaged_count)
        ? Math.max(0, Math.trunc(res.unmanaged_count))
        : 0;
      const total = Number.isFinite(res.total_count)
        ? Math.max(0, Math.trunc(res.total_count))
        : 0;
      const toolsDir = typeof res.tools_dir === "string" ? res.tools_dir : "";
      const unmanagedNames = Array.isArray(res.unmanaged_folders)
        ? res.unmanaged_folders.filter(
            (item): item is string => typeof item === "string",
          )
        : [];
      setLocalDiscoveryCount(unmanaged);
      setLocalDiscoverySummary({
        unmanaged_count: unmanaged,
        total_count: total,
        dir_name: toolsDir ? basenameFromPath(toolsDir) : undefined,
        tools_dir: toolsDir,
        unmanaged_names: unmanagedNames,
      });
    } catch {
      // Non-blocking background probe; keep the last known discovery summary.
    }
  }, []);

  const applyAppState = useCallback((next: AppStatePayload) => {
    const limit = normalizeMaxLogLines(next.config?.settings?.max_log_lines);
    maxLogLinesRef.current = limit;
    const trimmedLogs =
      Array.isArray(next.logs) && next.logs.length > limit
        ? next.logs.slice(-limit)
        : next.logs;
    const normalized =
      trimmedLogs === next.logs ? next : { ...next, logs: trimmedLogs };
    setState(normalized);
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

  const settingsUiDensity = state.config?.settings?.ui_density;
  const settingsTerminalFontSize = state.config?.settings?.terminal_font_size;
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    root.dataset.uiDensity = normalizeUiDensity(settingsUiDensity);
    const fontSize = normalizeTerminalFontSize(settingsTerminalFontSize);
    root.style.setProperty("--gab-terminal-font-size", `${fontSize}px`);
    root.style.setProperty("--terminal-font-size", `${fontSize}px`);
  }, [settingsUiDensity, settingsTerminalFontSize]);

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
            ? payload.logs.slice(-maxLogLinesRef.current)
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
          const limit = maxLogLinesRef.current;
          const logs = Array.isArray(data.logs)
            ? data.logs.slice(-limit)
            : [];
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
            const limit = maxLogLinesRef.current;
            const nextLogs =
              prev.logs.length >= limit
                ? [...prev.logs.slice(prev.logs.length - (limit - 1)), line]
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
          const data = msg.data;
          if (data && data.tool_id) {
            const toolId = data.tool_id;
            const nextStatus =
              typeof data.status === "string" ? data.status : undefined;
            const nextWebUiUrl =
              typeof data.web_ui_url === "string" ? data.web_ui_url : undefined;
            const record = data.record;
            setState((prev) => {
              const prevTools = Array.isArray(prev.config?.tools)
                ? prev.config.tools
                : [];
              let toolsChanged = false;
              const nextTools = prevTools.map((tool) => {
                if (tool.id !== toolId) return tool;
                let toolChanged = false;
                const updated: typeof tool = { ...tool };
                if (
                  nextStatus !== undefined &&
                  updated.last_status !== nextStatus
                ) {
                  updated.last_status = nextStatus;
                  toolChanged = true;
                }
                if (
                  nextWebUiUrl !== undefined &&
                  updated.web_ui_url !== nextWebUiUrl
                ) {
                  updated.web_ui_url = nextWebUiUrl;
                  toolChanged = true;
                }
                if (toolChanged) toolsChanged = true;
                return toolChanged ? updated : tool;
              });

              let historyChanged = false;
              let nextHistory = prev.history;
              if (record && typeof record.run_id === "string" && record.run_id) {
                const history = Array.isArray(prev.history) ? prev.history : [];
                const existingIndex = history.findIndex(
                  (item) => item.run_id === record.run_id,
                );
                if (existingIndex >= 0) {
                  nextHistory = history.slice();
                  nextHistory[existingIndex] = record;
                } else {
                  nextHistory = [record, ...history].slice(0, 40);
                }
                historyChanged = true;
              }

              if (!toolsChanged && !historyChanged) return prev;
              return {
                ...prev,
                config: toolsChanged
                  ? { ...prev.config, tools: nextTools }
                  : prev.config,
                history: historyChanged ? nextHistory : prev.history,
              };
            });
          }
          scheduleStatusRefresh();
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

      void refreshLocalDiscovery();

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
  }, [connectNonce, applyAppState, refreshState, refreshLocalDiscovery]);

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
      gameIconRevision,
      toolIconRevisions,
      globalToolIconRevision,
      bumpGameIconRevision,
      bumpToolIconRevision,
      activeView,
      setActiveView,
      settingsSubTab,
      setSettingsSubTab,
      openSettingsTab,
      requestedWebuiToolId,
      openWebuiForTool,
      clearRequestedWebuiTool,
      rightRailTab,
      rightRailCollapsed,
      rightRailWide,
      setRightRailTab,
      setRightRailCollapsed,
      setRightRailWide,
      focusRightSection,
      localDiscoveryCount,
      localDiscoverySummary,
      refreshLocalDiscovery,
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
      gameIconRevision,
      toolIconRevisions,
      globalToolIconRevision,
      bumpGameIconRevision,
      bumpToolIconRevision,
      activeView,
      setActiveView,
      settingsSubTab,
      setSettingsSubTab,
      openSettingsTab,
      requestedWebuiToolId,
      openWebuiForTool,
      clearRequestedWebuiTool,
      rightRailTab,
      rightRailCollapsed,
      rightRailWide,
      setRightRailTab,
      setRightRailCollapsed,
      setRightRailWide,
      focusRightSection,
      localDiscoveryCount,
      localDiscoverySummary,
      refreshLocalDiscovery,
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
