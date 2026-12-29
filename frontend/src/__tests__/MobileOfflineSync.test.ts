import "@testing-library/jest-dom/vitest";
import { createElement } from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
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
import {
  HOSTS_STORAGE_KEY,
  cacheDayRecords,
  classifyEndpointRoute,
  getActiveHost,
  getHost,
  getHostStoreSnapshot,
  getOfflineCalendarMonth,
  getOfflineCalendarYear,
  getOfflineDayRecords,
  getOfflineInboxItems,
  getUnreadInboxCount,
  hydrate as hydrateHosts,
  hydrateHost,
  ingestLiveInboxItem,
  markInboxRead,
  parsePairingPayload,
  raceHostEndpoints,
  resetHostStore,
  resetOfflineSyncStore,
  setActiveHost,
  syncHost,
  updateHostConnection,
  upsertHost,
  clearHostToken,
  removeHost,
  storageGet,
  storageRemove,
  useHostStoreState,
  useOfflineCache,
  type EndpointRaceAttempt,
} from "../mobile/index.js";

const apiMock = vi.hoisted(() => ({
  getHistorySyncManifest: vi.fn(),
  getHistoryCalendar: vi.fn(),
  getHistoryCalendarYear: vi.fn(),
  queryHistoryRecords: vi.fn(),
  fetchRemoteInbox: vi.fn(),
}));

vi.mock("../api/client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client.js")>();
  return { ...actual, ...apiMock };
});

function makeHandshake(serverId = "srv_1"): RemoteHandshakeResponse {
  return {
    ok: true,
    api_version: "2.0",
    gab_version: "1.0.0",
    server_id: serverId,
    server_name: "Test Host",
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
  };
}

function makeSummary(): HistoryCalendarSummary {
  return {
    total_runs: 1,
    active_days: 1,
    completed: 1,
    failed: 0,
    stuck: 0,
    terminated: 0,
    running: 0,
    abnormal: 0,
    success_rate: 100,
    total_duration_seconds: 10,
    avg_daily_duration_seconds: 10,
    max_daily_runs: 1,
    longest_streak_days: 1,
    current_streak_days: 1,
  };
}

function makeCalendar(
  month: string,
  activeDates: string[] = [],
): HistoryCalendarResponse {
  const year = Number(month.slice(0, 4));
  const mon = Number(month.slice(5, 7));
  const dayCount = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const active = new Set(activeDates);
  const days: HistoryCalendarDay[] = [];
  for (let day = 1; day <= dayCount; day += 1) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    const total = active.has(date) ? 1 : 0;
    days.push({
      date,
      total,
      completed: total,
      failed: 0,
      stuck: 0,
      terminated: 0,
      running: 0,
      abnormal: 0,
      total_duration_seconds: total * 10,
      unique_processes: total,
    });
  }
  return {
    success: true,
    month,
    today: "2026-12-28",
    available_months: [month],
    summary: makeSummary(),
    days,
  };
}

function makeYear(year: number): HistoryCalendarYearResponse {
  return {
    success: true,
    year,
    today: "2026-12-28",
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
    start_time: `${date}T12:00:00`,
    end_time: `${date}T12:00:10`,
    status: "completed",
    effective_status: "completed",
    duration_seconds: 10,
  };
}

function makeInboxItem(
  overrides: Partial<RemoteInboxItem> & Pick<RemoteInboxItem, "seq" | "id">,
): RemoteInboxItem {
  return {
    kind: "daily_report",
    severity: "success",
    title: "运行日报",
    summary: "共执行 1 次",
    created_at: "2026-12-28T23:30:00",
    date: "2026-12-28",
    dedupe_key: null,
    payload: {},
    ...overrides,
  };
}

function makeManifest(
  months: Array<{ month: string; etag: string }>,
): HistorySyncManifestResponse {
  return {
    success: true,
    schema_version: 1,
    generated_at: "2026-12-28T12:00:00",
    months: months.map((item) => ({
      month: item.month,
      etag: item.etag,
      record_count: 1,
      abnormal_count: 0,
      latest_start_time: `${item.month}-01T00:00:00`,
    })),
  };
}

beforeEach(async () => {
  vi.clearAllMocks();
  resetOfflineSyncStore();
  resetHostStore();
  try {
    window.localStorage.clear();
  } catch {
    // Ignore storage failures in tests.
  }
  await storageRemove(HOSTS_STORAGE_KEY);
});

afterEach(() => {
  cleanup();
});

describe("parsePairingPayload", () => {
  it("parses the exact backend gab://pair deep link format", () => {
    const urls =
      "http://192.168.1.10:8765,http://100.88.1.2:8765,http://192.168.1.10:8765/";
    const raw = `gab://pair?v=2&code=PAIR88&sid=srv_backend&name=${encodeURIComponent(
      "书房主机",
    )}&urls=${encodeURIComponent(urls)}`;
    const parsed = parsePairingPayload(raw);
    expect(parsed).toEqual({
      version: 2,
      serverId: "srv_backend",
      serverName: "书房主机",
      code: "PAIR88",
      candidateUrls: [
        "http://192.168.1.10:8765",
        "http://100.88.1.2:8765",
      ],
    });
  });

  it("parses gab://pair payload base64 JSON and alternate query aliases", () => {
    const payload = {
      version: 2,
      server_id: "srv_payload",
      server_name: "Payload Host",
      code: "CODE9",
      candidate_urls: ["http://10.126.1.8:8765/m", "http://10.126.1.8:8765"],
      ttl_seconds: 300,
    };
    const encoded = btoa(JSON.stringify(payload));
    const parsed = parsePairingPayload(
      `gab://pair?payload=${encodeURIComponent(encoded)}`,
    );
    expect(parsed).toEqual({
      version: 2,
      serverId: "srv_payload",
      serverName: "Payload Host",
      code: "CODE9",
      candidateUrls: ["http://10.126.1.8:8765"],
      ttlSeconds: 300,
    });

    const inline = parsePairingPayload(
      `gab://pair?server_id=srv_inline&server_name=Inline&code=C1&url=${encodeURIComponent(
        "http://192.168.1.7:8765/",
      )}`,
    );
    expect(inline?.serverId).toBe("srv_inline");
    expect(inline?.candidateUrls).toEqual(["http://192.168.1.7:8765"]);
  });

  it("parses raw JSON app_payload", () => {
    const raw = JSON.stringify({
      version: 1,
      server_id: "sid_json",
      server_name: "GAB-PC",
      code: "xyz",
      candidate_urls: ["http://192.168.5.8:8765", "http://100.88.1.2:8765"],
      ttl_seconds: 300,
    });
    const parsed = parsePairingPayload(raw);
    expect(parsed).toEqual({
      version: 1,
      serverId: "sid_json",
      serverName: "GAB-PC",
      code: "xyz",
      candidateUrls: ["http://192.168.5.8:8765", "http://100.88.1.2:8765"],
      ttlSeconds: 300,
    });
  });

  it("parses web pairing URLs and plain endpoint URLs", () => {
    expect(parsePairingPayload("http://192.168.1.5:8765/m?pair=CODE1")).toEqual({
      serverId: "",
      serverName: "",
      code: "CODE1",
      candidateUrls: ["http://192.168.1.5:8765"],
    });
    expect(parsePairingPayload("https://gab.example.com:8443/m/")).toEqual({
      serverId: "",
      serverName: "",
      code: "",
      candidateUrls: ["https://gab.example.com:8443"],
    });
    expect(parsePairingPayload("not a valid payload")).toBeNull();
    expect(parsePairingPayload("gab://pair?v=2&code=onlycode")).toBeNull();
  });
});

describe("classifyEndpointRoute", () => {
  it("classifies LAN, Tailscale, Astral and custom endpoints", () => {
    expect(classifyEndpointRoute("http://192.168.1.10:8765").kind).toBe("lan");
    expect(classifyEndpointRoute("http://172.20.0.5:8765").kind).toBe("lan");
    expect(classifyEndpointRoute("http://100.88.1.2:8765").kind).toBe(
      "tailscale",
    );
    expect(classifyEndpointRoute("https://my-pc.tail1234.ts.net").kind).toBe(
      "tailscale",
    );
    expect(classifyEndpointRoute("http://10.126.3.4:8765").kind).toBe("astral");
    expect(classifyEndpointRoute("https://gab.example.com").kind).toBe("custom");
  });
});

describe("raceHostEndpoints", () => {
  const lanUrl = "http://192.168.1.10:8765";
  const tailUrl = "http://100.88.1.2:8765";

  it("prefers lastActiveUrl and stops immediately when it succeeds", async () => {
    const calls: string[] = [];
    const probeFn = vi.fn(async (url: string, _timeoutMs?: number) => {
      calls.push(url);
      return makeHandshake("srv_1");
    });
    const result = await raceHostEndpoints({
      candidateUrls: [lanUrl, tailUrl],
      lastActiveUrl: tailUrl,
      expectedServerId: "srv_1",
      probeFn: probeFn as unknown as typeof import("../api/client.js").probeRemoteHandshakeAt,
    });
    expect(result.matchedUrl).toBe(tailUrl);
    expect(result.route.kind).toBe("tailscale");
    expect(calls).toEqual([tailUrl]);
  });

  it("fails over to remaining candidates concurrently when priority fails", async () => {
    const probeFn = vi.fn(async (url: string) => {
      if (url === tailUrl) throw new Error("network unreachable");
      if (url === lanUrl) return makeHandshake("srv_1");
      throw new Error("timeout");
    });
    const result = await raceHostEndpoints({
      candidateUrls: [tailUrl, lanUrl, "http://10.126.3.4:8765"],
      lastActiveUrl: tailUrl,
      expectedServerId: "srv_1",
      probeFn: probeFn as unknown as typeof import("../api/client.js").probeRemoteHandshakeAt,
    });
    expect(result.matchedUrl).toBe(lanUrl);
    expect(result.route.kind).toBe("lan");
    expect(result.attempts[0]).toMatchObject({
      url: tailUrl,
      ok: false,
      reason: "network_error",
    });
    expect(result.attempts.some((a) => a.ok && a.url === lanUrl)).toBe(true);
  });

  it("rejects server_id mismatch and continues to a matching endpoint", async () => {
    const probeFn = vi.fn(async (url: string) => {
      if (url === tailUrl) return makeHandshake("srv_other");
      if (url === lanUrl) return makeHandshake("srv_expected");
      throw new Error("fetch failed");
    });
    const result = await raceHostEndpoints({
      candidateUrls: [tailUrl, lanUrl],
      lastActiveUrl: tailUrl,
      expectedServerId: "srv_expected",
      probeFn: probeFn as unknown as typeof import("../api/client.js").probeRemoteHandshakeAt,
    });
    expect(result.matchedUrl).toBe(lanUrl);
    const mismatch: EndpointRaceAttempt | undefined = result.attempts.find(
      (item) => item.url === tailUrl,
    );
    expect(mismatch?.reason).toBe("server_id_mismatch");
    expect(mismatch?.ok).toBe(false);
  });

  it("throws EndpointRaceError with attempts when all endpoints fail", async () => {
    const probeFn = vi.fn(async (url: string) => {
      if (url === tailUrl) return makeHandshake("srv_wrong");
      throw new Error("timeout");
    });
    await expect(
      raceHostEndpoints({
        candidateUrls: [tailUrl, lanUrl],
        lastActiveUrl: tailUrl,
        expectedServerId: "srv_expected",
        probeFn: probeFn as unknown as typeof import("../api/client.js").probeRemoteHandshakeAt,
      }),
    ).rejects.toMatchObject({ name: "EndpointRaceError" });
  });
});

describe("HostStore", () => {
  it("persists hosts, updates active connection, clears tokens and hydrates across reloads", async () => {
    expect((await hydrateHosts()).hosts).toEqual([]);
    const first = await upsertHost({
      serverId: "srv_a",
      serverName: "PC A",
      candidateUrls: ["http://192.168.1.10:8765/", "http://192.168.1.10:8765"],
      lastActiveUrl: "http://192.168.1.10:8765",
    });
    expect(first.candidateUrls).toEqual(["http://192.168.1.10:8765"]);
    expect(getActiveHost()?.serverId).toBe("srv_a");

    await upsertHost({
      serverId: "srv_b",
      serverName: "PC B",
      candidateUrls: ["http://100.88.1.2:8765"],
    });
    expect(getHostStoreSnapshot().hosts).toHaveLength(2);
    expect(getActiveHost()?.serverId).toBe("srv_a");

    await setActiveHost("srv_b");
    expect(getActiveHost()?.serverId).toBe("srv_b");
    const updated = await updateHostConnection("srv_b", {
      token: "tok_b",
      deviceId: "dev_b",
      expiresAt: 123456,
      authMode: "token",
      lastActiveUrl: "http://100.88.1.2:8765/",
      lastConnectedAt: 999,
    });
    expect(updated).toMatchObject({
      token: "tok_b",
      deviceId: "dev_b",
      expiresAt: 123456,
      authMode: "token",
      lastActiveUrl: "http://100.88.1.2:8765",
      lastConnectedAt: 999,
    });

    const persistedRaw = await storageGet(HOSTS_STORAGE_KEY);
    expect(persistedRaw).toBeTruthy();
    const persisted = JSON.parse(persistedRaw ?? "{}") as {
      activeServerId?: string;
      hosts?: Array<{ serverId: string; token: string }>;
    };
    expect(persisted.activeServerId).toBe("srv_b");
    expect(persisted.hosts?.find((h) => h.serverId === "srv_b")?.token).toBe(
      "tok_b",
    );

    await clearHostToken("srv_b");
    expect(getHost("srv_b")?.token).toBe("");
    expect(getHost("srv_b")?.expiresAt).toBe(0);

    resetHostStore();
    expect(getHostStoreSnapshot().hydrated).toBe(false);
    await hydrateHosts();
    expect(getHostStoreSnapshot().hydrated).toBe(true);
    expect(getActiveHost()?.serverId).toBe("srv_b");
    expect(getHost("srv_b")?.serverName).toBe("PC B");

    await removeHost("srv_b");
    expect(getHostStoreSnapshot().hosts.map((h) => h.serverId)).toEqual([
      "srv_a",
    ]);
    expect(getActiveHost()?.serverId).toBe("srv_a");
  });

  it("exposes reactive host store snapshot via useHostStoreState", async () => {
    await upsertHost({
      serverId: "srv_hook",
      serverName: "Hook Host",
      candidateUrls: ["http://192.168.1.9:8765"],
    });
    function Probe() {
      const snapshot = useHostStoreState();
      return createElement(
        "span",
        { "data-testid": "host-probe" },
        snapshot.hydrated ? snapshot.hosts.length : -1,
      );
    }
    const view = render(createElement(Probe));
    expect(view.getByTestId("host-probe")).toHaveTextContent("1");
  });
});

describe("OfflineSyncStore", () => {
  it("uses ETag differential sync to skip unchanged months, refresh changed years, and prefetch 7 newest active days", async () => {
    const manifestV1 = makeManifest([
      { month: "2026-12", etag: "etag-dec-1" },
      { month: "2026-11", etag: "etag-nov-1" },
    ]);
    apiMock.getHistorySyncManifest.mockResolvedValue(manifestV1);
    apiMock.getHistoryCalendar.mockImplementation(
      async (opts: { month?: string }) => {
        const month = opts.month ?? "2026-12";
        if (month === "2026-12") {
          return makeCalendar(month, [
            "2026-12-20",
            "2026-12-21",
            "2026-12-22",
            "2026-12-23",
            "2026-12-24",
            "2026-12-25",
            "2026-12-26",
            "2026-12-27",
            "2026-12-28",
          ]);
        }
        return makeCalendar(month, [`${month}-05`]);
      },
    );
    apiMock.getHistoryCalendarYear.mockImplementation(
      async (opts: { year?: number }) => makeYear(opts.year ?? 2026),
    );
    apiMock.queryHistoryRecords.mockImplementation(
      async (opts: { date?: string }) => ({
        success: true,
        date: opts.date,
        total: 1,
        records: [makeRecord(opts.date ?? "2026-12-28")],
      }),
    );
    apiMock.fetchRemoteInbox.mockResolvedValue({
      success: true,
      latest_seq: 0,
      has_more: false,
      items: [],
    });

    const cache1 = await syncHost("srv_sync_1", { activeMonth: "2026-12" });
    expect(apiMock.getHistorySyncManifest).toHaveBeenCalledTimes(1);
    expect(apiMock.getHistoryCalendar).toHaveBeenCalledTimes(2);
    expect(apiMock.getHistoryCalendar).toHaveBeenCalledWith({ month: "2026-12" });
    expect(apiMock.getHistoryCalendar).toHaveBeenCalledWith({ month: "2026-11" });
    expect(apiMock.getHistoryCalendarYear).toHaveBeenCalledTimes(1);
    expect(apiMock.getHistoryCalendarYear).toHaveBeenCalledWith({ year: 2026 });
    expect(apiMock.queryHistoryRecords).toHaveBeenCalledTimes(7);
    const prefetchedDates = apiMock.queryHistoryRecords.mock.calls.map(
      (call) => (call[0] as { date?: string }).date,
    );
    expect(prefetchedDates).toEqual([
      "2026-12-28",
      "2026-12-27",
      "2026-12-26",
      "2026-12-25",
      "2026-12-24",
      "2026-12-23",
      "2026-12-22",
    ]);
    expect(cache1.calendarMonths["2026-12"]).toBeDefined();
    expect(cache1.calendarMonths["2026-11"]).toBeDefined();
    expect(cache1.calendarYears["2026"]).toBeDefined();
    expect(cache1.dayRecords["2026-12-28"]).toHaveLength(1);
    expect(getOfflineCalendarMonth("srv_sync_1", "2026-12")).not.toBeNull();
    expect(getOfflineCalendarYear("srv_sync_1", 2026)).not.toBeNull();
    expect(getOfflineDayRecords("srv_sync_1", "2026-12-28")).toHaveLength(1);

    // Second sync: unchanged etags -> zero calendar/year/day requests.
    apiMock.getHistoryCalendar.mockClear();
    apiMock.getHistoryCalendarYear.mockClear();
    apiMock.queryHistoryRecords.mockClear();
    await syncHost("srv_sync_1", { activeMonth: "2026-12" });
    expect(apiMock.getHistoryCalendar).not.toHaveBeenCalled();
    expect(apiMock.getHistoryCalendarYear).not.toHaveBeenCalled();
    expect(apiMock.queryHistoryRecords).not.toHaveBeenCalled();

    // Third sync: only 2026-11 changed -> only that month + its year refresh.
    apiMock.getHistorySyncManifest.mockResolvedValue(
      makeManifest([
        { month: "2026-12", etag: "etag-dec-1" },
        { month: "2026-11", etag: "etag-nov-2" },
      ]),
    );
    await syncHost("srv_sync_1", { activeMonth: "2026-12" });
    expect(apiMock.getHistoryCalendar).toHaveBeenCalledTimes(1);
    expect(apiMock.getHistoryCalendar).toHaveBeenCalledWith({ month: "2026-11" });
    expect(apiMock.getHistoryCalendarYear).toHaveBeenCalledTimes(1);
    expect(apiMock.queryHistoryRecords).not.toHaveBeenCalled();
  });

  it("paginates inbox by since_seq, upserts refreshed reports by id, tracks readSeq and ingests live WS items", async () => {
    apiMock.getHistorySyncManifest.mockResolvedValue(makeManifest([]));
    apiMock.fetchRemoteInbox
      .mockResolvedValueOnce({
        success: true,
        latest_seq: 5,
        has_more: true,
        items: [
          makeInboxItem({
            seq: 1,
            id: "daily_report:2026-12-27",
            title: "旧日报",
          }),
          makeInboxItem({
            seq: 2,
            id: "run_failed:1",
            kind: "run_failed",
            severity: "error",
            title: "运行失败",
          }),
        ],
      })
      .mockResolvedValueOnce({
        success: true,
        latest_seq: 5,
        has_more: false,
        items: [
          makeInboxItem({
            seq: 3,
            id: "watchdog_anomaly:1",
            kind: "watchdog_anomaly",
            severity: "warning",
            title: "异常告警",
          }),
          makeInboxItem({
            seq: 5,
            id: "daily_report:2026-12-27",
            title: "刷新后的日报",
          }),
        ],
      })
      .mockResolvedValue({
        success: true,
        latest_seq: 6,
        has_more: false,
        items: [],
      });

    const cache = await syncHost("srv_inbox_1");
    expect(apiMock.fetchRemoteInbox).toHaveBeenNthCalledWith(1, {
      sinceSeq: 0,
      limit: 100,
    });
    expect(apiMock.fetchRemoteInbox).toHaveBeenNthCalledWith(2, {
      sinceSeq: 2,
      limit: 100,
    });
    expect(cache.syncedSeq).toBe(5);
    expect(cache.inboxItems.map((item) => item.id)).toEqual([
      "run_failed:1",
      "watchdog_anomaly:1",
      "daily_report:2026-12-27",
    ]);
    expect(
      cache.inboxItems.find((item) => item.id === "daily_report:2026-12-27")
        ?.title,
    ).toBe("刷新后的日报");
    expect(getOfflineInboxItems("srv_inbox_1")).toHaveLength(3);
    expect(getUnreadInboxCount("srv_inbox_1")).toBe(3);

    await markInboxRead("srv_inbox_1");
    expect(getOfflineInboxItems("srv_inbox_1")).toHaveLength(3);
    expect(getUnreadInboxCount("srv_inbox_1")).toBe(0);

    const liveItem = makeInboxItem({
      seq: 6,
      id: "daily_report:2026-12-28",
      title: "实时新日报",
      date: "2026-12-28",
    });
    await ingestLiveInboxItem("srv_inbox_1", liveItem, 6);
    expect(getUnreadInboxCount("srv_inbox_1")).toBe(1);
    expect(getOfflineInboxItems("srv_inbox_1")).toHaveLength(4);

    // Next sync resumes from the advanced cursor.
    apiMock.fetchRemoteInbox.mockClear();
    await syncHost("srv_inbox_1");
    expect(apiMock.fetchRemoteInbox).toHaveBeenCalledWith({
      sinceSeq: 6,
      limit: 100,
    });

    // Manual day cache getter fallback.
    await cacheDayRecords("srv_inbox_1", "2026-12-28", [
      makeRecord("2026-12-28"),
    ]);
    expect(getOfflineDayRecords("srv_inbox_1", "2026-12-28")).toHaveLength(1);
  });

  it("hydrates immediately and exposes reactive cache via useOfflineCache", async () => {
    apiMock.getHistorySyncManifest.mockResolvedValue(makeManifest([]));
    apiMock.fetchRemoteInbox.mockResolvedValue({
      success: true,
      latest_seq: 1,
      has_more: false,
      items: [makeInboxItem({ seq: 1, id: "daily_report:2026-12-28" })],
    });
    await syncHost("srv_hook_offline");

    function Probe() {
      const cache = useOfflineCache("srv_hook_offline");
      return createElement(
        "span",
        { "data-testid": "offline-probe" },
        cache ? cache.inboxItems.length : "none",
      );
    }
    resetOfflineSyncStore();
    const view = render(createElement(Probe));
    expect(view.getByTestId("offline-probe")).toHaveTextContent("none");
    await hydrateHost("srv_hook_offline");
    await waitFor(() => {
      expect(view.getByTestId("offline-probe")).toHaveTextContent("0");
    });
  });

  it("hydrates persisted IndexedDB cache before ingesting live inbox item", async () => {
    const data = new Map<string, unknown>();
    const fakeDb = {
      objectStoreNames: { contains: () => true },
      transaction: (_store: string, _mode: string) => {
        const tx: {
          oncomplete?: () => void;
          onerror?: () => void;
          onabort?: () => void;
          objectStore: () => {
            get: (key: string) => { onsuccess?: () => void; result?: unknown };
            put: (value: unknown, key: string) => void;
          };
        } = {
          objectStore: () => ({
            get: (key: string) => {
              const req: { onsuccess?: () => void; result?: unknown } = {};
              queueMicrotask(() => {
                req.result = data.get(key) ?? null;
                req.onsuccess?.();
              });
              return req;
            },
            put: (value: unknown, key: string) => {
              data.set(key, value);
              queueMicrotask(() => {
                tx.oncomplete?.();
              });
            },
          }),
        };
        return tx;
      },
    };
    const fakeIndexedDb = {
      open: () => {
        const req: {
          result: unknown;
          onupgradeneeded?: () => void;
          onsuccess?: () => void;
          onerror?: () => void;
          onblocked?: () => void;
        } = { result: fakeDb };
        queueMicrotask(() => {
          req.onupgradeneeded?.();
          req.onsuccess?.();
        });
        return req;
      },
    };
    vi.stubGlobal("indexedDB", fakeIndexedDb);
    try {
      data.set("srv_cold", {
        serverId: "srv_cold",
        manifest: null,
        calendarMonths: {},
        calendarYears: {},
        dayRecords: {},
        recentRecords: [],
        inboxItems: [
          makeInboxItem({ seq: 1, id: "daily_report:2026-12-27", title: "持久化旧日报" }),
        ],
        syncedSeq: 1,
        readSeq: 0,
        lastSyncedAt: 123,
      });
      resetOfflineSyncStore();
      await ingestLiveInboxItem(
        "srv_cold",
        makeInboxItem({ seq: 2, id: "daily_report:2026-12-28", title: "实时新日报" }),
        2,
      );
      const items = getOfflineInboxItems("srv_cold");
      expect(items.map((item) => item.id)).toEqual([
        "daily_report:2026-12-27",
        "daily_report:2026-12-28",
      ]);
      expect(items[0]?.title).toBe("持久化旧日报");
    } finally {
      data.clear();
      vi.unstubAllGlobals();
    }
  });
});
