import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setRemoteAuthToken } from "../api/client.js";
import type {
  AppStatePayload,
  GameProcessesPayload,
  RemoteAuthStatus,
  ScheduleItem,
} from "../api/types.js";
import { MobileApp, type MobileStandaloneContext } from "../components/mobile/MobileApp.js";
import { ConfirmProvider, ToastProvider } from "../components/overlay/index.js";
import { hydrateHost, ingestLiveInboxItem } from "../mobile/index.js";
import { resetHostStore, resetOfflineSyncStore } from "../mobile/index.js";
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
  setShutdownRemainingSeconds,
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
  triggerSchedule: vi.fn(),
  saveSchedule: vi.fn(),
  stopActiveSchedule: vi.fn(),
  stopProcess: vi.fn(),
  stopProcessWebService: vi.fn(),
  runProcess: vi.fn(),
  logoutRemote: vi.fn(),
  cancelShutdown: vi.fn(),
  fetchGameProcesses: vi.fn(),
  killAllGameProcesses: vi.fn(),
  getHistoryCalendar: vi.fn(),
  getHistoryCalendarYear: vi.fn(),
  queryHistoryRecords: vi.fn(),
  getHistoryLog: vi.fn(),
}));

vi.mock("../api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../api/client.js")>("../api/client.js");
  return {
    ...actual,
    apiGet: apiMock.apiGet,
    apiFetch: apiMock.apiFetch,
    fetchRemoteAuthStatus: apiMock.fetchRemoteAuthStatus,
    pairRemoteWithCode: apiMock.pairRemoteWithCode,
    startQueue: apiMock.startQueue,
    stopActiveQueue: apiMock.stopActiveQueue,
    triggerSchedule: apiMock.triggerSchedule,
    saveSchedule: apiMock.saveSchedule,
    stopActiveSchedule: apiMock.stopActiveSchedule,
    stopProcess: apiMock.stopProcess,
    stopProcessWebService: apiMock.stopProcessWebService,
    runProcess: apiMock.runProcess,
    logoutRemote: apiMock.logoutRemote,
    cancelShutdown: apiMock.cancelShutdown,
    fetchGameProcesses: apiMock.fetchGameProcesses,
    killAllGameProcesses: apiMock.killAllGameProcesses,
    getHistoryCalendar: apiMock.getHistoryCalendar,
    getHistoryCalendarYear: apiMock.getHistoryCalendarYear,
    queryHistoryRecords: apiMock.queryHistoryRecords,
    getHistoryLog: apiMock.getHistoryLog,
  };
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
};

const EMPTY_GAME_PROCESSES: GameProcessesPayload = {
  summary: { total_running: 0, total_memory_mb: 0 },
  emulators: [],
  games: [],
  tools: [],
  others: [],
};

function makeSchedule(overrides: Partial<ScheduleItem> = {}): ScheduleItem {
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
    ...overrides,
  };
}

interface StateOptions {
  schedules?: ScheduleItem[];
  queue_state?: AppStatePayload["queue_state"];
  shutdown_remaining_seconds?: number;
}

function makeState(options: StateOptions = {}): AppStatePayload {
  return {
    config: {
      games: [{ id: "g1", name: "测试游戏", platform: "pc" }],
      tools: [],
      queues: [{ id: "q1", name: "默认队列" }],
      schedules: (options.schedules ?? []) as unknown as AppStatePayload["config"]["schedules"],
      remote: { enabled: false },
      settings: { close_to_tray_behavior: "ask" },
    },
    adapters: {},
    running_tools: {},
    queue_state: options.queue_state ?? {
      running: false,
      queue_id: "q1",
      queue_name: "默认队列",
    },
    schedule_states: {},
    shutdown_remaining_seconds: options.shutdown_remaining_seconds ?? 0,
    history: [],
    anomalies: [],
    logs: [],
    tray_status: { supported: false, active: false },
  };
}

let seededPayload: AppStatePayload = makeState();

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

function seedStores(options: StateOptions = {}): AppStatePayload {
  seededPayload = makeState(options);
  applyAppStateConfig(seededPayload);
  applyRuntimeSnapshot(seededPayload);
  setAuthStatus(AUTH_STATUS);
  setWsStatus("connected");
  if (typeof options.shutdown_remaining_seconds === "number") {
    setShutdownRemainingSeconds(options.shutdown_remaining_seconds);
  }
  return seededPayload;
}

function renderMobile(standaloneContext?: MobileStandaloneContext) {
  return render(
    <OpticalProvider defaults={OPTICAL_DEFAULTS} storageKey="gab-mobile-test-optical">
      <ToastProvider>
        <ConfirmProvider>
          <MobileApp standaloneContext={standaloneContext} />
        </ConfirmProvider>
      </ToastProvider>
    </OpticalProvider>,
  );
}

function getToastRegion(): HTMLElement {
  return screen.getByRole("region", { name: "系统通知" });
}

function getNavTab(label: string): HTMLButtonElement {
  const nav = screen.getByTestId("mobile-bottom-nav");
  return within(nav).getByRole("button", { name: label }) as HTMLButtonElement;
}

beforeEach(() => {
  vi.stubGlobal("WebSocket", MockWebSocket);
  window.localStorage.clear();
  setRemoteAuthToken(null);
  window.history.replaceState({}, "", "/m");
  resetAllStores();
  seedStores();

  apiMock.apiGet.mockReset();
  apiMock.apiGet.mockImplementation(async (path: unknown) => {
    const url = String(path);
    if (url.startsWith("/api/state")) return seededPayload;
    if (url.startsWith("/api/adapters")) return { success: true, adapters: [] };
    if (url.startsWith("/api/system/game-processes")) {
      return { success: true, data: EMPTY_GAME_PROCESSES };
    }
    if (url.startsWith("/api/system/instance-info")) {
      return {
        pid: 4242,
        base_dir: "/srv/gab",
        is_admin: true,
        web_exists: true,
        running_tools_count: 0,
        queue_running: false,
      };
    }
    if (url.startsWith("/api/system/self-update/status")) {
      return {
        current_version: "v0.7.3",
        is_portable: true,
        is_git_source: false,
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
  apiMock.getHistoryLog.mockReset();
  apiMock.getHistoryLog.mockImplementation(async (runId: string) => ({
    success: true,
    run_id: runId,
    tool_name: "日常脚本",
    status: "completed",
    duration_seconds: 180,
    content: "\u001b[32mhello mobile detail log\u001b[0m",
    truncated: false,
    returned_bytes: 33,
    total_bytes: 33,
  }));
  apiMock.apiFetch.mockReset();
  apiMock.apiFetch.mockResolvedValue({ success: true, tools: [] });
  apiMock.fetchRemoteAuthStatus.mockReset();
  apiMock.fetchRemoteAuthStatus.mockResolvedValue(AUTH_STATUS);

  apiMock.pairRemoteWithCode.mockReset();
  apiMock.pairRemoteWithCode.mockResolvedValue({
    success: true,
    token: "paired-token-123",
    message: "配对成功",
  });
  apiMock.startQueue.mockReset();
  apiMock.startQueue.mockResolvedValue({ success: true, message: "队列已启动" });
  apiMock.stopActiveQueue.mockReset();
  apiMock.stopActiveQueue.mockResolvedValue({ success: true, message: "已停止队列" });
  apiMock.triggerSchedule.mockReset();
  apiMock.triggerSchedule.mockResolvedValue({ success: true, message: "已触发计划" });
  apiMock.saveSchedule.mockReset();
  apiMock.saveSchedule.mockResolvedValue({ success: true, message: "计划已保存" });
  apiMock.stopActiveSchedule.mockReset();
  apiMock.stopActiveSchedule.mockResolvedValue({ success: true, message: "已停止计划" });
  apiMock.stopProcess.mockReset();
  apiMock.stopProcess.mockResolvedValue({ success: true, message: "已停止任务" });
  apiMock.stopProcessWebService.mockReset();
  apiMock.stopProcessWebService.mockResolvedValue({ success: true, message: "已停止 Web 服务" });
  apiMock.runProcess.mockReset();
  apiMock.runProcess.mockResolvedValue({ success: true, message: "已启动任务" });
  apiMock.logoutRemote.mockReset();
  apiMock.logoutRemote.mockResolvedValue({ success: true, message: "已退出" });
  apiMock.cancelShutdown.mockReset();
  apiMock.cancelShutdown.mockResolvedValue({ success: true, message: "已取消自动关机" });
  apiMock.fetchGameProcesses.mockReset();
  apiMock.fetchGameProcesses.mockResolvedValue(EMPTY_GAME_PROCESSES);
  apiMock.killAllGameProcesses.mockReset();
  apiMock.killAllGameProcesses.mockResolvedValue({ success: true, message: "已清理所有相关进程" });
  apiMock.getHistoryCalendar.mockReset();
  apiMock.getHistoryCalendar.mockImplementation(async (params?: { month?: string }) => {
    const month = params?.month || "2026-12";
    const dayDate = `${month}-12`;
    return {
      success: true,
      month,
      today: dayDate,
      summary: {
        total_runs: 3,
        completed: 2,
        failed: 1,
        stuck: 0,
        terminated: 0,
        abnormal: 1,
        success_rate: 66.7,
        total_duration_seconds: 180,
        avg_daily_duration_seconds: 180,
        active_days: 1,
        current_streak_days: 1,
        longest_streak_days: 1,
      },
      days: [
        {
          date: dayDate,
          total: 3,
          completed: 2,
          failed: 1,
          stuck: 0,
          terminated: 0,
          abnormal: 1,
          total_duration_seconds: 180,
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
      today: `${year}-12-12`,
      summary: {
        total_runs: 3,
        completed: 2,
        failed: 1,
        stuck: 0,
        terminated: 0,
        abnormal: 1,
        success_rate: 66.7,
        total_duration_seconds: 180,
        avg_daily_duration_seconds: 180,
        active_days: 1,
        current_streak_days: 1,
        longest_streak_days: 1,
      },
      days: [
        {
          date: `${year}-12-12`,
          total: 3,
          completed: 2,
          failed: 1,
          stuck: 0,
          terminated: 0,
          abnormal: 1,
          total_duration_seconds: 180,
        },
      ],
      available_years: [year],
    };
  });
  apiMock.queryHistoryRecords.mockReset();
  apiMock.queryHistoryRecords.mockResolvedValue({
    success: true,
    total: 1,
    records: [
      {
        run_id: "mob-run-1",
        tool_id: "t1",
        tool_name: "日常脚本",
        game_id: "g1",
        game_name: "测试游戏",
        start_time: "2026-12-12 08:30:00",
        end_time: "2026-12-12 08:33:00",
        duration_seconds: 180,
        exit_code: 0,
        status: "completed",
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  resetAllStores();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  window.localStorage.clear();
  setRemoteAuthToken(null);
  window.history.replaceState({}, "", "/m");
  document.getElementById("optical-viewport")?.remove();
  for (const attr of [
    "data-theme",
    "data-prism",
    "data-ambient",
    "data-font",
    "data-optical-reduced",
    "data-overlay-open",
    "data-gab-shell",
  ]) {
    document.documentElement.removeAttribute(attr);
  }
});

describe("MobileApp", () => {
  it("renders docked viewport shell, GAB logo, single scrollable main, and bottom nav OUTSIDE #optical-viewport", async () => {
    renderMobile();

    expect(document.documentElement).toHaveAttribute("data-gab-shell", "mobile");
    const header = screen.getByTestId("mobile-header");
    expect(header.querySelectorAll("polygon").length).toBeGreaterThanOrEqual(2);
    expect(within(header).queryByText("GB")).toBeNull();
    expect(within(header).queryByText("GAB")).toBeNull();

    const viewport = document.getElementById("optical-viewport");
    const bottomNav = screen.getByTestId("mobile-bottom-nav");
    expect(viewport).not.toBeNull();
    expect(header).toHaveClass("optical-flat-nav", "absolute", "inset-x-0", "top-0");
    expect(header).not.toHaveClass("optical-liquid-glass");
    expect(bottomNav).not.toHaveClass("fixed");
    expect(bottomNav).toHaveClass("optical-liquid-glass", "absolute", "inset-x-0", "bottom-0");
    expect(bottomNav).not.toHaveClass("border-t");
    expect(bottomNav.className).not.toContain("border-border-subtle");
    const libraryIcon = getNavTab("脚本库").querySelector("svg");
    expect(libraryIcon).not.toBeNull();
    expect(libraryIcon).toHaveClass("lucide-terminal");
    expect(viewport?.contains(bottomNav)).toBe(false);
    expect(bottomNav.parentElement).not.toBe(viewport);

    const mains = screen.getAllByRole("main");
    expect(mains).toHaveLength(1);
    const main = mains[0]!;
    expect(main).toHaveClass(
      "h-full",
      "w-full",
      "overflow-y-auto",
      "overscroll-y-contain",
      "pt-0",
      "pb-0",
    );
    expect(main.querySelector('[class*="pt-[calc(3rem+env(safe-area-inset-top,0px))]"]')).not.toBeNull();
    expect(viewport?.contains(main)).toBe(true);
    expect(main.closest("#optical-viewport")).toBe(viewport);

    // Open a ConfirmProvider overlay via emergency kill and verify bottom nav stays outside #optical-viewport
    fireEvent.click(getNavTab("监控"));
    await screen.findByText("02 / 托管进程");
    fireEvent.click(screen.getByRole("button", { name: "一键清理" }));
    const dialog = await screen.findByRole("alertdialog", { name: "一键清理全部进程" });
    expect(viewport?.contains(bottomNav)).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(document.querySelector(".optical-dialog-layer")).toBeNull();
    });
  });

  it("auto-pairs with ?pair= code, strips the query, and stores the remote token", async () => {
    window.history.replaceState({}, "", "/m?pair=ABCD12");
    expect(window.location.search).toBe("?pair=ABCD12");
    const replaceStateSpy = vi.spyOn(window.history, "replaceState");

    renderMobile();

    await waitFor(() => {
      expect(apiMock.pairRemoteWithCode).toHaveBeenCalledWith("ABCD12", true);
    });
    await waitFor(() => {
      expect(window.localStorage.getItem("gab_remote_token")).toBe("paired-token-123");
    });
    expect(window.location.pathname).toBe("/m");
    expect(window.location.search).toBe("");
    expect(replaceStateSpy).toHaveBeenCalledWith({}, "", "/m");
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("扫码配对成功");
    });
  });

  it("switches between the five bottom navigation tabs", async () => {
    renderMobile();

    expect(getNavTab("总览")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();

    fireEvent.click(getNavTab("脚本库"));
    expect(screen.getByTestId("mobile-page-library")).toBeInTheDocument();
    expect(getNavTab("脚本库")).toHaveAttribute("aria-current", "page");

    fireEvent.click(getNavTab("监控"));
    expect(screen.getByTestId("mobile-page-monitor")).toBeInTheDocument();
    expect(getNavTab("监控")).toHaveAttribute("aria-current", "page");
    expect(getNavTab("总览")).not.toHaveAttribute("aria-current");
    await waitFor(() => {
      expect(apiMock.apiGet).toHaveBeenCalledWith(
        "/api/system/game-processes",
        expect.anything(),
      );
    });

    fireEvent.click(getNavTab("历史"));
    expect(screen.getByTestId("mobile-page-history")).toBeInTheDocument();
    expect(getNavTab("历史")).toHaveAttribute("aria-current", "page");

    fireEvent.click(getNavTab("通知"));
    expect(screen.getByTestId("mobile-page-inbox")).toBeInTheDocument();
    expect(getNavTab("通知")).toHaveAttribute("aria-current", "page");

    fireEvent.click(getNavTab("总览"));
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();
    expect(getNavTab("总览")).toHaveAttribute("aria-current", "page");
    expect(getNavTab("通知")).not.toHaveAttribute("aria-current");
  });

  it("switches tabs via horizontal touch swipe with edge/vertical guards", () => {
    renderMobile();
    const main = screen.getByTestId("mobile-page-overview");
    const swipe = (
      startX: number,
      startY: number,
      endX: number,
      endY: number,
    ) => {
      fireEvent.touchStart(main, {
        touches: [{ clientX: startX, clientY: startY, identifier: 1 }],
        changedTouches: [{ clientX: startX, clientY: startY, identifier: 1 }],
      });
      fireEvent.touchMove(main, {
        touches: [{ clientX: endX, clientY: endY, identifier: 1 }],
        changedTouches: [{ clientX: endX, clientY: endY, identifier: 1 }],
      });
      fireEvent.touchEnd(main, {
        touches: [],
        changedTouches: [{ clientX: endX, clientY: endY, identifier: 1 }],
      });
    };

    // Vertical scroll never flips tabs.
    swipe(300, 200, 330, 420);
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();

    // Swipe left advances to the next tab (forward slide).
    swipe(300, 200, 180, 210);
    expect(screen.getByTestId("mobile-page-library")).toBeInTheDocument();
    expect(
      document.querySelector('.optical-slide-pane[data-slide-dir="forward"]'),
    ).not.toBeNull();

    // Swipe from the screen edge is ignored (Android system back gesture).
    swipe(10, 200, 160, 205);
    expect(screen.getByTestId("mobile-page-library")).toBeInTheDocument();

    // Swipe right returns to the previous tab (backward slide).
    swipe(180, 200, 320, 210);
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();

    // Non-scrollable ancestors (e.g. negative-margin sticky wrappers or truncate text
    // where scrollWidth > clientWidth with overflow-x: visible/hidden) MUST NOT block swipe.
    const overviewHeader = screen
      .getByTestId("mobile-page-overview")
      .querySelector('[data-mobile-sticky-header="true"]') as HTMLElement;
    expect(overviewHeader).not.toBeNull();
    Object.defineProperty(overviewHeader, "scrollWidth", { value: 420, configurable: true });
    Object.defineProperty(overviewHeader, "clientWidth", { value: 390, configurable: true });
    fireEvent.touchStart(overviewHeader, {
      touches: [{ clientX: 280, clientY: 180, identifier: 2 }],
      changedTouches: [{ clientX: 280, clientY: 180, identifier: 2 }],
    });
    fireEvent.touchMove(overviewHeader, {
      touches: [{ clientX: 160, clientY: 185, identifier: 2 }],
      changedTouches: [{ clientX: 160, clientY: 185, identifier: 2 }],
    });
    fireEvent.touchEnd(overviewHeader, {
      touches: [],
      changedTouches: [{ clientX: 160, clientY: 185, identifier: 2 }],
    });
    expect(screen.getByTestId("mobile-page-library")).toBeInTheDocument();

    // Layered optical glass: overlaid header (.optical-flat-nav) & bottom nav (.optical-liquid-glass)
    // refract scrolling <main> content directly without double-scrim .optical-pb-* layers suffocating them.
    expect(document.querySelector(".optical-pb-top.optical-pb-scoped")).toBeNull();
    expect(document.querySelector(".optical-pb-bottom.optical-pb-scoped")).toBeNull();
    expect(screen.getByTestId("mobile-header")).toHaveClass("optical-flat-nav", "absolute", "top-0");
    expect(screen.getByTestId("mobile-bottom-nav")).toHaveClass("optical-liquid-glass", "absolute", "bottom-0");

    // Scrolling past a section header collapses its title + actions directly into the single top glass bar.
    const libraryMain = screen.getByTestId("mobile-page-library");
    const mobileHeader = screen.getByTestId("mobile-header");
    const librarySection = libraryMain.querySelector(
      '[data-mobile-sticky-header="true"]',
    ) as HTMLElement;
    expect(librarySection).not.toBeNull();
    expect(mobileHeader).toHaveAttribute("data-merged-section", "false");

    vi.spyOn(mobileHeader, "getBoundingClientRect").mockReturnValue({
      top: 0,
      bottom: 48,
      left: 0,
      right: 390,
      width: 390,
      height: 48,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(librarySection, "getBoundingClientRect").mockReturnValue({
      top: 20,
      bottom: 64,
      left: 0,
      right: 390,
      width: 390,
      height: 44,
      x: 0,
      y: 20,
      toJSON: () => ({}),
    });
    Object.defineProperty(libraryMain, "scrollTop", { value: 40, writable: true, configurable: true });
    fireEvent.scroll(libraryMain);

    expect(mobileHeader).toHaveAttribute("data-merged-section", "true");
    expect(screen.getByTestId("mobile-header-merged-title")).toHaveTextContent("01 / 全部流程");
    expect(librarySection).toHaveAttribute("data-merged", "true");

    // Scrolling back to top restores the default host/status header cleanly.
    Object.defineProperty(libraryMain, "scrollTop", { value: 0, writable: true, configurable: true });
    fireEvent.scroll(libraryMain);
    expect(mobileHeader).toHaveAttribute("data-merged-section", "false");
    expect(screen.queryByTestId("mobile-header-merged")).toBeNull();
    expect(librarySection).toHaveAttribute("data-merged", "false");
  });

  it("starts the idle queue from overview", async () => {
    seedStores({
      queue_state: { running: false, queue_id: "q1", queue_name: "默认队列" },
    });
    renderMobile();

    fireEvent.click(screen.getByRole("button", { name: "运行流水线" }));

    await waitFor(() => {
      expect(apiMock.startQueue).toHaveBeenCalledWith("q1");
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已启动队列");
    });
  });

  it("stops the running queue from overview", async () => {
    seedStores({
      queue_state: {
        running: true,
        queue_id: "q1",
        queue_name: "默认队列",
        current_step_index: 0,
        total_steps: 1,
      },
    });
    renderMobile();

    fireEvent.click(screen.getByRole("button", { name: "停止流水线" }));

    await waitFor(() => {
      expect(apiMock.stopActiveQueue).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已请求停止队列");
    });
  });

  it("triggers a schedule and toggles its enabled switch from overview", async () => {
    seedStores({ schedules: [makeSchedule()] });
    renderMobile();

    fireEvent.click(screen.getByRole("switch", { name: "启用定时 每日计划" }));
    await waitFor(() => {
      expect(apiMock.saveSchedule).toHaveBeenCalledWith(
        expect.objectContaining({ id: "s1", enabled: false }),
      );
    });

    const schedules = screen.getByTestId("mobile-schedules-card");
    const triggerButton = within(schedules).getByRole("button", { name: /立即运行/ });
    await waitFor(() => {
      expect(triggerButton).toBeEnabled();
    });
    fireEvent.click(triggerButton);

    await waitFor(() => {
      expect(apiMock.triggerSchedule).toHaveBeenCalledWith("s1");
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已触发定时计划");
    });
  });

  it("cancels the shutdown countdown from ShutdownBanner", async () => {
    seedStores({ shutdown_remaining_seconds: 30 });
    renderMobile();

    const banner = await screen.findByTestId("shutdown-banner");
    fireEvent.click(within(banner).getByRole("button", { name: "取消关机" }));

    await waitFor(() => {
      expect(apiMock.cancelShutdown).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已取消自动关机");
    });
  });

  it("renders compact history calendar view, no-table daily list, and supports year view & touch swipe", async () => {
    renderMobile();

    fireEvent.click(getNavTab("历史"));

    const cal = await screen.findByTestId("run-history-calendar");
    expect(cal).toHaveAttribute("data-compact", "true");

    // 移动端当日明细采用无横滚列表而非宽表格
    const detail = await screen.findByTestId("calendar-day-detail");
    await waitFor(() => {
      expect(within(detail).getByRole("listitem")).toHaveTextContent("日常脚本");
    });
    expect(detail.querySelector("table")).toBeNull();

    // 移动端禁用粘滞悬停浮层
    const anyCell = cal.querySelector<HTMLButtonElement>('[data-in-range="true"]');
    expect(anyCell).toBeTruthy();
    expect(anyCell!.className).toContain("gab-cal-tile-month-compact");
    fireEvent.mouseEnter(anyCell!);
    expect(screen.queryByTestId("calendar-hover-tooltip")).toBeNull();

    // 切换到年汇总后隐藏当日明细列表，点击年汇总格跳回月汇总
    fireEvent.click(within(cal).getByRole("tab", { name: "年汇总" }));
    const yearMap = await screen.findByTestId("calendar-year-heatmap");
    expect(yearMap).toBeInTheDocument();
    expect(screen.queryByTestId("calendar-day-detail")).toBeNull();

    const yearCell = yearMap.querySelector<HTMLButtonElement>('[data-in-range="true"]');
    expect(yearCell).toBeTruthy();
    fireEvent.click(yearCell!);
    await screen.findByTestId("calendar-month-workspace");

    // 触摸左右滑动切换月份
    const workspace = screen.getByTestId("calendar-month-workspace");
    const headingBefore = screen.getByTestId("calendar-period-heading").textContent;
    const makeTouchPointer = (type: string, clientX: number) => {
      const evt = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 160, button: -1 });
      Object.defineProperty(evt, "pointerId", { value: 7 });
      Object.defineProperty(evt, "pointerType", { value: "touch" });
      return evt;
    };
    workspace.dispatchEvent(makeTouchPointer("pointerdown", 240));
    workspace.dispatchEvent(makeTouchPointer("pointermove", 140));
    workspace.dispatchEvent(makeTouchPointer("pointerup", 140));

    await waitFor(() => {
      expect(screen.getByTestId("calendar-period-heading").textContent).not.toBe(headingBefore);
    });
  });

  it("renders overview read-only pipeline preview without editor controls", async () => {
    seedStores();
    renderMobile();

    const pipeline = screen.getByTestId("mobile-pipeline-card");
    expect(within(pipeline).getByText("01 / 自动化流水线")).toBeInTheDocument();
    expect(within(pipeline).getByText("运行流水线")).toBeInTheDocument();
    expect(within(pipeline).queryByText("调整步骤与结束动作")).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /移除步骤/ })).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /上移步骤/ })).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /下移步骤/ })).toBeNull();
    expect(within(pipeline).queryByRole("button", { name: /添加步骤/ })).toBeNull();
  });

  it("opens full-page history detail on row click, shows metadata and log, and closes with Back", async () => {
    renderMobile();
    fireEvent.click(getNavTab("历史"));

    const row = await screen.findByTestId("mobile-history-row-mob-run-1");
    fireEvent.click(row);

    const detail = await screen.findByTestId("mobile-history-detail");
    expect(detail).toHaveAttribute("data-gab-mobile-page", "true");
    expect(detail).toHaveAttribute("data-state", "open");
    expect(within(detail).getByText("日常脚本")).toBeInTheDocument();
    expect(await within(detail).findByText(/hello mobile detail log/)).toBeInTheDocument();
    // Replaces the desktop HistoryLogDrawer portal
    expect(document.querySelector(".optical-drawer")).toBeNull();

    fireEvent.click(within(detail).getByRole("button", { name: "返回执行记录" }));
    await waitFor(() => {
      expect(screen.queryByTestId("mobile-history-detail")).not.toBeInTheDocument();
    });
  });

  it("shows only daily reports in inbox and counts unread daily reports in the bottom nav badge", async () => {
    await hydrateHost("srv_inbox_app");
    await ingestLiveInboxItem(
      "srv_inbox_app",
      {
        seq: 1,
        id: "daily_report:2026-12-28",
        kind: "daily_report",
        severity: "success",
        title: "2026-12-28 运行日报",
        summary: "运行正常",
        created_at: "2026-12-28T23:30:00",
        date: "2026-12-28",
        dedupe_key: null,
        payload: { date: "2026-12-28", total_runs: 2, completed: 2, abnormal: 0, total_duration_seconds: 60 },
      },
      1,
    );
    await ingestLiveInboxItem(
      "srv_inbox_app",
      {
        seq: 2,
        id: "run_failed:2",
        kind: "run_failed",
        severity: "error",
        title: "流程运行失败",
        summary: "失败事件",
        created_at: "2026-12-28T12:00:00",
        date: "2026-12-28",
        dedupe_key: null,
        payload: {},
      },
      2,
    );
    await ingestLiveInboxItem(
      "srv_inbox_app",
      {
        seq: 3,
        id: "queue_completed:3",
        kind: "queue_completed",
        severity: "success",
        title: "队列执行完成",
        summary: "完成事件",
        created_at: "2026-12-28T13:00:00",
        date: "2026-12-28",
        dedupe_key: null,
        payload: {},
      },
      3,
    );
    await ingestLiveInboxItem(
      "srv_inbox_app",
      {
        seq: 4,
        id: "daily_report:2026-12-29",
        kind: "daily_report",
        severity: "warning",
        title: "2026-12-29 运行日报",
        summary: "有异常",
        created_at: "2026-12-29T23:30:00",
        date: "2026-12-29",
        dedupe_key: null,
        payload: { date: "2026-12-29", total_runs: 3, completed: 2, abnormal: 1, total_duration_seconds: 120 },
      },
      4,
    );

    renderMobile({
      serverId: "srv_inbox_app",
      serverName: "测试主机",
      routeLabel: "LAN",
      isOffline: true,
      offlineReason: "离线测试",
    });

    // 2 unread daily reports out of 4 total unread inbox items
    expect(screen.getByTestId("mobile-nav-badge-inbox")).toHaveTextContent("2");

    fireEvent.click(getNavTab("通知"));
    const inbox = await screen.findByTestId("mobile-inbox-view");
    expect(within(inbox).getByText("01 / 每日运行日报")).toBeInTheDocument();
    expect(within(inbox).getByText("2026-12-28 运行日报")).toBeInTheDocument();
    expect(within(inbox).getByText("2026-12-29 运行日报")).toBeInTheDocument();
    expect(within(inbox).queryByText("流程运行失败")).toBeNull();
    expect(within(inbox).queryByText("队列执行完成")).toBeNull();
    expect(within(inbox).queryByRole("tab")).toBeNull();
  });
});
