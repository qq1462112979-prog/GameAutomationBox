import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, gabApi } from "@/api/client";
import type {
  AdapterSummary,
  AnomalyReport,
  GABSystemConfig,
  QueueState,
  RunningToolSummary,
  TaskRunRecord,
  WsMessage,
} from "@/types/gab";

export type ConnectionMode = "connecting" | "ws" | "poll" | "offline";

export interface GabStoreState {
  loading: boolean;
  authRequired: boolean;
  connectionMode: ConnectionMode;
  error: string | null;
  config: GABSystemConfig | null;
  adapters: AdapterSummary[];
  runningTools: Record<string, RunningToolSummary>;
  queueState: QueueState;
  shutdownRemainingSeconds: number | null;
  history: TaskRunRecord[];
  anomalies: AnomalyReport[];
  logs: string[];
  refreshState: () => Promise<void>;
  clearLogs: () => void;
  submitPin: (pin: string) => Promise<void>;
  submitPairCode: (code: string) => Promise<void>;
}

const DEFAULT_QUEUE_STATE: QueueState = { running: false };
const MAX_LOCAL_LOG_LINES = 1500;

export function useGabStore(): GabStoreState {
  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [connectionMode, setConnectionMode] = useState<ConnectionMode>("connecting");
  const [error, setError] = useState<string | null>(null);

  const [config, setConfig] = useState<GABSystemConfig | null>(null);
  const [adapters, setAdapters] = useState<AdapterSummary[]>([]);
  const [runningTools, setRunningTools] = useState<Record<string, RunningToolSummary>>({});
  const [queueState, setQueueState] = useState<QueueState>(DEFAULT_QUEUE_STATE);
  const [shutdownRemainingSeconds, setShutdownRemainingSeconds] = useState<number | null>(null);
  const [history, setHistory] = useState<TaskRunRecord[]>([]);
  const [anomalies, setAnomalies] = useState<AnomalyReport[]>([]);
  const [logs, setLogs] = useState<string[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const pollTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const maxLogsRef = useRef<number>(MAX_LOCAL_LOG_LINES);

  const appendLogLines = useCallback((incoming: string | string[]) => {
    const lines = Array.isArray(incoming) ? incoming : [incoming];
    if (lines.length === 0) return;
    setLogs((prev) => {
      const merged = [...prev, ...lines];
      const cap = maxLogsRef.current;
      return merged.length > cap ? merged.slice(merged.length - cap) : merged;
    });
  }, []);

  const refreshState = useCallback(async () => {
    try {
      const data = await gabApi.getState();
      setConfig(data.config);
      maxLogsRef.current = data.config?.settings?.max_log_lines || MAX_LOCAL_LOG_LINES;
      setAdapters(data.adapters || []);
      setRunningTools(data.running_tools || {});
      setQueueState(data.queue_state || DEFAULT_QUEUE_STATE);
      setShutdownRemainingSeconds(data.shutdown_remaining_seconds ?? null);
      setHistory(data.history || []);
      setAnomalies(data.anomalies || []);
      setLogs(data.logs || []);
      setAuthRequired(false);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.authRequired) {
        setAuthRequired(true);
        setError(null);
      } else {
        setError(err instanceof Error ? err.message : "加载状态失败");
        setConnectionMode("offline");
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const startPolling = useCallback(() => {
    if (pollTimerRef.current !== null) return;
    setConnectionMode("poll");
    pollTimerRef.current = window.setInterval(async () => {
      try {
        const res = await gabApi.pollEvents();
        setRunningTools(res.running_tools || {});
        setQueueState(res.queue_state || DEFAULT_QUEUE_STATE);
        setShutdownRemainingSeconds(res.shutdown_remaining_seconds ?? null);
        if (res.logs?.length) {
          setLogs(res.logs);
        }
      } catch (err) {
        if (err instanceof ApiError && err.authRequired) {
          setAuthRequired(true);
          stopPolling();
        }
      }
    }, 2500);
  }, [stopPolling]);

  const connectWebSocket = useCallback(() => {
    if (authRequired) return;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/ws`;

    try {
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnectionMode("ws");
        stopPolling();
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as WsMessage;
          if (msg.type === "init_logs" && msg.data && typeof msg.data === "object") {
            const payload = msg.data as {
              logs?: string[];
              running_tools?: Record<string, RunningToolSummary>;
              queue_state?: QueueState;
              shutdown_remaining_seconds?: number | null;
            };
            if (payload.logs) setLogs(payload.logs);
            if (payload.running_tools) setRunningTools(payload.running_tools);
            if (payload.queue_state) setQueueState(payload.queue_state);
            if (payload.shutdown_remaining_seconds !== undefined) {
              setShutdownRemainingSeconds(payload.shutdown_remaining_seconds);
            }
          } else if (msg.type === "log") {
            const line =
              typeof msg.data === "string"
                ? msg.data
                : typeof msg.line === "string"
                  ? msg.line
                  : "";
            if (line) appendLogLines(line);
          } else if (msg.type === "state_refresh" || msg.type === "tool_status") {
            void refreshState();
          } else if (msg.type === "queue_state" && msg.data) {
            setQueueState(msg.data as QueueState);
          } else if (msg.type === "shutdown_countdown") {
            setShutdownRemainingSeconds(
              typeof msg.data === "number" ? msg.data : null,
            );
          }
        } catch {
          // 忽略异常 WS 帧
        }
      };

      ws.onclose = (ev) => {
        wsRef.current = null;
        if (ev.code === 4401) {
          setAuthRequired(true);
          stopPolling();
          return;
        }
        startPolling();
        if (reconnectTimerRef.current === null) {
          reconnectTimerRef.current = window.setTimeout(() => {
            reconnectTimerRef.current = null;
            connectWebSocket();
          }, 5000);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    } catch {
      startPolling();
    }
  }, [appendLogLines, authRequired, refreshState, startPolling, stopPolling]);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  useEffect(() => {
    if (!authRequired && config) {
      connectWebSocket();
    }
    return () => {
      stopPolling();
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [authRequired, config !== null, connectWebSocket, stopPolling]);

  const clearLogs = useCallback(() => setLogs([]), []);

  const submitPin = useCallback(
    async (pin: string) => {
      await gabApi.verifyPin(pin);
      setAuthRequired(false);
      await refreshState();
    },
    [refreshState],
  );

  const submitPairCode = useCallback(
    async (code: string) => {
      await gabApi.pairWithCode(code);
      setAuthRequired(false);
      await refreshState();
    },
    [refreshState],
  );

  return {
    loading,
    authRequired,
    connectionMode,
    error,
    config,
    adapters,
    runningTools,
    queueState,
    shutdownRemainingSeconds,
    history,
    anomalies,
    logs,
    refreshState,
    clearLogs,
    submitPin,
    submitPairCode,
  };
}

