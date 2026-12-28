import type { paths } from "./schema.js";
import type {
  AdapterDeleteResponse,
  AdapterDetailResponse,
  AdapterDraftResponse,
  AdapterSaveResponse,
  AdaptersListResponse,
  AdapterTestResponse,
  AppStatePayload,
  DeleteGameResponse,
  DeleteProcessResponse,
  DeleteScheduleResponse,
  DeleteToolResponse,
  DialogPickResponse,
  EmulatorPackagesResponse,
  GameEntry,
  GamePlatform,
  GameProcessItem,
  GameProcessesPayload,
  GetGameProcessesOptions,
  GetHistoryCalendarOptions,
  GetHistoryCalendarYearOptions,
  GetHistoryLogOptions,
  GlobalPresetSettings,
  HistoryCalendarResponse,
  HistoryCalendarYearResponse,
  HistoryLogResponse,
  HistoryQueryResponse,
  LaunchGameResponse,
  LocalDiscoveryImportItem,
  LocalDiscoveryImportResponse,
  LocalDiscoveryInspectCandidateResponse,
  LocalDiscoveryScanResponse,
  LocalDiscoverySummary,
  PollEventsPayload,
  ProcessConfig,
  ProcessConfigPresetResponse,
  ProcessesListResponse,
  ProbeEmulatorWindowResponse,
  ProbePcLaunchResponse,
  ProbeProcessesResponse,
  QueryHistoryOptions,
  RemoteAuthStatus,
  RemoteConfigPayload,
  RemoteInfoResponse,
  RemotePairingQrResponse,
  RestoreConfigSnapshotResponse,
  SaveGameResponse,
  SaveQueueResponse,
  SaveProcessResponse,
  SaveScheduleResponse,
  SaveSettingsResponse,
  SaveToolBlackboxProfileResponse,
  SaveToolResponse,
  ScheduleItem,
  SelfUpdateCheckResponse,
  SelfUpdateStatus,
  SystemInstanceInfo,
  TaskOverrideItem,
  TaskQueueConfig,
  TestEmulatorWindowResponse,
  TestPcWindowResponse,
  ToolConfigFileResponse,
  ToolConfigSchemaResponse,
  ToolEntry,
  ToolsListResponse,
  ToolInspectCliResponse,
  ToolInspectResponse,
  ToolLaunchGuiResponse,
  ToolSnapshotsResponse,
  ToolUpdateCheckResponse,
  ToolUpdateExecuteResponse,
  ToolUpdateProgressResponse,
  ToolWindowTakeoverResponse,
  TrayStatusResponse,
  WebTakeoverResponse,
  WindowControlConfig,
  WindowMonitorInfo,
} from "./types.js";

export type {
  AdapterDeleteAction,
  AdapterDeleteResponse,
  AdapterDetail,
  AdapterDetailPayload,
  AdapterDetailResponse,
  AdapterDraftResponse,
  AdapterSaveResponse,
  AdaptersListResponse,
  AdapterSummaryItem,
  AdapterTestResponse,
  AppSettings,
  AppStatePayload,
  BootAutostartStatus,
  CliInspectOption,
  CliInspectPreset,
  CliInspectResult,
  CloseToTrayBehavior,
  ConfigSchemaBlackboxStatus,
  DeleteGameResponse,
  DeleteScheduleResponse,
  DialogPickResponse,
  EmulatorPackagesResponse,
  GameEntry,
  GamePlatform,
  GameProcessItem,
  GameProcessesPayload,
  GameProcessesResponse,
  GetGameProcessesOptions,
  GetHistoryCalendarOptions,
  GetHistoryCalendarYearOptions,
  GetHistoryLogOptions,
  GlobalPresetSettings,
  HistoryCalendarResponse,
  HistoryCalendarYearResponse,
  HistoryLogResponse,
  HistoryQueryResponse,
  LaunchGameResponse,
  LocalDiscoveryImportItem,
  LocalDiscoveryImportResponse,
  LocalDiscoveryInspectCandidateResponse,
  LocalDiscoveryScanResponse,
  LocalDiscoverySummary,
  PollEventsPayload,
  ProcessConfig,
  ProcessConfigPreset,
  ProcessConfigPresetResponse,
  ProcessesListResponse,
  ProbeEmulatorWindowResponse,
  ProbePcLaunchResponse,
  ProbeProcessesResponse,
  QueryHistoryOptions,
  RemoteAuthStatus,
  RemoteConfigPayload,
  RemoteEndpointItem,
  RemoteInfoResponse,
  RemotePairingQrResponse,
  RestoreConfigSnapshotResponse,
  SaveGameResponse,
  SaveQueueResponse,
  SaveScheduleResponse,
  SaveSettingsResponse,
  SaveToolBlackboxProfileResponse,
  SaveToolResponse,
  ScheduleItem,
  SelfUpdateCheckResponse,
  SelfUpdateStatus,
  SystemInstanceInfo,
  TaskOverrideItem,
  TaskQueueConfig,
  TestEmulatorWindowResponse,
  TestPcWindowResponse,
  SystemSettings,
  ToolCliOption,
  ToolCliPreset,
  ToolProcessSummary,
  ToolConfigFileResponse,
  ToolConfigSchemaResponse,
  ToolInspectCliResponse,
  ToolInspectResponse,
  ToolLaunchGuiResponse,
  ToolSnapshotsResponse,
  ToolUpdateCheckResponse,
  ToolUpdateExecuteResponse,
  ToolUpdateProgressResponse,
  ToolWebTakeoverResponse,
  ToolWindowTakeoverResponse,
  TrayStatus,
  TrayStatusResponse,
  WebTakeoverResponse,
  WindowControlConfig,
  WindowMonitorInfo,
} from "./types.js";

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export interface ApiFetchInit extends Omit<RequestInit, "headers"> {
  headers?: Record<string, string>;
}

const REMOTE_TOKEN_STORAGE_KEY = "gab_remote_token";

let authToken: string | null = null;
let tokenInitialized = false;
let unauthorizedHandler: (() => void) | null = null;

function readStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(REMOTE_TOKEN_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

function ensureTokenLoaded(): void {
  if (tokenInitialized) return;
  tokenInitialized = true;
  if (authToken === null) {
    authToken = readStoredToken();
  }
}

/** Returns the current remote access token (in-memory cache backed by localStorage). */
export function getRemoteAuthToken(): string | null {
  ensureTokenLoaded();
  return authToken;
}

/** Stores or clears the remote access token used for `X-GAB-Token` and WS `?token=`. */
export function setRemoteAuthToken(token: string | null): void {
  tokenInitialized = true;
  const clean = token && token.trim() ? token.trim() : null;
  authToken = clean;
  if (typeof window === "undefined") return;
  try {
    if (clean) {
      window.localStorage.setItem(REMOTE_TOKEN_STORAGE_KEY, clean);
    } else {
      window.localStorage.removeItem(REMOTE_TOKEN_STORAGE_KEY);
    }
  } catch {
    // localStorage unavailable: keep the in-memory token only.
  }
}

/**
 * Registers a global callback invoked whenever an API request returns HTTP 401.
 * Used by the realtime store to open an in-app unlock modal without redirecting to `/m`.
 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

/**
 * Same-origin JSON fetch wrapper for the GAB FastAPI backend.
 * Always attaches `credentials: "same-origin"`, an optional `X-GAB-Token`
 * header, and surfaces FastAPI `detail` messages through a typed `ApiError`.
 */
export async function apiFetch<T>(path: string, init: ApiFetchInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...init.headers,
  };

  const token = getRemoteAuthToken();
  if (
    token &&
    !Object.keys(headers).some((key) => key.toLowerCase() === "x-gab-token")
  ) {
    headers["X-GAB-Token"] = token;
  }

  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      credentials: "same-origin",
      headers,
    });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Network request failed";
    throw new ApiError(message, 0);
  }

  if (!response.ok) {
    if (response.status === 401) {
      if (path !== "/api/remote/auth") {
        setRemoteAuthToken(null);
      }
      unauthorizedHandler?.();
    }
    let detail = `HTTP ${response.status} ${response.statusText}`.trim();
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string" && body.detail.length > 0) {
        detail = body.detail;
      }
    } catch {
      // Keep the HTTP status fallback for non-JSON error envelopes.
    }
    throw new ApiError(detail, response.status);
  }

  return (await response.json()) as T;
}

/** Compile-time guard: only GET paths present in the generated OpenAPI schema are accepted. */
export type GetApiPath = {
  [K in keyof paths]: paths[K] extends { get: unknown } ? K : never;
}[keyof paths];

export type GetApiPathWithQuery = GetApiPath | `${GetApiPath}?${string}`;

/** Compile-time guard: only POST paths present in the generated OpenAPI schema are accepted. */
export type PostApiPath = {
  [K in keyof paths]: paths[K] extends { post: infer T }
    ? [T] extends [never]
      ? never
      : K
    : never;
}[keyof paths];

export type PostApiPathWithQuery = PostApiPath | `${PostApiPath}?${string}`;

/** Compile-time guard: only DELETE paths present in the generated OpenAPI schema are accepted. */
export type DeleteApiPath = {
  [K in keyof paths]: paths[K] extends { delete: infer T }
    ? [T] extends [never]
      ? never
      : K
    : never;
}[keyof paths];

export type DeleteApiPathWithQuery = DeleteApiPath | `${DeleteApiPath}?${string}`;

function apiRequestWithBody<T>(
  method: "POST" | "DELETE",
  path: string,
  body?: unknown,
  init?: ApiFetchInit
): Promise<T> {
  const headers: Record<string, string> = { ...(init?.headers ?? {}) };
  const requestInit: ApiFetchInit = {
    ...init,
    method,
    headers,
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    requestInit.body = JSON.stringify(body);
  }
  return apiFetch<T>(path, requestInit);
}

export function apiGet<T>(path: GetApiPathWithQuery, init?: ApiFetchInit): Promise<T> {
  return apiFetch<T>(path, init);
}

export function apiDelete<T>(
  path: DeleteApiPathWithQuery,
  body?: unknown,
  init?: ApiFetchInit
): Promise<T> {
  return apiRequestWithBody<T>("DELETE", path, body, init);
}

export function apiPost<T>(
  path: PostApiPathWithQuery,
  body?: unknown,
  init?: ApiFetchInit
): Promise<T> {
  return apiRequestWithBody<T>("POST", path, body, init);
}

export interface SimpleActionResponse {
  success?: boolean;
  message?: string;
  error?: string;
}

export interface TrayNotifyResponse {
  success?: boolean;
  sent?: boolean;
  tray_active?: boolean;
}

export interface RemoteLoginResponse {
  success: boolean;
  token?: string;
}

export function fetchSystemInstanceInfo(): Promise<SystemInstanceInfo> {
  return apiGet<SystemInstanceInfo>("/api/system/instance-info");
}

export function getTrayStatus(): Promise<TrayStatusResponse> {
  return apiGet<TrayStatusResponse>("/api/system/tray-status");
}

export function getWindowMonitors(): Promise<{ monitors: WindowMonitorInfo[] }> {
  return apiGet<{ success?: boolean; monitors: WindowMonitorInfo[] }>(
    "/api/window/monitors"
  );
}

export function fetchRemoteAuthStatus(): Promise<RemoteAuthStatus> {
  return apiGet<RemoteAuthStatus>("/api/remote/auth-status");
}

export async function loginRemotePin(
  pin: string,
  remember = true
): Promise<RemoteLoginResponse> {
  const res = await apiPost<RemoteLoginResponse>("/api/remote/auth", { pin, remember });
  if (res.success && typeof res.token === "string" && res.token.length > 0) {
    setRemoteAuthToken(res.token);
  }
  return res;
}

export async function pairRemoteWithCode(
  code: string,
  remember = true
): Promise<{
  success: boolean;
  token?: string;
  expires_at?: number;
  message?: string;
  error?: string;
}> {
  return apiPost<{
    success: boolean;
    token?: string;
    expires_at?: number;
    message?: string;
    error?: string;
  }>("/api/remote/pair", { code, remember });
}

export async function logoutRemote(): Promise<SimpleActionResponse> {
  try {
    return await apiPost<SimpleActionResponse>("/api/remote/logout");
  } finally {
    setRemoteAuthToken(null);
  }
}

export function fetchAppState(): Promise<AppStatePayload> {
  return apiGet<AppStatePayload>("/api/state");
}

export function pollRealtimeEvents(): Promise<PollEventsPayload> {
  return apiGet<PollEventsPayload>("/api/events/poll");
}

export function fetchSelfUpdateStatus(): Promise<SelfUpdateStatus> {
  return apiGet<SelfUpdateStatus>("/api/system/self-update/status");
}

export function cancelShutdown(): Promise<SimpleActionResponse> {
  return apiPost<SimpleActionResponse>("/api/system/cancel-shutdown");
}

export function exitGab(stopRunningTools: boolean): Promise<SimpleActionResponse> {
  const path =
    `/api/system/exit?stop_running_tools=${stopRunningTools ? "true" : "false"}` as PostApiPathWithQuery;
  return apiPost<SimpleActionResponse>(path);
}

export function notifyTray(kind: string): Promise<TrayNotifyResponse> {
  return apiPost<TrayNotifyResponse>("/api/system/tray-notify", { kind });
}

export function clearTerminalLogs(): Promise<SimpleActionResponse> {
  return apiPost<SimpleActionResponse>("/api/logs/clear");
}

export function stopActiveQueue(): Promise<SimpleActionResponse> {
  return apiPost<SimpleActionResponse>("/api/queues/stop");
}

export function saveQueue(queue: TaskQueueConfig): Promise<SaveQueueResponse> {
  return apiPost<SaveQueueResponse>("/api/queues", queue);
}

export function deleteQueue(queueId: string): Promise<SimpleActionResponse> {
  const path = `/api/queues/${encodeURIComponent(queueId)}` as DeleteApiPath;
  return apiDelete<SimpleActionResponse>(path);
}

export function startQueue(queueId: string): Promise<SimpleActionResponse> {
  const path = `/api/queues/${encodeURIComponent(queueId)}/start` as PostApiPath;
  return apiPost<SimpleActionResponse>(path);
}

export function saveSchedule(schedule: ScheduleItem): Promise<SaveScheduleResponse> {
  return apiPost<SaveScheduleResponse>("/api/schedules", schedule);
}

export function deleteSchedule(scheduleId: string): Promise<DeleteScheduleResponse> {
  const path = `/api/schedules/${encodeURIComponent(scheduleId)}` as DeleteApiPath;
  return apiDelete<DeleteScheduleResponse>(path);
}

export function triggerSchedule(
  scheduleId: string,
  scheduled = false
): Promise<SimpleActionResponse> {
  const base = `/api/schedules/${encodeURIComponent(scheduleId)}/trigger`;
  const path = (
    scheduled ? `${base}?scheduled=true` : base
  ) as PostApiPathWithQuery;
  return apiPost<SimpleActionResponse>(path);
}

export function stopActiveSchedule(scheduleId: string): Promise<SimpleActionResponse> {
  const path = `/api/schedules/${encodeURIComponent(scheduleId)}/stop` as PostApiPath;
  return apiPost<SimpleActionResponse>(path);
}

export function clearAllAnomalies(): Promise<SimpleActionResponse> {
  return apiPost<SimpleActionResponse>("/api/anomalies/clear");
}

export function getHistoryCalendar(
  opts?: GetHistoryCalendarOptions
): Promise<HistoryCalendarResponse> {
  const qs = buildQueryString([
    ["month", opts?.month],
    ["game_id", opts?.gameId],
    ["tool_id", opts?.toolId],
    ["status", opts?.status],
  ]);
  const path = `/api/history/calendar${qs}` as GetApiPathWithQuery;
  return apiGet<HistoryCalendarResponse>(
    path,
    opts?.signal ? { signal: opts.signal } : undefined
  );
}

export function getHistoryCalendarYear(
  opts?: GetHistoryCalendarYearOptions
): Promise<HistoryCalendarYearResponse> {
  const qs = buildQueryString([
    ["year", opts?.year],
    ["game_id", opts?.gameId],
    ["tool_id", opts?.toolId],
    ["status", opts?.status],
  ]);
  const path = `/api/history/calendar/year${qs}` as GetApiPathWithQuery;
  return apiGet<HistoryCalendarYearResponse>(
    path,
    opts?.signal ? { signal: opts.signal } : undefined
  );
}

export function queryHistoryRecords(
  opts?: QueryHistoryOptions
): Promise<HistoryQueryResponse> {
  const qs = buildQueryString([
    ["date", opts?.date],
    ["month", opts?.month],
    ["game_id", opts?.gameId],
    ["tool_id", opts?.toolId],
    ["status", opts?.status],
    ["limit", opts?.limit],
  ]);
  const path = `/api/history${qs}` as GetApiPathWithQuery;
  return apiGet<HistoryQueryResponse>(
    path,
    opts?.signal ? { signal: opts.signal } : undefined
  );
}

export function getHistoryLog(
  runId: string,
  opts?: GetHistoryLogOptions
): Promise<HistoryLogResponse> {
  const qs = buildQueryString([
    ["tail_bytes", opts?.tailBytes],
    ["tail_lines", opts?.tailLines],
    ["full", opts?.full],
  ]);
  const path =
    `/api/history/${encodeURIComponent(runId)}/log${qs}` as GetApiPathWithQuery;
  return apiGet<HistoryLogResponse>(
    path,
    opts?.signal ? { signal: opts.signal } : undefined
  );
}

export function fetchHistoryLog(
  runId: string,
  opts?: GetHistoryLogOptions
): Promise<HistoryLogResponse> {
  return getHistoryLog(runId, opts);
}

export function openHistoryLogFile(runId: string): Promise<SimpleActionResponse> {
  const path = `/api/history/${encodeURIComponent(runId)}/open-file` as PostApiPath;
  return apiPost<SimpleActionResponse>(path);
}

export async function getGameProcesses(
  optsOrRefresh?: GetGameProcessesOptions | boolean,
  positionalSignal?: AbortSignal
): Promise<GameProcessesPayload> {
  const opts: GetGameProcessesOptions =
    typeof optsOrRefresh === "boolean"
      ? { refresh: optsOrRefresh, signal: positionalSignal }
      : (optsOrRefresh ?? {});

  const qs = buildQueryString([["refresh", opts.refresh]]);
  const path = `/api/system/game-processes${qs}` as GetApiPathWithQuery;

  type RawGameProcessesResponse = Partial<GameProcessesPayload> & {
    success?: boolean;
    data?: Partial<GameProcessesPayload>;
    active_count?: number;
    total_memory_mb?: number;
    cached?: boolean;
    stale?: boolean;
    refreshing?: boolean;
    updated_at?: number;
  };
  const res = await apiGet<RawGameProcessesResponse>(
    path,
    opts.signal ? { signal: opts.signal } : undefined
  );
  const data = (res.data ?? res) as Partial<GameProcessesPayload>;
  const summary: Partial<GameProcessesPayload["summary"]> = data.summary ?? {};
  const totalRunning =
    summary.total_running !== undefined
      ? summary.total_running
      : res.active_count ?? 0;
  const totalMemory =
    summary.total_memory_mb !== undefined
      ? summary.total_memory_mb
      : res.total_memory_mb ?? 0;
  return {
    summary: {
      total_running: totalRunning,
      total_memory_mb: totalMemory,
    },
    emulators: data.emulators ?? [],
    games: data.games ?? res.games ?? [],
    tools: data.tools ?? [],
    others: data.others ?? [],
    tool_presence: data.tool_presence ?? res.tool_presence,
    ...(typeof res.cached === "boolean" ? { cached: res.cached } : {}),
    ...(typeof res.stale === "boolean" ? { stale: res.stale } : {}),
    ...(typeof res.refreshing === "boolean"
      ? { refreshing: res.refreshing }
      : {}),
    ...(typeof res.updated_at === "number"
      ? { updated_at: res.updated_at }
      : {}),
  };
}

export function fetchGameProcesses(
  optsOrRefresh?: GetGameProcessesOptions | boolean,
  positionalSignal?: AbortSignal
): Promise<GameProcessesPayload> {
  return getGameProcesses(optsOrRefresh, positionalSignal);
}

export function killManagedProcess(item: GameProcessItem): Promise<SimpleActionResponse> {
  const body = item.is_adb
    ? {
        pid: item.pid,
        name: item.name,
        adb_address: item.adb_address ?? "",
        android_package: item.android_package ?? "",
        emu_dir: item.emu_dir ?? "",
      }
    : { pid: item.pid, name: item.name };
  return apiPost<SimpleActionResponse>("/api/system/kill-process", body);
}

export function killAllGameProcesses(): Promise<SimpleActionResponse> {
  return apiPost<SimpleActionResponse>("/api/system/kill-all-games", {});
}

type QueryValue = string | number | boolean | null | undefined;

function buildQueryString(entries: Array<[string, QueryValue]>): string {
  const search = new URLSearchParams();
  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    const text = String(value);
    if (text.length === 0) continue;
    search.set(key, text);
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

// ---------------------------------------------------------------------------
// Games workspace
// ---------------------------------------------------------------------------

export function saveGame(game: GameEntry): Promise<SaveGameResponse> {
  return apiPost<SaveGameResponse>("/api/games", game);
}

export function deleteGame(
  gameId: string,
  deleteTools = false
): Promise<DeleteGameResponse> {
  const qs = buildQueryString([["delete_tools", deleteTools]]);
  const path = `/api/games/${encodeURIComponent(gameId)}${qs}` as DeleteApiPathWithQuery;
  return apiDelete<DeleteGameResponse>(path);
}

export function launchGame(gameId: string): Promise<LaunchGameResponse> {
  const path = `/api/games/${encodeURIComponent(gameId)}/launch` as PostApiPath;
  return apiPost<LaunchGameResponse>(path);
}

export function getEmulatorPackages(params: {
  emu_dir?: string;
  index?: number;
  adb_address?: string;
}): Promise<EmulatorPackagesResponse> {
  const qs = buildQueryString([
    ["emu_dir", params.emu_dir],
    ["index", params.index],
    ["adb_address", params.adb_address],
  ]);
  const path = `/api/emulators/packages${qs}` as GetApiPathWithQuery;
  return apiGet<EmulatorPackagesResponse>(path);
}

export function probeGameProcesses(params: {
  platform: GamePlatform;
  exec_path?: string;
  emu_dir?: string;
}): Promise<ProbeProcessesResponse> {
  const qs = buildQueryString([
    ["platform", params.platform],
    ["exec_path", params.exec_path],
    ["emu_dir", params.emu_dir],
  ]);
  const path = `/api/games/probe-processes${qs}` as GetApiPathWithQuery;
  return apiGet<ProbeProcessesResponse>(path);
}

export function probePcLaunch(params: {
  exec_path: string;
  process_names?: string;
}): Promise<ProbePcLaunchResponse> {
  const qs = buildQueryString([
    ["exec_path", params.exec_path],
    ["process_names", params.process_names],
  ]);
  const path = `/api/games/probe-pc-launch${qs}` as GetApiPathWithQuery;
  return apiGet<ProbePcLaunchResponse>(path);
}

export function testPcWindow(payload: {
  name?: string;
  game_exec_path: string;
  game_process_names: string[];
  window_control: WindowControlConfig;
}): Promise<TestPcWindowResponse> {
  return apiPost<TestPcWindowResponse>("/api/games/test-pc-window", payload);
}

export function probeEmulatorWindow(params: {
  emu_dir: string;
  index?: number;
  process_names?: string;
}): Promise<ProbeEmulatorWindowResponse> {
  const qs = buildQueryString([
    ["emu_dir", params.emu_dir],
    ["index", params.index],
    ["process_names", params.process_names],
  ]);
  const path = `/api/games/probe-emulator-window${qs}` as GetApiPathWithQuery;
  return apiGet<ProbeEmulatorWindowResponse>(path);
}

export function testEmulatorWindow(payload: {
  name?: string;
  emulator_dir: string;
  emulator_index: number;
  game_process_names: string[];
  window_control: WindowControlConfig;
}): Promise<TestEmulatorWindowResponse> {
  return apiPost<TestEmulatorWindowResponse>(
    "/api/games/test-emulator-window",
    payload
  );
}

function appendRemoteTokenQuery(url: string): string {
  const token = getRemoteAuthToken();
  if (!token) return url;
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}token=${encodeURIComponent(token)}`;
}

export function getGameIconUrl(params: {
  path?: string;
  package?: string;
  emu_dir?: string;
  size?: number;
  v?: string | number;
}): string {
  const qs = buildQueryString([
    ["path", params.path],
    ["package", params.package],
    ["emu_dir", params.emu_dir],
    ["size", params.size ?? 64],
    ["v", params.v],
  ]);
  return appendRemoteTokenQuery(`/api/games/icon${qs}`);
}

// ---------------------------------------------------------------------------
// Tools workspace (ToolEntry entity routes)
// ---------------------------------------------------------------------------

export function listTools(gameId?: string): Promise<ToolsListResponse> {
  const qs = buildQueryString([["game_id", gameId]]);
  const path = `/api/tools${qs}` as GetApiPathWithQuery;
  return apiGet<ToolsListResponse>(path);
}

export function saveTool(
  tool: Partial<ToolEntry> & Pick<ToolEntry, "name">
): Promise<SaveToolResponse> {
  return apiPost<SaveToolResponse>("/api/tools", tool);
}

export function getToolIconUrl(
  toolId: string,
  revision?: string | number,
  size?: number
): string {
  const qs = buildQueryString([
    ["size", size],
    ["v", revision],
  ]);
  return appendRemoteTokenQuery(
    `/api/tools/${encodeURIComponent(toolId)}/icon${qs}`
  );
}

export function deleteTool(toolId: string): Promise<DeleteToolResponse> {
  const path = `/api/tools/${encodeURIComponent(toolId)}` as DeleteApiPath;
  return apiDelete<DeleteToolResponse>(path);
}

export function inspectTool(
  path: string,
  adapterId?: string
): Promise<ToolInspectResponse> {
  const body: { path: string; adapter_id?: string } = { path };
  if (adapterId !== undefined) body.adapter_id = adapterId;
  return apiPost<ToolInspectResponse>("/api/tools/inspect", body);
}

export const inspectToolDir = inspectTool;

export function inspectToolCli(payload: {
  exec_path?: string;
  adapter_id?: string;
  root_dir?: string;
  run_probe?: boolean;
  execution_mode_override?: string;
}): Promise<ToolInspectCliResponse> {
  return apiPost<ToolInspectCliResponse>("/api/tools/inspect-cli", payload);
}

export function discoverLocalTools(gameId?: string): Promise<LocalDiscoveryScanResponse> {
  const qs = buildQueryString([["game_id", gameId]]);
  const path = `/api/tools/local-discovery${qs}` as GetApiPathWithQuery;
  return apiGet<LocalDiscoveryScanResponse>(path);
}

export function checkAllToolsUpdate(): Promise<Record<string, unknown>> {
  return apiPost<Record<string, unknown>>("/api/tools/check-updates");
}

export function checkToolUpdate(toolId: string): Promise<ToolUpdateCheckResponse> {
  const path = `/api/tools/${encodeURIComponent(toolId)}/check-update` as PostApiPath;
  return apiPost<ToolUpdateCheckResponse>(path);
}

export function executeToolUpdate(
  toolId: string
): Promise<ToolUpdateExecuteResponse> {
  const path = `/api/tools/${encodeURIComponent(toolId)}/update` as PostApiPath;
  return apiPost<ToolUpdateExecuteResponse>(path);
}

export function getToolUpdateProgress(
  toolId: string
): Promise<ToolUpdateProgressResponse> {
  const path =
    `/api/tools/${encodeURIComponent(toolId)}/update-progress` as GetApiPath;
  return apiGet<ToolUpdateProgressResponse>(path);
}

export function getLocalDiscoverySummary(): Promise<LocalDiscoverySummary> {
  return apiGet<LocalDiscoverySummary>("/api/tools/local-discovery/summary");
}

export function scanLocalDiscovery(): Promise<LocalDiscoveryScanResponse> {
  return apiGet<LocalDiscoveryScanResponse>("/api/tools/local-discovery/scan");
}

export function inspectDiscoveryCandidate(
  folderName: string,
  adapterId?: string
): Promise<LocalDiscoveryInspectCandidateResponse> {
  const body: { folder_name: string; adapter_id?: string } = {
    folder_name: folderName,
  };
  if (adapterId !== undefined) body.adapter_id = adapterId;
  return apiPost<LocalDiscoveryInspectCandidateResponse>(
    "/api/tools/local-discovery/inspect-candidate",
    body
  );
}

export function importLocalDiscovery(
  items: LocalDiscoveryImportItem[]
): Promise<LocalDiscoveryImportResponse> {
  return apiPost<LocalDiscoveryImportResponse>(
    "/api/tools/local-discovery/import",
    { items }
  );
}

export function openLocalToolsDir(): Promise<
  SimpleActionResponse & { tools_dir?: string }
> {
  return apiPost<SimpleActionResponse & { tools_dir?: string }>(
    "/api/tools/local-discovery/open-dir"
  );
}

export function openLocalToolsFolder(): Promise<unknown> {
  return openLocalToolsDir();
}

// ---------------------------------------------------------------------------
// Processes workspace (ProcessConfig preset routes)
// ---------------------------------------------------------------------------

export function listProcesses(params?: {
  tool_id?: string;
  game_id?: string;
}): Promise<ProcessesListResponse> {
  const qs = buildQueryString([
    ["tool_id", params?.tool_id],
    ["game_id", params?.game_id],
  ]);
  const path = `/api/processes${qs}` as GetApiPathWithQuery;
  return apiGet<ProcessesListResponse>(path);
}

export function saveProcess(
  process: Partial<ProcessConfig> & Pick<ProcessConfig, "tool_id" | "name">
): Promise<SaveProcessResponse> {
  return apiPost<SaveProcessResponse>("/api/processes", process);
}

export function deleteProcess(processId: string): Promise<DeleteProcessResponse> {
  const path = `/api/processes/${encodeURIComponent(processId)}` as DeleteApiPath;
  return apiDelete<DeleteProcessResponse>(path);
}

export function runProcess(
  processId: string,
  body?: {
    override_args?: string;
    use_gui?: boolean;
    force_override_args?: boolean;
    config_override?: Record<string, unknown> | null;
  }
): Promise<SimpleActionResponse> {
  const path = `/api/processes/${encodeURIComponent(processId)}/run` as PostApiPath;
  return apiPost<SimpleActionResponse>(path, body ?? {});
}

export function stopProcess(
  processId: string,
  killGame = true
): Promise<SimpleActionResponse> {
  const qs = buildQueryString([["kill_game", killGame]]);
  const path =
    `/api/processes/${encodeURIComponent(processId)}/stop${qs}` as PostApiPathWithQuery;
  return apiPost<SimpleActionResponse>(path);
}

export function sendProcessStdin(
  processId: string,
  text: string
): Promise<SimpleActionResponse> {
  const path = `/api/processes/${encodeURIComponent(processId)}/stdin` as PostApiPath;
  return apiPost<SimpleActionResponse>(path, { text });
}

export function launchProcessGui(
  processId: string,
  background = false
): Promise<ToolLaunchGuiResponse> {
  const qs = buildQueryString([["background", background]]);
  const path =
    `/api/processes/${encodeURIComponent(processId)}/launch-gui${qs}` as PostApiPathWithQuery;
  return apiPost<ToolLaunchGuiResponse>(path);
}

export function takeoverToolWeb(
  toolId: string,
  autoStart = true
): Promise<WebTakeoverResponse> {
  const qs = buildQueryString([["auto_start", autoStart]]);
  const path =
    `/api/tools/${encodeURIComponent(toolId)}/web-takeover${qs}` as PostApiPathWithQuery;
  return apiPost<WebTakeoverResponse>(path);
}

export function stopToolWebService(
  toolId: string
): Promise<SimpleActionResponse> {
  const path =
    `/api/tools/${encodeURIComponent(toolId)}/stop-web-service` as PostApiPath;
  return apiPost<SimpleActionResponse>(path);
}

export function takeoverProcessWeb(
  processId: string,
  autoStart = true
): Promise<WebTakeoverResponse> {
  const qs = buildQueryString([["auto_start", autoStart]]);
  const path =
    `/api/processes/${encodeURIComponent(processId)}/web-takeover${qs}` as PostApiPathWithQuery;
  return apiPost<WebTakeoverResponse>(path);
}

export function stopProcessWebService(
  processId: string
): Promise<SimpleActionResponse> {
  const path =
    `/api/processes/${encodeURIComponent(processId)}/stop-web-service` as PostApiPath;
  return apiPost<SimpleActionResponse>(path);
}

export function takeoverProcessWindow(
  processId: string,
  action = "focus",
  autoStart = true
): Promise<ToolWindowTakeoverResponse> {
  const qs = buildQueryString([
    ["action", action],
    ["auto_start", autoStart],
  ]);
  const path =
    `/api/processes/${encodeURIComponent(processId)}/window-takeover${qs}` as PostApiPathWithQuery;
  return apiPost<ToolWindowTakeoverResponse>(path);
}

export function getProcessConfigSchema(
  processId: string,
  params?: { instance_id?: string; sequence_key?: string }
): Promise<ToolConfigSchemaResponse> {
  const qs = buildQueryString([
    ["instance_id", params?.instance_id],
    ["sequence_key", params?.sequence_key],
  ]);
  const path =
    `/api/processes/${encodeURIComponent(processId)}/config-schema${qs}` as GetApiPathWithQuery;
  return apiGet<ToolConfigSchemaResponse>(path);
}

export function saveProcessPresetSequence(
  processId: string,
  body: {
    config_override_enabled: boolean;
    instance_id?: string;
    sequence_key?: string;
    tasks: TaskOverrideItem[];
    cli_args?: string;
    gui_args?: string;
  }
): Promise<ProcessConfigPresetResponse> {
  const path =
    `/api/processes/${encodeURIComponent(processId)}/config-preset` as PostApiPath;
  return apiPost<ProcessConfigPresetResponse>(path, body);
}

export function saveProcessBlackboxProfile(
  processId: string,
  relPaths: string[],
  options?: { auxiliary?: boolean }
): Promise<SaveToolBlackboxProfileResponse> {
  const path =
    `/api/processes/${encodeURIComponent(processId)}/blackbox-profile` as PostApiPath;
  return apiPost<SaveToolBlackboxProfileResponse>(path, {
    rel_paths: relPaths,
    ...(options?.auxiliary ? { auxiliary: true } : {}),
  });
}

export function deleteProcessBlackboxProfile(
  processId: string
): Promise<SaveToolBlackboxProfileResponse> {
  const path =
    `/api/processes/${encodeURIComponent(processId)}/blackbox-profile` as DeleteApiPath;
  return apiDelete<SaveToolBlackboxProfileResponse>(path);
}

export function getProcessConfigFile(
  processId: string,
  keyOrQuery: string | { key?: string; path?: string }
): Promise<ToolConfigFileResponse> {
  const query: Array<[string, string | undefined]> =
    typeof keyOrQuery === "string"
      ? [["key", keyOrQuery]]
      : [
          ["key", keyOrQuery.key],
          ["path", keyOrQuery.path],
        ];
  const qs = buildQueryString(query);
  const path =
    `/api/processes/${encodeURIComponent(processId)}/config-file${qs}` as GetApiPathWithQuery;
  return apiGet<ToolConfigFileResponse>(path);
}

export function getProcessConfigSnapshots(
  processId: string
): Promise<ToolSnapshotsResponse> {
  const path =
    `/api/processes/${encodeURIComponent(processId)}/config-snapshot` as GetApiPath;
  return apiGet<ToolSnapshotsResponse>(path);
}

export function restoreProcessConfigSnapshot(
  processId: string,
  snapshotId: string
): Promise<RestoreConfigSnapshotResponse> {
  const path =
    `/api/processes/${encodeURIComponent(processId)}/config-snapshot/${encodeURIComponent(snapshotId)}/restore` as PostApiPath;
  return apiPost<RestoreConfigSnapshotResponse>(path);
}

// ---------------------------------------------------------------------------
// Adapters & native dialog
// ---------------------------------------------------------------------------

export function getAdapters(): Promise<AdaptersListResponse> {
  return apiGet<AdaptersListResponse>("/api/adapters");
}

export function pickDialogPath(payload: {
  mode: "folder" | "file";
  initial_dir?: string;
  title?: string;
  filetypes?: Array<[string, string]>;
}): Promise<DialogPickResponse> {
  return apiPost<DialogPickResponse>("/api/dialog/pick", payload);
}

// ---------------------------------------------------------------------------
// Phase 2C: Global Settings, Self-Update, Remote Access & Adapter Center
// ---------------------------------------------------------------------------

export function saveGlobalSettings(
  settings: GlobalPresetSettings
): Promise<SaveSettingsResponse> {
  return apiPost<SaveSettingsResponse>("/api/settings", settings);
}

export function checkSelfUpdate(
  force = true
): Promise<SelfUpdateCheckResponse> {
  const qs = buildQueryString([["force", force]]);
  const path =
    `/api/system/self-update/check${qs}` as GetApiPathWithQuery;
  return apiGet<SelfUpdateCheckResponse>(path);
}

export function applySelfUpdate(): Promise<SimpleActionResponse> {
  return apiPost<SimpleActionResponse>("/api/system/self-update/apply");
}

export function exitApp(
  stopRunningTools = false
): Promise<SimpleActionResponse> {
  return exitGab(stopRunningTools);
}

export function openExternalUrl(url: string): Promise<SimpleActionResponse> {
  return apiPost<SimpleActionResponse>("/api/system/open-url", { url });
}

export function getRemoteInfo(): Promise<RemoteInfoResponse> {
  return apiGet<RemoteInfoResponse>("/api/remote/info");
}

export function saveRemoteConfig(
  payload: RemoteConfigPayload
): Promise<RemoteInfoResponse> {
  return apiPost<RemoteInfoResponse>("/api/remote/config", payload);
}

export function generateRemotePin(): Promise<RemoteInfoResponse> {
  return apiPost<RemoteInfoResponse>("/api/remote/generate-pin");
}

export function createRemotePairingQr(payload: {
  base_url: string;
  with_pairing_code: boolean;
}): Promise<RemotePairingQrResponse> {
  return apiPost<RemotePairingQrResponse>(
    "/api/remote/pairing-qr",
    payload
  );
}

export function allowRemoteFirewall(): Promise<SimpleActionResponse> {
  return apiPost<SimpleActionResponse>("/api/remote/firewall-allow");
}

export function restartRemoteServer(): Promise<SimpleActionResponse> {
  return apiPost<SimpleActionResponse>("/api/remote/restart-server");
}

export function restartGabBackend(): Promise<unknown> {
  return restartRemoteServer();
}

export function getAdapterDetail(
  adapterId: string
): Promise<AdapterDetailResponse> {
  const path =
    `/api/adapters/${encodeURIComponent(adapterId)}` as GetApiPath;
  return apiGet<AdapterDetailResponse>(path);
}

export function saveAdapterYaml(
  adapterId: string,
  rawYaml: string
): Promise<AdapterSaveResponse> {
  const path =
    `/api/adapters/${encodeURIComponent(adapterId)}` as PostApiPath;
  return apiPost<AdapterSaveResponse>(path, { raw_yaml: rawYaml });
}

export function deleteAdapter(
  adapterId: string
): Promise<AdapterDeleteResponse> {
  const path =
    `/api/adapters/${encodeURIComponent(adapterId)}` as DeleteApiPath;
  return apiDelete<AdapterDeleteResponse>(path);
}

export function createAdapterDraft(payload: {
  adapter_id: string;
  name?: string;
  description?: string;
  root_dir?: string;
}): Promise<AdapterDraftResponse> {
  return apiPost<AdapterDraftResponse>("/api/adapters/draft", payload);
}

export function testAdapter(
  adapterId: string,
  payload: { root_dir: string; raw_yaml?: string }
): Promise<AdapterTestResponse> {
  const path =
    `/api/adapters/${encodeURIComponent(adapterId)}/test` as PostApiPath;
  return apiPost<AdapterTestResponse>(path, payload);
}
