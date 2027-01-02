import { useSyncExternalStore } from "react";
import {
  cancelToolUpdate,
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
import { configStore } from "./configStore.js";

const UPDATE_POLL_INTERVAL_MS = 1200;
const UPDATE_MAX_POLL_ATTEMPTS = 240;
const INITIAL_IDLE_GRACE_POLLS = 6;
const MAX_CONSECUTIVE_POLL_ERRORS = 5;

const ACTIVE_STATUSES = new Set([
  "preparing",
  "downloading",
  "extracting",
  "cancelling",
  "running",
]);
const SUCCESS_STATUSES = new Set(["completed", "done", "success"]);
const FAILURE_STATUSES = new Set(["failed", "error"]);
const CANCELLED_STATUSES = new Set(["cancelled", "canceled"]);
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
  isCancelled: boolean;
  isCancelling: boolean;
  cancellable: boolean;
}

export interface ExecuteToolUpdateCallbacks {
  onComplete?: (snapshot: ToolUpdateProgressResponse, succeeded: boolean) => void;
}

export interface ToolUpdateStoreState {
  checkingById: Record<string, boolean>;
  updatingById: Record<string, boolean>;
  progressById: Record<string, ToolUpdateProgressState | null>;
  checkingAll: boolean;
}

type Listener = () => void;

interface ActiveTracker {
  ownerId: string;
  toolLabel: string;
  controller: AbortController;
  callbacks: Set<ExecuteToolUpdateCallbacks>;
  resolvers: Array<(ok: boolean) => void>;
  terminalHandled: boolean;
  sawActive: boolean;
}

function normalizeRootKey(raw: string | undefined | null): string {
  const trimmed = (raw ?? "").trim().replace(/[\\/]+$/, "");
  return trimmed.replace(/\\/g, "/").toLowerCase();
}

function resolveSiblingIds(
  toolId: string,
  snapshot?: ToolUpdateProgressResponse | null
): string[] {
  const ids = new Set<string>();
  if (toolId) ids.add(toolId);
  if (snapshot?.tool_id) ids.add(snapshot.tool_id);
  if (Array.isArray(snapshot?.sibling_tool_ids)) {
    for (const sid of snapshot.sibling_tool_ids) {
      if (sid) ids.add(sid);
    }
  }
  const tools = configStore.getSnapshot().tools;
  const self = tools.find((t) => t.id === toolId || (snapshot?.tool_id && t.id === snapshot.tool_id));
  const rootKey = normalizeRootKey(self?.root_dir);
  if (rootKey) {
    for (const item of tools) {
      if (normalizeRootKey(item.root_dir) === rootKey) {
        ids.add(item.id);
      }
    }
  }
  return Array.from(ids);
}

function resolveToolLabel(toolId: string, fallback?: string): string {
  const explicit = (fallback ?? "").trim();
  if (explicit) return explicit;
  const found = configStore.getSnapshot().tools.find((t) => t.id === toolId);
  return (found?.name || toolId || "工具").trim();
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

export function toProgressState(
  snapshot: ToolUpdateProgressResponse,
  activeOverride?: boolean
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
  const isCancelled = CANCELLED_STATUSES.has(status);
  const isCancelling = status === "cancelling";
  const active =
    activeOverride !== undefined
      ? activeOverride
      : ACTIVE_STATUSES.has(status);
  const cancellable =
    typeof snapshot.cancellable === "boolean"
      ? snapshot.cancellable
      : active && !isCancelling && status !== "extracting";

  return {
    ...snapshot,
    status,
    percent,
    active,
    isError,
    isCancelled,
    isCancelling,
    cancellable,
  };
}

function createInitialState(): ToolUpdateStoreState {
  return {
    checkingById: {},
    updatingById: {},
    progressById: {},
    checkingAll: false,
  };
}

let state: ToolUpdateStoreState = createInitialState();
const listeners = new Set<Listener>();
const trackers = new Map<string, ActiveTracker>();
const checkingSet = new Set<string>();

function notify(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors.
    }
  }
}

function updateState(
  updater: (prev: ToolUpdateStoreState) => ToolUpdateStoreState
): void {
  const next = updater(state);
  if (next === state) return;
  state = next;
  notify();
}

async function refreshStoreAfterUpdate(): Promise<void> {
  try {
    await configStore.refreshAll({ force: true });
  } catch {
    // Best-effort refresh; WS bridge will converge if transient.
  }
}

function findTrackerForTool(
  toolId: string,
  snapshot?: ToolUpdateProgressResponse | null
): ActiveTracker | undefined {
  const direct = trackers.get(toolId);
  if (direct) return direct;
  const siblings = resolveSiblingIds(toolId, snapshot);
  for (const sid of siblings) {
    const found = trackers.get(sid);
    if (found) return found;
  }
  return undefined;
}

function setProgressForIds(
  ids: string[],
  progress: ToolUpdateProgressState | null,
  active: boolean
): void {
  updateState((prev) => {
    const nextUpdating = { ...prev.updatingById };
    const nextProgress = { ...prev.progressById };
    let changed = false;

    for (const id of ids) {
      if (!id) continue;
      if (active) {
        if (!nextUpdating[id]) {
          nextUpdating[id] = true;
          changed = true;
        }
      } else if (nextUpdating[id]) {
        delete nextUpdating[id];
        changed = true;
      }

      const cur = nextProgress[id] ?? null;
      if (
        cur?.status !== progress?.status ||
        cur?.percent !== progress?.percent ||
        cur?.message !== progress?.message ||
        cur?.speed_str !== progress?.speed_str ||
        cur?.active !== progress?.active ||
        cur?.cancellable !== progress?.cancellable ||
        cur?.error !== progress?.error
      ) {
        nextProgress[id] = progress;
        changed = true;
      }
    }

    if (!changed) return prev;
    return {
      ...prev,
      updatingById: nextUpdating,
      progressById: nextProgress,
    };
  });
}

function finalizeTask(
  ownerId: string,
  rawSnapshot: ToolUpdateProgressResponse,
  outcome: "success" | "failed" | "cancelled" | "idle",
  fallbackLabel?: string
): void {
  const tracker = findTrackerForTool(ownerId, rawSnapshot);
  if (tracker && tracker.terminalHandled) return;
  if (tracker) {
    tracker.terminalHandled = true;
    tracker.controller.abort();
    trackers.delete(tracker.ownerId);
  }

  const ids = resolveSiblingIds(tracker?.ownerId ?? ownerId, rawSnapshot);
  const label = tracker?.toolLabel || resolveToolLabel(ownerId, fallbackLabel);

  if (outcome === "success") {
    const snap = toProgressState({ ...rawSnapshot, percent: 100 }, false);
    setProgressForIds(ids, snap, false);
    void refreshStoreAfterUpdate();
    toast({
      tone: "success",
      title: "工具更新完成",
      description: rawSnapshot.message || `「${label}」更新已完成`,
    });
    if (tracker) {
      for (const cb of tracker.callbacks) cb.onComplete?.(rawSnapshot, true);
      for (const resolve of tracker.resolvers) resolve(true);
    }
    return;
  }

  if (outcome === "cancelled") {
    setProgressForIds(ids, null, false);
    toast({
      tone: "info",
      title: "已取消更新",
      description: `「${label}」更新任务已中止`,
    });
    if (tracker) {
      for (const cb of tracker.callbacks) cb.onComplete?.(rawSnapshot, false);
      for (const resolve of tracker.resolvers) resolve(false);
    }
    return;
  }

  if (outcome === "failed") {
    const snap = toProgressState(rawSnapshot, false);
    setProgressForIds(ids, snap, false);
    toast({
      tone: "error",
      title: "工具更新失败",
      description: rawSnapshot.error || rawSnapshot.message || "更新失败",
    });
    if (tracker) {
      for (const cb of tracker.callbacks) cb.onComplete?.(rawSnapshot, false);
      for (const resolve of tracker.resolvers) resolve(false);
    }
    return;
  }

  // Idle termination
  const sawActive = tracker?.sawActive ?? false;
  const snap = toProgressState(rawSnapshot, false);
  setProgressForIds(ids, snap, false);
  void refreshStoreAfterUpdate();
  if (tracker) {
    if (sawActive) {
      toast({
        tone: "success",
        title: "工具更新完成",
        description: rawSnapshot.message || `「${label}」更新任务已结束`,
      });
    } else {
      toast({
        tone: "info",
        title: "更新任务已结束",
        description: rawSnapshot.message || `「${label}」暂无进行中的更新任务`,
      });
    }
    for (const cb of tracker.callbacks) cb.onComplete?.(rawSnapshot, sawActive);
    for (const resolve of tracker.resolvers) resolve(sawActive);
  }
}

function startFallbackPollLoop(tracker: ActiveTracker): void {
  const { ownerId, controller } = tracker;
  const { signal } = controller;

  void (async () => {
    let consecutiveIdle = 0;
    let consecutiveErrors = 0;

    try {
      for (let attempt = 0; attempt < UPDATE_MAX_POLL_ATTEMPTS; attempt += 1) {
        await waitAbortable(UPDATE_POLL_INTERVAL_MS, signal);
        if (signal.aborted || tracker.terminalHandled) return;

        let snapshot: ToolUpdateProgressResponse;
        try {
          snapshot = await getToolUpdateProgress(ownerId);
          consecutiveErrors = 0;
        } catch (pollErr) {
          if (signal.aborted || tracker.terminalHandled) return;
          consecutiveErrors += 1;
          if (consecutiveErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
            const errMsg = describeError(pollErr, "查询更新进度失败");
            finalizeTask(
              ownerId,
              { status: "error", percent: 0, error: errMsg, message: errMsg },
              "failed"
            );
            return;
          }
          continue;
        }

        if (signal.aborted || tracker.terminalHandled) return;
        const status = String(snapshot.status ?? "").trim().toLowerCase();

        if (SUCCESS_STATUSES.has(status)) {
          finalizeTask(ownerId, snapshot, "success");
          return;
        }
        if (CANCELLED_STATUSES.has(status)) {
          finalizeTask(ownerId, snapshot, "cancelled");
          return;
        }
        if (FAILURE_STATUSES.has(status)) {
          finalizeTask(ownerId, snapshot, "failed");
          return;
        }
        if (IDLE_STATUSES.has(status)) {
          consecutiveIdle += 1;
          if (tracker.sawActive || consecutiveIdle >= INITIAL_IDLE_GRACE_POLLS) {
            finalizeTask(ownerId, snapshot, "idle");
            return;
          }
          continue;
        }

        tracker.sawActive = true;
        consecutiveIdle = 0;
        const ids = resolveSiblingIds(ownerId, snapshot);
        setProgressForIds(ids, toProgressState(snapshot, true), true);
      }

      if (!signal.aborted && !tracker.terminalHandled) {
        tracker.terminalHandled = true;
        trackers.delete(ownerId);
        const ids = resolveSiblingIds(ownerId);
        setProgressForIds(ids, null, false);
        void refreshStoreAfterUpdate();
        toast({
          tone: "info",
          title: "更新仍在进行",
          description: `「${tracker.toolLabel}」后台更新尚未结束，可稍后查看版本`,
        });
        for (const resolve of tracker.resolvers) resolve(false);
      }
    } catch {
      // Aborted via cancelUpdate/finalize/reset.
    }
  })();
}

function ensureTracker(
  ownerId: string,
  toolLabel: string,
  sawActive = false
): ActiveTracker {
  const existing = trackers.get(ownerId);
  if (existing && !existing.terminalHandled) {
    if (sawActive) existing.sawActive = true;
    return existing;
  }
  const tracker: ActiveTracker = {
    ownerId,
    toolLabel,
    controller: new AbortController(),
    callbacks: new Set(),
    resolvers: [],
    terminalHandled: false,
    sawActive,
  };
  trackers.set(ownerId, tracker);
  startFallbackPollLoop(tracker);
  return tracker;
}

export function applyProgressEvent(
  snapshot: ToolUpdateProgressResponse | null | undefined
): void {
  if (!snapshot || typeof snapshot !== "object") return;
  const ownerId = String(snapshot.tool_id ?? "").trim();
  if (!ownerId) return;

  const status = String(snapshot.status ?? "").trim().toLowerCase();
  if (SUCCESS_STATUSES.has(status)) {
    finalizeTask(ownerId, snapshot, "success");
    return;
  }
  if (CANCELLED_STATUSES.has(status)) {
    finalizeTask(ownerId, snapshot, "cancelled");
    return;
  }
  if (FAILURE_STATUSES.has(status)) {
    finalizeTask(ownerId, snapshot, "failed");
    return;
  }
  if (IDLE_STATUSES.has(status)) {
    const tracker = findTrackerForTool(ownerId, snapshot);
    if (tracker) {
      finalizeTask(ownerId, snapshot, "idle");
    }
    return;
  }

  const label = resolveToolLabel(ownerId);
  const tracker = findTrackerForTool(ownerId, snapshot) ?? ensureTracker(ownerId, label, true);
  tracker.sawActive = true;
  const ids = resolveSiblingIds(tracker.ownerId, snapshot);
  setProgressForIds(ids, toProgressState(snapshot, true), true);
}

export function hydrateActiveTasks(
  tasks: Record<string, ToolUpdateProgressResponse> | null | undefined
): void {
  if (!tasks || typeof tasks !== "object") return;
  const activeToolIds = new Set<string>();

  for (const [key, rawTask] of Object.entries(tasks)) {
    if (!rawTask || typeof rawTask !== "object") continue;
    const ownerId = String(rawTask.tool_id || key).trim();
    if (!ownerId) continue;
    const status = String(rawTask.status ?? "").trim().toLowerCase();
    if (!ACTIVE_STATUSES.has(status)) continue;

    const label = resolveToolLabel(ownerId);
    const tracker = findTrackerForTool(ownerId, rawTask) ?? ensureTracker(ownerId, label, true);
    tracker.sawActive = true;
    const ids = resolveSiblingIds(ownerId, rawTask);
    for (const sid of ids) activeToolIds.add(sid);
    setProgressForIds(ids, toProgressState(rawTask, true), true);
  }

  // Reconcile any hydrated tracker whose task is no longer active on server
  for (const [ownerId, tracker] of Array.from(trackers.entries())) {
    if (tracker.sawActive && !activeToolIds.has(ownerId)) {
      void getToolUpdateProgress(ownerId)
        .then((snap) => applyProgressEvent({ ...snap, tool_id: snap.tool_id || ownerId }))
        .catch(() => {});
    }
  }
}

export async function checkUpdate(
  representativeTool: Pick<ToolEntry, "id" | "name">
): Promise<ToolUpdateCheckResult> {
  const repId = representativeTool.id;
  const toolLabel = resolveToolLabel(repId, representativeTool.name);
  if (!repId || checkingSet.has(repId) || state.updatingById[repId]) {
    return {
      success: false,
      hasUpdate: false,
      currentVersion: "",
      latestVersion: "",
    };
  }

  checkingSet.add(repId);
  updateState((prev) => ({
    ...prev,
    checkingById: { ...prev.checkingById, [repId]: true },
  }));

  try {
    const res = await checkToolUpdate(repId);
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
    toast({
      tone: "error",
      title: "检查更新失败",
      description: `${toolLabel}: ${errMsg}`,
    });
    return {
      success: false,
      hasUpdate: false,
      currentVersion: "",
      latestVersion: "",
      error: errMsg,
    };
  } finally {
    checkingSet.delete(repId);
    updateState((prev) => {
      if (!prev.checkingById[repId]) return prev;
      const next = { ...prev.checkingById };
      delete next[repId];
      return { ...prev, checkingById: next };
    });
  }
}

export async function executeUpdate(
  representativeTool: Pick<ToolEntry, "id" | "name">,
  callbacks?: ExecuteToolUpdateCallbacks
): Promise<boolean> {
  const repId = representativeTool.id;
  const toolLabel = resolveToolLabel(repId, representativeTool.name);
  if (!repId || checkingSet.has(repId)) {
    return false;
  }

  const existingTracker = findTrackerForTool(repId);
  if (existingTracker || state.updatingById[repId]) {
    if (existingTracker && callbacks) {
      existingTracker.callbacks.add(callbacks);
    }
    return false;
  }

  const siblingIds = resolveSiblingIds(repId);
  setProgressForIds(
    siblingIds,
    toProgressState(
      {
        tool_id: repId,
        sibling_tool_ids: siblingIds,
        status: "preparing",
        percent: 0,
        cancellable: true,
        message: "正在初始化更新任务…",
      },
      true
    ),
    true
  );

  try {
    const res = await executeToolUpdate(repId);
    if (res.success === false || res.error) {
      const errMsg = res.error || res.message || "启动更新失败";
      setProgressForIds(siblingIds, null, false);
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

    const tracker = ensureTracker(repId, toolLabel, false);
    if (callbacks) {
      tracker.callbacks.add(callbacks);
    }
    return await new Promise<boolean>((resolve) => {
      if (tracker.terminalHandled) {
        resolve(false);
        return;
      }
      tracker.resolvers.push(resolve);
    });
  } catch (err) {
    const errMsg = describeError(err, "无法执行工具更新");
    setProgressForIds(siblingIds, null, false);
    toast({
      tone: "error",
      title: "执行更新失败",
      description: `${toolLabel}: ${errMsg}`,
    });
    return false;
  }
}

export async function requestCancelUpdate(
  representativeTool: Pick<ToolEntry, "id" | "name">
): Promise<boolean> {
  const repId = representativeTool.id;
  const toolLabel = resolveToolLabel(repId, representativeTool.name);
  if (!repId) return false;

  const currentProgress = state.progressById[repId];
  if (currentProgress?.isCancelling) return true;
  if (currentProgress && !currentProgress.cancellable) {
    toast({
      tone: "info",
      title: "暂无法中止",
      description: `「${toolLabel}」已进入覆盖安装阶段，请稍候完成`,
    });
    return false;
  }

  const ids = resolveSiblingIds(repId, currentProgress);
  if (currentProgress) {
    setProgressForIds(
      ids,
      toProgressState(
        {
          ...currentProgress,
          status: "cancelling",
          cancellable: false,
          speed_str: "",
          message: "正在中止更新并清理临时文件…",
        },
        true
      ),
      true
    );
  }

  try {
    const res = await cancelToolUpdate(repId);
    if (res.success === false || res.error) {
      const errMsg = res.error || res.message || "无法中止更新";
      if (currentProgress) {
        setProgressForIds(ids, currentProgress, currentProgress.active);
      }
      toast({
        tone: "error",
        title: "中止更新失败",
        description: `${toolLabel}: ${errMsg}`,
      });
      return false;
    }
    return true;
  } catch (err) {
    const errMsg = describeError(err, "无法中止更新");
    if (currentProgress) {
      setProgressForIds(ids, currentProgress, currentProgress.active);
    }
    toast({
      tone: "error",
      title: "中止更新失败",
      description: `${toolLabel}: ${errMsg}`,
    });
    return false;
  }
}

/**
 * Stops local fallback polling for a tool (or all tools) without sending a
 * server-side cancel. Preserved for backward compatibility with older callers.
 */
export function cancelUpdate(repToolId?: string): void {
  if (repToolId) {
    const tracker = findTrackerForTool(repToolId);
    if (tracker) {
      tracker.terminalHandled = true;
      tracker.controller.abort();
      trackers.delete(tracker.ownerId);
      for (const resolve of tracker.resolvers) resolve(false);
    }
    const ids = resolveSiblingIds(repToolId);
    setProgressForIds(ids, null, false);
    return;
  }

  for (const tracker of Array.from(trackers.values())) {
    tracker.terminalHandled = true;
    tracker.controller.abort();
    for (const resolve of tracker.resolvers) resolve(false);
  }
  trackers.clear();
  updateState((prev) =>
    Object.keys(prev.updatingById).length === 0
      ? prev
      : { ...prev, updatingById: {}, progressById: {} }
  );
}

export async function checkAllUpdates(
  tools?: ReadonlyArray<Pick<ToolEntry, "id" | "name">>
): Promise<void> {
  if (state.checkingAll) return;
  if (tools && tools.length === 0) {
    toast({
      tone: "info",
      title: "没有可检测更新的工具",
      description: "请先添加工具或扫描本地 tools/ 目录",
    });
    return;
  }

  updateState((prev) => ({ ...prev, checkingAll: true }));
  try {
    const res = await checkAllToolsUpdate();
    await refreshStoreAfterUpdate();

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
    toast({
      tone: "error",
      title: "检测更新失败",
      description: describeError(err, "无法检测工具更新"),
    });
  } finally {
    updateState((prev) => (prev.checkingAll ? { ...prev, checkingAll: false } : prev));
  }
}

export function getToolUpdateSnapshot(): ToolUpdateStoreState {
  return state;
}

export function subscribeToolUpdates(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useToolUpdateStore(): ToolUpdateStoreState {
  return useSyncExternalStore(
    subscribeToolUpdates,
    getToolUpdateSnapshot,
    getToolUpdateSnapshot
  );
}

export function resetToolUpdateStore(): void {
  for (const tracker of Array.from(trackers.values())) {
    tracker.terminalHandled = true;
    tracker.controller.abort();
    for (const resolve of tracker.resolvers) resolve(false);
  }
  trackers.clear();
  checkingSet.clear();
  state = createInitialState();
  notify();
}

export const toolUpdateStore = {
  getSnapshot: getToolUpdateSnapshot,
  subscribe: subscribeToolUpdates,
  applyProgressEvent,
  hydrateActiveTasks,
  checkUpdate,
  executeUpdate,
  requestCancelUpdate,
  cancelUpdate,
  checkAllUpdates,
  reset: resetToolUpdateStore,
};
