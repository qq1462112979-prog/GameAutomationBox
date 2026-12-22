import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getRemoteAuthToken,
  setRemoteAuthToken,
} from "../api/client.js";
import type {
  AnomalyReport,
  AppStatePayload,
  PollEventsPayload,
  RemoteAuthStatus,
  SelfUpdateStatus,
  SystemInstanceInfo,
} from "../api/types.js";
import {
  GabRealtimeProvider,
  useGabStore,
  type GabStoreValue,
  type UnlockResult,
} from "../store/realtimeStore.js";

const LOCAL_AUTH_STATUS: RemoteAuthStatus = {
  is_local: true,
  auth_required: false,
  authenticated: true,
  remote_enabled: false,
};

const LOCKED_AUTH_STATUS: RemoteAuthStatus = {
  is_local: false,
  auth_required: true,
  authenticated: false,
  remote_enabled: true,
};

class MockWebSocket {
  static instances: MockWebSocket[] = [];

  readonly url: string;
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  emitOpen(): void {
    this.onopen?.(new Event("open"));
  }

  emitMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  emitClose(code: number): void {
    this.onclose?.({ code } as CloseEvent);
  }

  close(): void {
    // Tests drive close/open transitions explicitly.
  }
}

interface MockFetchOptions {
  authStatus?: RemoteAuthStatus | (() => RemoteAuthStatus);
  appState?: AppStatePayload;
  pollPayload?: PollEventsPayload | (() => PollEventsPayload);
  loginResponse?: { success: boolean; token?: string };
}

function resolveUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    json: async () => body,
  } as unknown as Response;
}

function makeAppState(overrides: Partial<AppStatePayload> = {}): AppStatePayload {
  return {
    config: {},
    adapters: [],
    running_tools: {},
    queue_state: { running: false },
    schedule_states: {},
    shutdown_remaining_seconds: 0,
    history: [],
    anomalies: [],
    logs: [],
    tray_status: { supported: false, active: false },
    ...overrides,
  };
}

function makePollPayload(overrides: Partial<PollEventsPayload> = {}): PollEventsPayload {
  return {
    logs: [],
    running_tools: {},
    queue_state: { running: false },
    schedule_states: {},
    shutdown_remaining_seconds: 0,
    ...overrides,
  };
}

function makeInstanceInfo(): SystemInstanceInfo {
  return {
    pid: 4242,
    base_dir: "/srv/gab",
    is_admin: true,
    web_exists: true,
    running_tools_count: 0,
    queue_running: false,
  };
}

function makeSelfUpdate(): SelfUpdateStatus {
  return {
    current_version: "1.2.3",
    is_portable: true,
    is_git_source: false,
    last_check: null,
    task: null,
  };
}

function installFetchMock(options: MockFetchOptions = {}) {
  const authStatus = options.authStatus ?? LOCAL_AUTH_STATUS;
  const appState = options.appState ?? makeAppState();
  const pollPayload = options.pollPayload ?? makePollPayload();
  const loginResponse = options.loginResponse ?? { success: true, token: "pin-token" };

  const resolveAuthStatus = (): RemoteAuthStatus =>
    typeof authStatus === "function" ? authStatus() : authStatus;
  const resolvePollPayload = (): PollEventsPayload =>
    typeof pollPayload === "function" ? pollPayload() : pollPayload;

  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = resolveUrl(input);
    if (url.startsWith("/api/remote/auth-status")) {
      return jsonResponse(resolveAuthStatus());
    }
    if (url === "/api/remote/auth") {
      return jsonResponse(loginResponse);
    }
    if (url.startsWith("/api/system/instance-info")) {
      return jsonResponse(makeInstanceInfo());
    }
    if (url.startsWith("/api/system/self-update/status")) {
      return jsonResponse(makeSelfUpdate());
    }
    if (url.startsWith("/api/state")) {
      return jsonResponse(appState);
    }
    if (url.startsWith("/api/events/poll")) {
      return jsonResponse(resolvePollPayload());
    }
    return jsonResponse({ detail: "Not Found" }, 404);
  });

  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

let latestStore: GabStoreValue | null = null;

function StoreProbe() {
  latestStore = useGabStore();
  return null;
}

function renderStore(): void {
  latestStore = null;
  render(
    <GabRealtimeProvider>
      <StoreProbe />
    </GabRealtimeProvider>
  );
}

function currentStore(): GabStoreValue {
  if (!latestStore) {
    throw new Error("store is not mounted");
  }
  return latestStore;
}

async function flushAsync(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
      await Promise.resolve();
    });
  }
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function emitOpen(socket: MockWebSocket): void {
  act(() => {
    socket.emitOpen();
  });
}

function emitMessage(socket: MockWebSocket, payload: unknown): void {
  act(() => {
    socket.emitMessage(payload);
  });
}

function emitClose(socket: MockWebSocket, code: number): void {
  act(() => {
    socket.emitClose(code);
  });
}

function countRequests(fetchMock: ReturnType<typeof installFetchMock>, path: string): number {
  return fetchMock.mock.calls.filter(([input]) => resolveUrl(input) === path).length;
}

describe("GabRealtimeProvider + useGabStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", MockWebSocket);
    MockWebSocket.instances = [];
    window.localStorage.clear();
    setRemoteAuthToken(null);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllTimers();
    vi.useRealTimers();
    setRemoteAuthToken(null);
    window.localStorage.clear();
  });

  it("locks auth and skips WS connect until unlockWithPin succeeds", async () => {
    let unlocked = false;
    const fetchMock = installFetchMock({
      authStatus: () => (unlocked ? LOCAL_AUTH_STATUS : LOCKED_AUTH_STATUS),
      loginResponse: { success: true, token: "pin-token" },
    });

    renderStore();
    await flushAsync();

    expect(currentStore().authLocked).toBe(true);
    expect(currentStore().authStatus).toEqual(LOCKED_AUTH_STATUS);
    expect(currentStore().connectionState).toBe("disconnected");
    expect(MockWebSocket.instances).toHaveLength(0);
    expect(countRequests(fetchMock, "/api/state")).toBe(0);

    unlocked = true;
    let result: UnlockResult | undefined;
    await act(async () => {
      result = await currentStore().unlockWithPin("1234", true);
    });
    await flushAsync();

    expect(result).toEqual({ success: true });
    expect(currentStore().authLocked).toBe(false);
    expect(currentStore().authStatus).toEqual(LOCAL_AUTH_STATUS);
    expect(countRequests(fetchMock, "/api/remote/auth")).toBe(1);
    expect(MockWebSocket.instances).toHaveLength(1);

    const socket = MockWebSocket.instances[0]!;
    expect(socket.url).toContain("/ws?token=pin-token");

    emitOpen(socket);
    expect(currentStore().connectionState).toBe("connected");
  });

  it("stays locked when unlockWithPin rejects an invalid PIN", async () => {
    installFetchMock({
      authStatus: LOCKED_AUTH_STATUS,
      loginResponse: { success: false },
    });

    renderStore();
    await flushAsync();

    let result: UnlockResult | undefined;
    await act(async () => {
      result = await currentStore().unlockWithPin("0000");
    });
    await flushAsync();

    expect(result).toEqual({ success: false, error: "口令验证失败" });
    expect(currentStore().authLocked).toBe(true);
    expect(currentStore().connectionState).toBe("disconnected");
    expect(MockWebSocket.instances).toHaveLength(0);
  });

  it("applies connected WebSocket events to store state", async () => {
    installFetchMock();
    renderStore();
    await flushAsync();

    expect(MockWebSocket.instances).toHaveLength(1);
    const socket = MockWebSocket.instances[0]!;
    emitOpen(socket);
    expect(currentStore().connectionState).toBe("connected");

    const initRunning = {
      t1: { tool_id: "t1", tool_name: "Tool One", phase: "running" },
    };
    emitMessage(socket, {
      type: "init_logs",
      data: {
        logs: ["boot 1", "boot 2"],
        running_tools: initRunning,
        queue_state: { running: true, queue_name: "main" },
        schedule_states: {
          s1: { schedule_id: "s1", schedule_name: "Daily", running: true },
        },
        shutdown_remaining_seconds: 12,
      },
    });

    let store = currentStore();
    expect(store.state.logs).toEqual(["boot 1", "boot 2"]);
    expect(store.state.running_tools).toEqual(initRunning);
    expect(store.state.queue_state).toEqual({ running: true, queue_name: "main" });
    expect(store.state.schedule_states).toEqual({
      s1: { schedule_id: "s1", schedule_name: "Daily", running: true },
    });
    expect(store.state.shutdown_remaining_seconds).toBe(12);
    expect(store.shutdownRemaining).toBe(12);

    act(() => {
      for (let i = 0; i < 505; i += 1) {
        socket.emitMessage({ type: "log", data: { tool_id: "t1", line: `line-${i}` } });
      }
    });
    store = currentStore();
    expect(store.state.logs).toHaveLength(500);
    expect(store.state.logs[0]).toBe("line-5");
    expect(store.state.logs[499]).toBe("line-504");

    emitMessage(socket, { type: "logs_cleared" });
    expect(currentStore().state.logs).toEqual([]);

    const nextRunning = {
      t2: { tool_id: "t2", tool_name: "Tool Two", phase: "idle" },
    };
    emitMessage(socket, { type: "monitor_tick", data: nextRunning });
    expect(currentStore().state.running_tools).toEqual(nextRunning);

    const anomaly: AnomalyReport = {
      id: "a1",
      timestamp: "2026-12-23T00:00:00Z",
      anomaly_type: "timeout_stuck",
      summary: "stuck",
    };
    emitMessage(socket, { type: "anomaly", data: anomaly });
    expect(currentStore().state.anomalies).toEqual([anomaly]);

    const updatedAnomaly: AnomalyReport = { ...anomaly, summary: "resolved-stuck" };
    emitMessage(socket, { type: "anomaly", data: updatedAnomaly });
    expect(currentStore().state.anomalies).toEqual([updatedAnomaly]);

    expect(currentStore().processRefreshSeq).toBe(0);
    emitMessage(socket, { type: "process_refresh", data: {} });
    expect(currentStore().processRefreshSeq).toBe(1);
    emitMessage(socket, { type: "process_refresh", data: { tool_id: "t2" } });
    expect(currentStore().processRefreshSeq).toBe(2);

    emitMessage(socket, {
      type: "shutdown_countdown",
      data: { remaining_seconds: 7, source_label: "manual" },
    });
    store = currentStore();
    expect(store.shutdownRemaining).toBe(7);
    expect(store.state.shutdown_remaining_seconds).toBe(7);
  });

  it("falls back to polling after two WS failures and returns to connected on open", async () => {
    const fetchMock = installFetchMock({
      pollPayload: makePollPayload({
        logs: ["polled 1"],
        running_tools: {
          p1: { tool_id: "p1", tool_name: "Polled Tool", phase: "running" },
        },
        queue_state: { running: true, queue_name: "queue-a" },
        schedule_states: {},
        shutdown_remaining_seconds: 4,
      }),
    });

    renderStore();
    await flushAsync();
    expect(MockWebSocket.instances).toHaveLength(1);
    const first = MockWebSocket.instances[0]!;

    emitClose(first, 1006);
    expect(currentStore().connectionState).toBe("reconnecting");
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(countRequests(fetchMock, "/api/events/poll")).toBe(0);

    await advance(2500);
    expect(MockWebSocket.instances).toHaveLength(2);
    const second = MockWebSocket.instances[1]!;
    expect(second).not.toBe(first);
    expect(currentStore().connectionState).toBe("reconnecting");

    emitClose(second, 1006);
    expect(currentStore().connectionState).toBe("polling");
    await flushAsync();

    expect(countRequests(fetchMock, "/api/events/poll")).toBe(1);
    expect(currentStore().state.logs).toEqual(["polled 1"]);
    expect(currentStore().state.running_tools).toEqual({
      p1: { tool_id: "p1", tool_name: "Polled Tool", phase: "running" },
    });
    expect(currentStore().state.queue_state).toEqual({
      running: true,
      queue_name: "queue-a",
    });
    expect(currentStore().shutdownRemaining).toBe(4);

    await advance(2500);
    expect(MockWebSocket.instances).toHaveLength(3);
    const third = MockWebSocket.instances[2]!;
    expect(currentStore().connectionState).toBe("polling");

    emitOpen(third);
    expect(currentStore().connectionState).toBe("connected");

    const pollCallsAfterOpen = countRequests(fetchMock, "/api/events/poll");
    await advance(10000);
    expect(countRequests(fetchMock, "/api/events/poll")).toBe(pollCallsAfterOpen);
    expect(MockWebSocket.instances).toHaveLength(3);
    expect(currentStore().connectionState).toBe("connected");
  });

  it("locks auth when WebSocket closes with code 4401", async () => {
    installFetchMock();
    setRemoteAuthToken("stale-token");
    renderStore();
    await flushAsync();

    expect(MockWebSocket.instances).toHaveLength(1);
    const socket = MockWebSocket.instances[0]!;
    expect(socket.url).toContain("/ws?token=stale-token");

    emitOpen(socket);
    expect(currentStore().connectionState).toBe("connected");

    emitClose(socket, 4401);
    expect(currentStore().authLocked).toBe(true);
    expect(currentStore().connectionState).toBe("disconnected");
    expect(getRemoteAuthToken()).toBeNull();
    expect(window.localStorage.getItem("gab_remote_token")).toBeNull();

    await advance(10000);
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(currentStore().connectionState).toBe("disconnected");
  });
});
