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
import { MobileApp } from "../components/mobile/MobileApp.js";
import { ConfirmProvider, ToastProvider } from "../components/overlay/index.js";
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

function renderMobile() {
  return render(
    <OpticalProvider defaults={OPTICAL_DEFAULTS} storageKey="gab-mobile-test-optical">
      <ToastProvider>
        <ConfirmProvider>
          <MobileApp />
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
  ]) {
    document.documentElement.removeAttribute(attr);
  }
});

describe("MobileApp", () => {
  it("renders fixed bottom nav OUTSIDE #optical-viewport so DOF overlay scaling never detaches it", async () => {
    renderMobile();

    const viewport = document.getElementById("optical-viewport");
    const bottomNav = screen.getByTestId("mobile-bottom-nav");
    expect(viewport).not.toBeNull();
    expect(bottomNav).toHaveClass("fixed");
    expect(viewport?.contains(bottomNav)).toBe(false);
    expect(bottomNav.parentElement).not.toBe(viewport);

    // Open a ConfirmProvider overlay via emergency kill and verify bottom nav stays outside #optical-viewport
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

  it("switches between the four bottom navigation tabs", async () => {
    renderMobile();

    expect(getNavTab("总览")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();

    fireEvent.click(getNavTab("进程"));
    expect(screen.getByTestId("mobile-page-processes")).toBeInTheDocument();
    expect(getNavTab("进程")).toHaveAttribute("aria-current", "page");
    expect(getNavTab("总览")).not.toHaveAttribute("aria-current");
    await waitFor(() => {
      expect(apiMock.apiGet).toHaveBeenCalledWith(
        "/api/system/game-processes",
        expect.anything(),
      );
    });

    fireEvent.click(getNavTab("终端"));
    expect(screen.getByTestId("mobile-page-terminal")).toBeInTheDocument();
    expect(getNavTab("终端")).toHaveAttribute("aria-current", "page");

    fireEvent.click(getNavTab("定时"));
    expect(screen.getByTestId("mobile-page-schedules")).toBeInTheDocument();
    expect(getNavTab("定时")).toHaveAttribute("aria-current", "page");

    fireEvent.click(getNavTab("总览"));
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();
    expect(getNavTab("总览")).toHaveAttribute("aria-current", "page");
    expect(getNavTab("定时")).not.toHaveAttribute("aria-current");
  });

  it("starts the idle queue from overview", async () => {
    seedStores({
      queue_state: { running: false, queue_id: "q1", queue_name: "默认队列" },
    });
    renderMobile();

    fireEvent.click(screen.getByRole("button", { name: /执行 默认队列/ }));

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

    fireEvent.click(screen.getByRole("button", { name: "中止序列" }));

    await waitFor(() => {
      expect(apiMock.stopActiveQueue).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(getToastRegion()).toHaveTextContent("已请求停止队列");
    });
  });

  it("triggers a schedule and toggles its enabled switch in schedules tab", async () => {
    seedStores({ schedules: [makeSchedule()] });
    renderMobile();

    fireEvent.click(getNavTab("定时"));

    fireEvent.click(screen.getByRole("switch", { name: "启用定时 每日计划" }));
    await waitFor(() => {
      expect(apiMock.saveSchedule).toHaveBeenCalledWith(
        expect.objectContaining({ id: "s1", enabled: false }),
      );
    });

    const triggerButton = screen.getByRole("button", { name: "立即触发" });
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

  it("switches to compact history calendar view, renders no-table daily list, and supports year view & touch swipe", async () => {
    renderMobile();

    fireEvent.click(getNavTab("终端"));
    fireEvent.click(screen.getByRole("tab", { name: "运行历史" }));
    fireEvent.click(screen.getByRole("tab", { name: "日历" }));

    const cal = await screen.findByTestId("run-history-calendar");
    expect(cal).toHaveAttribute("data-compact", "true");
    expect(window.localStorage.getItem("gab_mobile_history_view_mode_v1")).toBe("calendar");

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
});
