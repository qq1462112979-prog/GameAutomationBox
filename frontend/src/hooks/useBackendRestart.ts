import { useCallback, useEffect, useRef, useState } from "react";
import { getRemoteAuthToken, restartGabBackend } from "../api/client.js";
import { describeError } from "../components/ui/FormPrimitives.js";

export interface UseBackendRestartOptions {
  /** Custom restart trigger (defaults to `restartGabBackend()` -> POST `/api/remote/restart-server`). */
  trigger?: () => Promise<unknown>;
  /**
   * Health/state endpoint polled until HTTP 2xx returns.
   * Defaults to `"/api/state"` (GAB's live backend readiness route; no separate `/api/health` route exists).
   */
  healthUrl?: string;
  /** Delay before the first readiness poll in ms (default 600). */
  initialDelayMs?: number;
  /** Base interval between failed polls in ms (default 600). */
  baseIntervalMs?: number;
  /** Maximum backoff interval in ms (default 2500). */
  maxIntervalMs?: number;
  /** Backoff multiplier applied after each failed attempt (default 1.35). */
  backoffFactor?: number;
  /** Maximum polling attempts before giving up (default 20). */
  maxAttempts?: number;
  /** Per-request fetch timeout in ms (default 3000). */
  requestTimeoutMs?: number;
  /** Invoked once the backend responds healthy. */
  onReady?: () => void | Promise<void>;
  /** Invoked when polling exhausts `maxAttempts` without recovery. */
  onTimeout?: () => void;
  /** Invoked if the initial restart trigger fails (excluding aborts). */
  onError?: (error: unknown) => void;
}

export interface UseBackendRestartResult {
  /** True while restarting or polling for backend readiness. */
  restarting: boolean;
  /** Current 1-based polling attempt count (0 when idle). */
  attempt: number;
  /** Latest human-readable error message, if any. */
  error: string | null;
  /** Triggers backend restart and polls until ready; resolves true if recovered. */
  restart: (overrideTrigger?: () => Promise<unknown>) => Promise<boolean>;
  /** Polls until backend is ready without firing a restart trigger; resolves true if recovered. */
  waitForReady: () => Promise<boolean>;
  /** Aborts any active polling loop and clears timers immediately. */
  cancel: () => void;
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, Math.max(0, ms));

    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };

    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function probeHealth(
  healthUrl: string,
  timeoutMs: number,
  parentSignal: AbortSignal,
): Promise<boolean> {
  if (parentSignal.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const reqController = new AbortController();
  const onParentAbort = () => reqController.abort();
  parentSignal.addEventListener("abort", onParentAbort, { once: true });

  const timeoutId = window.setTimeout(() => {
    reqController.abort();
  }, Math.max(200, timeoutMs));

  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    const token = getRemoteAuthToken();
    if (token) {
      headers["X-GAB-Token"] = token;
    }

    const res = await fetch(healthUrl, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers,
      signal: reqController.signal,
    });
    return res.ok;
  } catch (err) {
    if (parentSignal.aborted) {
      throw err;
    }
    return false;
  } finally {
    window.clearTimeout(timeoutId);
    parentSignal.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Unified backend restart & readiness polling hook with exponential backoff,
 * AbortController cancellation, and automatic cleanup on unmount.
 */
export function useBackendRestart(
  options: UseBackendRestartOptions = {},
): UseBackendRestartResult {
  const {
    trigger,
    healthUrl = "/api/state",
    initialDelayMs = 600,
    baseIntervalMs = 600,
    maxIntervalMs = 2500,
    backoffFactor = 1.35,
    maxAttempts = 20,
    requestTimeoutMs = 3000,
    onReady,
    onTimeout,
    onError,
  } = options;

  const [restarting, setRestarting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const callbacksRef = useRef({ trigger, onReady, onTimeout, onError });
  callbacksRef.current = { trigger, onReady, onTimeout, onError };

  const cancel = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
    if (mountedRef.current) {
      setRestarting(false);
      setAttempt(0);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (controllerRef.current) {
        controllerRef.current.abort();
        controllerRef.current = null;
      }
    };
  }, []);

  const runPollingLoop = useCallback(
    async (controller: AbortController): Promise<boolean> => {
      const { signal } = controller;
      let delay = initialDelayMs;

      for (let i = 1; i <= maxAttempts; i += 1) {
        await waitAbortable(delay, signal);
        if (!mountedRef.current || signal.aborted) return false;
        setAttempt(i);

        const healthy = await probeHealth(healthUrl, requestTimeoutMs, signal);
        if (!mountedRef.current || signal.aborted) return false;

        if (healthy) {
          await callbacksRef.current.onReady?.();
          return true;
        }

        const nextRaw =
          i === 1
            ? baseIntervalMs
            : Math.round(Math.max(baseIntervalMs, delay) * backoffFactor);
        delay = Math.min(maxIntervalMs, nextRaw);
      }

      if (mountedRef.current && !signal.aborted) {
        setError("等待后端恢复超时");
        callbacksRef.current.onTimeout?.();
      }
      return false;
    },
    [
      healthUrl,
      initialDelayMs,
      baseIntervalMs,
      maxIntervalMs,
      backoffFactor,
      maxAttempts,
      requestTimeoutMs,
    ],
  );

  const waitForReady = useCallback(async (): Promise<boolean> => {
    if (controllerRef.current) return false;
    const controller = new AbortController();
    controllerRef.current = controller;
    setRestarting(true);
    setAttempt(0);
    setError(null);

    try {
      return await runPollingLoop(controller);
    } catch (err) {
      if (controller.signal.aborted) return false;
      if (mountedRef.current) {
        setError(describeError(err, "后端健康检查失败"));
      }
      callbacksRef.current.onError?.(err);
      return false;
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      if (mountedRef.current) {
        setRestarting(false);
        setAttempt(0);
      }
    }
  }, [runPollingLoop]);

  const restart = useCallback(
    async (overrideTrigger?: () => Promise<unknown>): Promise<boolean> => {
      if (controllerRef.current) return false;
      const controller = new AbortController();
      controllerRef.current = controller;
      setRestarting(true);
      setAttempt(0);
      setError(null);

      try {
        const triggerFn =
          overrideTrigger ?? callbacksRef.current.trigger ?? restartGabBackend;
        const result = await triggerFn();

        if (controller.signal.aborted || !mountedRef.current) {
          return false;
        }

        if (
          result &&
          typeof result === "object" &&
          "success" in result &&
          (result as { success?: unknown }).success === false
        ) {
          const record = result as { error?: string; message?: string };
          const failure = new Error(
            record.error || record.message || "后端拒绝了重启请求",
          );
          setError(describeError(failure));
          callbacksRef.current.onError?.(failure);
          return false;
        }

        return await runPollingLoop(controller);
      } catch (err) {
        if (controller.signal.aborted) return false;
        if (mountedRef.current) {
          setError(describeError(err, "重启后端服务失败"));
        }
        callbacksRef.current.onError?.(err);
        return false;
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
        }
        if (mountedRef.current) {
          setRestarting(false);
          setAttempt(0);
        }
      }
    },
    [runPollingLoop],
  );

  return {
    restarting,
    attempt,
    error,
    restart,
    waitForReady,
    cancel,
  };
}

export default useBackendRestart;
