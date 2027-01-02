import { useSyncExternalStore } from "react";
import {
  cancelUpstreamToolInstall,
  getUpstreamToolInstallStatus,
  startUpstreamToolInstall,
} from "../api/client.js";
import type {
  ToolInstallStartRequest,
  ToolInstallStartResponse,
  ToolInstallTaskSnapshot,
} from "../api/types.js";
import { configStore } from "./configStore.js";

const ACTIVE_STATUSES = new Set([
  "preparing",
  "downloading",
  "extracting",
  "registering",
  "cancelling",
]);

const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

export interface ToolInstallStoreState {
  tasksById: Record<string, ToolInstallTaskSnapshot>;
  latestInstallId: string | null;
}

type Listener = () => void;

const listeners = new Set<Listener>();
const pollTimers = new Map<string, ReturnType<typeof setInterval>>();
const finalizedRefreshSent = new Set<string>();

let state: ToolInstallStoreState = {
  tasksById: {},
  latestInstallId: null,
};

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function isToolInstallActive(status?: string): boolean {
  return ACTIVE_STATUSES.has((status ?? "").trim().toLowerCase());
}

function stopPoll(installId: string): void {
  const timer = pollTimers.get(installId);
  if (timer !== undefined) {
    clearInterval(timer);
    pollTimers.delete(installId);
  }
}

function ensurePoll(installId: string): void {
  if (pollTimers.has(installId)) return;
  const timer = setInterval(() => {
    void getUpstreamToolInstallStatus(installId)
      .then((snap) => {
        if (snap && snap.install_id) {
          applyInstallProgressEvent(snap);
        }
      })
      .catch(() => {
        // WS or next poll tick will reconcile
      });
  }, 1200);
  pollTimers.set(installId, timer);
}

export function applyInstallProgressEvent(
  snapshot: ToolInstallTaskSnapshot
): void {
  const installId = (snapshot?.install_id ?? "").trim();
  if (!installId) return;

  const status = (snapshot.status ?? "").trim().toLowerCase();
  const prev = state.tasksById[installId];
  const merged: ToolInstallTaskSnapshot = {
    ...(prev ?? {}),
    ...snapshot,
    install_id: installId,
    percent: Number.isFinite(snapshot.percent)
      ? Math.max(0, Math.min(100, Math.round(snapshot.percent)))
      : (prev?.percent ?? 0),
    message: snapshot.message ?? prev?.message ?? "",
  };

  state = {
    tasksById: {
      ...state.tasksById,
      [installId]: merged,
    },
    latestInstallId: installId,
  };

  if (isToolInstallActive(status)) {
    ensurePoll(installId);
  } else {
    stopPoll(installId);
    if (status === "completed" && !finalizedRefreshSent.has(installId)) {
      finalizedRefreshSent.add(installId);
      void configStore.refreshAll({ force: true }).catch(() => {});
    }
  }
  emit();
}

export function hydrateActiveInstallTasks(
  tasks: Record<string, ToolInstallTaskSnapshot> | null | undefined
): void {
  if (!tasks || typeof tasks !== "object") return;
  let changed = false;
  const nextTasks = { ...state.tasksById };
  let latestId = state.latestInstallId;

  for (const [id, snap] of Object.entries(tasks)) {
    if (!snap || typeof snap !== "object") continue;
    const installId = (snap.install_id || id).trim();
    if (!installId) continue;
    nextTasks[installId] = { ...(nextTasks[installId] ?? {}), ...snap, install_id: installId };
    latestId = installId;
    changed = true;
    if (isToolInstallActive(snap.status)) {
      ensurePoll(installId);
    } else if (TERMINAL_STATUSES.has((snap.status ?? "").trim().toLowerCase())) {
      stopPoll(installId);
    }
  }

  if (changed) {
    state = { tasksById: nextTasks, latestInstallId: latestId };
    emit();
  }
}

export async function startToolInstallTask(
  payload: ToolInstallStartRequest
): Promise<ToolInstallStartResponse> {
  const res = await startUpstreamToolInstall(payload);
  if (res.success && res.task) {
    applyInstallProgressEvent(res.task);
  }
  return res;
}

export async function cancelToolInstallTask(installId: string): Promise<void> {
  const res = await cancelUpstreamToolInstall(installId);
  if (res.success) {
    const prev = state.tasksById[installId];
    if (prev) {
      applyInstallProgressEvent({
        ...prev,
        status: "cancelling",
        cancellable: false,
        message: res.message || "正在中止安装并清理临时文件...",
      });
    }
  }
}

export function resetToolInstallStore(): void {
  for (const timer of pollTimers.values()) {
    clearInterval(timer);
  }
  pollTimers.clear();
  finalizedRefreshSent.clear();
  state = { tasksById: {}, latestInstallId: null };
  emit();
}

export function getToolInstallSnapshot(): ToolInstallStoreState {
  return state;
}

export function subscribeToolInstall(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useToolInstallState(): ToolInstallStoreState {
  return useSyncExternalStore(
    subscribeToolInstall,
    getToolInstallSnapshot,
    getToolInstallSnapshot,
  );
}

export const toolInstallStore = {
  getSnapshot: getToolInstallSnapshot,
  subscribe: subscribeToolInstall,
  applyProgressEvent: applyInstallProgressEvent,
  hydrateActiveTasks: hydrateActiveInstallTasks,
  startInstall: startToolInstallTask,
  cancelInstall: cancelToolInstallTask,
  reset: resetToolInstallStore,
};
