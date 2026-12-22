import type { paths } from "./schema.js";

export interface SystemInstanceInfo {
  pid: number;
  base_dir: string;
  is_admin: boolean;
  web_exists: boolean;
  running_tools_count: number;
  queue_running: boolean;
}

export interface RemoteAuthStatus {
  is_local: boolean;
  auth_required: boolean;
  authenticated: boolean;
  remote_enabled: boolean;
}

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

/**
 * Same-origin JSON fetch wrapper for the GAB FastAPI backend.
 * Always attaches `credentials: "same-origin"` and surfaces FastAPI `detail`
 * messages through a typed `ApiError`.
 */
export async function apiFetch<T>(path: string, init: ApiFetchInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...init.headers,
  };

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

export function apiGet<T>(path: GetApiPath, init?: ApiFetchInit): Promise<T> {
  return apiFetch<T>(path, init);
}

export function fetchSystemInstanceInfo(): Promise<SystemInstanceInfo> {
  return apiGet<SystemInstanceInfo>("/api/system/instance-info");
}

export function fetchRemoteAuthStatus(): Promise<RemoteAuthStatus> {
  return apiGet<RemoteAuthStatus>("/api/remote/auth-status");
}
