import type {
  AuthStatusResponse,
  FullStateResponse,
  PollEventsResponse,
  ScheduleItem,
  TaskQueueConfig,
  ToolConfig,
} from "@/types/gab";

export class ApiError extends Error {
  status: number;
  authRequired: boolean;

  constructor(message: string, status: number, authRequired = false) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.authRequired = authRequired;
  }
}

export async function apiFetch<T>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (
    options.body &&
    typeof options.body === "string" &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: "include",
  });

  if (!res.ok) {
    let detail = `请求失败 (${res.status})`;
    let authRequired = res.status === 401;
    try {
      const errBody = (await res.json()) as {
        detail?: string;
        auth_required?: boolean;
      };
      if (errBody.detail) detail = errBody.detail;
      if (errBody.auth_required) authRequired = true;
    } catch {
      // 忽略非 JSON 错误体
    }
    throw new ApiError(detail, res.status, authRequired);
  }

  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

export const gabApi = {
  getState: () => apiFetch<FullStateResponse>("/api/state"),
  pollEvents: () => apiFetch<PollEventsResponse>("/api/events/poll"),

  getAuthStatus: () => apiFetch<AuthStatusResponse>("/api/remote/auth-status"),
  verifyPin: (pin_code: string) =>
    apiFetch<{ success: boolean; message?: string }>("/api/remote/auth", {
      method: "POST",
      body: JSON.stringify({ pin_code }),
    }),
  pairWithCode: (code: string) =>
    apiFetch<{ success: boolean; message?: string }>("/api/remote/pair", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  logoutRemote: () =>
    apiFetch<{ success: boolean }>("/api/remote/logout", { method: "POST" }),

  runTool: (
    toolId: string,
    payload: { override_args?: string; use_gui?: boolean; dry_run?: boolean } = {},
  ) =>
    apiFetch<{ success: boolean; message?: string }>(`/api/tools/${toolId}/run`, {
      method: "POST",
      body: JSON.stringify({
        override_args: payload.override_args ?? "",
        use_gui: payload.use_gui ?? false,
        dry_run: payload.dry_run ?? false,
      }),
    }),

  stopTool: (toolId: string) =>
    apiFetch<{ success: boolean }>(`/api/tools/${toolId}/stop`, {
      method: "POST",
    }),

  runQueue: (queueId: string) =>
    apiFetch<{ success: boolean }>(`/api/queues/${queueId}/start`, {
      method: "POST",
    }),

  stopQueue: () =>
    apiFetch<{ success: boolean }>("/api/queues/stop", {
      method: "POST",
    }),

  launchGame: (gameId: string) =>
    apiFetch<{ success: boolean; message?: string }>(`/api/games/${gameId}/launch`, {
      method: "POST",
    }),

  launchToolGui: (toolId: string) =>
    apiFetch<{ success: boolean; message?: string }>(`/api/tools/${toolId}/launch-gui`, {
      method: "POST",
    }),

  sendToolStdin: (toolId: string, text: string) =>
    apiFetch<{ success: boolean }>(`/api/tools/${toolId}/stdin`, {
      method: "POST",
      body: JSON.stringify({ text }),
    }),

  clearServerLogs: () =>
    apiFetch<{ success: boolean }>("/api/logs/clear", {
      method: "POST",
    }),

  windowMinimize: () =>
    apiFetch<{ success: boolean }>("/api/window/minimize", { method: "POST" }),
  windowMaximize: () =>
    apiFetch<{ success: boolean }>("/api/window/maximize", { method: "POST" }),
  windowClose: () =>
    apiFetch<{ success: boolean }>("/api/window/close", { method: "POST" }),

  cancelShutdown: () =>
    apiFetch<{ success: boolean }>("/api/system/cancel-shutdown", {
      method: "POST",
    }),

  pickDialog: (payload: {
    mode?: "folder" | "file";
    initial_dir?: string;
    title?: string;
    filetypes?: string[][];
  }) =>
    apiFetch<{ success: boolean; path: string; error?: string }>("/api/dialog/pick", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  saveTool: (tool: ToolConfig) =>
    apiFetch<{ success: boolean; tool: ToolConfig }>("/api/tools", {
      method: "POST",
      body: JSON.stringify(tool),
    }),

  deleteTool: (toolId: string) =>
    apiFetch<{ success: boolean }>(`/api/tools/${toolId}`, {
      method: "DELETE",
    }),

  saveQueue: (queue: TaskQueueConfig) =>
    apiFetch<{ success: boolean; queue: TaskQueueConfig }>("/api/queues", {
      method: "POST",
      body: JSON.stringify(queue),
    }),

  saveSchedule: (item: ScheduleItem) =>
    apiFetch<{ success: boolean; schedule: ScheduleItem }>("/api/schedules", {
      method: "POST",
      body: JSON.stringify(item),
    }),

  deleteSchedule: (schedId: string) =>
    apiFetch<{ success: boolean }>(`/api/schedules/${schedId}`, {
      method: "DELETE",
    }),

  syncScheduleWindows: (schedId: string) =>
    apiFetch<{ success: boolean; message?: string }>(
      `/api/schedules/${schedId}/sync-windows`,
      { method: "POST" },
    ),

  unsyncScheduleWindows: (schedId: string) =>
    apiFetch<{ success: boolean; message?: string }>(
      `/api/schedules/${schedId}/unsync-windows`,
      { method: "POST" },
    ),

  triggerSchedule: (schedId: string) =>
    apiFetch<{ success: boolean; message?: string }>(
      `/api/schedules/${schedId}/trigger`,
      { method: "POST" },
    ),

  getHistoryLog: (runId: string) =>
    apiFetch<{ success: boolean; lines?: string[]; content?: string; log_file?: string }>(
      `/api/history/${runId}/log`,
    ),

  clearAnomalies: () =>
    apiFetch<{ success: boolean }>("/api/anomalies/clear", { method: "POST" }),

  getRemoteInfo: () =>
    apiFetch<Record<string, unknown>>("/api/remote/info"),

  saveRemoteConfig: (payload: {
    enabled: boolean;
    require_pin: boolean;
    pin_code?: string;
    custom_remote_url: string;
    token_ttl_hours: number;
  }) =>
    apiFetch<Record<string, unknown>>("/api/remote/config", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  generateRemotePin: () =>
    apiFetch<Record<string, unknown>>("/api/remote/generate-pin", { method: "POST" }),

  buildPairingQr: (payload: { base_url: string; with_pairing_code: boolean }) =>
    apiFetch<{ success: boolean; url: string; svg: string; ttl_seconds: number }>(
      "/api/remote/pairing-qr",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  allowFirewall: () =>
    apiFetch<{ success: boolean; message?: string }>("/api/remote/firewall-allow", {
      method: "POST",
    }),
};

