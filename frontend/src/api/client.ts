import type { paths } from "./schema.js";
import type {
  AppStatePayload,
  DeleteScheduleResponse,
  GameProcessItem,
  GameProcessesPayload,
  HistoryLogResponse,
  PollEventsPayload,
  RemoteAuthStatus,
  SaveQueueResponse,
  SaveScheduleResponse,
  ScheduleItem,
  SelfUpdateStatus,
  SystemInstanceInfo,
  TaskQueueConfig,
} from "./types.js";

export type {
  AppStatePayload,
  DeleteScheduleResponse,
  GameProcessItem,
  GameProcessesPayload,
  HistoryLogResponse,
  PollEventsPayload,
  RemoteAuthStatus,
  SaveQueueResponse,
  SaveScheduleResponse,
  ScheduleItem,
  SelfUpdateStatus,
  SystemInstanceInfo,
  TaskQueueConfig,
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

export function apiGet<T>(path: GetApiPath, init?: ApiFetchInit): Promise<T> {
  return apiFetch<T>(path, init);
}

export function apiDelete<T>(
  path: DeleteApiPath,
  body?: unknown,
  init?: ApiFetchInit
): Promise<T> {
  const headers: Record<string, string> = { ...(init?.headers ?? {}) };
  const requestInit: ApiFetchInit = {
    ...init,
    method: "DELETE",
    headers,
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    requestInit.body = JSON.stringify(body);
  }
  return apiFetch<T>(path, requestInit);
}

export function apiPost<T>(
  path: PostApiPathWithQuery,
  body?: unknown,
  init?: ApiFetchInit
): Promise<T> {
  const headers: Record<string, string> = { ...(init?.headers ?? {}) };
  const requestInit: ApiFetchInit = {
    ...init,
    method: "POST",
    headers,
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    requestInit.body = JSON.stringify(body);
  }
  return apiFetch<T>(path, requestInit);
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

export function sendToolStdin(toolId: string, text: string): Promise<SimpleActionResponse> {
  const path = `/api/tools/${encodeURIComponent(toolId)}/stdin` as PostApiPath;
  return apiPost<SimpleActionResponse>(path, { text });
}

export function stopToolTask(
  toolId: string,
  killGame = true
): Promise<SimpleActionResponse> {
  const path =
    `/api/tools/${encodeURIComponent(toolId)}/stop?kill_game=${killGame ? "true" : "false"}` as PostApiPathWithQuery;
  return apiPost<SimpleActionResponse>(path);
}

export function stopActiveQueue(): Promise<SimpleActionResponse> {
  return apiPost<SimpleActionResponse>("/api/queues/stop");
}

export function saveQueue(queue: TaskQueueConfig): Promise<SaveQueueResponse> {
  return apiPost<SaveQueueResponse>("/api/queues", queue);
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

export function fetchHistoryLog(runId: string): Promise<HistoryLogResponse> {
  const path = `/api/history/${encodeURIComponent(runId)}/log` as GetApiPath;
  return apiGet<HistoryLogResponse>(path);
}

export function openHistoryLogFile(runId: string): Promise<SimpleActionResponse> {
  const path = `/api/history/${encodeURIComponent(runId)}/open-file` as PostApiPath;
  return apiPost<SimpleActionResponse>(path);
}

export async function fetchGameProcesses(): Promise<GameProcessesPayload> {
  const res = await apiGet<{ success?: boolean; data: GameProcessesPayload }>(
    "/api/system/game-processes"
  );
  return res.data;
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
