import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setRemoteAuthToken } from "../api/client.js";
import type {
  AppStatePayload,
  GameProcessesPayload,
  RemoteAuthStatus,
  ScheduleItem,
  SystemInstanceInfo,
} from "../api/types.js";
import { MobileApp } from "../components/mobile/MobileApp.js";
import { OpticalProvider, type OpticalConfig } from "../optical/react/index.js";

const apiMock = vi.hoisted(() => ({
  pairRemoteWithCode: vi.fn(),
  startQueue: vi.fn(),
  stopActiveQueue: vi.fn(),
  triggerSchedule: vi.fn(),
  saveSchedule: vi.fn(),
  stopActiveSchedule: vi.fn(),
  stopToolTask: vi.fn(),
  runTool: vi.fn(),
  logoutRemote: vi.fn(),
  cancelShutdown: vi.fn(),
  fetchGameProcesses: vi.fn(),
}));

const storeMock = vi.hoisted(() => ({
  state: undefined as unknown as AppStatePayload,
  authStatus: null as RemoteAuthStatus | null,
  instanceInfo: null as SystemInstanceInfo | null,
  connectionState: "connected",
  shutdownRemaining: 0,
  authLocked: false,
  toast: vi.fn(),
  refreshState: vi.fn(async () => undefined),
  unlockWithPin: vi.fn(async () => ({ success: true })),
}));

vi.mock("../api/client.js", async () => {
  const actual = await vi.importActual<typeof import("../api/client.js")>("../api/client.js");
  return {
    ...actual,
    pairRemoteWithCode: apiMock.pairRemoteWithCode,
    startQueue: apiMock.startQueue,
    stopActiveQueue: apiMock.stopActiveQueue,
    triggerSchedule: apiMock.triggerSchedule,
    saveSchedule: apiMock.saveSchedule,
    stopActiveSchedule: apiMock.stopActiveSchedule,
    stopToolTask: apiMock.stopToolTask,
    runTool: apiMock.runTool,
    logoutRemote: apiMock.logoutRemote,
    cancelShutdown: apiMock.cancelShutdown,
    fetchGameProcesses: apiMock.fetchGameProcesses,
  };
});

vi.mock("../store/realtimeStore.js", () => ({
  useGabStore: () => ({
    authStatus: storeMock.authStatus,
    authLocked: storeMock.authLocked,
    unlockWithPin: storeMock.unlockWithPin,
    state: storeMock.state,
    stateLoaded: true,
    instanceInfo: storeMock.instanceInfo,
    selfUpdate: null,
    connectionState: storeMock.connectionState,
    processRefreshSeq: 0,
    shutdownRemaining: storeMock.shutdownRemaining,
    refreshState: storeMock.refreshState,
  }),
  useGabToast: () => storeMock.toast,
}));

const OPTICAL_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "on",
  ambient: "off",
  font: "geist",
};

const AUTH_STATUS: RemoteAuthStatus = {
  is_local: true,
  auth_required: false,
  authenticated: true,
  remote_enabled: true,
};

const INSTANCE_INFO: SystemInstanceInfo = {
  pid: 4242,
  base_dir: "/srv/gab",
  is_admin: true,
  web_exists: true,
  running_tools_count: 0,
  queue_running: false,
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
    shutdown_remaining_seconds: 0,
    history: [],
    anomalies: [],
    logs: [],
    tray_status: { supported: false, active: false },
  };
}

function renderMobile() {
  return render(
    <OpticalProvider defaults={OPTICAL_DEFAULTS} storageKey="gab-mobile-test-optical">
      <MobileApp />
    </OpticalProvider>,
  );
}

function getTab(container: HTMLElement, value: string): HTMLButtonElement {
  const node = container.querySelector<HTMLButtonElement>(`[data-mpage="${value}"]`);
  if (!node) throw new Error(`missing mobile tab ${value}`);
  return node;
}

beforeEach(() => {
  window.localStorage.clear();
  setRemoteAuthToken(null);
  window.history.replaceState({}, "", "/next/");

  storeMock.state = makeState();
  storeMock.authStatus = AUTH_STATUS;
  storeMock.instanceInfo = INSTANCE_INFO;
  storeMock.connectionState = "connected";
  storeMock.shutdownRemaining = 0;
  storeMock.authLocked = false;
  storeMock.toast.mockReset();
  storeMock.refreshState.mockReset();
  storeMock.refreshState.mockResolvedValue(undefined);
  storeMock.unlockWithPin.mockReset();
  storeMock.unlockWithPin.mockResolvedValue({ success: true });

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
  apiMock.stopToolTask.mockReset();
  apiMock.stopToolTask.mockResolvedValue({ success: true, message: "已停止任务" });
  apiMock.runTool.mockReset();
  apiMock.runTool.mockResolvedValue({ success: true, message: "已启动任务" });
  apiMock.logoutRemote.mockReset();
  apiMock.logoutRemote.mockResolvedValue({ success: true, message: "已退出" });
  apiMock.cancelShutdown.mockReset();
  apiMock.cancelShutdown.mockResolvedValue({ success: true, message: "已取消自动关机" });
  apiMock.fetchGameProcesses.mockReset();
  apiMock.fetchGameProcesses.mockResolvedValue(EMPTY_GAME_PROCESSES);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  window.localStorage.clear();
  setRemoteAuthToken(null);
  window.history.replaceState({}, "", "/next/");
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
    expect(storeMock.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "扫码配对成功" }),
    );
    expect(storeMock.refreshState).toHaveBeenCalled();
  });

  it("switches between the four bottom navigation tabs", async () => {
    const { container } = renderMobile();

    expect(getTab(container, "overview")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();

    fireEvent.click(getTab(container, "processes"));
    expect(screen.getByTestId("mobile-page-processes")).toBeInTheDocument();
    expect(getTab(container, "processes")).toHaveAttribute("aria-current", "page");
    expect(getTab(container, "overview")).not.toHaveAttribute("aria-current");
    await waitFor(() => {
      expect(apiMock.fetchGameProcesses).toHaveBeenCalled();
    });

    fireEvent.click(getTab(container, "terminal"));
    expect(screen.getByTestId("mobile-page-terminal")).toBeInTheDocument();
    expect(getTab(container, "terminal")).toHaveAttribute("aria-current", "page");

    fireEvent.click(getTab(container, "schedules"));
    expect(screen.getByTestId("mobile-page-schedules")).toBeInTheDocument();
    expect(getTab(container, "schedules")).toHaveAttribute("aria-current", "page");

    fireEvent.click(getTab(container, "overview"));
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();
    expect(getTab(container, "overview")).toHaveAttribute("aria-current", "page");
    expect(getTab(container, "schedules")).not.toHaveAttribute("aria-current");
  });

  it("starts the idle queue from overview", async () => {
    storeMock.state = makeState({
      queue_state: { running: false, queue_id: "q1", queue_name: "默认队列" },
    });
    renderMobile();

    fireEvent.click(screen.getByRole("button", { name: "启动队列" }));

    await waitFor(() => {
      expect(apiMock.startQueue).toHaveBeenCalledWith("q1");
    });
    await waitFor(() => {
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success", title: "已启动队列" }),
      );
    });
    expect(storeMock.refreshState).toHaveBeenCalled();
  });

  it("stops the running queue from overview", async () => {
    storeMock.state = makeState({
      queue_state: {
        running: true,
        queue_id: "q1",
        queue_name: "默认队列",
        current_step_index: 0,
        total_steps: 1,
      },
    });
    renderMobile();

    fireEvent.click(screen.getByRole("button", { name: "停止队列" }));

    await waitFor(() => {
      expect(apiMock.stopActiveQueue).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success", title: "已请求停止队列" }),
      );
    });
  });

  it("triggers a schedule and toggles its enabled switch in schedules tab", async () => {
    storeMock.state = makeState({ schedules: [makeSchedule()] });
    const { container } = renderMobile();

    fireEvent.click(getTab(container, "schedules"));

    fireEvent.click(screen.getByRole("switch", { name: "启用定时 每日计划" }));
    await waitFor(() => {
      expect(apiMock.saveSchedule).toHaveBeenCalledWith(
        expect.objectContaining({ id: "s1", enabled: false }),
      );
    });

    const triggerButton = screen.getByRole("button", { name: "立即运行" });
    await waitFor(() => {
      expect(triggerButton).toBeEnabled();
    });
    fireEvent.click(triggerButton);

    await waitFor(() => {
      expect(apiMock.triggerSchedule).toHaveBeenCalledWith("s1");
    });
    await waitFor(() => {
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success", title: "已触发定时计划" }),
      );
    });
  });

  it("cancels the shutdown countdown from ShutdownBanner", async () => {
    storeMock.shutdownRemaining = 30;
    renderMobile();

    const banner = await screen.findByTestId("shutdown-banner");
    fireEvent.click(within(banner).getByRole("button", { name: "取消关机" }));

    await waitFor(() => {
      expect(apiMock.cancelShutdown).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(storeMock.toast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success", title: "已取消自动关机" }),
      );
    });
    expect(storeMock.refreshState).toHaveBeenCalled();
  });
});
