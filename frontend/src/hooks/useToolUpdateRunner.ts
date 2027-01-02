import { useCallback, useMemo } from "react";
import type { ToolEntry } from "../api/types.js";
import {
  toolUpdateStore,
  useToolUpdateStore,
  type ExecuteToolUpdateCallbacks,
  type ToolUpdateCheckResult,
  type ToolUpdateProgressState,
} from "../store/toolUpdateStore.js";

export type {
  ExecuteToolUpdateCallbacks,
  ToolUpdateCheckResult,
  ToolUpdateProgressState,
};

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
  requestCancelUpdate: (
    representativeTool: Pick<ToolEntry, "id" | "name">
  ) => Promise<boolean>;
  checkAllUpdates: (
    tools?: ReadonlyArray<Pick<ToolEntry, "id" | "name">>
  ) => Promise<void>;
  cancelUpdate: (repToolId?: string) => void;
}

/**
 * Shared tool update runner backed by global `toolUpdateStore`.
 * Keeps `ToolGroupCard`, `ToolsWorkspaceView`, and `ToolSettingsModal` in strict
 * lockstep across modal close, tab navigation, and WebSocket progress pushes.
 */
export function useToolUpdateRunner(): UseToolUpdateRunnerResult {
  const snapshot = useToolUpdateStore();

  const isChecking = useCallback(
    (repToolId: string) => Boolean(snapshot.checkingById[repToolId]),
    [snapshot.checkingById]
  );

  const isUpdating = useCallback(
    (repToolId: string) => Boolean(snapshot.updatingById[repToolId]),
    [snapshot.updatingById]
  );

  const getProgress = useCallback(
    (repToolId: string) => snapshot.progressById[repToolId] ?? null,
    [snapshot.progressById]
  );

  return useMemo(
    () => ({
      checkingById: snapshot.checkingById,
      updatingById: snapshot.updatingById,
      progressById: snapshot.progressById,
      checkingAll: snapshot.checkingAll,
      isChecking,
      isUpdating,
      getProgress,
      checkUpdate: toolUpdateStore.checkUpdate,
      executeUpdate: toolUpdateStore.executeUpdate,
      requestCancelUpdate: toolUpdateStore.requestCancelUpdate,
      checkAllUpdates: toolUpdateStore.checkAllUpdates,
      cancelUpdate: toolUpdateStore.cancelUpdate,
    }),
    [
      snapshot.checkingById,
      snapshot.updatingById,
      snapshot.progressById,
      snapshot.checkingAll,
      isChecking,
      isUpdating,
      getProgress,
    ]
  );
}

export default useToolUpdateRunner;
