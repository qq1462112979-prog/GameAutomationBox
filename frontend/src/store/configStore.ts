import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { apiGet } from "../api/client.js";
import type {
  AdapterSummaryItem,
  AdaptersListResponse,
  AppStatePayload,
  GameEntry,
  GlobalPresetSettings,
  LocalDiscoverySummary,
  ProcessConfig,
  ResolvedProcess,
  ScheduleItem,
  SelfUpdateStatus,
  SystemInstanceInfo,
  TaskQueueConfig,
  ToolEntry,
  TrayStatus,
} from "../api/types.js";
import { resolveProcessView } from "../api/types.js";

export type StoreListener = () => void;
export type EqualityFn<T> = (a: T, b: T) => boolean;

export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    a === null ||
    typeof b !== "object" ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(a) || Array.isArray(b)) return false;

  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (
      !Object.prototype.hasOwnProperty.call(recB, key) ||
      !Object.is(recA[key], recB[key])
    ) {
      return false;
    }
  }
  return true;
}

export interface AppMetaState {
  version: string;
  runtimeMode: "portable" | "git_source" | "source" | "unknown";
  isPortable: boolean;
  isGitSource: boolean;
  pid: number | null;
  baseDir: string;
  isAdmin: boolean;
  instanceInfo: SystemInstanceInfo | null;
  selfUpdate: SelfUpdateStatus | null;
  trayStatus: TrayStatus;
}

export interface LocalDiscoverySummaryState {
  unmanaged_count: number;
  total_count: number;
  dir_name?: string;
  tools_dir?: string;
  unmanaged_names?: string[];
}

export interface RemoteSummaryConfig {
  enabled?: boolean;
  require_pin?: boolean;
}

export interface ConfigStoreState {
  games: GameEntry[];
  tools: ToolEntry[];
  processes: ProcessConfig[];
  queues: TaskQueueConfig[];
  schedules: ScheduleItem[];
  settings: GlobalPresetSettings;
  remoteConfig: RemoteSummaryConfig;
  adapters: AdapterSummaryItem[];
  appMeta: AppMetaState;
  localDiscovery: LocalDiscoverySummaryState | null;
  gameIconRevision: number;
  toolIconRevisions: Record<string, number>;
  globalToolIconRevision: number;
  loaded: boolean;
  loading: boolean;
  error: string | null;
  lastSyncAt: number | null;
}

const DEFAULT_TRAY_STATUS: TrayStatus = {
  supported: false,
  active: false,
};

const DEFAULT_APP_META: AppMetaState = {
  version: "",
  runtimeMode: "unknown",
  isPortable: false,
  isGitSource: false,
  pid: null,
  baseDir: "",
  isAdmin: false,
  instanceInfo: null,
  selfUpdate: null,
  trayStatus: DEFAULT_TRAY_STATUS,
};

function createInitialConfigState(): ConfigStoreState {
  return {
    games: [],
    tools: [],
    processes: [],
    queues: [],
    schedules: [],
    settings: {},
    remoteConfig: {},
    adapters: [],
    appMeta: { ...DEFAULT_APP_META },
    localDiscovery: null,
    gameIconRevision: 0,
    toolIconRevisions: {},
    globalToolIconRevision: 0,
    loaded: false,
    loading: false,
    error: null,
    lastSyncAt: null,
  };
}

let state: ConfigStoreState = createInitialConfigState();
const listeners = new Set<StoreListener>();

interface InFlightTracker<T> {
  promise: Promise<T>;
  controller: AbortController;
}

let configInFlight: InFlightTracker<AppStatePayload | null> | null = null;
let adaptersInFlight: InFlightTracker<AdapterSummaryItem[]> | null = null;
let appMetaInFlight: InFlightTracker<AppMetaState> | null = null;
let localDiscoveryInFlight: InFlightTracker<LocalDiscoverySummaryState | null> | null =
  null;
let refreshAllInFlight: Promise<void> | null = null;

function emit(): void {
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

function setState(updater: (prev: ConfigStoreState) => ConfigStoreState): void {
  const next = updater(state);
  if (Object.is(next, state)) return;
  state = next;
  emit();
}

function basenameFromPath(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const segments = trimmed.split(/[\\/]/);
  return segments[segments.length - 1] || "";
}

function normalizeAdaptersList(raw: unknown): AdapterSummaryItem[] {
  const source: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? Object.values(raw as Record<string, unknown>)
      : [];

  const result: AdapterSummaryItem[] = [];
  for (const item of source) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const adapterId =
      typeof rec.adapter_id === "string"
        ? rec.adapter_id
        : typeof rec.id === "string"
          ? rec.id
          : "";
    if (!adapterId) continue;
    result.push({
      ...(rec as Partial<AdapterSummaryItem>),
      adapter_id: adapterId,
      name: typeof rec.name === "string" ? rec.name : adapterId,
      version: typeof rec.version === "string" ? rec.version : "",
      author: typeof rec.author === "string" ? rec.author : "",
      description: typeof rec.description === "string" ? rec.description : "",
      has_cli_flags: Boolean(rec.has_cli_flags),
      supports_help_probe: Boolean(rec.supports_help_probe),
      supports_schema_edit: Boolean(rec.supports_schema_edit),
      has_config_files: Boolean(rec.has_config_files),
      has_task_sequence: Boolean(rec.has_task_sequence),
      execution_mode:
        typeof rec.execution_mode === "string" ? rec.execution_mode : "cli",
      takeover_mode:
        typeof rec.takeover_mode === "string" ? rec.takeover_mode : "auto",
      web_enabled: Boolean(rec.web_enabled),
      web_launch_mode:
        typeof rec.web_launch_mode === "string" ? rec.web_launch_mode : "",
      web_single_instance: Boolean(rec.web_single_instance),
      is_builtin: Boolean(rec.is_builtin),
    });
  }
  return result;
}

function normalizeQueues(raw: unknown): TaskQueueConfig[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((rec) => ({
      id: typeof rec.id === "string" ? rec.id : "",
      name: typeof rec.name === "string" ? rec.name : "",
      steps: Array.isArray(rec.steps)
        ? (rec.steps as TaskQueueConfig["steps"])
        : [],
      post_action:
        typeof rec.post_action === "string"
          ? (rec.post_action as TaskQueueConfig["post_action"])
          : "none",
      action_condition:
        typeof rec.action_condition === "string"
          ? (rec.action_condition as TaskQueueConfig["action_condition"])
          : "always",
    }));
}

function normalizeSchedules(raw: unknown): ScheduleItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is ScheduleItem =>
      Boolean(item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"),
  );
}

function deriveRuntimeMode(
  selfUpdate: SelfUpdateStatus | null,
): AppMetaState["runtimeMode"] {
  if (!selfUpdate) return "unknown";
  if (selfUpdate.is_portable) return "portable";
  if (selfUpdate.is_git_source) return "git_source";
  return "source";
}

function linkExternalSignal(
  controller: AbortController,
  externalSignal?: AbortSignal,
): () => void {
  if (!externalSignal) return () => {};
  if (externalSignal.aborted) {
    controller.abort(externalSignal.reason);
    return () => {};
  }
  const onAbort = () => {
    controller.abort(externalSignal.reason);
  };
  externalSignal.addEventListener("abort", onAbort, { once: true });
  return () => {
    externalSignal.removeEventListener("abort", onAbort);
  };
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  return false;
}

function toErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export function getConfigSnapshot(): ConfigStoreState {
  return state;
}

export function subscribeConfig(listener: StoreListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function applyAppStateConfig(payload: AppStatePayload): void {
  const cfg = payload.config ?? {};
  const games = Array.isArray(cfg.games) ? cfg.games : [];
  const tools = Array.isArray(cfg.tools) ? cfg.tools : [];
  const processes = Array.isArray(cfg.processes) ? cfg.processes : [];
  const queues = normalizeQueues(cfg.queues);
  const schedules = normalizeSchedules(cfg.schedules);
  const settings: GlobalPresetSettings = cfg.settings ?? {};
  const remoteConfig: RemoteSummaryConfig = cfg.remote ?? {};
  const adapters = normalizeAdaptersList(payload.adapters);
  const trayStatus = payload.tray_status ?? state.appMeta.trayStatus;
  const now = Date.now();

  setState((prev) => ({
    ...prev,
    games,
    tools,
    processes,
    queues,
    schedules,
    settings,
    remoteConfig,
    adapters: adapters.length > 0 || prev.adapters.length === 0 ? adapters : prev.adapters,
    appMeta: {
      ...prev.appMeta,
      trayStatus,
    },
    loaded: true,
    loading: false,
    error: null,
    lastSyncAt: now,
  }));
}

export interface RefreshOptions {
  signal?: AbortSignal;
  force?: boolean;
}

export async function refreshConfig(
  options: RefreshOptions = {},
): Promise<AppStatePayload | null> {
  if (configInFlight && !options.force) {
    return configInFlight.promise;
  }
  if (configInFlight && options.force) {
    configInFlight.controller.abort();
    configInFlight = null;
  }

  const controller = new AbortController();
  const unlink = linkExternalSignal(controller, options.signal);

  setState((prev) =>
    prev.loading && prev.error === null
      ? prev
      : { ...prev, loading: true, error: null },
  );

  const promise = (async (): Promise<AppStatePayload | null> => {
    try {
      const payload = await apiGet<AppStatePayload>("/api/state", {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return null;
      applyAppStateConfig(payload);
      return payload;
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        setState((prev) => (prev.loading ? { ...prev, loading: false } : prev));
        return null;
      }
      const message = toErrorMessage(error, "加载配置失败");
      setState((prev) => ({
        ...prev,
        loading: false,
        error: message,
      }));
      throw error;
    } finally {
      unlink();
      if (configInFlight?.controller === controller) {
        configInFlight = null;
      }
    }
  })();

  configInFlight = { controller, promise };
  return promise;
}

export async function refreshAdapters(
  options: RefreshOptions = {},
): Promise<AdapterSummaryItem[]> {
  if (adaptersInFlight && !options.force) {
    return adaptersInFlight.promise;
  }
  if (adaptersInFlight && options.force) {
    adaptersInFlight.controller.abort();
    adaptersInFlight = null;
  }

  const controller = new AbortController();
  const unlink = linkExternalSignal(controller, options.signal);

  const promise = (async (): Promise<AdapterSummaryItem[]> => {
    try {
      const res = await apiGet<AdaptersListResponse>("/api/adapters", {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return state.adapters;
      const normalized = normalizeAdaptersList(res.adapters);
      setState((prev) => ({
        ...prev,
        adapters: normalized,
        lastSyncAt: Date.now(),
      }));
      return normalized;
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        return state.adapters;
      }
      throw error;
    } finally {
      unlink();
      if (adaptersInFlight?.controller === controller) {
        adaptersInFlight = null;
      }
    }
  })();

  adaptersInFlight = { controller, promise };
  return promise;
}

export async function refreshAppMeta(
  options: RefreshOptions = {},
): Promise<AppMetaState> {
  if (appMetaInFlight && !options.force) {
    return appMetaInFlight.promise;
  }
  if (appMetaInFlight && options.force) {
    appMetaInFlight.controller.abort();
    appMetaInFlight = null;
  }

  const controller = new AbortController();
  const unlink = linkExternalSignal(controller, options.signal);

  const promise = (async (): Promise<AppMetaState> => {
    try {
      const [instanceResult, updateResult] = await Promise.allSettled([
        apiGet<SystemInstanceInfo>("/api/system/instance-info", {
          signal: controller.signal,
        }),
        apiGet<SelfUpdateStatus>("/api/system/self-update/status", {
          signal: controller.signal,
        }),
      ]);
      if (controller.signal.aborted) return state.appMeta;

      const instanceInfo =
        instanceResult.status === "fulfilled"
          ? instanceResult.value
          : state.appMeta.instanceInfo;
      const selfUpdate =
        updateResult.status === "fulfilled"
          ? updateResult.value
          : state.appMeta.selfUpdate;

      const nextMeta: AppMetaState = {
        ...state.appMeta,
        version: selfUpdate?.current_version ?? state.appMeta.version,
        runtimeMode: deriveRuntimeMode(selfUpdate),
        isPortable: Boolean(selfUpdate?.is_portable),
        isGitSource: Boolean(selfUpdate?.is_git_source),
        pid: instanceInfo?.pid ?? state.appMeta.pid,
        baseDir: instanceInfo?.base_dir ?? state.appMeta.baseDir,
        isAdmin: instanceInfo?.is_admin ?? state.appMeta.isAdmin,
        instanceInfo,
        selfUpdate,
      };

      setState((prev) => ({
        ...prev,
        appMeta: nextMeta,
      }));
      return nextMeta;
    } finally {
      unlink();
      if (appMetaInFlight?.controller === controller) {
        appMetaInFlight = null;
      }
    }
  })();

  appMetaInFlight = { controller, promise };
  return promise;
}

export async function refreshLocalDiscovery(
  options: RefreshOptions = {},
): Promise<LocalDiscoverySummaryState | null> {
  if (localDiscoveryInFlight && !options.force) {
    return localDiscoveryInFlight.promise;
  }
  if (localDiscoveryInFlight && options.force) {
    localDiscoveryInFlight.controller.abort();
    localDiscoveryInFlight = null;
  }

  const controller = new AbortController();
  const unlink = linkExternalSignal(controller, options.signal);

  const promise = (async (): Promise<LocalDiscoverySummaryState | null> => {
    try {
      const res = await apiGet<LocalDiscoverySummary>(
        "/api/tools/local-discovery/summary",
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return state.localDiscovery;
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
      const summary: LocalDiscoverySummaryState = {
        unmanaged_count: unmanaged,
        total_count: total,
        dir_name: toolsDir ? basenameFromPath(toolsDir) : undefined,
        tools_dir: toolsDir,
        unmanaged_names: unmanagedNames,
      };
      setState((prev) => ({
        ...prev,
        localDiscovery: summary,
      }));
      return summary;
    } catch {
      return state.localDiscovery;
    } finally {
      unlink();
      if (localDiscoveryInFlight?.controller === controller) {
        localDiscoveryInFlight = null;
      }
    }
  })();

  localDiscoveryInFlight = { controller, promise };
  return promise;
}

export interface RefreshAllOptions extends RefreshOptions {
  includeLocalDiscovery?: boolean;
}

export async function refreshAll(
  options: RefreshAllOptions = {},
): Promise<void> {
  if (refreshAllInFlight && !options.force) {
    return refreshAllInFlight;
  }

  const task = (async () => {
    const tasks: Array<Promise<unknown>> = [
      refreshConfig(options),
      refreshAdapters(options),
      refreshAppMeta(options),
    ];
    if (options.includeLocalDiscovery) {
      tasks.push(refreshLocalDiscovery(options));
    }
    await Promise.allSettled(tasks);
  })();

  refreshAllInFlight = task;
  try {
    await task;
  } finally {
    if (refreshAllInFlight === task) {
      refreshAllInFlight = null;
    }
  }
}

export function cancelPendingConfigRequests(): void {
  if (configInFlight) {
    configInFlight.controller.abort();
    configInFlight = null;
  }
  if (adaptersInFlight) {
    adaptersInFlight.controller.abort();
    adaptersInFlight = null;
  }
  if (appMetaInFlight) {
    appMetaInFlight.controller.abort();
    appMetaInFlight = null;
  }
  if (localDiscoveryInFlight) {
    localDiscoveryInFlight.controller.abort();
    localDiscoveryInFlight = null;
  }
  refreshAllInFlight = null;
}

// ---------------------------------------------------------------------------
// Sync / Optimistic Updaters
// ---------------------------------------------------------------------------

export function patchToolMetadata(
  toolId: string,
  patch: Partial<ToolEntry>,
): void {
  if (!toolId) return;
  setState((prev) => {
    let changed = false;
    const nextTools = prev.tools.map((tool) => {
      if (tool.id !== toolId) return tool;
      const updated: ToolEntry = { ...tool };
      let toolChanged = false;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        const key = k as keyof ToolEntry;
        if (!Object.is(updated[key], v)) {
          (updated as unknown as Record<string, unknown>)[key] = v;
          toolChanged = true;
        }
      }
      if (toolChanged) changed = true;
      return toolChanged ? updated : tool;
    });
    if (!changed) return prev;
    return { ...prev, tools: nextTools };
  });
}

export function patchProcessMetadata(
  processId: string,
  patch: Partial<ProcessConfig>,
): void {
  if (!processId) return;
  setState((prev) => {
    let changed = false;
    const nextProcesses = prev.processes.map((process) => {
      if (process.id !== processId) return process;
      const updated: ProcessConfig = { ...process };
      let processChanged = false;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        const key = k as keyof ProcessConfig;
        if (!Object.is(updated[key], v)) {
          (updated as unknown as Record<string, unknown>)[key] = v;
          processChanged = true;
        }
      }
      if (processChanged) changed = true;
      return processChanged ? updated : process;
    });
    if (!changed) return prev;
    return { ...prev, processes: nextProcesses };
  });
}

export function applyProcessStatusChange(
  processId: string,
  patch: { status?: string; lastRunTime?: string | null; webUiUrl?: string },
): void {
  if (!processId) return;
  patchProcessMetadata(processId, {
    ...(patch.status !== undefined ? { last_status: patch.status } : {}),
    ...(patch.lastRunTime !== undefined ? { last_run_time: patch.lastRunTime } : {}),
  });
  if (patch.webUiUrl !== undefined) {
    const process = state.processes.find((item) => item.id === processId);
    if (process?.tool_id) {
      patchToolMetadata(process.tool_id, { web_ui_url: patch.webUiUrl });
    }
  }
}

export function upsertGame(game: GameEntry): void {
  setState((prev) => {
    const idx = prev.games.findIndex((item) => item.id === game.id);
    const nextGames =
      idx >= 0
        ? prev.games.map((item, i) => (i === idx ? game : item))
        : [...prev.games, game];
    return { ...prev, games: nextGames };
  });
}

export function removeGame(gameId: string): void {
  setState((prev) => {
    const nextGames = prev.games.filter((item) => item.id !== gameId);
    if (nextGames.length === prev.games.length) return prev;
    return { ...prev, games: nextGames };
  });
}

export function upsertTool(tool: ToolEntry): void {
  setState((prev) => {
    const idx = prev.tools.findIndex((item) => item.id === tool.id);
    const nextTools =
      idx >= 0
        ? prev.tools.map((item, i) => (i === idx ? tool : item))
        : [...prev.tools, tool];
    return { ...prev, tools: nextTools };
  });
}

export function removeTool(toolId: string): void {
  setState((prev) => {
    const nextTools = prev.tools.filter((item) => item.id !== toolId);
    const nextProcesses = prev.processes.filter((item) => item.tool_id !== toolId);
    if (nextTools.length === prev.tools.length && nextProcesses.length === prev.processes.length) {
      return prev;
    }
    return { ...prev, tools: nextTools, processes: nextProcesses };
  });
}

export function upsertProcess(process: ProcessConfig): void {
  setState((prev) => {
    const idx = prev.processes.findIndex((item) => item.id === process.id);
    const nextProcesses =
      idx >= 0
        ? prev.processes.map((item, i) => (i === idx ? process : item))
        : [...prev.processes, process];
    return { ...prev, processes: nextProcesses };
  });
}

export function removeProcess(processId: string): void {
  setState((prev) => {
    const nextProcesses = prev.processes.filter((item) => item.id !== processId);
    if (nextProcesses.length === prev.processes.length) return prev;
    return { ...prev, processes: nextProcesses };
  });
}

export function upsertQueue(queue: TaskQueueConfig): void {
  setState((prev) => {
    const idx = prev.queues.findIndex((item) => item.id === queue.id);
    const nextQueues =
      idx >= 0
        ? prev.queues.map((item, i) => (i === idx ? queue : item))
        : [...prev.queues, queue];
    return { ...prev, queues: nextQueues };
  });
}

export function removeQueue(queueId: string): void {
  setState((prev) => {
    const nextQueues = prev.queues.filter((item) => item.id !== queueId);
    if (nextQueues.length === prev.queues.length) return prev;
    return { ...prev, queues: nextQueues };
  });
}

export function upsertSchedule(schedule: ScheduleItem): void {
  setState((prev) => {
    const idx = prev.schedules.findIndex((item) => item.id === schedule.id);
    const nextSchedules =
      idx >= 0
        ? prev.schedules.map((item, i) => (i === idx ? schedule : item))
        : [...prev.schedules, schedule];
    return { ...prev, schedules: nextSchedules };
  });
}

export function removeSchedule(scheduleId: string): void {
  setState((prev) => {
    const nextSchedules = prev.schedules.filter((item) => item.id !== scheduleId);
    if (nextSchedules.length === prev.schedules.length) return prev;
    return { ...prev, schedules: nextSchedules };
  });
}

export function setSettings(settings: GlobalPresetSettings): void {
  setState((prev) => ({ ...prev, settings }));
}

export function setAdapters(adapters: AdapterSummaryItem[]): void {
  setState((prev) => ({ ...prev, adapters }));
}

export function bumpGameIconRevision(): void {
  setState((prev) => ({ ...prev, gameIconRevision: prev.gameIconRevision + 1 }));
}

export function bumpToolIconRevision(toolId?: string): void {
  const trimmed = typeof toolId === "string" ? toolId.trim() : "";
  if (trimmed) {
    setState((prev) => ({
      ...prev,
      toolIconRevisions: {
        ...prev.toolIconRevisions,
        [trimmed]: (prev.toolIconRevisions[trimmed] ?? 0) + 1,
      },
    }));
    return;
  }
  setState((prev) => ({
    ...prev,
    globalToolIconRevision: prev.globalToolIconRevision + 1,
  }));
}

export function resetConfigStore(): void {
  cancelPendingConfigRequests();
  state = createInitialConfigState();
  emit();
}

// ---------------------------------------------------------------------------
// React 19 useSyncExternalStore Selector Hooks
// ---------------------------------------------------------------------------

export function useConfigSelector<T>(
  selector: (snapshot: ConfigStoreState) => T,
  isEqual: EqualityFn<T> = Object.is,
): T {
  const lastSnapshotRef = useRef<ConfigStoreState | null>(null);
  const lastSelectorRef = useRef<((snapshot: ConfigStoreState) => T) | null>(
    null,
  );
  const lastSelectedRef = useRef<T>(undefined as unknown as T);
  const hasSelectedRef = useRef(false);

  const getSelectedSnapshot = useCallback((): T => {
    const nextSnapshot = getConfigSnapshot();
    if (
      hasSelectedRef.current &&
      Object.is(lastSnapshotRef.current, nextSnapshot) &&
      Object.is(lastSelectorRef.current, selector)
    ) {
      return lastSelectedRef.current;
    }
    const nextSelected = selector(nextSnapshot);
    if (hasSelectedRef.current && isEqual(lastSelectedRef.current, nextSelected)) {
      lastSnapshotRef.current = nextSnapshot;
      lastSelectorRef.current = selector;
      return lastSelectedRef.current;
    }
    lastSnapshotRef.current = nextSnapshot;
    lastSelectorRef.current = selector;
    lastSelectedRef.current = nextSelected;
    hasSelectedRef.current = true;
    return nextSelected;
  }, [selector, isEqual]);

  return useSyncExternalStore(
    subscribeConfig,
    getSelectedSnapshot,
    getSelectedSnapshot,
  );
}

export function useGames(): GameEntry[] {
  return useConfigSelector((s) => s.games);
}

export function useTools(): ToolEntry[] {
  return useConfigSelector((s) => s.tools);
}

export function useProcesses(): ProcessConfig[] {
  return useConfigSelector((s) => s.processes);
}

export function useToolById(toolId: string | null | undefined): ToolEntry | null {
  return useConfigSelector((s) =>
    toolId ? s.tools.find((item) => item.id === toolId) ?? null : null,
  );
}

export function useProcessById(
  processId: string | null | undefined,
): ProcessConfig | null {
  return useConfigSelector((s) =>
    processId ? s.processes.find((item) => item.id === processId) ?? null : null,
  );
}

export function useResolvedProcesses(): ResolvedProcess[] {
  const processes = useProcesses();
  const tools = useTools();
  const games = useGames();
  return useMemo(() => {
    const toolMap = new Map(tools.map((tool) => [tool.id, tool]));
    const gameMap = new Map(games.map((game) => [game.id, game]));
    return processes.map((process) => {
      const tool = toolMap.get(process.tool_id) ?? null;
      const game = tool?.game_id ? gameMap.get(tool.game_id) ?? null : null;
      return resolveProcessView(process, tool, game);
    });
  }, [processes, tools, games]);
}

export function useQueues(): TaskQueueConfig[] {
  return useConfigSelector((s) => s.queues);
}

export function useSchedules(): ScheduleItem[] {
  return useConfigSelector((s) => s.schedules);
}

export function useSettings(): GlobalPresetSettings {
  return useConfigSelector((s) => s.settings);
}

export function useAdapters(): AdapterSummaryItem[] {
  return useConfigSelector((s) => s.adapters);
}

export function useAppMeta(): AppMetaState {
  return useConfigSelector((s) => s.appMeta);
}

export const configStore = {
  getSnapshot: getConfigSnapshot,
  subscribe: subscribeConfig,
  applyAppStateConfig,
  refreshConfig,
  refreshAdapters,
  refreshAppMeta,
  refreshLocalDiscovery,
  refreshAll,
  cancelPendingRequests: cancelPendingConfigRequests,
  patchToolMetadata,
  patchProcessMetadata,
  applyProcessStatusChange,
  upsertGame,
  removeGame,
  upsertTool,
  removeTool,
  upsertProcess,
  removeProcess,
  upsertQueue,
  removeQueue,
  upsertSchedule,
  removeSchedule,
  setSettings,
  setAdapters,
  bumpGameIconRevision,
  bumpToolIconRevision,
  reset: resetConfigStore,
};
