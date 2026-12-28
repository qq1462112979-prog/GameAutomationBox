import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  checkAllToolsUpdate,
  checkToolUpdate,
  executeToolUpdate,
  getToolUpdateProgress,
} from "../api/client.js";
import type {
  ToolEntry,
  ToolUpdateProgressResponse,
} from "../api/types.js";
import { toast } from "../components/overlay/index.js";
import { describeError } from "../components/ui/FormPrimitives.js";
import { configStore } from "../store/index.js";

const UPDATE_POLL_INTERVAL_MS = 1200;
const UPDATE_MAX_POLL_ATTEMPTS = 180;
const INITIAL_IDLE_GRACE_POLLS = 6;
const MAX_CONSECUTIVE_POLL_ERRORS = 5;

const SUCCESS_STATUSES = new Set(["completed", "done", "success"]);
const FAILURE_STATUSES = new Set(["failed", "error"]);
const IDLE_STATUSES = new Set(["", "idle", "unknown"]);

export interface ToolUpdateCheckResult {
  success: boolean;
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  error?: string;
}

export interface ToolUpdateProgressState extends ToolUpdateProgressResponse {
  active: boolean;
  isError: boolean;
}

export interface ExecuteToolUpdateCallbacks {
  onComplete?: (snapshot: ToolUpdateProgressResponse, succeeded: boolean) => void;
}

export interface UseToolUpdateRunnerResult {
  checkingById: Record<string, boolean>;
  updatingById: Record<string, boolean>;
  progressById: Record<string, ToolUpdateProgressState | null>;
  checkingAll: boolean;
  isChecking: (repToolId: string) => boolean;
  isUpdating: (repToolId: string) => boolean;
  getProgress: (repToolId: string) => ToolUpdateProgressState | null;
  checkUpdate: (
    representativeTool: Pick<ToolEntry, "id" | "name">
  ) => Promise<ToolUpdateCheckResult>;
  executeUpdate: (
    representativeTool: Pick<ToolEntry, "id" | "name">,
    callbacks?: ExecuteToolUpdateCallbacks
  ) => Promise<boolean>;
  checkAllUpdates: (
    tools?: ReadonlyArray<Pick<ToolEntry, "id" | "name">>
  ) => Promise<void>;
  cancelUpdate: (repToolId?: string) => void;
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

function toProgressState(
  snapshot: ToolUpdateProgressResponse,
  active: boolean
): ToolUpdateProgressState {
  const status = String(snapshot.status ?? "").trim().toLowerCase();
  const rawPercent =
    typeof snapshot.percent === "number"
      ? snapshot.percent
      : Number(snapshot.percent);
  const percent = Number.isFinite(rawPercent)
    ? Math.max(0, Math.min(100, rawPercent))
    : 0;
  const isError = FAILURE_STATUSES.has(status) || Boolean(snapshot.error);
  return {
    ...snapshot,
    status,
    percent,
    active,
    isError,
  };
}

/**
 * Shared tool update runner (check + execute + progress poll) used by both
 * `ToolGroupCard` / `ToolsWorkspaceView` and `ToolSettingsModal`.
 *
 * Fixes the premature-abort bug: does NOT terminate immediately on an initial
 * `"idle"` status returned before the backend worker transitions out of idle.
 * All in-flight timers and polls are cancelled cleanly via `AbortController`
 * on unmount or explicit cancellation.
 */
export function useToolUpdateRunner(): UseToolUpdateRunnerResult {
  const [checkingById, setCheckingById] = useState<Record<string, boolean>>({});
  const [updatingById, setUpdatingById] = useState<Record<string, boolean>>({});
  const [progressById, setProgressById] = useState<
    Record<string, ToolUpdateProgressState | null>
  >({});
  const [checkingAll, setCheckingAll] = useState(false);

  const mountedRef = useRef(true);
  const controllersRef = useRef<Map<string, AbortController>>(new Map());
  const checkingRef = useRef<Set<string>>(new Set());
  const updatingRef = useRef<Set<string>>(new Set());

  const cancelUpdate = useCallback((repToolId?: string) => {
    if (repToolId) {
      const controller = controllersRef.current.get(repToolId);
      if (controller) {
        controller.abort();
        controllersRef.current.delete(repToolId);
      }
      updatingRef.current.delete(repToolId);
      if (mountedRef.current) {
        setUpdatingById((prev) => {
          if (!prev[repToolId]) return prev;
          const next = { ...prev };
          delete next[repToolId];
          return next;
        });
      }
      return;
    }

    for (const controller of controllersRef.current.values()) {
      controller.abort();
    }
    controllersRef.current.clear();
    updatingRef.current.clear();
    if (mountedRef.current) {
      setUpdatingById((prev) => (Object.keys(prev).length === 0 ? prev : {}));
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const controllers = controllersRef.current;
    return () => {
      mountedRef.current = false;
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
    };
  }, []);

  const refreshStoreAfterUpdate = useCallback(async () => {
    try {
      await configStore.refreshAll({ force: true });
    } catch {
      // Best-effort refresh; WS bridge will converge if transient.
    }
  }, []);

  const checkUpdate = useCallback(
    async (
      representativeTool: Pick<ToolEntry, "id" | "name">
    ): Promise<ToolUpdateCheckResult> => {
      const repId = representativeTool.id;
      const toolLabel = (representativeTool.name || repId || "工具").trim();
      if (!repId || checkingRef.current.has(repId) || updatingRef.current.has(repId)) {
        return {
          success: false,
          hasUpdate: false,
          currentVersion: "",
          latestVersion: "",
        };
      }

      checkingRef.current.add(repId);
      if (mountedRef.current) {
        setCheckingById((prev) => ({ ...prev, [repId]: true }));
      }

      try {
        const res = await checkToolUpdate(repId);
        if (!mountedRef.current) {
          return {
            success: false,
            hasUpdate: false,
            currentVersion: "",
            latestVersion: "",
          };
        }
        if (res.success === false || res.error) {
          const errMsg = res.error || "无法检查工具更新";
          toast({
            tone: "error",
            title: "检查更新失败",
            description: `${toolLabel}: ${errMsg}`,
          });
          return {
            success: false,
            hasUpdate: false,
            currentVersion: res.current_version ?? "",
            latestVersion: res.latest_version ?? "",
            error: errMsg,
          };
        }

        await refreshStoreAfterUpdate();
        const currentVersion = res.current_version ?? "";
        const latestVersion = res.latest_version ?? "";
        const hasUpdate = res.has_update === true;

        if (hasUpdate) {
          toast({
            tone: "info",
            title: "发现新版本",
            description: `${toolLabel}: ${currentVersion || "未知"} → ${latestVersion || "未知"}`,
          });
        } else {
          toast({
            tone: "success",
            title: "已是最新版本",
            description: `${toolLabel}: 当前版本 ${currentVersion || "未知"}`,
          });
        }

        return {
          success: true,
          hasUpdate,
          currentVersion,
          latestVersion,
        };
      } catch (err) {
        const errMsg = describeError(err, "无法检查工具更新");
        if (mountedRef.current) {
          toast({
            tone: "error",
            title: "检查更新失败",
            description: `${toolLabel}: ${errMsg}`,
          });
        }
        return {
          success: false,
          hasUpdate: false,
          currentVersion: "",
          latestVersion: "",
          error: errMsg,
        };
      } finally {
        checkingRef.current.delete(repId);
        if (mountedRef.current) {
          setCheckingById((prev) => {
            if (!prev[repId]) return prev;
            const next = { ...prev };
            delete next[repId];
            return next;
          });
        }
      }
    },
    [refreshStoreAfterUpdate]
  );

  const executeUpdate = useCallback(
    async (
      representativeTool: Pick<ToolEntry, "id" | "name">,
      callbacks?: ExecuteToolUpdateCallbacks
    ): Promise<boolean> => {
      const repId = representativeTool.id;
      const toolLabel = (representativeTool.name || repId || "工具").trim();
      if (!repId || updatingRef.current.has(repId) || checkingRef.current.has(repId)) {
        return false;
      }

      const prevController = controllersRef.current.get(repId);
      if (prevController) prevController.abort();
      const controller = new AbortController();
      controllersRef.current.set(repId, controller);
      const { signal } = controller;

      updatingRef.current.add(repId);
      if (mountedRef.current) {
        setUpdatingById((prev) => ({ ...prev, [repId]: true }));
        setProgressById((prev) => ({
          ...prev,
          [repId]: toProgressState(
            { status: "preparing", percent: 0, message: "正在初始化更新任务…" },
            true
          ),
        }));
      }

      try {
        const res = await executeToolUpdate(repId);
        if (signal.aborted || !mountedRef.current) return false;

        if (res.success === false || res.error) {
          const errMsg = res.error || res.message || "启动更新失败";
          setProgressById((prev) => ({ ...prev, [repId]: null }));
          toast({
            tone: "error",
            title: "无法启动更新",
            description: `${toolLabel}: ${errMsg}`,
          });
          return false;
        }

        toast({
          tone: "info",
          title: "已启动更新",
          description: res.message || `正在后台更新「${toolLabel}」`,
        });

        let sawActive = false;
        let consecutiveIdle = 0;
        let consecutiveErrors = 0;

        for (let attempt = 0; attempt < UPDATE_MAX_POLL_ATTEMPTS; attempt += 1) {
          await waitAbortable(UPDATE_POLL_INTERVAL_MS, signal);
          if (signal.aborted || !mountedRef.current) return false;

          let snapshot: ToolUpdateProgressResponse;
          try {
            snapshot = await getToolUpdateProgress(repId);
            consecutiveErrors = 0;
          } catch (pollErr) {
            if (signal.aborted || !mountedRef.current) return false;
            consecutiveErrors += 1;
            if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
              const errMsg = describeError(pollErr, "查询更新进度失败");
              const errSnap: ToolUpdateProgressResponse = {
                status: "error",
                percent: 0,
                error: errMsg,
                message: errMsg,
              };
              setProgressById((prev) => ({
                ...prev,
                [repId]: toProgressState(errSnap, false),
              }));
              toast({
                tone: "error",
                title: "查询更新进度失败",
                description: `${toolLabel}: ${errMsg}`,
              });
              callbacks?.onComplete?.(errSnap, false);
              return false;
            }
            continue;
          }

          if (signal.aborted || !mountedRef.current) return false;
          const status = String(snapshot.status ?? "").trim().toLowerCase();

          // Success terminal state
          if (SUCCESS_STATUSES.has(status)) {
            setProgressById((prev) => ({
              ...prev,
              [repId]: toProgressState({ ...snapshot, percent: 100 }, false),
            }));
            await refreshStoreAfterUpdate();
            if (!mountedRef.current || signal.aborted) return true;
            toast({
              tone: "success",
              title: "工具更新完成",
              description: snapshot.message || `「${toolLabel}」更新已完成`,
            });
            callbacks?.onComplete?.(snapshot, true);
            return true;
          }

          // Failure terminal state
          if (FAILURE_STATUSES.has(status)) {
            setProgressById((prev) => ({
              ...prev,
              [repId]: toProgressState(snapshot, false),
            }));
            toast({
              tone: "error",
              title: "工具更新失败",
              description: snapshot.error || snapshot.message || "更新失败",
            });
            callbacks?.onComplete?.(snapshot, false);
            return false;
          }

          // Idle / unknown status: allow grace window before backend task transitions
          if (IDLE_STATUSES.has(status)) {
            consecutiveIdle += 1;
            if (sawActive || consecutiveIdle >= INITIAL_IDLE_GRACE_POLLS) {
              setProgressById((prev) => ({
                ...prev,
                [repId]: toProgressState(snapshot, false),
              }));
              await refreshStoreAfterUpdate();
              if (!mountedRef.current || signal.aborted) return sawActive;
              if (sawActive) {
                toast({
                  tone: "success",
                  title: "工具更新完成",
                  description: snapshot.message || `「${toolLabel}」更新任务已结束`,
                });
              } else {
                toast({
                  tone: "info",
                  title: "更新任务已结束",
                  description: snapshot.message || `「${toolLabel}」暂无进行中的更新任务`,
                });
              }
              callbacks?.onComplete?.(snapshot, sawActive);
              return sawActive;
            }
            // Still within initial grace window: keep showing preparing state
            continue;
          }

          // Active non-terminal state (preparing / downloading / extracting / running ...)
          sawActive = true;
          consecutiveIdle = 0;
          setProgressById((prev) => ({
            ...prev,
            [repId]: toProgressState(snapshot, true),
          }));
        }

        // Poll attempts exhausted without terminal status
        if (mountedRef.current && !signal.aborted) {
          await refreshStoreAfterUpdate();
          toast({
            tone: "info",
            title: "更新仍在进行",
            description: `「${toolLabel}」后台更新尚未结束，可稍后查看版本`,
          });
        }
        return false;
      } catch (err) {
        if (signal.aborted || !mountedRef.current) return false;
        const errMsg = describeError(err, "无法执行工具更新");
        setProgressById((prev) => ({ ...prev, [repId]: null }));
        toast({
          tone: "error",
          title: "执行更新失败",
          description: `${toolLabel}: ${errMsg}`,
        });
        return false;
      } finally {
        if (controllersRef.current.get(repId) === controller) {
          controllersRef.current.delete(repId);
        }
        updatingRef.current.delete(repId);
        if (mountedRef.current) {
          setUpdatingById((prev) => {
            if (!prev[repId]) return prev;
            const next = { ...prev };
            delete next[repId];
            return next;
          });
        }
      }
    },
    [refreshStoreAfterUpdate]
  );

  const checkAllUpdates = useCallback(
    async (tools?: ReadonlyArray<Pick<ToolEntry, "id" | "name">>) => {
      if (checkingAll) return;
      if (tools && tools.length === 0) {
        toast({
          tone: "info",
          title: "没有可检测更新的工具",
          description: "请先添加工具或扫描本地 tools/ 目录",
        });
        return;
      }

      setCheckingAll(true);
      try {
        const res = await checkAllToolsUpdate();
        await refreshStoreAfterUpdate();
        if (!mountedRef.current) return;

        const updatedTools = Array.isArray(res.updated_tools)
          ? (res.updated_tools as Array<Record<string, unknown>>)
          : [];
        const errors = Array.isArray(res.errors) ? (res.errors as unknown[]) : [];
        const checked =
          typeof res.checked_count === "number"
            ? res.checked_count
            : tools?.length ?? 0;
        const updatesAvailable = updatedTools.length;
        const failed = errors.length;

        if (res.success === false) {
          toast({
            tone: "error",
            title: "检测更新失败",
            description: "未能完成全量更新检测",
          });
          return;
        }
        if (updatesAvailable > 0) {
          toast({
            tone: "info",
            title: `发现 ${updatesAvailable} 个可更新工具`,
            description: `已检测 ${checked} 个工具${failed > 0 ? `，${failed} 个失败` : ""}`,
          });
        } else if (checked > 0 || failed === 0) {
          toast({
            tone: "success",
            title: "全部工具已是最新版本",
            description: `已检测 ${checked} 个工具`,
          });
        } else {
          toast({
            tone: "error",
            title: "检测更新失败",
            description: "未能检测任何工具",
          });
        }
      } catch (err) {
        if (mountedRef.current) {
          toast({
            tone: "error",
            title: "检测更新失败",
            description: describeError(err, "无法检测工具更新"),
          });
        }
      } finally {
        if (mountedRef.current) setCheckingAll(false);
      }
    },
    [checkingAll, refreshStoreAfterUpdate]
  );

  const isChecking = useCallback(
    (repToolId: string) => Boolean(checkingById[repToolId]),
    [checkingById]
  );

  const isUpdating = useCallback(
    (repToolId: string) => Boolean(updatingById[repToolId]),
    [updatingById]
  );

  const getProgress = useCallback(
    (repToolId: string) => progressById[repToolId] ?? null,
    [progressById]
  );

  return useMemo(
    () => ({
      checkingById,
      updatingById,
      progressById,
      checkingAll,
      isChecking,
      isUpdating,
      getProgress,
      checkUpdate,
      executeUpdate,
      checkAllUpdates,
      cancelUpdate,
    }),
    [
      checkingById,
      updatingById,
      progressById,
      checkingAll,
      isChecking,
      isUpdating,
      getProgress,
      checkUpdate,
      executeUpdate,
      checkAllUpdates,
      cancelUpdate,
    ]
  );
}

export default useToolUpdateRunner;
