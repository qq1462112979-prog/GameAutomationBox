import { useSyncExternalStore } from "react";
import {
  fetchRemoteInbox, getHistoryCalendar, getHistoryCalendarYear,
  getHistorySyncManifest, queryHistoryRecords,
} from "../api/client.js";
import type {
  HistoryCalendarResponse, HistoryCalendarYearResponse,
  HistorySyncManifestResponse, RemoteInboxItem, RunHistoryRecord,
} from "../api/types.js";
import { onWsCustomEvent } from "../store/wsBridge.js";
export interface HostOfflineCache {
  serverId: string; manifest: HistorySyncManifestResponse | null;
  calendarMonths: Record<string, HistoryCalendarResponse>;
  calendarYears: Record<string, HistoryCalendarYearResponse>;
  dayRecords: Record<string, RunHistoryRecord[]>;
  recentRecords?: RunHistoryRecord[];
  inboxItems: RemoteInboxItem[]; syncedSeq: number; readSeq: number; lastSyncedAt: number;
}
export interface SyncHostOptions { force?: boolean; activeMonth?: string; }
const DB_NAME = "gab_mobile_offline_v1";
const STORE_NAME = "host_caches";
const caches = new Map<string, HostOfflineCache>();
const memoryStore = new Map<string, HostOfflineCache>();
const hydratedServers = new Set<string>();
const hydratePromises = new Map<string, Promise<HostOfflineCache>>();
const syncPromises = new Map<string, Promise<HostOfflineCache>>();
const listeners = new Set<() => void>();
let dbPromise: Promise<IDBDatabase | null> | null = null;
let realtimeServerId: string | null = null;
let realtimeTeardown: (() => void) | null = null;
let statusSyncTimer: ReturnType<typeof setTimeout> | null = null;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const toNum = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
function emptyCache(serverId: string): HostOfflineCache {
  return { serverId, manifest: null, calendarMonths: {}, calendarYears: {}, dayRecords: {}, recentRecords: [], inboxItems: [], syncedSeq: 0, readSeq: 0, lastSyncedAt: 0 };
}
function mergeRunRecords(...lists: Array<RunHistoryRecord[] | undefined>): RunHistoryRecord[] {
  const byId = new Map<string, RunHistoryRecord>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const rec of list) {
      if (rec && typeof rec.run_id === "string" && rec.run_id) byId.set(rec.run_id, rec);
    }
  }
  return Array.from(byId.values()).sort((a, b) =>
    String(b.start_time ?? "").localeCompare(String(a.start_time ?? "")),
  );
}
const isInboxItem = (value: unknown): value is RemoteInboxItem =>
  isRecord(value) && typeof value.id === "string" && value.id.length > 0 && typeof value.seq === "number" && Number.isFinite(value.seq);
function normItem(item: RemoteInboxItem): RemoteInboxItem {
  const text = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
  return {
    seq: item.seq, id: item.id, kind: text(item.kind, "daily_report"), severity: text(item.severity, "info"),
    title: text(item.title), summary: text(item.summary), created_at: text(item.created_at), date: text(item.date),
    dedupe_key: typeof item.dedupe_key === "string" ? item.dedupe_key : null,
    payload: isRecord(item.payload) ? item.payload : {},
  };
}
function mergeItems(existing: RemoteInboxItem[], incoming: RemoteInboxItem[]): RemoteInboxItem[] {
  const byId = new Map<string, RemoteInboxItem>();
  for (const item of existing) if (isInboxItem(item)) byId.set(item.id, normItem(item));
  for (const item of incoming) if (isInboxItem(item)) byId.set(item.id, normItem(item));
  return Array.from(byId.values()).sort((a, b) => a.seq - b.seq);
}
function normCache(serverId: string, raw: unknown): HostOfflineCache {
  if (!isRecord(raw)) return emptyCache(serverId);
  return {
    serverId,
    manifest: isRecord(raw.manifest) ? (raw.manifest as unknown as HistorySyncManifestResponse) : null,
    calendarMonths: isRecord(raw.calendarMonths) ? { ...(raw.calendarMonths as Record<string, HistoryCalendarResponse>) } : {},
    calendarYears: isRecord(raw.calendarYears) ? { ...(raw.calendarYears as Record<string, HistoryCalendarYearResponse>) } : {},
    dayRecords: isRecord(raw.dayRecords) ? { ...(raw.dayRecords as Record<string, RunHistoryRecord[]>) } : {},
    recentRecords: mergeRunRecords(Array.isArray(raw.recentRecords) ? (raw.recentRecords as RunHistoryRecord[]) : []),
    inboxItems: Array.isArray(raw.inboxItems) ? raw.inboxItems.filter(isInboxItem).map(normItem) : [],
    syncedSeq: toNum(raw.syncedSeq), readSeq: toNum(raw.readSeq), lastSyncedAt: toNum(raw.lastSyncedAt),
  };
}
function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE_NAME)) req.result.createObjectStore(STORE_NAME);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbPromise;
}
async function idbGet(serverId: string): Promise<HostOfflineCache | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const req = db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(serverId);
      req.onsuccess = () => resolve((req.result as HostOfflineCache) ?? null);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
async function idbPut(cache: HostOfflineCache): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
      tx.objectStore(STORE_NAME).put(cache, cache.serverId);
    } catch { resolve(); }
  });
}
const notify = (): void => { listeners.forEach((fn) => fn()); };
function updateCache(serverId: string, updater: (prev: HostOfflineCache) => HostOfflineCache): HostOfflineCache {
  const prev = caches.get(serverId) ?? memoryStore.get(serverId) ?? emptyCache(serverId);
  const next = updater(prev);
  caches.set(serverId, next); memoryStore.set(serverId, next); notify();
  return next;
}
async function saveCache(serverId: string, cache: HostOfflineCache): Promise<void> {
  memoryStore.set(serverId, cache);
  await idbPut(cache);
}
function subscribeOfflineStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function getOfflineCache(serverId: string): HostOfflineCache | null {
  const id = (serverId || "").trim();
  return id ? caches.get(id) ?? memoryStore.get(id) ?? null : null;
}
export async function hydrateHost(serverId: string): Promise<HostOfflineCache> {
  const id = (serverId || "").trim();
  if (!id) return emptyCache("");
  bindOfflineRealtime(id);
  if (hydratedServers.has(id) && caches.get(id)) return caches.get(id)!;
  const inFlight = hydratePromises.get(id);
  if (inFlight) return inFlight;
  const promise = (async () => {
    const stored = await idbGet(id).catch(() => null);
    const live = caches.get(id) ?? memoryStore.get(id) ?? null;
    const base = stored ? normCache(id, stored) : null;
    const next: HostOfflineCache = base && live ? {
      ...base,
      manifest: live.manifest ?? base.manifest,
      calendarMonths: { ...base.calendarMonths, ...live.calendarMonths },
      calendarYears: { ...base.calendarYears, ...live.calendarYears },
      dayRecords: { ...base.dayRecords, ...live.dayRecords },
      recentRecords: mergeRunRecords(base.recentRecords, live.recentRecords),
      inboxItems: mergeItems(base.inboxItems, live.inboxItems),
      syncedSeq: Math.max(base.syncedSeq, live.syncedSeq),
      readSeq: Math.max(base.readSeq, live.readSeq),
      lastSyncedAt: Math.max(base.lastSyncedAt, live.lastSyncedAt),
    } : base ?? live ?? emptyCache(id);
    caches.set(id, next); memoryStore.set(id, next); hydratedServers.add(id); notify();
    return next;
  })().finally(() => { hydratePromises.delete(id); });
  hydratePromises.set(id, promise);
  return promise;
}
const currentMonth = (): string => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
};
export async function syncHost(serverId: string, opts: SyncHostOptions = {}): Promise<HostOfflineCache> {
  const id = (serverId || "").trim();
  if (!id) throw new Error("serverId is required");
  const inFlight = syncPromises.get(id);
  if (inFlight) return inFlight;
  const promise = (async () => {
    const start = await hydrateHost(id);
    bindOfflineRealtime(id);
    const manifest = await getHistorySyncManifest();
    const manifestMonths = Array.isArray(manifest.months) ? manifest.months : [];
    const sorted = [...manifestMonths].sort((a, b) => String(b.month).localeCompare(String(a.month)));
    const targetMonths: string[] = [];
    const addMonth = (raw?: string | null) => {
      const m = (raw || "").trim();
      if (/^\d{4}-\d{2}$/.test(m) && !targetMonths.includes(m)) targetMonths.push(m);
    };
    for (const entry of sorted.slice(0, 12)) addMonth(entry.month);
    if (opts.activeMonth) addMonth(opts.activeMonth);
    const newByMonth = new Map(manifestMonths.map((e) => [e.month, e]));
    const oldByMonth = new Map((start.manifest?.months ?? []).map((e) => [e.month, e]));
    const changedMonths = targetMonths.filter((month) => {
      const entry = newByMonth.get(month);
      const oldEntry = oldByMonth.get(month);
      const cached = start.calendarMonths[month];
      return entry
        ? Boolean(opts.force) || !cached || !oldEntry || oldEntry.etag !== entry.etag
        : Boolean(opts.force) || !cached;
    });
    const fetchedCalendars: Record<string, HistoryCalendarResponse> = {};
    const changedYears = new Set<number>();
    for (const month of changedMonths) {
      fetchedCalendars[month] = await getHistoryCalendar({ month });
      const year = Number(month.slice(0, 4));
      if (Number.isFinite(year)) changedYears.add(year);
    }
    const fetchedYears: Record<string, HistoryCalendarYearResponse> = {};
    for (const year of changedYears) fetchedYears[String(year)] = await getHistoryCalendarYear({ year });
    const activeMonth = opts.activeMonth && /^\d{4}-\d{2}$/.test(opts.activeMonth) ? opts.activeMonth : currentMonth();
    const activeCalendar = fetchedCalendars[activeMonth] ?? start.calendarMonths[activeMonth] ?? null;
    const fetchedDays: Record<string, RunHistoryRecord[]> = {};
    if (activeCalendar && Array.isArray(activeCalendar.days)) {
      const monthChanged = changedMonths.includes(activeMonth);
      const activeDays = activeCalendar.days
        .filter((day) => day && typeof day.date === "string" && day.total > 0)
        .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 7);
      for (const day of activeDays) {
        if (!opts.force && !monthChanged && start.dayRecords[day.date]) continue;
        try {
          const res = await queryHistoryRecords({ date: day.date, limit: 100 });
          fetchedDays[day.date] = Array.isArray(res.records) ? res.records : [];
        } catch { /* keep cached day when prefetch fails */ }
      }
    }
    const fetchedInbox: RemoteInboxItem[] = [];
    let cursor = start.syncedSeq;
    for (let page = 0; page < 50; page += 1) {
      const res = await fetchRemoteInbox({ sinceSeq: cursor, limit: 100 });
      const items = Array.isArray(res.items) ? res.items : [];
      for (const item of items) {
        if (!isInboxItem(item)) continue;
        fetchedInbox.push(normItem(item));
        if (item.seq > cursor) cursor = item.seq;
      }
      if (!res.has_more) {
        if (typeof res.latest_seq === "number" && res.latest_seq > cursor) cursor = res.latest_seq;
        break;
      }
      if (items.length === 0) break;
    }
    const next = updateCache(id, (prev) => ({
      ...prev, manifest,
      calendarMonths: { ...prev.calendarMonths, ...fetchedCalendars },
      calendarYears: { ...prev.calendarYears, ...fetchedYears },
      dayRecords: { ...prev.dayRecords, ...fetchedDays },
      inboxItems: mergeItems(prev.inboxItems, fetchedInbox),
      syncedSeq: Math.max(prev.syncedSeq, cursor),
      lastSyncedAt: Date.now(),
    }));
    await saveCache(id, next);
    return next;
  })().finally(() => { syncPromises.delete(id); });
  syncPromises.set(id, promise);
  return promise;
}
export async function ingestLiveInboxItem(serverId: string, item: RemoteInboxItem, latestSeq?: number): Promise<HostOfflineCache | null> {
  const id = (serverId || "").trim();
  if (!id || !isInboxItem(item)) return null;
  await hydrateHost(id);
  if (!realtimeServerId) realtimeServerId = id;
  const next = updateCache(id, (prev) => ({
    ...prev,
    inboxItems: mergeItems(prev.inboxItems, [item]),
    syncedSeq: Math.max(prev.syncedSeq, item.seq, typeof latestSeq === "number" && Number.isFinite(latestSeq) ? latestSeq : 0),
  }));
  await saveCache(id, next);
  return next;
}
export async function markInboxRead(serverId: string): Promise<HostOfflineCache> {
  const id = (serverId || "").trim();
  if (!id) return emptyCache("");
  await hydrateHost(id);
  const next = updateCache(id, (prev) => ({ ...prev, readSeq: prev.syncedSeq }));
  await saveCache(id, next);
  return next;
}
export async function cacheCalendarMonth(serverId: string, month: string, data: HistoryCalendarResponse): Promise<HostOfflineCache | null> {
  const id = (serverId || "").trim();
  const cleanMonth = (month || "").trim();
  if (!id || !cleanMonth || !data) return null;
  await hydrateHost(id);
  const next = updateCache(id, (prev) => ({
    ...prev, calendarMonths: { ...prev.calendarMonths, [cleanMonth]: data },
  }));
  await saveCache(id, next);
  return next;
}
export async function cacheCalendarYear(serverId: string, year: number | string, data: HistoryCalendarYearResponse): Promise<HostOfflineCache | null> {
  const id = (serverId || "").trim();
  const cleanYear = String(year ?? "").trim();
  if (!id || !cleanYear || !data) return null;
  await hydrateHost(id);
  const next = updateCache(id, (prev) => ({
    ...prev, calendarYears: { ...prev.calendarYears, [cleanYear]: data },
  }));
  await saveCache(id, next);
  return next;
}
export async function cacheDayRecords(serverId: string, date: string, records: RunHistoryRecord[]): Promise<HostOfflineCache | null> {
  const id = (serverId || "").trim();
  const cleanDate = (date || "").trim();
  if (!id || !cleanDate) return null;
  await hydrateHost(id);
  const next = updateCache(id, (prev) => ({
    ...prev, dayRecords: { ...prev.dayRecords, [cleanDate]: Array.isArray(records) ? records : [] },
  }));
  await saveCache(id, next);
  return next;
}
export async function cacheRecentRecords(serverId: string, records: RunHistoryRecord[]): Promise<HostOfflineCache | null> {
  const id = (serverId || "").trim();
  if (!id) return null;
  await hydrateHost(id);
  const next = updateCache(id, (prev) => ({
    ...prev, recentRecords: mergeRunRecords(prev.recentRecords, Array.isArray(records) ? records : []),
  }));
  await saveCache(id, next);
  return next;
}
export function getOfflineRecentRecords(serverId: string, limit = 100): RunHistoryRecord[] {
  const cache = getOfflineCache(serverId);
  if (!cache) return [];
  const dayLists = Object.values(cache.dayRecords ?? {});
  const merged = mergeRunRecords(cache.recentRecords, ...dayLists);
  return limit > 0 ? merged.slice(0, limit) : merged;
}
export const getOfflineCalendarMonth = (serverId: string, month: string): HistoryCalendarResponse | null =>
  getOfflineCache(serverId)?.calendarMonths[month] ?? null;
export const getOfflineCalendarYear = (serverId: string, year: number | string): HistoryCalendarYearResponse | null =>
  getOfflineCache(serverId)?.calendarYears[String(year)] ?? null;
export const getOfflineDayRecords = (serverId: string, date: string): RunHistoryRecord[] | null =>
  getOfflineCache(serverId)?.dayRecords[date] ?? null;
export const getCachedCalendarMonth = getOfflineCalendarMonth;
export const getCachedCalendarYear = getOfflineCalendarYear;
export const getCachedDayRecords = getOfflineDayRecords;
export const getOfflineInboxItems = (serverId: string): RemoteInboxItem[] =>
  getOfflineCache(serverId)?.inboxItems ?? [];
export function getUnreadInboxCount(serverId: string): number {
  const cache = getOfflineCache(serverId);
  return cache ? cache.inboxItems.filter((item) => item.seq > cache.readSeq).length : 0;
}
function ensureRealtimeListeners(): void {
  if (realtimeTeardown) return;
  const offInbox = onWsCustomEvent("remote_inbox_updated", (payload) => {
    const id = realtimeServerId;
    if (!id || !isInboxItem(payload.item)) return;
    const latest = typeof payload.latest_seq === "number" ? payload.latest_seq : payload.item.seq;
    void ingestLiveInboxItem(id, payload.item, latest);
  });
  const offStatus = onWsCustomEvent("status_change", () => {
    const id = realtimeServerId;
    if (!id) return;
    if (statusSyncTimer) clearTimeout(statusSyncTimer);
    statusSyncTimer = setTimeout(() => {
      statusSyncTimer = null;
      void syncHost(id).catch(() => undefined);
    }, 1200);
  });
  realtimeTeardown = () => {
    offInbox(); offStatus();
    if (statusSyncTimer) { clearTimeout(statusSyncTimer); statusSyncTimer = null; }
  };
}
export function bindOfflineRealtime(serverId: string | null): () => void {
  realtimeServerId = serverId;
  if (serverId) ensureRealtimeListeners();
  return () => { if (realtimeServerId === serverId) realtimeServerId = null; };
}
export function resetOfflineSyncStore(): void {
  caches.clear(); memoryStore.clear(); hydratedServers.clear();
  hydratePromises.clear(); syncPromises.clear();
  realtimeServerId = null;
  if (realtimeTeardown) { realtimeTeardown(); realtimeTeardown = null; }
  notify();
}
export function useOfflineCache(serverId: string | null | undefined): HostOfflineCache | null {
  const id = (serverId ?? "").trim();
  return useSyncExternalStore(
    subscribeOfflineStore,
    () => (id ? getOfflineCache(id) : null),
    () => (id ? getOfflineCache(id) : null),
  );
}
export const offlineSyncStore = {
  hydrateHost, syncHost, ingestLiveInboxItem, markInboxRead,
  cacheCalendarMonth, cacheCalendarYear, cacheDayRecords, cacheRecentRecords,
  getCache: getOfflineCache, getCalendarMonth: getOfflineCalendarMonth,
  getCalendarYear: getOfflineCalendarYear, getDayRecords: getOfflineDayRecords,
  getRecentRecords: getOfflineRecentRecords,
  getCachedCalendarMonth, getCachedCalendarYear, getCachedDayRecords,
  getInboxItems: getOfflineInboxItems, getUnreadCount: getUnreadInboxCount,
  subscribe: subscribeOfflineStore, reset: resetOfflineSyncStore,
};
