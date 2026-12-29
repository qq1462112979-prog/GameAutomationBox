import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  HistoryCalendarDay,
  HistoryCalendarResponse,
  HistoryCalendarSummary,
  HistoryCalendarYearResponse,
  HistorySyncManifestResponse,
  RemoteHandshakeResponse,
  RemoteInboxItem,
  RunHistoryRecord,
} from "../api/types.js";
import { MobileAppShell } from "../components/mobile/MobileAppShell.js";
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
  wsBridge,
} from "../store/index.js";
import {
  getApiBaseUrl,
  setApiBaseUrl,
  setRemoteAuthToken,
} from "../api/client.js";
import {
  HOSTS_STORAGE_KEY,
  cacheCalendarMonth,
  cacheDayRecords,
  getHost,
  hostStore,
  hydrateHost,
  ingestLiveInboxItem,
  resetHostStore,
  resetOfflineSyncStore,
  storageRemove,
} from "../mobile/index.js";
import { getOfflineCache } from "../mobile/offlineSyncStore.js";

const nativeMock = vi.hoisted(() => ({
  onBackButton: null as ((event: { canGoBack: boolean }) => void) | null,
  minimizeNativeApp: vi.fn(async () => true),
}));

vi.mock("../mobile/nativeBridge.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../mobile/nativeBridge.js")>();
  return {
    ...actual,
    minimizeNativeApp: nativeMock.minimizeNativeApp,
    subscribeNativeLifecycle: (
      handlers: import("../mobile/nativeBridge.js").NativeLifecycleHandlers,
    ) => {
      if (handlers.onBackButton) nativeMock.onBackButton = handlers.onBackButton;
      return () => {
        if (nativeMock.onBackButton === handlers.onBackButton) {
          nativeMock.onBackButton = null;
        }
      };
    },
  };
});

const apiMock = vi.hoisted(() => ({
  probeRemoteHandshakeAt: vi.fn(),
  pairRemoteWithCode: vi.fn(),
  loginRemotePin: vi.fn(),
  getHistorySyncManifest: vi.fn(),
  getHistoryCalendar: vi.fn(),
  getHistoryCalendarYear: vi.fn(),
  queryHistoryRecords: vi.fn(),
  fetchRemoteInbox: vi.fn(),
  triggerDailyReport: vi.fn(),
}));

vi.mock("../api/client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client.js")>();
  return {
    ...actual,
    probeRemoteHandshakeAt: apiMock.probeRemoteHandshakeAt,
    pairRemoteWithCode: apiMock.pairRemoteWithCode,
    loginRemotePin: apiMock.loginRemotePin,
    getHistorySyncManifest: apiMock.getHistorySyncManifest,
    getHistoryCalendar: apiMock.getHistoryCalendar,
    getHistoryCalendarYear: apiMock.getHistoryCalendarYear,
    queryHistoryRecords: apiMock.queryHistoryRecords,
    fetchRemoteInbox: apiMock.fetchRemoteInbox,
    triggerDailyReport: apiMock.triggerDailyReport,
  };
});

const OPTICAL_DEFAULTS: OpticalConfig = {
  theme: "oled",
  prism: "on",
  ambient: "off",
  font: "geist",
};

function makeHandshake(
  serverId: string,
  serverName: string,
  overrides: Partial<RemoteHandshakeResponse> = {},
): RemoteHandshakeResponse {
  return {
    ok: true,
    api_version: "2.0",
    gab_version: "1.0.0",
    server_id: serverId,
    server_name: serverName,
    is_local: false,
    remote_enabled: true,
    auth_required: true,
    pin_configured: true,
    ws_path: "/ws",
    auth_methods: ["bearer"],
    capabilities: {
      device_sessions: true,
      multi_endpoint_pair: true,
      ws_frame_auth: true,
      cors_mobile_shell: true,
      offline_inbox: true,
      calendar_sync_manifest: true,
    },
    ...overrides,
  };
}

function makeSummary(): HistoryCalendarSummary {
  return {
    total_runs: 3,
    active_days: 1,
    completed: 2,
    failed: 1,
    stuck: 0,
    terminated: 0,
    running: 0,
    abnormal: 1,
    success_rate: 66.7,
    total_duration_seconds: 180,
    avg_daily_duration_seconds: 180,
    max_daily_runs: 3,
    longest_streak_days: 1,
    current_streak_days: 1,
  };
}

function currentPeriod(): { month: string; today: string } {
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const today = `${month}-${String(now.getDate()).padStart(2, "0")}`;
  return { month, today };
}

function makeCalendar(month: string, activeDates: string[] = []): HistoryCalendarResponse {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  const dayCount = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const active = new Set(activeDates);
  const days: HistoryCalendarDay[] = [];
  for (let day = 1; day <= dayCount; day += 1) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    const total = active.has(date) ? 3 : 0;
    days.push({
      date,
      total,
      completed: active.has(date) ? 2 : 0,
      failed: active.has(date) ? 1 : 0,
      stuck: 0,
      terminated: 0,
      running: 0,
      abnormal: active.has(date) ? 1 : 0,
      total_duration_seconds: total ? 180 : 0,
      unique_processes: total ? 1 : 0,
    });
  }
  return {
    success: true,
    month,
    today: activeDates[0] || `${month}-01`,
    available_months: [month],
    summary: makeSummary(),
    days,
  };
}

function makeYear(year: number): HistoryCalendarYearResponse {
  return {
    success: true,
    year,
    today: `${year}-12-29`,
    available_years: [year],
    summary: makeSummary(),
    days: [],
  };
}

function makeRecord(date: string, runId = `run_${date}`): RunHistoryRecord {
  return {
    run_id: runId,
    tool_id: "proc_1",
    tool_name: "测试流程",
    game_id: "game_1",
    game_name: "测试游戏",
    start_time: `${date} 12:00:00`,
    end_time: `${date} 12:00:10`,
    duration_seconds: 10,
    status: "completed",
    effective_status: "completed",
  };
}

function makeManifest(months: Array<{ month: string; etag: string }>): HistorySyncManifestResponse {
  return {
    success: true,
    schema_version: 1,
    generated_at: "2026-12-29T12:00:00",
    months: months.map((item) => ({
      month: item.month,
      etag: item.etag,
      record_count: 1,
      abnormal_count: 0,
      latest_start_time: `${item.month}-01T00:00:00`,
    })),
  };
}

function makeDailyReport(
  date: string,
  overrides: Partial<RemoteInboxItem> = {},
): RemoteInboxItem {
  return {
    seq: 1,
    id: `daily_report:${date}`,
    kind: "daily_report",
    severity: "warning",
    title: `${date} 运行日报`,
    summary: "共执行 5 次，成功 4 次，异常 1 次",
    created_at: `${date}T23:30:00`,
    date,
    dedupe_key: `daily_report:${date}`,
    payload: {
      date,
      total_runs: 5,
      completed: 4,
      abnormal: 1,
      total_duration_seconds: 600,
      games: [
        {
          game_id: "game_1",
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
          start_time: `${date} 08:00:00`,
          exit_code: 1,
          error_summary: "退出码 1",
        },
      ],
    },
    ...overrides,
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

function seedEmptyAppState(): void {
  const payload = {
    config: {
      games: [],
      tools: [],
      queues: [],
      schedules: [],
      remote: { enabled: false },
      settings: { close_to_tray_behavior: "ask" as const },
    },
    adapters: {},
    running_tools: {},
    queue_state: { running: false },
    schedule_states: {},
    shutdown_remaining_seconds: 0,
    history: [],
    anomalies: [],
    logs: [],
    tray_status: { supported: false, active: false },
  };
  applyAppStateConfig(payload as unknown as Parameters<typeof applyAppStateConfig>[0]);
  applyRuntimeSnapshot(payload as unknown as Parameters<typeof applyRuntimeSnapshot>[0]);
}

function renderShell() {
  return render(
    <OpticalProvider defaults={OPTICAL_DEFAULTS} storageKey="gab-mobile-shell-test-optical">
      <ToastProvider>
        <ConfirmProvider>
          <MobileAppShell />
        </ConfirmProvider>
      </ToastProvider>
    </OpticalProvider>,
  );
}

function navButton(label: string): HTMLButtonElement {
  const nav = screen.getByTestId("mobile-bottom-nav");
  return within(nav).getByRole("button", { name: label }) as HTMLButtonElement;
}

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  resetAllStores();
  seedEmptyAppState();
  window.localStorage.clear();
  setRemoteAuthToken(null);
  setApiBaseUrl(null);
  try {
    await storageRemove(HOSTS_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }

  vi.spyOn(wsBridge, "bootstrap").mockResolvedValue(true);
  apiMock.probeRemoteHandshakeAt.mockReset();
  apiMock.pairRemoteWithCode.mockReset();
  apiMock.pairRemoteWithCode.mockResolvedValue({
    success: true,
    token: "paired-token",
    device_id: "dev_1",
    expires_at: 999999,
    server_id: "srv_1",
    server_name: "书房主机",
  });
  apiMock.loginRemotePin.mockReset();
  apiMock.loginRemotePin.mockResolvedValue({
    success: true,
    token: "pin-token",
    device_id: "dev_pin",
    expires_at: 999999,
    server_id: "srv_pin",
    server_name: "PIN 主机",
  });
  apiMock.getHistorySyncManifest.mockReset();
  apiMock.getHistorySyncManifest.mockResolvedValue(makeManifest([]));
  apiMock.getHistoryCalendar.mockReset();
  const { month, today } = currentPeriod();
  apiMock.getHistoryCalendar.mockImplementation(async (opts?: { month?: string }) => {
    const target = opts?.month || month;
    return makeCalendar(target, [target === month ? today : `${target}-01`]);
  });
  apiMock.getHistoryCalendarYear.mockReset();
  apiMock.getHistoryCalendarYear.mockImplementation(async (opts?: { year?: number }) =>
    makeYear(opts?.year || new Date().getFullYear()),
  );
  apiMock.queryHistoryRecords.mockReset();
  apiMock.queryHistoryRecords.mockResolvedValue({
    success: true,
    total: 0,
    records: [],
  });
  apiMock.fetchRemoteInbox.mockReset();
  apiMock.fetchRemoteInbox.mockResolvedValue({
    success: true,
    latest_seq: 0,
    has_more: false,
    items: [],
  });
  apiMock.triggerDailyReport.mockReset();
});

afterEach(() => {
  cleanup();
  nativeMock.onBackButton = null;
  resetAllStores();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  setRemoteAuthToken(null);
  setApiBaseUrl(null);
  window.localStorage.clear();
  document.getElementById("optical-viewport")?.remove();
  document.documentElement.removeAttribute("data-gab-shell");
});

describe("MobileAppShell", () => {
  it("shows HostSetupView on first launch and manually connects/persists a host", async () => {
    apiMock.probeRemoteHandshakeAt.mockResolvedValue(
      makeHandshake("srv_1", "书房主机"),
    );

    renderShell();

    const setup = await screen.findByTestId("host-setup-view");
    expect(document.documentElement).toHaveAttribute("data-gab-shell", "mobile");
    expect(setup.querySelectorAll("polygon").length).toBeGreaterThanOrEqual(2);
    const onboarding = screen.getByTestId("mobile-shell-onboarding");
    expect(onboarding).toHaveClass("h-dvh", "overflow-y-auto");
    expect(screen.getByRole("button", { name: "扫码配对主机" })).toBeInTheDocument();

    const uri =
      "gab://pair?v=2&code=PAIR88&sid=srv_1&name=" +
      encodeURIComponent("书房主机") +
      "&urls=" +
      encodeURIComponent("http://192.168.1.10:8765,http://100.88.1.2:8765");
    fireEvent.change(screen.getByLabelText("配对链接或主机地址"), {
      target: { value: uri },
    });
    fireEvent.click(screen.getByRole("button", { name: "连接并保存主机" }));

    await waitFor(() => {
      expect(apiMock.probeRemoteHandshakeAt).toHaveBeenCalledWith(
        "http://192.168.1.10:8765",
        2500,
      );
    });
    await waitFor(() => {
      expect(apiMock.pairRemoteWithCode).toHaveBeenCalledWith(
        "PAIR88",
        true,
        expect.objectContaining({ device_name: expect.any(String) }),
      );
    });

    await waitFor(() => {
      const host = getHost("srv_1");
      expect(host).not.toBeNull();
      expect(host?.serverName).toBe("书房主机");
      expect(host?.token).toBe("paired-token");
      expect(host?.lastActiveUrl).toBe("http://192.168.1.10:8765");
    });
    expect(hostStore.getActiveHost()?.serverId).toBe("srv_1");
    const persisted = window.localStorage.getItem(HOSTS_STORAGE_KEY);
    expect(persisted).toContain("srv_1");
    expect(persisted).toContain("paired-token");

    await screen.findByTestId("mobile-host-name");
    expect(screen.getByTestId("mobile-host-name")).toHaveTextContent("书房主机");
    expect(getApiBaseUrl()).toBe("http://192.168.1.10:8765");
  });

  it("renders offline banner plus cached inbox daily report and cached calendar when all endpoints fail", async () => {
    const { month, today } = currentPeriod();
    await hostStore.upsertHost({
      serverId: "srv_off",
      serverName: "离线主机",
      candidateUrls: ["http://192.168.50.10:8765"],
      lastActiveUrl: "http://192.168.50.10:8765",
      token: "tok_off",
    });
    await hydrateHost("srv_off");
    await cacheCalendarMonth("srv_off", month, makeCalendar(month, [today]));
    await cacheDayRecords("srv_off", today, [makeRecord(today)]);
    await ingestLiveInboxItem("srv_off", makeDailyReport(today), 1);
    apiMock.probeRemoteHandshakeAt.mockRejectedValue(new Error("network unreachable"));

    renderShell();

    const banner = await screen.findByTestId("mobile-offline-banner");
    expect(within(banner).getByRole("button", { name: "重连主机" })).toBeInTheDocument();
    expect(within(banner).getByRole("button", { name: "切换主机" })).toBeInTheDocument();
    expect(screen.getByTestId("mobile-host-name")).toHaveTextContent("离线主机");
    expect(screen.getByTestId("mobile-host-switcher-trigger")).toHaveTextContent("离线");

    fireEvent.click(navButton("通知"));
    const inbox = await screen.findByTestId("mobile-inbox-view");
    expect(within(inbox).getByText(`${today} 运行日报`)).toBeInTheDocument();
    expect(within(inbox).getAllByText("运行日报").length).toBeGreaterThan(0);
    const toggle = within(inbox).getByRole("button", { name: /游戏明细/ });
    fireEvent.click(toggle);
    expect(within(inbox).getByText("测试游戏")).toBeInTheDocument();
    expect(within(inbox).getByText("4/5")).toBeInTheDocument();
    expect(within(inbox).getAllByText("异常 1").length).toBeGreaterThan(0);
    expect(within(inbox).getByText(/异常脚本/)).toBeInTheDocument();

    fireEvent.click(navButton("历史"));
    const calendar = await screen.findByTestId("run-history-calendar");
    expect(await screen.findByTestId("calendar-offline-badge")).toHaveTextContent("离线缓存");
    const detail = await screen.findByTestId("calendar-day-detail");
    await waitFor(() => {
      expect(within(detail).getByRole("listitem")).toHaveTextContent("测试流程");
    });
    expect(within(calendar).queryByText("加载月度统计失败")).toBeNull();

    fireEvent.click(within(calendar).getByRole("button", { name: "下个月" }));
    expect(
      await screen.findByText("该月份暂无本地缓存，连上主机后自动同步"),
    ).toBeInTheDocument();

    expect(apiMock.getHistorySyncManifest).not.toHaveBeenCalled();
    expect(apiMock.fetchRemoteInbox).not.toHaveBeenCalled();
  });

  it("races endpoints, switches baseUrl, syncs inbox/calendar, and opens HostSwitcherDrawer", async () => {
    const { month, today } = currentPeriod();
    const lanUrl = "http://192.168.1.10:8765";
    const tailUrl = "http://100.88.1.2:8765";
    await hostStore.upsertHost({
      serverId: "srv_on",
      serverName: "在线主机",
      candidateUrls: [tailUrl, lanUrl],
      lastActiveUrl: tailUrl,
      token: "tok_on",
    });

    apiMock.probeRemoteHandshakeAt.mockImplementation(async (url: string) => {
      if (url === tailUrl) throw new Error("timeout");
      if (url === lanUrl) return makeHandshake("srv_on", "在线主机");
      throw new Error("unexpected endpoint");
    });
    apiMock.getHistorySyncManifest.mockResolvedValue(
      makeManifest([{ month, etag: "etag-1" }]),
    );
    apiMock.getHistoryCalendar.mockImplementation(async (opts?: { month?: string }) => {
      const target = opts?.month || month;
      return makeCalendar(target, [today]);
    });
    apiMock.queryHistoryRecords.mockResolvedValue({
      success: true,
      total: 1,
      records: [makeRecord(today)],
    });
    apiMock.fetchRemoteInbox.mockResolvedValue({
      success: true,
      latest_seq: 1,
      has_more: false,
      items: [makeDailyReport(today)],
    });

    renderShell();

    await waitFor(() => {
      expect(screen.getByTestId("mobile-host-name")).toHaveTextContent("在线主机");
    });
    expect(getApiBaseUrl()).toBe(lanUrl);
    expect(wsBridge.bootstrap).toHaveBeenCalled();
    expect(screen.getByTestId("mobile-host-switcher-trigger")).toHaveTextContent("LAN");

    await waitFor(() => {
      const cache = getOfflineCache("srv_on");
      expect(cache?.inboxItems.length).toBeGreaterThan(0);
      expect(cache?.calendarMonths[month]).toBeDefined();
    });

    fireEvent.click(screen.getByTestId("mobile-host-switcher-trigger"));
    const drawer = await screen.findByTestId("host-switcher-drawer");
    expect(within(drawer).getByText("在线主机")).toBeInTheDocument();
    expect(within(drawer).getByText("当前主机")).toBeInTheDocument();
    expect(within(drawer).getByText("2 个候选地址")).toBeInTheDocument();
    const diagnostics = within(drawer).getByTestId("host-switcher-diagnostics");
    expect(within(diagnostics).getByText(tailUrl)).toBeInTheDocument();
    expect(within(diagnostics).getByText(lanUrl)).toBeInTheDocument();
    expect(within(diagnostics).getByText(/超时/)).toBeInTheDocument();
    expect(within(diagnostics).getByText(/在线/)).toBeInTheDocument();

    const probeCallsBefore = apiMock.probeRemoteHandshakeAt.mock.calls.length;
    fireEvent.click(within(drawer).getByRole("button", { name: "重新探测最优线路" }));
    await waitFor(() => {
      expect(apiMock.probeRemoteHandshakeAt.mock.calls.length).toBeGreaterThan(probeCallsBefore);
    });

    fireEvent.click(within(drawer).getByRole("button", { name: "添加新主机" }));
    expect(await screen.findByTestId("host-setup-view")).toBeInTheDocument();
  });

  it("dispatches Android backButton to detail/tab handlers before double-back minimize", async () => {
    await hostStore.upsertHost({
      serverId: "srv_back",
      serverName: "返回主机",
      candidateUrls: ["http://192.168.2.10:8765"],
      lastActiveUrl: "http://192.168.2.10:8765",
      token: "tok_back",
    });
    apiMock.probeRemoteHandshakeAt.mockResolvedValue(
      makeHandshake("srv_back", "返回主机"),
    );
    apiMock.queryHistoryRecords.mockResolvedValue({
      success: true,
      total: 1,
      records: [makeRecord("2026-12-29", "run_back_1")],
    });

    renderShell();
    await waitFor(() => {
      expect(screen.getByTestId("mobile-host-name")).toHaveTextContent("返回主机");
    });
    expect(nativeMock.onBackButton).not.toBeNull();

    // Tab back handler returns non-overview tab to overview.
    fireEvent.click(navButton("历史"));
    expect(screen.getByTestId("mobile-page-history")).toBeInTheDocument();
    act(() => nativeMock.onBackButton?.({ canGoBack: false }));
    expect(screen.getByTestId("mobile-page-overview")).toBeInTheDocument();

    // Detail back handler closes full-page history detail.
    fireEvent.click(navButton("历史"));
    const row = await screen.findByTestId("mobile-history-row-run_back_1");
    fireEvent.click(row);
    await screen.findByTestId("mobile-history-detail");
    act(() => nativeMock.onBackButton?.({ canGoBack: false }));
    await waitFor(() => {
      expect(screen.queryByTestId("mobile-history-detail")).not.toBeInTheDocument();
    });

    // Double back on overview minimizes the native app.
    fireEvent.click(navButton("总览"));
    expect(nativeMock.minimizeNativeApp).not.toHaveBeenCalled();
    act(() => nativeMock.onBackButton?.({ canGoBack: false }));
    expect(nativeMock.minimizeNativeApp).not.toHaveBeenCalled();
    act(() => nativeMock.onBackButton?.({ canGoBack: false }));
    await waitFor(() => {
      expect(nativeMock.minimizeNativeApp).toHaveBeenCalledTimes(1);
    });
  });

  it("falls back to offline diagnostic banner instead of fake LAN online when bootstrap fails after handshake", async () => {
    const lanUrl = "http://192.168.5.8:13579";
    await hostStore.upsertHost({
      serverId: "srv_cors_blocked",
      serverName: "YUCOOON",
      candidateUrls: [lanUrl],
      lastActiveUrl: lanUrl,
    });

    apiMock.probeRemoteHandshakeAt.mockResolvedValue(
      makeHandshake("srv_cors_blocked", "YUCOOON", { auth_required: false }),
    );
    vi.spyOn(wsBridge, "bootstrap").mockRejectedValueOnce(new Error("Failed to fetch"));

    renderShell();

    const banner = await screen.findByTestId("mobile-offline-banner");
    expect(banner).toHaveTextContent("离线缓存模式");
    expect(banner).toHaveTextContent("主机握手可达，但状态同步被拦截或失败");
    expect(screen.getByTestId("mobile-host-switcher-trigger")).toHaveTextContent("离线");
  });
});
