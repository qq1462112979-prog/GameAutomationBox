import { createElement } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRemoteAuthToken, setRemoteAuthToken } from "../../api/client.js";
import type {
  AppStatePayload,
  GameProcessesPayload,
  QueueState,
} from "../../api/types.js";
import {
  configStore,
  logStore,
  processMonitorStore,
  runtimeStore,
  shallowEqual,
  uiStore,
  useAdapters,
  useConfigSelector,
  useFilteredLogs,
  useGames,
  useProcessMonitor,
  useRuntimeSelector,
  useTools,
  useUiSelector,
  WsBridge,
} from "../index.js";

class MockWebSocket {
  static instances: MockWebSocket[] = [];

  readonly url: string;
  closed = false;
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
    const data =
      typeof payload === "string" ? payload : JSON.stringify(payload);
    this.onmessage?.({ data } as MessageEvent);
  }

  emitClose(code = 1006): void {
    this.onclose?.({ code } as CloseEvent);
  }

  close(): void {
    this.closed = true;
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    json: async () => body,
  } as unknown as Response;
}

function makeAppState(
  overrides: Partial<AppStatePayload> = {},
): AppStatePayload {
  return {
    config: {
      games: [{ id: "g1", name: "Arknights", platform: "emulator" }],
      tools: [
        {
          id: "t1",
          name: "MAA",
          game_id: "g1",
          adapter_id: "maa",
          root_dir: "tools/maa",
          cli_exec_path: "",
          gui_exec_path: "",
          web_ui_url: "",
          require_admin: false,
          update: {
            method: "github_release",
            github_repo: "",
            builtin_updater_cmd: "",
            branch: "main",
            current_version: "1.0.0",
            latest_version: "1.0.0",
            last_check_time: null,
          },
          notes: "",
        },
      ],
      processes: [
        {
          id: "p1",
          tool_id: "t1",
          name: "MAA 日常",
          enabled: true,
          execution_mode_override: "",
          cli_args: "",
          gui_args: "",
          external_log_path: "",
          emulator_index_override: null,
          process_policy_override: null,
          policy_custom_config_override: null,
          window_control_override: null,
          config_override_enabled: false,
          config_override_mode: "sequence",
          config_sequence_key: "",
          config_instance_id: "",
          task_overrides: [],
          blackbox_profile_files: [],
          watchdog: {
            enabled: true,
            max_duration_minutes: 45,
            log_idle_minutes: 10,
            min_runtime_seconds: 5,
            on_stuck_policy: "terminate_and_next",
            max_retries: 1,
            on_retry_game_action: "keep_game",
            monitor_game_process: true,
            enable_log_events: true,
            block_action_mode: "soft_alert",
            game_restart_grace_seconds: 90,
            game_crash_confirm_seconds: 15,
            resident_mode: false,
            treat_game_exit_as_done: false,
            done_grace_seconds: 12,
            success_exit_codes: [0],
            log_complete_keywords: [],
            log_blocked_keywords: [],
          },
          notes: "",
          last_run_time: null,
          last_status: "idle",
        },
      ],
      queues: [
        {
          id: "q1",
          name: "Daily",
          steps: [],
          post_action: "none",
          action_condition: "always",
        },
      ],
      schedules: [{ id: "s1", name: "Morning", enabled: true }],
      settings: { max_log_lines: 1000, ui_density: "comfortable" },
    },
    adapters: [
      {
        adapter_id: "maa",
        name: "MAA Adapter",
        version: "1.0.0",
        author: "GAB",
        description: "desc",
        has_cli_flags: true,
        supports_help_probe: true,
        supports_schema_edit: true,
        has_config_files: true,
        has_task_sequence: true,
        execution_mode: "cli",
        takeover_mode: "none",
        web_enabled: false,
        web_launch_mode: "",
        web_single_instance: false,
        is_builtin: true,
      },
    ],
    running_tools: {},
    queue_state: { running: false },
    schedule_states: {},
    shutdown_remaining_seconds: 0,
    history: [],
    anomalies: [],
    logs: [],
    tray_status: { supported: true, active: true },
    ...overrides,
  };
}

function makeProcessesPayload(totalRunning = 2): GameProcessesPayload {
  return {
    summary: {
      total_running: totalRunning,
      total_memory_mb: 512,
    },
    emulators: [{ pid: 101, name: "MuMuPlayer.exe", memory_mb: 300 }],
    games: [],
    tools: [{ pid: 202, name: "maa.exe", memory_mb: 212, tool_id: "t1" }],
    others: [],
  };
}

function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => hidden,
  });
}

async function flushMicrotasks(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

describe("Split External Stores (Milestone 1B)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];
    vi.stubGlobal("WebSocket", MockWebSocket);
    setDocumentHidden(false);
    window.localStorage.clear();
    setRemoteAuthToken(null);

    configStore.reset();
    runtimeStore.reset();
    logStore.reset();
    processMonitorStore.reset();
    uiStore.reset();
  });

  afterEach(() => {
    cleanup();
    configStore.reset();
    runtimeStore.reset();
    logStore.reset();
    processMonitorStore.reset();
    uiStore.reset();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // 1. Selector Isolation
  // -------------------------------------------------------------------------
  describe("Selector isolation", () => {
    it("updating logStore does NOT notify configStore or runtimeStore subscribers", () => {
      const configListener = vi.fn();
      const runtimeListener = vi.fn();
      const logListener = vi.fn();

      const unsubConfig = configStore.subscribe(configListener);
      const unsubRuntime = runtimeStore.subscribe(runtimeListener);
      const unsubLog = logStore.subscribe(logListener);

      logStore.appendLog("[10:00:00] [MAA] hello");
      logStore.flushLogs();

      expect(logListener).toHaveBeenCalledTimes(1);
      expect(configListener).toHaveBeenCalledTimes(0);
      expect(runtimeListener).toHaveBeenCalledTimes(0);

      unsubConfig();
      unsubRuntime();
      unsubLog();
    });

    it("updating runtimeStore.wsStatus does NOT re-render a selector subscribed only to queueState", () => {
      let queueRenderCount = 0;
      let wsRenderCount = 0;
      let latestQueueRunning = false;

      function QueueObserver() {
        queueRenderCount += 1;
        const queueState = useRuntimeSelector((s) => s.queueState);
        latestQueueRunning = queueState.running;
        return createElement("div", null, String(queueState.running));
      }

      function WsObserver() {
        wsRenderCount += 1;
        const wsStatus = useRuntimeSelector((s) => s.wsStatus);
        return createElement("div", null, wsStatus);
      }

      render(
        createElement("div", null, [
          createElement(QueueObserver, { key: "q" }),
          createElement(WsObserver, { key: "w" }),
        ]),
      );

      expect(queueRenderCount).toBe(1);
      expect(wsRenderCount).toBe(1);

      act(() => {
        runtimeStore.setWsStatus("connecting");
        runtimeStore.setWsStatus("connected");
        runtimeStore.setWsStatus("reconnecting");
      });

      expect(wsRenderCount).toBeGreaterThan(1);
      expect(queueRenderCount).toBe(1);
      expect(latestQueueRunning).toBe(false);

      act(() => {
        runtimeStore.setQueueState({
          running: true,
          queue_id: "q1",
          queue_name: "Daily",
          current_step_index: 0,
          total_steps: 2,
          step_results: { step_1: "running" },
        });
      });

      expect(queueRenderCount).toBe(2);
      expect(latestQueueRunning).toBe(true);
    });

    it("supports shallowEqual derived object selectors without spurious re-renders", () => {
      let renderCount = 0;

      function DerivedSliceObserver() {
        renderCount += 1;
        const slice = useRuntimeSelector(
          (s) => ({
            runningCount: s.runningToolIds.length,
            queueRunning: s.queueState.running,
          }),
          shallowEqual,
        );
        return createElement(
          "span",
          null,
          `${slice.runningCount}:${slice.queueRunning}`,
        );
      }

      render(createElement(DerivedSliceObserver));
      expect(renderCount).toBe(1);

      // Unrelated updates must not re-render DerivedSliceObserver.
      act(() => {
        runtimeStore.setWsStatus("connected");
        runtimeStore.setShutdownRemainingSeconds(45);
        runtimeStore.recordHeartbeat(123456);
      });
      expect(renderCount).toBe(1);

      // Updating running tools changes runningCount -> triggers single re-render.
      act(() => {
        runtimeStore.setToolStates({
          t1: { tool_id: "t1", tool_name: "MAA", pid: 1000 },
        });
      });
      expect(renderCount).toBe(2);
    });

    it("updating configStore games does NOT re-render components subscribed only to tools or adapters", () => {
      let gamesRenders = 0;
      let toolsRenders = 0;
      let adaptersRenders = 0;

      function GamesObserver() {
        gamesRenders += 1;
        const games = useGames();
        return createElement("div", null, String(games.length));
      }
      function ToolsObserver() {
        toolsRenders += 1;
        const tools = useTools();
        return createElement("div", null, String(tools.length));
      }
      function AdaptersObserver() {
        adaptersRenders += 1;
        const adapters = useAdapters();
        return createElement("div", null, String(adapters.length));
      }

      render(
        createElement("div", null, [
          createElement(GamesObserver, { key: "g" }),
          createElement(ToolsObserver, { key: "t" }),
          createElement(AdaptersObserver, { key: "a" }),
        ]),
      );

      expect(gamesRenders).toBe(1);
      expect(toolsRenders).toBe(1);
      expect(adaptersRenders).toBe(1);

      act(() => {
        configStore.upsertGame({ id: "g2", name: "StarRail", platform: "pc" });
      });

      expect(gamesRenders).toBe(2);
      expect(toolsRenders).toBe(1);
      expect(adaptersRenders).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // 2. configStore In-Flight Deduplication & AbortController
  // -------------------------------------------------------------------------
  describe("configStore deduplication and cancellation", () => {
    it("deduplicates parallel refreshConfig() calls into a single HTTP request", async () => {
      let resolveFetch!: (res: Response) => void;
      const fetchMock = vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const p1 = configStore.refreshConfig();
      const p2 = configStore.refreshConfig();
      const p3 = configStore.refreshConfig();

      expect(fetchMock).toHaveBeenCalledTimes(1);

      resolveFetch(jsonResponse(makeAppState()));
      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

      expect(r1).toBe(r2);
      expect(r2).toBe(r3);
      expect(configStore.getSnapshot().games).toHaveLength(1);
      expect(configStore.getSnapshot().tools).toHaveLength(1);
      expect(configStore.getSnapshot().loaded).toBe(true);
      expect(configStore.getSnapshot().loading).toBe(false);
    });

    it("aborts in-flight config request via cancelPendingRequests()", async () => {
      let capturedSignal: AbortSignal | undefined;
      const fetchMock = vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            capturedSignal = init?.signal ?? undefined;
            capturedSignal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const pending = configStore.refreshConfig();
      expect(capturedSignal?.aborted).toBe(false);

      configStore.cancelPendingRequests();
      expect(capturedSignal?.aborted).toBe(true);

      const result = await pending;
      expect(result).toBeNull();
      expect(configStore.getSnapshot().loading).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // 3. runtimeStore Queue Normalization & WebUI Derivation
  // -------------------------------------------------------------------------
  describe("runtimeStore normalization", () => {
    it("normalizes queueState step_results into stepResultsById while preserving raw payload", () => {
      const rawQueue: QueueState = {
        running: true,
        queue_id: "daily_1",
        queue_name: "Daily Run",
        current_step_index: 1,
        total_steps: 3,
        step_results: {
          step_a: "success",
          step_b: "running",
        },
      };

      runtimeStore.setQueueState(rawQueue);
      const q = runtimeStore.getSnapshot().queueState;

      expect(q.running).toBe(true);
      expect(q.stepResultsById).toEqual({
        step_a: "success",
        step_b: "running",
      });
      expect(q.step_results).toEqual({
        step_a: "success",
        step_b: "running",
      });
      expect(q.raw).toEqual(rawQueue);
    });

    it("derives runningToolIds and webuiServices from toolStates", () => {
      runtimeStore.setToolStates({
        maa: {
          tool_id: "maa",
          tool_name: "MAA",
          run_kind: "task",
          pid: 111,
        },
        alas: {
          tool_id: "alas",
          tool_name: "Alas WebUI",
          run_kind: "service",
          web_port: 22267,
          pid: 222,
        },
      });

      const snap = runtimeStore.getSnapshot();
      expect(snap.runningToolIds).toEqual(["maa", "alas"]);
      expect(snap.webuiServices.alas).toMatchObject({
        toolId: "alas",
        toolName: "Alas WebUI",
        port: 22267,
        url: "http://127.0.0.1:22267",
        running: true,
        managedByGab: true,
      });
      expect(snap.webuiServices.maa).toBeUndefined();
    });
  });

  // -------------------------------------------------------------------------
  // 4. logStore: Monotonic lineId, Ring Buffer, Ingest ANSI Strip, rAF Batching
  // -------------------------------------------------------------------------
  describe("logStore ring buffer, ANSI stripping, and rAF batching", () => {
    it("assigns strictly monotonic lineId across wrap-around and clearLogs()", () => {
      logStore.reset({ maxLines: 10 });

      for (let i = 1; i <= 15; i += 1) {
        logStore.appendLog(`line-${i}`);
      }
      logStore.flushLogs();

      const snap1 = logStore.getSnapshot();
      expect(snap1.entries).toHaveLength(10);
      expect(snap1.droppedCount).toBe(5);
      expect(snap1.entries[0]?.text).toBe("line-6");
      expect(snap1.entries[9]?.text).toBe("line-15");

      const ids1 = snap1.entries.map((e) => e.lineId);
      expect(ids1).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);

      // Clearing logs must NOT reset nextLineId!
      logStore.clearLogs();
      expect(logStore.getSnapshot().entries).toHaveLength(0);

      logStore.appendLog("after-clear");
      logStore.flushLogs();

      const snap2 = logStore.getSnapshot();
      expect(snap2.entries).toHaveLength(1);
      expect(snap2.entries[0]?.lineId).toBe(16);
      expect(snap2.entries[0]?.text).toBe("after-clear");
    });

    it("strips ANSI escape codes once at ingest time and preserves raw line", () => {
      const ansiLine = "\u001B[31m[12:34:56] [MAA] ERROR: connection failed\u001B[0m";
      logStore.appendLog({ line: ansiLine, tool_id: "maa" });
      logStore.flushLogs();

      const entry = logStore.getSnapshot().entries[0];
      expect(entry).toBeDefined();
      expect(entry?.raw).toBe(ansiLine);
      expect(entry?.text).toBe("[12:34:56] [MAA] ERROR: connection failed");
      expect(entry?.timestamp).toBe("12:34:56");
      expect(entry?.source).toBe("MAA");
      expect(entry?.toolId).toBe("maa");
      expect(entry?.level).toBe("error");
    });

    it("coalesces bursty appendLog and appendLogBatch calls within one frame into ONE notification", () => {
      const listener = vi.fn();
      const unsub = logStore.subscribe(listener);

      for (let i = 0; i < 60; i += 1) {
        logStore.appendLog(`[MAA] burst-${i}`);
      }
      logStore.appendLogBatch([
        "[MAA] batch-1",
        { line: "[MAA] batch-2", tool_id: "maa" },
        { text: "[GAB系统] batch-3" },
      ]);

      // Before the frame fires, 0 subscriber notifications have been emitted.
      expect(listener).toHaveBeenCalledTimes(0);
      expect(logStore.getSnapshot().entries).toHaveLength(0);

      // Advance one animation frame (~16ms).
      vi.advanceTimersByTime(20);

      expect(listener).toHaveBeenCalledTimes(1);
      expect(logStore.getSnapshot().entries).toHaveLength(63);
      expect(logStore.getSnapshot().version).toBe(1);

      unsub();
    });

    it("filters logs cleanly by toolId and __gab__ channel", () => {
      logStore.appendLogBatch([
        { line: "[10:00:01] [GAB系统] Queue started" },
        { line: "[10:00:02] [MAA] Running fight", tool_id: "tool_maa" },
        { line: "[10:00:03] [Alas] Oil ok", tool_id: "tool_alas" },
      ]);
      logStore.flushLogs();

      let filteredTexts: string[] = [];

      function FilteredObserver({ filter }: { filter: string }) {
        const entries = useFilteredLogs(filter);
        filteredTexts = entries.map((e) => e.text);
        return createElement("div", null, String(entries.length));
      }

      const { rerender } = render(
        createElement(FilteredObserver, { filter: "tool_maa" }),
      );
      expect(filteredTexts).toEqual(["[10:00:02] [MAA] Running fight"]);

      rerender(createElement(FilteredObserver, { filter: "__gab__" }));
      expect(filteredTexts).toEqual(["[10:00:01] [GAB系统] Queue started"]);
    });
  });

  // -------------------------------------------------------------------------
  // 5. processMonitorStore: Ref-Counted Polling, Single-Flight, Abort, Visibility
  // -------------------------------------------------------------------------
  describe("processMonitorStore lifecycle and single-flight", () => {
    it("does not poll with 0 subscribers, shares polling across subscribers, enforces single-flight, and aborts on last unmount", async () => {
      const pendingResolvers: Array<(res: Response) => void> = [];
      const capturedSignals: AbortSignal[] = [];
      const requestedUrls: string[] = [];

      const fetchMock = vi.fn(
        (input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            requestedUrls.push(String(input));
            const signal = init?.signal ?? undefined;
            if (signal) {
              capturedSignals.push(signal);
              signal.addEventListener("abort", () => {
                reject(new DOMException("Aborted", "AbortError"));
              });
            }
            pendingResolvers.push(resolve);
          }),
      );
      vi.stubGlobal("fetch", fetchMock);
      processMonitorStore.configure({ pollIntervalMs: 3000 });

      // 0 subscribers -> advancing time triggers 0 fetches.
      vi.advanceTimersByTime(10000);
      expect(fetchMock).toHaveBeenCalledTimes(0);

      function MonitorConsumer({ enabled = true }: { enabled?: boolean }) {
        const state = useProcessMonitor(enabled);
        return createElement("div", null, String(state.snapshot.summary.total_running));
      }

      // Mount first subscriber -> triggers initial fetch immediately.
      const sub1 = render(createElement(MonitorConsumer, { enabled: true }));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(requestedUrls[0]).toBe("/api/system/game-processes");
      expect(processMonitorStore.getSnapshot().activeSubscribers).toBe(1);

      // Mount second subscriber -> shares existing subscription, does NOT fire a duplicate fetch!
      const sub2 = render(createElement(MonitorConsumer, { enabled: true }));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(processMonitorStore.getSnapshot().activeSubscribers).toBe(2);

      // While first fetch is still in-flight, advancing poll interval & calling refreshNow(false)
      // MUST NOT stack overlapping fetches!
      vi.advanceTimersByTime(6000);
      void processMonitorStore.refreshNow(false);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Resolve first fetch.
      await act(async () => {
        pendingResolvers.shift()?.(jsonResponse(makeProcessesPayload(3)));
        await Promise.resolve();
      });
      expect(processMonitorStore.getSnapshot().snapshot.summary.total_running).toBe(3);

      // Next interval tick fires fetch #2.
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Unmount first subscriber (1 still remaining) -> in-flight request is NOT aborted yet.
      sub1.unmount();
      expect(processMonitorStore.getSnapshot().activeSubscribers).toBe(1);
      expect(capturedSignals[1]?.aborted).toBe(false);

      // Unmount last subscriber (0 remaining) -> aborts in-flight request and stops polling!
      sub2.unmount();
      expect(processMonitorStore.getSnapshot().activeSubscribers).toBe(0);
      expect(processMonitorStore.getSnapshot().isPolling).toBe(false);
      expect(capturedSignals[1]?.aborted).toBe(true);

      // Further time advances do NOT fire any new fetches.
      vi.advanceTimersByTime(12000);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("pauses polling when document.hidden is true and supports refreshNow(true) with backend cache metadata", async () => {
      const requestedUrls: string[] = [];
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        requestedUrls.push(String(input));
        return jsonResponse({
          success: true,
          data: makeProcessesPayload(1),
          cached: true,
          stale: false,
          refreshing: false,
          updated_at: 1700000000.5,
        });
      });
      vi.stubGlobal("fetch", fetchMock);
      processMonitorStore.configure({ pollIntervalMs: 3000 });

      const release = processMonitorStore.acquire();
      await flushMicrotasks();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(processMonitorStore.getSnapshot().cached).toBe(true);
      expect(processMonitorStore.getSnapshot().stale).toBe(false);
      expect(processMonitorStore.getSnapshot().backendUpdatedAt).toBe(1700000000.5);

      // Hide document -> pauses polling.
      setDocumentHidden(true);
      document.dispatchEvent(new Event("visibilitychange"));
      expect(processMonitorStore.getSnapshot().isPolling).toBe(false);

      vi.advanceTimersByTime(9000);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Unhide document -> resumes polling & fetches immediately.
      setDocumentHidden(false);
      document.dispatchEvent(new Event("visibilitychange"));
      await flushMicrotasks();
      expect(processMonitorStore.getSnapshot().isPolling).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Explicit forceBackendRefresh passes `?refresh=true`.
      await processMonitorStore.refreshNow(true);
      expect(requestedUrls[requestedUrls.length - 1]).toBe(
        "/api/system/game-processes?refresh=true",
      );

      release();
    });
  });

  // -------------------------------------------------------------------------
  // 6. uiStore Navigation & Storage Persistence
  // -------------------------------------------------------------------------
  describe("uiStore state & persistence", () => {
    it("updates navigation and panel state without unnecessary selector re-renders", () => {
      let tabRenders = 0;
      let railRenders = 0;

      function TabObserver() {
        tabRenders += 1;
        const tab = useUiSelector((s) => s.activeTab);
        return createElement("div", null, tab);
      }

      function RailObserver() {
        railRenders += 1;
        const railTab = useUiSelector((s) => s.rightRailTab);
        return createElement("div", null, railTab);
      }

      render(
        createElement("div", null, [
          createElement(TabObserver, { key: "tab" }),
          createElement(RailObserver, { key: "rail" }),
        ]),
      );

      expect(tabRenders).toBe(1);
      expect(railRenders).toBe(1);

      act(() => {
        uiStore.openSettingsTab("adapters");
      });

      expect(tabRenders).toBe(2);
      expect(railRenders).toBe(1);
      expect(uiStore.getSnapshot().activeTab).toBe("settings");
      expect(uiStore.getSnapshot().settingsSubTab).toBe("adapters");

      act(() => {
        uiStore.focusRightRail("terminal");
      });

      expect(tabRenders).toBe(2);
      expect(railRenders).toBe(2);
      expect(uiStore.getSnapshot().rightRailOpen).toBe(true);
      expect(uiStore.getSnapshot().rightRailTab).toBe("terminal");

      // Persisted state survives re-hydration from localStorage.
      uiStore.hydrateFromStorage();
      expect(uiStore.getSnapshot().activeTab).toBe("settings");
      expect(uiStore.getSnapshot().rightRailTab).toBe("terminal");
    });
  });

  // -------------------------------------------------------------------------
  // 7. wsBridge Routing, Backoff, and Auth 4401 Handling
  // -------------------------------------------------------------------------
  describe("wsBridge routing and lifecycle", () => {
    it("routes legacy log, log_batch (items & entries), and runtime/config events to the right stores", () => {
      const fetchMock = vi.fn(async () => jsonResponse(makeAppState()));
      vi.stubGlobal("fetch", fetchMock);

      // Seed a tool + process in configStore so status_change patches process/tool directly.
      configStore.applyAppStateConfig(makeAppState());

      const bridge = new WsBridge({
        url: "ws://127.0.0.1:8765/ws",
        enablePollingFallback: false,
      });
      bridge.start();

      expect(MockWebSocket.instances).toHaveLength(1);
      const ws = MockWebSocket.instances[0]!;
      expect(runtimeStore.getSnapshot().wsStatus).toBe("connecting");

      ws.emitOpen();
      expect(runtimeStore.getSnapshot().wsStatus).toBe("connected");

      // Legacy single log
      ws.emitMessage({
        type: "log",
        data: { line: "[09:00:00] [MAA] legacy-line", tool_id: "t1" },
      });

      // New log_batch matching exact backend #18 schema (`timestamp` + `items` with `tool_id`/`line`/`timestamp`)
      ws.emitMessage({
        type: "log_batch",
        timestamp: "09:00:02",
        items: [
          {
            tool_id: "t1",
            line: "[09:00:01] [MAA] batch-item-1",
            timestamp: "09:00:01",
          },
          {
            tool_id: "t1",
            line: "[09:00:02] [MAA] batch-item-2",
            timestamp: "09:00:02",
          },
        ],
      });

      // New log_batch with `data.entries`
      ws.emitMessage({
        type: "log_batch",
        data: {
          tool_id: "t2",
          entries: ["[09:00:03] [Alas] batch-entry-1"],
        },
      });

      // Flush frame for logStore
      vi.advanceTimersByTime(20);
      const entries = logStore.getSnapshot().entries;
      expect(entries.map((e) => e.text)).toEqual([
        "[09:00:00] [MAA] legacy-line",
        "[09:00:01] [MAA] batch-item-1",
        "[09:00:02] [MAA] batch-item-2",
        "[09:00:03] [Alas] batch-entry-1",
      ]);
      expect(entries[3]?.toolId).toBe("t2");

      // monitor_tick -> runtimeStore.toolStates & runningToolIds
      ws.emitMessage({
        type: "monitor_tick",
        data: {
          t1: { tool_id: "t1", tool_name: "MAA", pid: 4567, phase: "running" },
        },
      });
      expect(runtimeStore.getSnapshot().runningToolIds).toEqual(["t1"]);
      expect(runtimeStore.getSnapshot().toolStates.t1?.pid).toBe(4567);

      // queue_update -> runtimeStore.queueState
      ws.emitMessage({
        type: "queue_update",
        data: {
          running: true,
          queue_id: "q1",
          current_step_index: 0,
          total_steps: 2,
          step_results: { s1: "running" },
        },
      });
      expect(runtimeStore.getSnapshot().queueState.running).toBe(true);
      expect(runtimeStore.getSnapshot().queueState.stepResultsById).toEqual({
        s1: "running",
      });

      // status_change -> patches configStore tool + upserts runtimeStore history
      ws.emitMessage({
        type: "status_change",
        data: {
          tool_id: "p1",
          status: "success",
          web_ui_url: "http://127.0.0.1:22267",
          record: {
            run_id: "run-001",
            tool_id: "p1",
            tool_name: "MAA",
            status: "success",
          },
        },
      });
      expect(configStore.getSnapshot().processes[0]?.last_status).toBe("success");
      expect(configStore.getSnapshot().tools[0]?.web_ui_url).toBe(
        "http://127.0.0.1:22267",
      );
      expect(runtimeStore.getSnapshot().history[0]?.run_id).toBe("run-001");

      // anomaly -> runtimeStore.watchdogAlerts
      ws.emitMessage({
        type: "anomaly",
        data: {
          id: "anom-1",
          timestamp: "2026-12-25T10:00:00Z",
          tool_id: "t1",
          anomaly_type: "log_idle_stuck",
          summary: "Log idle timeout",
        },
      });
      expect(runtimeStore.getSnapshot().watchdogAlerts).toHaveLength(1);
      expect(runtimeStore.getSnapshot().watchdogAlerts[0]?.id).toBe("anom-1");

      // shutdown_countdown -> runtimeStore.shutdownRemainingSeconds
      ws.emitMessage({
        type: "shutdown_countdown",
        data: { remaining_seconds: 120 },
      });
      expect(runtimeStore.getSnapshot().shutdownRemainingSeconds).toBe(120);

      bridge.stop();
      expect(runtimeStore.getSnapshot().wsStatus).toBe("disconnected");
    });

    it("handles WS close code 4401 by setting authRequired=true, clearing token, and stopping reconnect", () => {
      setRemoteAuthToken("expired-token");

      const bridge = new WsBridge({
        url: "ws://127.0.0.1:8765/ws?token=expired-token",
        baseReconnectDelayMs: 500,
        enablePollingFallback: false,
      });
      bridge.start();

      const ws = MockWebSocket.instances[0]!;
      ws.emitClose(4401);

      expect(getRemoteAuthToken()).toBeNull();
      expect(runtimeStore.getSnapshot().authRequired).toBe(true);
      expect(runtimeStore.getSnapshot().wsStatus).toBe("disconnected");
      expect(bridge.isRunning()).toBe(false);

      // Must NOT reconnect after 4401.
      vi.advanceTimersByTime(10000);
      expect(MockWebSocket.instances).toHaveLength(1);
    });

    it("reconnects with exponential backoff and resets backoff upon reconnect", () => {
      const bridge = new WsBridge({
        url: "ws://127.0.0.1:8765/ws",
        baseReconnectDelayMs: 1000,
        maxReconnectDelayMs: 4000,
        enablePollingFallback: false,
      });
      bridge.start();
      expect(MockWebSocket.instances).toHaveLength(1);

      // Failure #1 -> 1000ms backoff
      MockWebSocket.instances[0]!.emitClose(1006);
      expect(runtimeStore.getSnapshot().wsStatus).toBe("reconnecting");
      vi.advanceTimersByTime(999);
      expect(MockWebSocket.instances).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(MockWebSocket.instances).toHaveLength(2);

      // Failure #2 -> 2000ms backoff
      MockWebSocket.instances[1]!.emitClose(1006);
      vi.advanceTimersByTime(1999);
      expect(MockWebSocket.instances).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(MockWebSocket.instances).toHaveLength(3);

      // Open resets failure counter -> next failure uses 1000ms again
      MockWebSocket.instances[2]!.emitOpen();
      expect(runtimeStore.getSnapshot().wsStatus).toBe("connected");
      expect(bridge.getFailureCount()).toBe(0);

      MockWebSocket.instances[2]!.emitClose(1006);
      vi.advanceTimersByTime(1000);
      expect(MockWebSocket.instances).toHaveLength(4);

      bridge.stop();
    });

    it("sanity check: useConfigSelector exposes config loading/loaded flags cleanly", () => {
      let snapLoaded = false;
      function LoadedProbe() {
        snapLoaded = useConfigSelector((s) => s.loaded);
        return createElement("div", null, String(snapLoaded));
      }
      render(createElement(LoadedProbe));
      expect(snapLoaded).toBe(false);

      act(() => {
        configStore.applyAppStateConfig(makeAppState());
      });
      expect(snapLoaded).toBe(true);
    });
  });
});
