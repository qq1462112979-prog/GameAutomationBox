import type { paths } from "./schema.js";
import type {
  AdapterCatalogInstallResponse,
  AdapterCatalogResponse,
  AdapterCatalogUninstallResponse,
  AdapterDeleteResponse,
  AdapterDetailResponse,
  AdapterDraftResponse,
  AdapterSaveResponse,
  AdaptersListResponse,
  AdapterTestResponse,
  AppStatePayload,
  DailyReportTriggerResponse,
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
  HistorySyncManifestResponse,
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
  RemoteDevicesResponse,
  RemoteFirewallActionResponse,
  RemoteHandshakeResponse,
  RemoteInfoResponse,
  RemoteInboxResponse,
  RemotePairingQrResponse,
  RestartServerResponse,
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
  ToolInstallCancelResponse,
  ToolInstallPreviewResponse,
  ToolInstallStartRequest,
  ToolInstallStartResponse,
  ToolInstallTaskSnapshot,
  ToolLaunchGuiResponse,
  ToolSnapshotsResponse,
  ToolUpdateCancelResponse,
  ToolUpdateCheckResponse,
  ToolUpdateExecuteResponse,
  ToolUpdateProgressResponse,
  ToolUpdateTasksResponse,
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
  DailyReportAbnormalItem,
  DailyReportGameBreakdown,
  DailyReportPayload,
  DailyReportTriggerResponse,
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
  HistorySyncManifestMonth,
  HistorySyncManifestResponse,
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
  CustomRemoteEndpointItem,
  RemoteAuthStatus,
  RemoteConfigPayload,
  RemoteDeviceSession,
  RemoteDevicesResponse,
  RemoteEndpointItem,
  RemoteHandshakeResponse,
  RemoteInfoResponse,
  RemoteInboxItem,
  RemoteInboxItemKind,
  RemoteInboxResponse,
  RemoteInboxSeverity,
  RemoteLanInterfaceItem,
  RemotePairingQrResponse,
  RestartServerResponse,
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
  ToolInstallCancelResponse,
  ToolInstallPreviewResponse,
  ToolInstallStartRequest,
  ToolInstallStartResponse,
  ToolInstallTaskSnapshot,
  ToolLaunchGuiResponse,
  ToolSnapshotsResponse,
  ToolUpdateCancelResponse,
  ToolUpdateCheckResponse,
  ToolUpdateExecuteResponse,
  ToolUpdateProgressResponse,
  ToolUpdateTasksResponse,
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
const REMOTE_BASE_URL_STORAGE_KEY = "gab_remote_base_url";

let authToken: string | null = null;
let tokenInitialized = false;
let apiBaseUrl: string = "";
let baseUrlInitialized = false;
let unauthorizedHandler: (() => void) | null = null;
let apiEndpointRevision = 0;
const apiEndpointRevisionListeners = new Set<() => void>();

function bumpApiEndpointRevision(): void {
  apiEndpointRevision += 1;
  for (const listener of apiEndpointRevisionListeners) {
    try {
      listener();
    } catch {
      // Isolate subscriber failures so one listener cannot block others.
    }
  }
}

/** Monotonic revision incremented whenever the remote API base URL or auth token changes. */
export function getApiEndpointRevision(): number {
  return apiEndpointRevision;
}

/** Subscribe to endpoint/auth changes for `useSyncExternalStore` consumers (e.g. icon URLs). */
export function subscribeApiEndpointRevision(listener: () => void): () => void {
  apiEndpointRevisionListeners.add(listener);
  return () => {
    apiEndpointRevisionListeners.delete(listener);
  };
}

/** Resolves an API path against the explicit remote base URL when configured. */
export function resolveApiUrl(path: string): string {
  const base = getApiBaseUrl();
  const isAbsolute = /^https?:\/\//i.test(path);
  return isAbsolute || !base ? path : `${base}${path}`;
}

function readStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const sess = window.sessionStorage.getItem(REMOTE_TOKEN_STORAGE_KEY);
    if (sess && sess.trim()) return sess.trim();
  } catch {
    // sessionStorage unavailable
  }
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

/** Returns optional explicit remote API base URL (empty string = same-origin). Reserved for standalone mobile shells. */
export function getApiBaseUrl(): string {
  if (!baseUrlInitialized) {
    baseUrlInitialized = true;
    if (typeof window !== "undefined") {
      try {
        const stored = window.localStorage.getItem(REMOTE_BASE_URL_STORAGE_KEY);
        if (stored && stored.trim()) {
          apiBaseUrl = stored.trim().replace(/\/+$/, "");
        }
      } catch {
        // ignore
      }
    }
  }
  return apiBaseUrl;
}

/** Sets or clears explicit remote API base URL for standalone Tauri Mobile / Capacitor clients. */
export function setApiBaseUrl(baseUrl: string | null): void {
  baseUrlInitialized = true;
  const clean = (baseUrl ?? "").trim().replace(/\/+$/, "");
  apiBaseUrl = clean;
  bumpApiEndpointRevision();
  if (typeof window === "undefined") return;
  try {
    if (clean) {
      window.localStorage.setItem(REMOTE_BASE_URL_STORAGE_KEY, clean);
    } else {
      window.localStorage.removeItem(REMOTE_BASE_URL_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

/** Returns the current remote access token (sessionStorage or localStorage). */
export function getRemoteAuthToken(): string | null {
  ensureTokenLoaded();
  return authToken;
}

/**
 * Stores or clears the remote access token used for `Authorization: Bearer` / `X-GAB-Token` and WS frame auth.
 * When `remember === false`, persists only to `sessionStorage` and clears `localStorage`.
 */
export function setRemoteAuthToken(
  token: string | null,
  options: { remember?: boolean } = {}
): void {
  tokenInitialized = true;
  const clean = token && token.trim() ? token.trim() : null;
  const remember = options.remember !== false;
  authToken = clean;
  bumpApiEndpointRevision();
  if (typeof window === "undefined") return;
  try {
    if (clean) {
      if (remember) {
        window.localStorage.setItem(REMOTE_TOKEN_STORAGE_KEY, clean);
        window.sessionStorage.removeItem(REMOTE_TOKEN_STORAGE_KEY);
      } else {
        window.sessionStorage.setItem(REMOTE_TOKEN_STORAGE_KEY, clean);
        window.localStorage.removeItem(REMOTE_TOKEN_STORAGE_KEY);
      }
    } else {
      window.localStorage.removeItem(REMOTE_TOKEN_STORAGE_KEY);
      window.sessionStorage.removeItem(REMOTE_TOKEN_STORAGE_KEY);
    }
  } catch {
    // storage unavailable: keep the in-memory token only.
  }
}

/**
 * Registers a global callback invoked whenever an API request returns HTTP 401.
 * Used by the realtime store to open an in-app unlock modal without redirecting to `/m`.
 */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

const REMOTE_DEVICE_ID_STORAGE_KEY = "gab_remote_device_id";
let cachedRemoteDeviceId: string | null = null;

function getOrCreateRemoteDeviceId(): string {
  if (cachedRemoteDeviceId) return cachedRemoteDeviceId;
  try {
    const existing = window.localStorage.getItem(REMOTE_DEVICE_ID_STORAGE_KEY)?.trim();
    if (existing && /^[a-zA-Z0-9_-]{6,40}$/.test(existing)) {
      cachedRemoteDeviceId = existing;
      return existing;
    }
  } catch {
    // Storage unavailable (private mode / test env).
  }
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  const generated = `dev_${rand}`;
  cachedRemoteDeviceId = generated;
  try {
    window.localStorage.setItem(REMOTE_DEVICE_ID_STORAGE_KEY, generated);
  } catch {
    // Ignore storage write failure.
  }
  return generated;
}

export interface ClientIdentityMeta {
  clientType?: string;
  deviceName?: string;
  appVersion?: string;
}

let clientIdentityOverride: ClientIdentityMeta | null = null;

/** Sets or clears standalone mobile client identity metadata (never persisted in browser storage). */
export function setClientIdentityOverride(meta: ClientIdentityMeta | null): void {
  if (!meta) {
    clientIdentityOverride = null;
    return;
  }
  clientIdentityOverride = {
    ...(meta.clientType ? { clientType: meta.clientType } : {}),
    ...(meta.deviceName ? { deviceName: meta.deviceName } : {}),
    ...(meta.appVersion ? { appVersion: meta.appVersion } : {}),
  };
}

export function getClientIdentityOverride(): ClientIdentityMeta | null {
  return clientIdentityOverride ? { ...clientIdentityOverride } : null;
}

/**
 * Returns non-sensitive client identity fields for WebSocket handshakes
 * (browsers/WebViews cannot attach custom X-GAB-* headers to WebSocket upgrades).
 * Never includes auth tokens.
 */
export function getRemoteClientWsMeta(): {
  deviceId: string;
  clientType: string;
  deviceName?: string;
  appVersion?: string;
} | null {
  if (typeof window === "undefined") return null;
  const deviceId = getOrCreateRemoteDeviceId();
  const clientType = detectClientTypeHeader();
  const deviceName = clientIdentityOverride?.deviceName?.trim() || undefined;
  const appVersion = clientIdentityOverride?.appVersion?.trim() || undefined;
  return {
    deviceId,
    clientType,
    ...(deviceName ? { deviceName } : {}),
    ...(appVersion ? { appVersion } : {}),
  };
}

function detectClientTypeHeader(): string {
  const overrideType = clientIdentityOverride?.clientType?.trim();
  if (overrideType) return overrideType;
  if (typeof window === "undefined") return "web_desktop";
  const pathname = window.location.pathname || "";
  if (pathname === "/m" || pathname.startsWith("/m/") || pathname.startsWith("/mobile")) {
    return "mobile_pwa";
  }
  return "web_desktop";
}

/** Fetch header values must be ISO-8859-1; percent-encode non-ASCII safely while keeping ASCII names clean. */
function toHeaderSafeValue(raw: string): string {
  const cleaned = raw.replace(/[\r\n]+/g, " ").trim();
  if (!cleaned) return "";
  if (/^[\x20-\x7E]+$/.test(cleaned)) return cleaned;
  try {
    return encodeURIComponent(cleaned);
  } catch {
    return cleaned.replace(/[^\x20-\x7E]+/g, "").trim();
  }
}

interface RemoteClientMeta {
  device_name?: string;
  client_type?: string;
  app_version?: string;
  device_id?: string;
}

function buildRemoteClientMeta(clientMeta?: RemoteClientMeta): RemoteClientMeta {
  const override = clientIdentityOverride;
  const merged: RemoteClientMeta = {};
  if (override?.clientType?.trim()) merged.client_type = override.clientType.trim();
  if (override?.deviceName?.trim()) merged.device_name = override.deviceName.trim();
  if (override?.appVersion?.trim()) merged.app_version = override.appVersion.trim();
  if (clientMeta) {
    for (const key of ["device_name", "client_type", "app_version", "device_id"] as const) {
      const value = clientMeta[key];
      if (value !== undefined) merged[key] = value;
    }
  }
  return merged;
}

/**
 * JSON fetch wrapper for the GAB FastAPI backend.
 * Supports same-origin mode and explicit remote `baseUrl` mode (for Tauri Mobile / Capacitor).
 */
export async function apiFetch<T>(path: string, init: ApiFetchInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...init.headers,
  };

  const lowerKeys = Object.keys(headers).map((key) => key.toLowerCase());
  const token = getRemoteAuthToken();
  if (token) {
    if (!lowerKeys.includes("x-gab-token")) {
      headers["X-GAB-Token"] = token;
    }
    if (!lowerKeys.includes("authorization")) {
      headers["Authorization"] = `Bearer ${token}`;
    }
  }
  if (typeof window !== "undefined") {
    if (!lowerKeys.includes("x-gab-device-id")) {
      headers["X-GAB-Device-Id"] = getOrCreateRemoteDeviceId();
    }
    if (!lowerKeys.includes("x-gab-client-type")) {
      headers["X-GAB-Client-Type"] = detectClientTypeHeader();
    }
  }
  const identityOverride = clientIdentityOverride;
  if (identityOverride?.deviceName && !lowerKeys.includes("x-gab-device-name")) {
    const safeName = toHeaderSafeValue(identityOverride.deviceName);
    if (safeName) headers["X-GAB-Device-Name"] = safeName;
  }
  if (identityOverride?.appVersion && !lowerKeys.includes("x-gab-app-version")) {
    const safeVersion = toHeaderSafeValue(identityOverride.appVersion);
    if (safeVersion) headers["X-GAB-App-Version"] = safeVersion;
  }

  const base = getApiBaseUrl();
  const isAbsolute = /^https?:\/\//i.test(path);
  const resolvedUrl = resolveApiUrl(path);

  let response: Response;
  try {
    response = await fetch(resolvedUrl, {
      ...init,
      credentials: base && !isAbsolute ? "include" : "same-origin",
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
  device_id?: string;
  expires_at?: number;
  server_id?: string;
  server_name?: string;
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

export function fetchRemoteHandshake(): Promise<RemoteHandshakeResponse> {
  return apiGet<RemoteHandshakeResponse>("/api/remote/handshake");
}

/**
 * Directly probes a candidate endpoint's public handshake endpoint with a hard
 * timeout. Never mutates global `baseUrl` and omits cookies/credentials.
 */
export async function probeRemoteHandshakeAt(
  baseUrl: string,
  timeoutMs = 2500
): Promise<RemoteHandshakeResponse> {
  const trimmed = (baseUrl || "").trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new ApiError("缺少探测地址", 0);
  }
  const resolvedBase = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  let response: Response;
  try {
    response = await fetch(`${resolvedBase}/api/remote/handshake`, {
      method: "GET",
      credentials: "omit",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
  } catch (cause) {
    const isAbort =
      (cause instanceof DOMException && cause.name === "AbortError") ||
      (typeof cause === "object" &&
        cause !== null &&
        "name" in cause &&
        (cause as { name?: unknown }).name === "AbortError");
    const message = isAbort
      ? `连接探测超时 (${timeoutMs}ms)`
      : cause instanceof Error
        ? cause.message
        : "网络探测失败";
    throw new ApiError(message, 0);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    throw new ApiError(`HTTP ${response.status} ${response.statusText}`.trim(), response.status);
  }
  return (await response.json()) as RemoteHandshakeResponse;
}

export function fetchRemoteInbox(params?: {
  sinceSeq?: number;
  limit?: number;
  kind?: string;
  signal?: AbortSignal;
}): Promise<RemoteInboxResponse> {
  const qs = buildQueryString([
    ["since_seq", params?.sinceSeq],
    ["limit", params?.limit],
    ["kind", params?.kind],
  ]);
  const path = `/api/remote/inbox${qs}` as GetApiPathWithQuery;
  return apiGet<RemoteInboxResponse>(
    path,
    params?.signal ? { signal: params.signal } : undefined
  );
}

export function triggerDailyReport(payload?: {
  date?: string;
  force?: boolean;
}): Promise<DailyReportTriggerResponse> {
  return apiPost<DailyReportTriggerResponse>(
    "/api/remote/inbox/daily-report",
    payload ?? { force: true }
  );
}

export function getHistorySyncManifest(
  signal?: AbortSignal
): Promise<HistorySyncManifestResponse> {
  return apiGet<HistorySyncManifestResponse>(
    "/api/history/sync-manifest",
    signal ? { signal } : undefined
  );
}

export function fetchRemoteAuthStatus(): Promise<RemoteAuthStatus> {
  return apiGet<RemoteAuthStatus>("/api/remote/auth-status");
}

export async function loginRemotePin(
  pin: string,
  remember = true,
  clientMeta?: { device_name?: string; client_type?: string; app_version?: string; device_id?: string }
): Promise<RemoteLoginResponse> {
  const res = await apiPost<RemoteLoginResponse>("/api/remote/auth", {
    pin,
    remember,
    ...buildRemoteClientMeta(clientMeta),
  });
  if (res.success && typeof res.token === "string" && res.token.length > 0) {
    setRemoteAuthToken(res.token, { remember });
  }
  return res;
}

export async function pairRemoteWithCode(
  code: string,
  remember = true,
  clientMeta?: { device_name?: string; client_type?: string; app_version?: string; device_id?: string }
): Promise<{
  success: boolean;
  token?: string;
  device_id?: string;
  expires_at?: number;
  server_id?: string;
  server_name?: string;
  message?: string;
  error?: string;
}> {
  const res = await apiPost<{
    success: boolean;
    token?: string;
    device_id?: string;
    expires_at?: number;
    server_id?: string;
    server_name?: string;
    message?: string;
    error?: string;
  }>("/api/remote/pair", { code, remember, ...buildRemoteClientMeta(clientMeta) });
  if (res.success && typeof res.token === "string" && res.token.length > 0) {
    setRemoteAuthToken(res.token, { remember });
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
  return appendRemoteTokenQuery(resolveApiUrl(`/api/games/icon${qs}`));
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
    resolveApiUrl(`/api/tools/${encodeURIComponent(toolId)}/icon${qs}`)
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

export function cancelToolUpdate(
  toolId: string
): Promise<ToolUpdateCancelResponse> {
  const path =
    `/api/tools/${encodeURIComponent(toolId)}/update/cancel` as PostApiPath;
  return apiPost<ToolUpdateCancelResponse>(path);
}

export function listActiveToolUpdateTasks(): Promise<ToolUpdateTasksResponse> {
  return apiGet<ToolUpdateTasksResponse>("/api/tools/update-tasks");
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

export function launchToolGui(
  toolId: string,
  background = false
): Promise<ToolLaunchGuiResponse> {
  const qs = buildQueryString([["background", background]]);
  const path =
    `/api/tools/${encodeURIComponent(toolId)}/launch-gui${qs}` as PostApiPathWithQuery;
  return apiPost<ToolLaunchGuiResponse>(path);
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

export function getRemoteInfo(options?: {
  refresh?: boolean;
  signal?: AbortSignal;
}): Promise<RemoteInfoResponse> {
  const path = (
    options?.refresh ? "/api/remote/info?refresh=true" : "/api/remote/info"
  ) as GetApiPathWithQuery;
  return apiGet<RemoteInfoResponse>(
    path,
    options?.signal ? { signal: options.signal } : undefined,
  );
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
  base_url?: string;
  with_pairing_code: boolean;
  mode?: "pwa" | "app";
}): Promise<RemotePairingQrResponse> {
  return apiPost<RemotePairingQrResponse>(
    "/api/remote/pairing-qr",
    payload
  );
}

export function getRemoteDevices(): Promise<RemoteDevicesResponse> {
  return apiGet<RemoteDevicesResponse>("/api/remote/devices");
}

export function revokeRemoteDevice(
  deviceId: string
): Promise<RemoteDevicesResponse> {
  const path =
    `/api/remote/devices/${encodeURIComponent(deviceId)}` as DeleteApiPath;
  return apiDelete<RemoteDevicesResponse>(path);
}

export function revokeAllRemoteDevices(
  keepCurrent = false
): Promise<RemoteDevicesResponse> {
  return apiPost<RemoteDevicesResponse>("/api/remote/devices/revoke-all", {
    keep_current: keepCurrent,
  });
}

export function allowRemoteFirewall(payload?: {
  port?: number;
  cleanup_stale?: boolean;
}): Promise<RemoteFirewallActionResponse> {
  return apiPost<RemoteFirewallActionResponse>(
    "/api/remote/firewall-allow",
    payload,
  );
}

export function revokeRemoteFirewall(): Promise<RemoteFirewallActionResponse> {
  return apiPost<RemoteFirewallActionResponse>("/api/remote/firewall-revoke");
}

export function restartRemoteServer(): Promise<RestartServerResponse> {
  return apiPost<RestartServerResponse>("/api/remote/restart-server");
}

export function restartGabBackend(): Promise<RestartServerResponse> {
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

export function listAdapterCatalog(
  refresh = false
): Promise<AdapterCatalogResponse> {
  const path = (
    refresh ? "/api/adapters/catalog?refresh=true" : "/api/adapters/catalog"
  ) as GetApiPath;
  return apiGet<AdapterCatalogResponse>(path);
}

export function installCatalogAdapter(
  adapterId: string,
  refresh = false
): Promise<AdapterCatalogInstallResponse> {
  const base = `/api/adapters/catalog/${encodeURIComponent(adapterId)}/install`;
  const path = (refresh ? `${base}?refresh=true` : base) as PostApiPath;
  return apiPost<AdapterCatalogInstallResponse>(path);
}

export function uninstallCatalogAdapter(
  adapterId: string
): Promise<AdapterCatalogUninstallResponse> {
  const path =
    `/api/adapters/catalog/${encodeURIComponent(adapterId)}` as DeleteApiPath;
  return apiDelete<AdapterCatalogUninstallResponse>(path);
}

export function previewUpstreamToolInstall(
  adapterId: string,
  refresh = false
): Promise<ToolInstallPreviewResponse> {
  const qs = new URLSearchParams({ adapter_id: adapterId });
  if (refresh) qs.set("refresh", "true");
  return apiGet<ToolInstallPreviewResponse>(
    `/api/tools/install/preview?${qs.toString()}` as GetApiPath,
  );
}

export function startUpstreamToolInstall(
  payload: ToolInstallStartRequest
): Promise<ToolInstallStartResponse> {
  return apiPost<ToolInstallStartResponse>(
    "/api/tools/install" as PostApiPath,
    payload,
  );
}

export function getUpstreamToolInstallStatus(
  installId: string
): Promise<ToolInstallTaskSnapshot> {
  const path =
    `/api/tools/install/${encodeURIComponent(installId)}` as GetApiPath;
  return apiGet<ToolInstallTaskSnapshot>(path);
}

export function listActiveToolInstallTasks(): Promise<{
  success: boolean;
  tasks: Record<string, ToolInstallTaskSnapshot>;
}> {
  return apiGet<{
    success: boolean;
    tasks: Record<string, ToolInstallTaskSnapshot>;
  }>("/api/tools/install-tasks" as GetApiPath);
}

export function cancelUpstreamToolInstall(
  installId: string
): Promise<ToolInstallCancelResponse> {
  const path =
    `/api/tools/install/${encodeURIComponent(installId)}/cancel` as PostApiPath;
  return apiPost<ToolInstallCancelResponse>(path);
}
