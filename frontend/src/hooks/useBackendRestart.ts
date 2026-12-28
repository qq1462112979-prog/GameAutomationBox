import { useCallback, useEffect, useRef, useState } from "react";
import { getRemoteAuthToken, restartGabBackend } from "../api/client.js";
import { describeError } from "../components/ui/FormPrimitives.js";
import { navigateMainTauriWindow } from "../lib/tauri.js";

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
  /** Invoked once the backend responds healthy (passes new origin if port changed). */
  onReady?: (context?: { targetPort?: number; redirectedUrl?: string }) => void | Promise<void>;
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

function buildTargetPortUrls(targetPort?: number): {
  probeUrl: string;
  redirectUrl: string;
  crossOrigin: boolean;
} | null {
  if (
    typeof window === "undefined" ||
    !targetPort ||
    !Number.isFinite(targetPort) ||
    targetPort < 1024 ||
    targetPort > 65535
  ) {
    return null;
  }
  const currentPortStr =
    window.location.port || (window.location.protocol === "https:" ? "443" : "80");
  if (String(targetPort) === currentPortStr) {
    return null;
  }
  const hostname = window.location.hostname || "127.0.0.1";
  const protocol = window.location.protocol === "https:" ? "https:" : "http:";
  const nextOrigin = `${protocol}//${hostname}:${targetPort}`;
  const pathAndSearch = `${window.location.pathname || "/"}${window.location.search || ""}${window.location.hash || ""}`;
  return {
    probeUrl: `${nextOrigin}/api/remote/handshake`,
    redirectUrl: `${nextOrigin}${pathAndSearch}`,
    crossOrigin: true,
  };
}

async function probeHealth(
  healthUrl: string,
  timeoutMs: number,
  parentSignal: AbortSignal,
  crossOrigin = false,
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
    if (!crossOrigin) {
      const token = getRemoteAuthToken();
      if (token) {
        headers["X-GAB-Token"] = token;
      }
    }

    const res = await fetch(healthUrl, {
      method: "GET",
      credentials: crossOrigin ? "omit" : "same-origin",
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
 * AbortController cancellation, cross-port redirection after port changes,
 * and automatic cleanup on unmount.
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
    async (
      controller: AbortController,
      targetPort?: number,
    ): Promise<boolean> => {
      const { signal } = controller;
      const portPlan = buildTargetPortUrls(targetPort);
      const effectiveHealthUrl = portPlan ? portPlan.probeUrl : healthUrl;
      const isCrossOrigin = Boolean(portPlan?.crossOrigin);
      let delay = initialDelayMs;

      for (let i = 1; i <= maxAttempts; i += 1) {
        await waitAbortable(delay, signal);
        if (!mountedRef.current || signal.aborted) return false;
        setAttempt(i);

        const healthy = await probeHealth(
          effectiveHealthUrl,
          requestTimeoutMs,
          signal,
          isCrossOrigin,
        );
        if (!mountedRef.current || signal.aborted) return false;

        if (healthy) {
          try {
            await callbacksRef.current.onReady?.({
              targetPort,
              redirectedUrl: portPlan?.redirectUrl,
            });
          } catch {
            // Do not misclassify post-recovery UI refresh errors as restart failure.
          }
          if (portPlan?.redirectUrl) {
            await navigateMainTauriWindow(portPlan.redirectUrl);
          }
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

        let targetPort: number | undefined;
        if (result && typeof result === "object") {
          const record = result as {
            success?: unknown;
            error?: string;
            message?: string;
            target_port?: number;
            port_changed?: boolean;
          };
          if (record.success === false) {
            const failure = new Error(
              record.error || record.message || "后端拒绝了重启请求",
            );
            setError(describeError(failure));
            callbacksRef.current.onError?.(failure);
            return false;
          }
          if (
            record.port_changed &&
            typeof record.target_port === "number" &&
            record.target_port >= 1024 &&
            record.target_port <= 65535
          ) {
            targetPort = record.target_port;
          }
        }

        return await runPollingLoop(controller, targetPort);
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
