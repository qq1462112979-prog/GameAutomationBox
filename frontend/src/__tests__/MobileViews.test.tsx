import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setApiBaseUrl, setRemoteAuthToken } from "../api/client.js";
import type {
  GameProcessesPayload,
  RemoteAuthStatus,
  RemoteInboxItem,
  RunHistoryRecord,
} from "../api/types.js";
import { MobileApp, type MobileStandaloneContext } from "../components/mobile/MobileApp.js";
import { ConfirmProvider, ToastProvider } from "../components/overlay/index.js";
import {
  getOfflineRecentRecords,
  hydrateHost,
  cacheRecentRecords,
  ingestLiveInboxItem,
  resetHostStore,
  resetOfflineSyncStore,
} from "../mobile/index.js";
import { OpticalProvider, type OpticalConfig } from "../optical/react/index.js";
import {
  applyAppStateConfig,
  applyRuntimeSnapshot,
  resetConfigStore,
  resetLogStore,
  resetProcessMonitorStore,
  resetRuntimeStore,
  resetUiStore,
  setAuthStatus,
  setWsStatus,
  wsBridge,
} from "../store/index.js";

const apiMock = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiFetch: vi.fn(),
  fetchRemoteAuthStatus: vi.fn(),
  pairRemoteWithCode: vi.fn(),
  startQueue: vi.fn(),
  stopActiveQueue: vi.fn(),
  saveQueue: vi.fn(),
  triggerSchedule: vi.fn(),
  saveSchedule: vi.fn(),
  stopActiveSchedule: vi.fn(),
  stopProcess: vi.fn(),
  stopProcessWebService: vi.fn(),
  runProcess: vi.fn(),
  launchGame: vi.fn(),
  launchToolGui: vi.fn(),
  logoutRemote: vi.fn(),
  cancelShutdown: vi.fn(),
  fetchGameProcesses: vi.fn(),
  killAllGameProcesses: vi.fn(),
  killManagedProcess: vi.fn(),
  clearAllAnomalies: vi.fn(),
  clearTerminalLogs: vi.fn(),
  getHistoryCalendar: vi.fn(),
  getHistoryCalendarYear: vi.fn(),
  queryHistoryRecords: vi.fn(),
  fetchRemoteInbox: vi.fn(),
  getHistorySyncManifest: vi.fn(),
  triggerDailyReport: vi.fn(),
  getHistoryLog: vi.fn(),
}));

vi.mock("../api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../api/client.js")>(
    "../api/client.js",
  );
  return { ...actual, ...apiMock };
});

class MockWebSocket {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  readonly url: string;
  constructor(url: string) {
    this.url = url;
  }
  close(): void {}
  send(_data: string): void {}
}

const OPTICAL_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "apo",
  ambient: "off",
  font: "geist",
};

const AUTH_STATUS: RemoteAuthStatus = {
  is_local: true,
  auth_required: false,
  authenticated: true,
  remote_enabled: true,
  server_id: "srv_web",
};

const EMPTY_GAME_PROCESSES: GameProcessesPayload = {
  summary: { total_running: 0, total_memory_mb: 0 },
  emulators: [],
  games: [],
  tools: [],
  others: [],
};

let gameProcessesPayload: GameProcessesPayload = EMPTY_GAME_PROCESSES;

const GAME_1 = {
  id: "g1",
  name: "测试游戏",
  platform: "pc",
  game_exec_path: "C:\\Games\\game.exe",
};

const TOOL_1 = {
  id: "t1",
  game_id: "g1",
  name: "日常工具",
  adapter_id: "generic",
  root_dir: "C:\\Tools\\Daily",
  cli_exec_path: "run.exe",
  gui_exec_path: "C:\\Tools\\Daily\\gui.exe",
  web_ui_url: "",
  require_admin: false,
  update: {},
  notes: "",
};

const TOOL_EMPTY = {
  ...TOOL_1,
  id: "t2",
  name: "空工具",
  root_dir: "C:\\Tools\\Empty",
  gui_exec_path: "",
};

const TOOL_ORPHAN = {
  ...TOOL_1,
  id: "t3",
  game_id: "",
  name: "未归类工具",
  root_dir: "C:\\Tools\\Other",
  gui_exec_path: "",
};

function makeProcess(id: string, toolId: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    tool_id: toolId,
    name,
    enabled: true,
    execution_mode_override: "",
    effective_execution_mode: "cli",
    cli_args: "--daily",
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
    watchdog: {},
    notes: "",
    last_run_time: null,
    last_status: "idle",
    ...overrides,
  };
}

const PROCESS_1 = makeProcess("p1", "t1", "流程A", { cli_args: "--daily" });
const PROCESS_2 = makeProcess("p2", "t1", "流程B", { cli_args: "--weekly" });
const PROCESS_3 = makeProcess("p3", "t3", "未归类流程", { cli_args: "" });

function makeSchedule() {
  return {
    id: "s1",
    name: "每日计划",
    enabled: true,
    target_type: "queue",
    target_id: "q1",
    schedule_mode: "daily",
    daily_time: "04:30",
    interval_minutes: 240,
    interval_window_enabled: false,
    interval_window_start: "08:00",
    interval_window_end: "23:00",
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    month_days: [1],
    monthly_last_day: false,
    once_datetime: "",
    post_action: "none",
    action_condition: "always",
    sync_to_windows: false,
    wake_to_run: true,
  };
}

function makeQueue() {
  return {
    id: "q1",
    name: "默认队列",
    steps: [
      { step_id: "step_1", tool_id: "p1", wait_after_seconds: 0 },
      { step_id: "step_2", tool_id: "p2", wait_after_seconds: 5 },
    ],
    post_action: "none",
    action_condition: "on_success",
  };
}

function makeHistoryRecord(overrides: Partial<RunHistoryRecord> = {}): RunHistoryRecord {
  return {
    run_id: "run_1",
    tool_id: "p1",
    tool_name: "日常脚本",
    game_id: "g1",
    game_name: "测试游戏",
    start_time: "2026-12-29 08:00:00",
    end_time: "2026-12-29 08:03:00",
    duration_seconds: 180,
    exit_code: 0,
    status: "completed",
    effective_status: "completed",
    ...overrides,
  };
}

function makeInboxItem(
  overrides: Partial<RemoteInboxItem> & Pick<RemoteInboxItem, "seq" | "id">,
): RemoteInboxItem {
  return {
    kind: "daily_report",
    severity: "success",
    title: "运行日报",
    summary: "今日运行正常",
    created_at: "2026-12-29T23:30:00",
    date: "2026-12-29",
    dedupe_key: null,
    payload: {},
    ...overrides,
  };
}

interface StateOptions {
  running_tools?: Record<string, unknown>;
  queue_state?: Record<string, unknown>;
  schedule_states?: Record<string, unknown>;
  history?: RunHistoryRecord[];
  anomalies?: Array<Record<string, unknown>>;
  logs?: string[];
  schedules?: Array<Record<string, unknown>>;
}

let seededPayload: Record<string, unknown> = {};

function makeState(options: StateOptions = {}) {
  return {
    config: {
      games: [GAME_1],
      tools: [TOOL_1, TOOL_EMPTY, TOOL_ORPHAN],
      processes: [PROCESS_1, PROCESS_2, PROCESS_3],
      queues: [makeQueue()],
      schedules: options.schedules ?? [makeSchedule()],
      remote: { enabled: false },
      settings: { close_to_tray_behavior: "ask" },
    },
    adapters: [],
    running_tools: options.running_tools ?? {},
    queue_state: options.queue_state ?? {
      running: false,
      queue_id: "q1",
      queue_name: "默认队列",
    },
    schedule_states: options.schedule_states ?? {},
    shutdown_remaining_seconds: 0,
    history: options.history ?? [],
    anomalies: options.anomalies ?? [],
    logs: options.logs ?? [],
    tray_status: { supported: false, active: false },
  };
}

function resetAllStores(): void {
  wsBridge.stop();
  resetConfigStore();
  resetRuntimeStore();
  resetLogStore();
  resetProcessMonitorStore();
  resetUiStore();
  resetHostStore();
  resetOfflineSyncStore();
}

function seedStores(options: StateOptions = {}): void {
  resetAllStores();
  seededPayload = makeState(options);
  applyAppStateConfig(seededPayload as unknown as Parameters<typeof applyAppStateConfig>[0]);
  applyRuntimeSnapshot(seededPayload as unknown as Parameters<typeof applyRuntimeSnapshot>[0]);
  setAuthStatus(AUTH_STATUS);
  setWsStatus("connected");
}

function renderMobile(standaloneContext?: MobileStandaloneContext) {
  return render(
    <OpticalProvider defaults={OPTICAL_DEFAULTS} storageKey="gab-mobile-views-test-optical">
      <ToastProvider>
        <ConfirmProvider>
          <MobileApp standaloneContext={standaloneContext} />
        </ConfirmProvider>
      </ToastProvider>
    </OpticalProvider>,
  );
}

function navButton(label: string): HTMLButtonElement {
  const nav = screen.getByTestId("mobile-bottom-nav");
  return within(nav).getByRole("button", { name: label }) as HTMLButtonElement;
}

beforeEach(() => {
  vi.stubGlobal("WebSocket", MockWebSocket);
  window.localStorage.clear();
  setRemoteAuthToken(null);
  setApiBaseUrl(null);
  window.history.replaceState({}, "", "/m");
  resetAllStores();
  seedStores();
  gameProcessesPayload = EMPTY_GAME_PROCESSES;

  apiMock.apiGet.mockReset();
  apiMock.apiGet.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.startsWith("/api/state")) return seededPayload;
    if (url.startsWith("/api/adapters")) return { success: true, adapters: [] };
    if (url.startsWith("/api/system/game-processes")) {
      return {
        success: true,
        data: gameProcessesPayload,
        cached: false,
        stale: false,
        refreshing: false,
        updated_at: Date.now(),
      };
    }
    if (url.startsWith("/api/tools/local-discovery/summary")) {
      return {
        success: true,
        tools_dir: "tools",
        total_count: 0,
        managed_count: 0,
        unmanaged_count: 0,
        unmanaged_folders: [],
      };
    }
    return { success: true };
  });
  apiMock.apiFetch.mockReset();
  apiMock.apiFetch.mockResolvedValue({ success: true, tools: [] });
  apiMock.fetchRemoteAuthStatus.mockReset();
  apiMock.fetchRemoteAuthStatus.mockResolvedValue(AUTH_STATUS);
  apiMock.pairRemoteWithCode.mockReset();
  apiMock.pairRemoteWithCode.mockResolvedValue({ success: true, token: "tok" });
  apiMock.logoutRemote.mockReset();
  apiMock.logoutRemote.mockResolvedValue({ success: true });

  for (const key of [
    "startQueue",
    "stopActiveQueue",
    "saveQueue",
    "triggerSchedule",
    "saveSchedule",
    "stopActiveSchedule",
    "stopProcess",
    "stopProcessWebService",
    "runProcess",
    "launchGame",
    "launchToolGui",
    "cancelShutdown",
    "killAllGameProcesses",
    "killManagedProcess",
    "clearAllAnomalies",
    "clearTerminalLogs",
  ] as const) {
    apiMock[key].mockReset();
    apiMock[key].mockResolvedValue({ success: true, message: "操作成功" });
  }
  apiMock.fetchGameProcesses.mockReset();
  apiMock.fetchGameProcesses.mockResolvedValue(EMPTY_GAME_PROCESSES);

  apiMock.getHistoryCalendar.mockReset();
  apiMock.getHistoryCalendar.mockImplementation(async (params?: { month?: string }) => {
    const month = params?.month || "2026-12";
    const dayDate = `${month}-29`;
    return {
      success: true,
      month,
      today: dayDate,
      summary: {
        total_runs: 1,
        completed: 1,
        failed: 0,
        stuck: 0,
        terminated: 0,
        abnormal: 0,
        success_rate: 100,
        total_duration_seconds: 180,
        avg_daily_duration_seconds: 180,
        active_days: 1,
        current_streak_days: 1,
        longest_streak_days: 1,
      },
      days: [
        {
          date: dayDate,
          total: 1,
          completed: 1,
          failed: 0,
          stuck: 0,
          terminated: 0,
          abnormal: 0,
          total_duration_seconds: 180,
          unique_processes: 1,
        },
      ],
      available_months: [month],
    };
  });
  apiMock.getHistoryCalendarYear.mockReset();
  apiMock.getHistoryCalendarYear.mockImplementation(async (params?: { year?: number }) => {
    const year = params?.year || 2026;
    return {
      success: true,
      year,
      today: `${year}-12-29`,
      summary: {
        total_runs: 1,
        completed: 1,
        failed: 0,
        stuck: 0,
        terminated: 0,
        abnormal: 0,
        success_rate: 100,
        total_duration_seconds: 180,
        avg_daily_duration_seconds: 180,
        active_days: 1,
        current_streak_days: 1,
        longest_streak_days: 1,
      },
      days: [],
      available_years: [year],
    };
  });
  apiMock.queryHistoryRecords.mockReset();
  apiMock.queryHistoryRecords.mockResolvedValue({
    success: true,
    total: 1,
    records: [makeHistoryRecord()],
  });
  apiMock.fetchRemoteInbox.mockReset();
  apiMock.fetchRemoteInbox.mockResolvedValue({
    success: true,
    latest_seq: 0,
    has_more: false,
    items: [],
  });
  apiMock.getHistorySyncManifest.mockReset();
  apiMock.getHistorySyncManifest.mockResolvedValue({
    success: true,
    schema_version: 1,
    generated_at: "2026-12-29T12:00:00",
    months: [],
  });
  apiMock.triggerDailyReport.mockReset();
  apiMock.getHistoryLog.mockReset();
  apiMock.getHistoryLog.mockImplementation(async (runId: string) => ({
    success: true,
    run_id: runId,
    tool_name: runId === "run_online" ? "在线流程" : "日常脚本",
    status: "completed",
    duration_seconds: 180,
    start_time: "2026-12-29 08:00:00",
    content: "\u001b[32mhistory log content\u001b[0m",
    truncated: false,
    returned_bytes: 24,
    total_bytes: 24,
  }));
});

afterEach(() => {
  cleanup();
  resetAllStores();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  window.localStorage.clear();
  setRemoteAuthToken(null);
  setApiBaseUrl(null);
  window.history.replaceState({}, "", "/m");
  document.getElementById("optical-viewport")?.remove();
  document.documentElement.removeAttribute("data-gab-shell");
});

describe("Mobile five-page architecture", () => {
  it("renders five bottom navigation tabs and switches pages cleanly", async () => {
    renderMobile();
    const nav = screen.getByTestId("mobile-bottom-nav");
    for (const label of ["总览", "脚本库", "监控", "历史", "通知"]) {
      expect(within(nav).getByRole("button", { name: label })).toBeInTheDocument();
    }
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();

    fireEvent.click(navButton("脚本库"));
    expect(screen.getByTestId("mobile-page-library")).toBeInTheDocument();
    fireEvent.click(navButton("监控"));
    expect(screen.getByTestId("mobile-page-monitor")).toBeInTheDocument();
    fireEvent.click(navButton("历史"));
    expect(screen.getByTestId("mobile-page-history")).toBeInTheDocument();
    expect(await screen.findByTestId("run-history-calendar")).toBeInTheDocument();
    fireEvent.click(navButton("通知"));
    expect(screen.getByTestId("mobile-page-inbox")).toBeInTheDocument();
    fireEvent.click(navButton("总览"));
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();
  });

  it("renders overview read-only host-aligned pipeline preview and schedules with ToolAvatar", async () => {
    seedStores({
      schedules: [
        makeSchedule(),
        { ...makeSchedule(), id: "s2", name: "工具计划", target_type: "tool", target_id: "p1" },
      ],
    });
    renderMobile();

    expect(screen.getByText("运行中任务")).toBeInTheDocument();
    expect(screen.getByText("托管进程")).toBeInTheDocument();
    expect(screen.getByText("今日汇总")).toBeInTheDocument();

    const pipeline = screen.getByTestId("mobile-pipeline-card");
    expect(within(pipeline).getByText("01 / 自动化流水线")).toBeInTheDocument();
    expect(within(pipeline).getByText("2 步")).toBeInTheDocument();
    const steps = within(pipeline).getByTestId("mobile-pipeline-steps");
    expect(within(steps).getByText("流程A")).toBeInTheDocument();
    expect(within(steps).getByText("流程B")).toBeInTheDocument();
    expect(within(steps).getByText("等待 5s")).toBeInTheDocument();
    expect(steps.querySelectorAll('img[src*="/api/tools/t1/icon"]').length).toBe(2);
    expect(within(pipeline).queryByText("调整步骤与结束动作")).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /添加步骤/ })).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /移除步骤/ })).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /上移步骤/ })).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /下移步骤/ })).toBeNull();
    expect(within(pipeline).getByText(/完成后动作/)).toBeInTheDocument();

    fireEvent.click(within(pipeline).getByRole("button", { name: "运行流水线" }));
    await waitFor(() => {
      expect(apiMock.startQueue).toHaveBeenCalledWith("q1");
    });
    expect(apiMock.saveQueue).not.toHaveBeenCalled();

    const schedules = screen.getByTestId("mobile-schedules-card");
    expect(within(schedules).getByText("02 / 多周期定时计划")).toBeInTheDocument();
    const toolSchedule = within(schedules).getByTestId("mobile-schedule-s2");
    expect(toolSchedule.querySelector('img[src*="/api/tools/t1/icon"]')).toBeTruthy();
    fireEvent.click(
      within(schedules).getByRole("switch", { name: "启用定时 每日计划" }),
    );
    await waitFor(() => {
      expect(apiMock.saveSchedule).toHaveBeenCalledWith(
        expect.objectContaining({ id: "s1", enabled: false }),
      );
    });
    const scheduleRow = within(schedules).getByTestId("mobile-schedule-s1");
    expect(scheduleRow).toHaveClass("gab-panel", "optical-prism", "rounded-opt-lg");
    expect(within(schedules).getByTestId("mobile-schedules-list")).toHaveClass("space-y-2");
    expect(schedules.querySelector('[data-mobile-sticky-header="true"]')).toHaveAttribute(
      "data-merged",
      "false",
    );
    fireEvent.click(within(scheduleRow).getByRole("button", { name: /立即运行/ }));
    await waitFor(() => {
      expect(apiMock.triggerSchedule).toHaveBeenCalledWith("s1");
    });
  });

  it("stops a running pipeline and shows queue running status on overview", async () => {
    seedStores({
      queue_state: {
        running: true,
        queue_id: "q1",
        queue_name: "默认队列",
        current_step_index: 0,
        total_steps: 2,
        current_tool_name: "流程A",
      },
    });
    renderMobile();
    const pipeline = screen.getByTestId("mobile-pipeline-card");
    expect(within(pipeline).getByText("执行中 1/2")).toBeInTheDocument();
    fireEvent.click(within(pipeline).getByRole("button", { name: "停止流水线" }));
    await waitFor(() => {
      expect(apiMock.stopActiveQueue).toHaveBeenCalledTimes(1);
    });
  });

  it("renders a flat process library with parent ToolAvatars, no Game/Tool hierarchy, and conflict lock", async () => {
    seedStores({
      running_tools: {
        p1: { tool_id: "p1", tool_name: "流程A", run_kind: "task", pid: 4321, elapsed_seconds: 12 },
      },
    });
    renderMobile();
    fireEvent.click(navButton("脚本库"));

    const library = screen.getByTestId("mobile-library-tab");
    expect(within(library).getByText("01 / 全部流程")).toBeInTheDocument();
    expect(within(library).getByText("3 个流程")).toBeInTheDocument();
    expect(within(library).queryByTestId("mobile-library-game-filter")).toBeNull();
    expect(within(library).queryByTestId("mobile-game-group-g1")).toBeNull();
    expect(within(library).queryByTestId("mobile-tool-card-t1")).toBeNull();

    expect(within(library).getByTestId("mobile-process-list")).toHaveClass("space-y-2");
    const libraryHeader = library.querySelector('[data-mobile-sticky-header="true"]');
    expect(libraryHeader).toHaveAttribute("data-merged", "false");
    expect(libraryHeader).not.toHaveClass("sticky");

    const row1 = within(library).getByTestId("mobile-process-row-p1");
    expect(row1).toHaveClass("gab-panel", "optical-prism", "rounded-opt-lg");
    expect(within(row1).getByText("流程A")).toBeInTheDocument();
    expect(within(row1).getByText("日常工具 · 测试游戏")).toBeInTheDocument();
    expect(row1.querySelector('img[src*="/api/tools/t1/icon"]')).toBeTruthy();
    expect(within(row1).getByRole("button", { name: "终端" })).toBeInTheDocument();
    expect(within(row1).getByRole("button", { name: "停止" })).toBeInTheDocument();

    const row2 = within(library).getByTestId("mobile-process-row-p2");
    expect(within(row2).getByTestId("mobile-process-conflict-p2")).toHaveTextContent(
      "同目录运行中：流程A",
    );
    expect(within(row2).getByRole("button", { name: "运行" })).toBeDisabled();

    const row3 = within(library).getByTestId("mobile-process-row-p3");
    expect(within(row3).getByText("未归类流程")).toBeInTheDocument();
    expect(row3.querySelector('img[src*="/api/tools/t3/icon"]')).toBeTruthy();
    expect(within(row3).getByRole("button", { name: "运行" })).toBeEnabled();
  });

  it("renders monitor sections sequentially without segmented tabs, shows anomalies, and has no terminal scroll trap", async () => {
    seedStores({
      running_tools: {
        p1: { tool_id: "p1", tool_name: "流程A", run_kind: "task", pid: 4321, elapsed_seconds: 65 },
      },
      anomalies: [
        {
          id: "a1",
          timestamp: "2026-12-29 10:00:00",
          tool_id: "p1",
          tool_name: "流程A",
          anomaly_type: "timeout_stuck",
          summary: "长时间无日志输出",
          policy_taken: "terminate",
          run_id: "run_anom",
        },
      ],
      history: [makeHistoryRecord({ run_id: "run_anom", status: "failed", effective_status: "failed" })],
      logs: ["[流程A] hello"],
    });
    gameProcessesPayload = {
      summary: { total_running: 1, total_memory_mb: 256 },
      emulators: [],
      games: [],
      tools: [
        { pid: 555, name: "script.exe", display_name: "脚本浏览器", memory_mb: 256, uptime_str: "2m" },
      ],
      others: [],
    };

    renderMobile();
    fireEvent.click(navButton("监控"));
    const monitor = screen.getByTestId("mobile-monitor-tab");
    expect(within(monitor).getByText("01 / 运行中任务")).toBeInTheDocument();
    expect(within(monitor).getByText("02 / 托管进程")).toBeInTheDocument();
    expect(within(monitor).getByText("03 / 实时终端")).toBeInTheDocument();
    expect(within(monitor).queryByRole("tab")).toBeNull();
    const monitorHeaders = monitor.querySelectorAll('[data-mobile-sticky-header="true"]');
    expect(monitorHeaders).toHaveLength(3);
    for (const header of monitorHeaders) {
      expect(header).toHaveAttribute("data-merged", "false");
      expect(header).not.toHaveClass("sticky");
    }

    const runningRow = within(monitor).getByTestId("mobile-running-task-p1");
    expect(runningRow).toHaveTextContent("PID 4321");
    expect(runningRow.querySelector('img[src*="/api/tools/t1/icon"]')).toBeTruthy();
    expect(within(runningRow).getByRole("button", { name: "终端" })).toBeInTheDocument();
    expect(within(runningRow).getByRole("button", { name: "停止" })).toBeInTheDocument();

    const processSummary = await screen.findByTestId("mobile-process-summary");
    expect(processSummary).toHaveTextContent("总内存 256 MB");
    const processRow = await screen.findByText("脚本浏览器");
    expect(processRow).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "结束" }));
    const killDialog = await screen.findByRole("alertdialog", { name: "结束进程" });
    fireEvent.click(within(killDialog).getByRole("button", { name: "结束进程" }));
    await waitFor(() => {
      expect(apiMock.killManagedProcess).toHaveBeenCalledWith(
        expect.objectContaining({ pid: 555 }),
      );
    });

    expect(within(monitor).getByText("异常告警（1）")).toBeInTheDocument();
    expect(within(monitor).getByText("长时间无日志输出")).toBeInTheDocument();
    expect(within(monitor).getByText("[流程A] hello")).toBeInTheDocument();
    expect(within(monitor).getByRole("switch", { name: "自动跟随" })).toBeInTheDocument();
    const logPane = within(monitor).getByTestId("mobile-terminal-log");
    expect(logPane.className).not.toContain("overscroll-contain");
    expect(logPane.className).toContain("max-h-[42dvh]");
    fireEvent.click(within(monitor).getByRole("button", { name: "展开" }));
    expect(logPane.className).toContain("max-h-[75dvh]");
    fireEvent.click(within(monitor).getByRole("button", { name: "收起" }));
    expect(logPane.className).toContain("max-h-[42dvh]");

    const chip = within(monitor).getByRole("button", { name: "流程A" });
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(monitor).getByRole("button", { name: "清空" }));
    const clearDialog = await screen.findByRole("alertdialog", { name: "清空终端日志" });
    fireEvent.click(within(clearDialog).getByRole("button", { name: "清空日志" }));
    await waitFor(() => {
      expect(apiMock.clearTerminalLogs).toHaveBeenCalledTimes(1);
    });
  });

  it("renders history calendar and execution list sequentially, opens full-page detail, and supports Back", async () => {
    apiMock.queryHistoryRecords.mockResolvedValue({
      success: true,
      total: 1,
      records: [
        makeHistoryRecord({
          run_id: "run_online",
          tool_name: "在线流程",
          start_time: "2026-12-29 09:00:00",
        }),
      ],
    });
    renderMobile();
    fireEvent.click(navButton("历史"));

    const historyTab = screen.getByTestId("mobile-history-tab");
    expect(within(historyTab).getByText("01 / 运行汇总日历")).toBeInTheDocument();
    expect(within(historyTab).getByText("02 / 执行记录列表")).toBeInTheDocument();
    expect(within(historyTab).queryByRole("tab", { name: "执行列表" })).toBeNull();
    const historyHeaders = historyTab.querySelectorAll('[data-mobile-sticky-header="true"]');
    expect(historyHeaders).toHaveLength(2);
    for (const header of historyHeaders) {
      expect(header).toHaveAttribute("data-merged", "false");
      expect(header).not.toHaveClass("sticky");
    }
    expect(await screen.findByTestId("run-history-calendar")).toBeInTheDocument();
    const row = await screen.findByTestId("mobile-history-row-run_online");
    expect(row).toHaveTextContent("在线流程");
    expect(row.closest(".gab-card")).toBeNull();
    expect(row.querySelector('img[src*="/api/tools/t1/icon"]')).toBeTruthy();
    await waitFor(() => {
      expect(apiMock.queryHistoryRecords).toHaveBeenCalledWith({ limit: 80 });
      expect(getOfflineRecentRecords("srv_web").some((rec) => rec.run_id === "run_online")).toBe(true);
    });

    fireEvent.click(screen.getByRole("button", { name: "失败" }));
    expect(await screen.findByText("暂无执行记录")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    expect(await screen.findByTestId("mobile-history-row-run_online")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("mobile-history-row-run_online"));
    const detail = await screen.findByTestId("mobile-history-detail");
    expect(detail).toHaveAttribute("data-gab-mobile-page", "true");
    expect(within(detail).getByText("在线流程")).toBeInTheDocument();
    expect(await within(detail).findByText("history log content")).toBeInTheDocument();
    expect(apiMock.getHistoryLog).toHaveBeenCalled();
    expect(document.querySelector(".optical-drawer")).toBeNull();

    // Browser/Android Back closes the full-page detail without double-pop
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() => {
      expect(screen.queryByTestId("mobile-history-detail")).not.toBeInTheDocument();
    });
  });

  it("paginates the history execution list at 20 rows by default and loads more", async () => {
    const records = Array.from({ length: 45 }, (_, index) =>
      makeHistoryRecord({
        run_id: `run_page_${index + 1}`,
        start_time: `2026-12-29 08:${String(index).padStart(2, "0")}:00`,
      }),
    );
    apiMock.queryHistoryRecords.mockResolvedValue({
      success: true,
      total: records.length,
      records,
    });
    renderMobile();
    fireEvent.click(navButton("历史"));

    const historyList = screen.getByTestId("mobile-history-list");
    await waitFor(() => {
      expect(
        historyList.querySelectorAll('[data-testid^="mobile-history-row-"]').length,
      ).toBe(20);
    });
    expect(
      within(historyList).getByRole("button", { name: /加载更多（剩余 25 条）/ }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(historyList).getByRole("button", { name: /加载更多（剩余 25 条）/ }),
    );
    await waitFor(() => {
      expect(
        historyList.querySelectorAll('[data-testid^="mobile-history-row-"]').length,
      ).toBe(40);
    });
    expect(
      within(historyList).getByRole("button", { name: /加载更多（剩余 5 条）/ }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(historyList).getByRole("button", { name: /加载更多（剩余 5 条）/ }),
    );
    await waitFor(() => {
      expect(
        historyList.querySelectorAll('[data-testid^="mobile-history-row-"]').length,
      ).toBe(45);
    });
  });

  it("renders offline cached execution records without calling host APIs", async () => {
    await hydrateHost("srv_off");
    await cacheRecentRecords("srv_off", [
      makeHistoryRecord({
        run_id: "run_off",
        tool_name: "离线缓存任务",
        start_time: "2026-12-28 10:00:00",
        status: "failed",
        effective_status: "failed",
        exit_code: 2,
        summary: "退出码异常",
      }),
    ]);
    apiMock.queryHistoryRecords.mockClear();

    renderMobile({
      serverId: "srv_off",
      serverName: "离线主机",
      routeLabel: "离线",
      isOffline: true,
      offlineReason: "网络不可达",
    });
    fireEvent.click(navButton("历史"));
    expect(screen.getByTestId("mobile-offline-banner")).toHaveTextContent("离线缓存模式");
    expect(screen.getByTestId("run-history-calendar")).toBeInTheDocument();
    const offlineRow = await screen.findByTestId("mobile-history-row-run_off");
    expect(offlineRow).toHaveTextContent("离线缓存任务");
    expect(offlineRow).toHaveTextContent("异常 (2)");
    const historyList = screen.getByTestId("mobile-history-list");
    expect(within(historyList).getByText("离线缓存")).toBeInTheDocument();
    expect(apiMock.queryHistoryRecords).not.toHaveBeenCalled();
  });

  it("renders inbox daily reports only, real game icons, and opens full-page detail from abnormal items", async () => {
    await hydrateHost("srv_inbox");
    await cacheRecentRecords("srv_inbox", [
      makeHistoryRecord({
        run_id: "run_abn_1",
        tool_name: "异常脚本",
        status: "failed",
        effective_status: "failed",
        exit_code: 1,
      }),
    ]);
    await ingestLiveInboxItem(
      "srv_inbox",
      makeInboxItem({
        seq: 1,
        id: "daily_report:2026-12-29",
        title: "2026-12-29 运行日报",
        payload: {
          date: "2026-12-29",
          total_runs: 5,
          completed: 4,
          abnormal: 1,
          total_duration_seconds: 600,
          games: [
            {
              game_id: "g1",
              game_name: "测试游戏",
              total: 5,
              completed: 4,
              abnormal: 1,
              total_duration_seconds: 600,
            },
          ],
          abnormal_items: [
            {
              run_id: "run_abn_1",
              process_name: "异常脚本",
              game_name: "测试游戏",
              status: "failed",
              start_time: "2026-12-29 08:00:00",
              exit_code: 1,
              error_summary: "退出码 1",
            },
          ],
        },
      }),
      1,
    );
    await ingestLiveInboxItem(
      "srv_inbox",
      makeInboxItem({
        seq: 2,
        id: "run_failed:2",
        kind: "run_failed",
        severity: "error",
        title: "流程运行失败",
        summary: "流程A 退出码非零",
        date: "2026-12-29",
      }),
      2,
    );
    await ingestLiveInboxItem(
      "srv_inbox",
      makeInboxItem({
        seq: 3,
        id: "queue_completed:3",
        kind: "queue_completed",
        severity: "success",
        title: "队列执行完成",
        summary: "全部步骤完成",
        date: "2026-12-29",
      }),
      3,
    );

    renderMobile({
      serverId: "srv_inbox",
      serverName: "离线主机",
      routeLabel: "离线",
      isOffline: true,
      offlineReason: "连接超时",
    });
    fireEvent.click(navButton("通知"));
    const inbox = await screen.findByTestId("mobile-inbox-view");
    expect(within(inbox).getByText("01 / 每日运行日报")).toBeInTheDocument();
    expect(inbox.querySelector('[data-mobile-sticky-header="true"]')).toHaveAttribute(
      "data-merged",
      "false",
    );
    expect(within(inbox).getByRole("button", { name: "生成今日日报" })).toBeInTheDocument();
    expect(within(inbox).getByRole("button", { name: "全部已读" })).toBeInTheDocument();
    expect(within(inbox).queryByRole("tab")).toBeNull();
    expect(within(inbox).getByText("2026-12-29 运行日报")).toBeInTheDocument();
    expect(within(inbox).queryByText("流程运行失败")).toBeNull();
    expect(within(inbox).queryByText("队列执行完成")).toBeNull();

    fireEvent.click(within(inbox).getByRole("button", { name: /游戏明细/ }));
    expect(within(inbox).getByText("测试游戏")).toBeInTheDocument();
    expect(within(inbox).getByText("4/5")).toBeInTheDocument();
    expect(inbox.querySelector('img[src*="/api/games/icon"]')).toBeTruthy();

    fireEvent.click(within(inbox).getByTestId("inbox-abnormal-run_abn_1"));
    const detail = await screen.findByTestId("mobile-history-detail");
    expect(detail).toHaveAttribute("data-gab-mobile-page", "true");
    expect(within(detail).getByTestId("mobile-history-detail-offline")).toBeInTheDocument();
    expect(within(detail).getByText("异常脚本")).toBeInTheDocument();
    fireEvent.click(within(detail).getByRole("button", { name: "返回执行记录" }));
    await waitFor(() => {
      expect(screen.queryByTestId("mobile-history-detail")).not.toBeInTheDocument();
    });
  });

  it("renders inbox notifications synced from an online host", async () => {
    apiMock.fetchRemoteInbox.mockResolvedValue({
      success: true,
      latest_seq: 1,
      has_more: false,
      items: [
        makeInboxItem({
          seq: 1,
          id: "daily_report:2026-12-29",
          title: "2026-12-29 运行日报",
          payload: { date: "2026-12-29", total_runs: 1, completed: 1, abnormal: 0, total_duration_seconds: 60 },
        }),
      ],
    });
    renderMobile();
    fireEvent.click(navButton("通知"));
    const inbox = await screen.findByTestId("mobile-inbox-view");
    expect(await within(inbox).findByText("2026-12-29 运行日报")).toBeInTheDocument();
    expect(apiMock.fetchRemoteInbox).toHaveBeenCalled();
  });

  it("detects active schedule without explicit running flag and allows stopping", async () => {
    seedStores({
      schedule_states: {
        s1: { schedule_id: "s1", schedule_name: "每日计划", status: "running" },
      },
    });
    renderMobile();
    const schedules = screen.getByTestId("mobile-schedules-card");
    const stopBtn = within(schedules).getByRole("button", { name: /停止定时/ });
    fireEvent.click(stopBtn);
    await waitFor(() => {
      expect(apiMock.stopActiveSchedule).toHaveBeenCalledWith("s1");
    });
  });

  it("disables mutations with offline guards when offline", async () => {
    const offline = {
      serverId: "srv_offline",
      serverName: "离线主机",
      routeLabel: "离线",
      isOffline: true,
    };
    renderMobile(offline);
    const pipeline = screen.getByTestId("mobile-pipeline-card");
    expect(within(pipeline).getByRole("button", { name: "运行流水线" })).toBeDisabled();
    const schedules = screen.getByTestId("mobile-schedules-card");
    expect(within(schedules).getByRole("switch", { name: "启用定时 每日计划" })).toBeDisabled();
    expect(within(schedules).getByRole("button", { name: /立即运行/ })).toBeDisabled();

    fireEvent.click(navButton("脚本库"));
    const library = screen.getByTestId("mobile-library-tab");
    expect(within(library).queryByRole("button", { name: "启动游戏" })).toBeNull();
    expect(within(library).queryByRole("button", { name: "启动 GUI" })).toBeNull();
    const runButtons = within(library).getAllByRole("button", { name: "运行" });
    expect(runButtons.length).toBeGreaterThan(0);
    for (const btn of runButtons) expect(btn).toBeDisabled();
    expect(apiMock.startQueue).not.toHaveBeenCalled();
    expect(apiMock.runProcess).not.toHaveBeenCalled();
  });

  it("shows read-only pipeline steps while the queue is running without any edit controls", async () => {
    seedStores({
      queue_state: {
        running: true,
        queue_id: "q1",
        queue_name: "默认队列",
        current_step_index: 0,
        total_steps: 2,
        current_tool_name: "流程A",
        step_results: { step_1: "running" },
      },
    });
    renderMobile();
    const pipeline = screen.getByTestId("mobile-pipeline-card");
    expect(within(pipeline).getByText("执行中 1/2")).toBeInTheDocument();
    expect(within(pipeline).getByRole("button", { name: "停止流水线" })).toBeInTheDocument();
    expect(within(pipeline).getByText("运行中")).toBeInTheDocument();
    expect(within(pipeline).queryByRole("button", { name: /移除步骤/ })).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /上移步骤/ })).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /下移步骤/ })).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /添加步骤/ })).toBeNull();
    expect(within(pipeline).queryByText("调整步骤与结束动作")).toBeNull();
  });

  it("ignores unresolved running snapshots for same-directory conflict locks", () => {
    seedStores({
      running_tools: {
        ghost: { tool_id: "", tool_name: "幽灵进程", run_kind: "task", pid: 99 },
      },
    });
    renderMobile();
    fireEvent.click(navButton("脚本库"));
    const row2 = screen.getByTestId("mobile-process-row-p2");
    expect(within(row2).queryByTestId("mobile-process-conflict-p2")).toBeNull();
    expect(within(row2).getByRole("button", { name: "运行" })).toBeEnabled();
  });

  it("only shows anomaly log link for an exact run link", () => {
    seedStores({
      anomalies: [
        {
          id: "a_unlinked",
          timestamp: "2026-12-29 10:00:00",
          tool_id: "p1",
          tool_name: "流程A",
          anomaly_type: "timeout_stuck",
          summary: "无精确关联日志",
          policy_taken: "terminate",
        },
        {
          id: "a_linked",
          timestamp: "2026-12-29 10:05:00",
          tool_id: "p1",
          tool_name: "流程A",
          anomaly_type: "timeout_stuck",
          summary: "精确关联日志",
          policy_taken: "terminate",
        },
      ],
      history: [
        makeHistoryRecord({ run_id: "run_unrelated", status: "failed", effective_status: "failed" }),
        makeHistoryRecord({
          run_id: "run_exact",
          anomaly_id: "a_linked",
          status: "failed",
          effective_status: "failed",
        }),
      ],
    });
    renderMobile();
    fireEvent.click(navButton("监控"));
    const unlinked = screen.getByTestId("mobile-anomaly-a_unlinked");
    expect(within(unlinked).queryByRole("button", { name: "查看日志" })).toBeNull();
    const linked = screen.getByTestId("mobile-anomaly-a_linked");
    expect(within(linked).getByRole("button", { name: "查看日志" })).toBeInTheDocument();
  });
});
