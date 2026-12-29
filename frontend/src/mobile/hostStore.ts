import { useSyncExternalStore } from "react";
import { storageGet, storageSet } from "./nativeBridge.js";

export const HOSTS_STORAGE_KEY = "gab_mobile_hosts_v1";

export interface HostProfile {
  serverId: string;
  serverName: string;
  candidateUrls: string[];
  lastActiveUrl: string;
  token: string;
  deviceId: string;
  expiresAt: number;
  authMode: string;
  addedAt: number;
  lastConnectedAt: number;
}

export interface HostStoreState {
  hydrated: boolean;
  activeServerId: string | null;
  hosts: HostProfile[];
}

export interface HostConnectionPatch {
  serverName?: string;
  candidateUrls?: string[];
  lastActiveUrl?: string;
  token?: string;
  deviceId?: string;
  expiresAt?: number;
  authMode?: string;
  lastConnectedAt?: number;
}

type HostStoreListener = () => void;

function createInitialState(): HostStoreState {
  return { hydrated: false, activeServerId: null, hosts: [] };
}

let state: HostStoreState = createInitialState();
const listeners = new Set<HostStoreListener>();
let hydratePromise: Promise<HostStoreState> | null = null;

function notify(): void {
  listeners.forEach((listener) => listener());
}

function setState(next: HostStoreState): void {
  state = next;
  notify();
}

function normalizeCandidateUrls(urls: unknown): string[] {
  if (!Array.isArray(urls)) return [];
  const out: string[] = [];
  for (const item of urls) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().replace(/\/+$/, "");
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

function normalizeHost(raw: unknown): HostProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const serverId = typeof record.serverId === "string" ? record.serverId.trim() : "";
  if (!serverId) return null;
  const toNumber = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;
  return {
    serverId,
    serverName:
      typeof record.serverName === "string" ? record.serverName.trim() : "",
    candidateUrls: normalizeCandidateUrls(record.candidateUrls),
    lastActiveUrl:
      typeof record.lastActiveUrl === "string"
        ? record.lastActiveUrl.trim().replace(/\/+$/, "")
        : "",
    token: typeof record.token === "string" ? record.token.trim() : "",
    deviceId: typeof record.deviceId === "string" ? record.deviceId.trim() : "",
    expiresAt: toNumber(record.expiresAt),
    authMode: typeof record.authMode === "string" ? record.authMode : "",
    addedAt: toNumber(record.addedAt),
    lastConnectedAt: toNumber(record.lastConnectedAt),
  };
}

async function persistSnapshot(snapshot: HostStoreState): Promise<void> {
  const payload = JSON.stringify({
    version: 1,
    activeServerId: snapshot.activeServerId,
    hosts: snapshot.hosts,
  });
  try {
    await storageSet(HOSTS_STORAGE_KEY, payload);
  } catch {
    // Ignore storage failures; in-memory state remains authoritative for this session.
  }
}

export function getHostStoreSnapshot(): HostStoreState {
  return state;
}

export function subscribeHostStore(listener: HostStoreListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function hydrate(): Promise<HostStoreState> {
  if (state.hydrated) return state;
  if (hydratePromise) return hydratePromise;

  hydratePromise = (async () => {
    let loadedHosts: HostProfile[] = [];
    let loadedActive: string | null = null;
    try {
      const raw = await storageGet(HOSTS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object") {
          const record = parsed as Record<string, unknown>;
          if (Array.isArray(record.hosts)) {
            const map = new Map<string, HostProfile>();
            for (const item of record.hosts) {
              const host = normalizeHost(item);
              if (host) map.set(host.serverId, host);
            }
            loadedHosts = Array.from(map.values());
          }
          if (typeof record.activeServerId === "string" && record.activeServerId) {
            loadedActive = record.activeServerId;
          }
        }
      }
    } catch {
      loadedHosts = [];
      loadedActive = null;
    }

    // Preserve any pre-hydration in-memory mutations (e.g. deep link pairing).
    const merged = new Map<string, HostProfile>();
    for (const host of loadedHosts) merged.set(host.serverId, host);
    for (const host of state.hosts) merged.set(host.serverId, host);
    const hosts = Array.from(merged.values());

    let activeServerId =
      state.activeServerId ?? loadedActive ?? hosts[0]?.serverId ?? null;
    if (activeServerId && !hosts.some((h) => h.serverId === activeServerId)) {
      activeServerId = hosts[0]?.serverId ?? null;
    }
    setState({ hydrated: true, activeServerId, hosts });
    return state;
  })().finally(() => {
    hydratePromise = null;
  });

  return hydratePromise;
}

export async function upsertHost(
  input: Partial<HostProfile> & { serverId: string },
): Promise<HostProfile> {
  await hydrate();
  const serverId = (input.serverId || "").trim();
  if (!serverId) {
    throw new Error("serverId is required");
  }
  const existing = state.hosts.find((host) => host.serverId === serverId) ?? null;
  const now = Date.now();
  const merged = normalizeHost({
    serverId,
    serverName: input.serverName ?? existing?.serverName ?? "",
    candidateUrls: input.candidateUrls ?? existing?.candidateUrls ?? [],
    lastActiveUrl: input.lastActiveUrl ?? existing?.lastActiveUrl ?? "",
    token: input.token ?? existing?.token ?? "",
    deviceId: input.deviceId ?? existing?.deviceId ?? "",
    expiresAt: input.expiresAt ?? existing?.expiresAt ?? 0,
    authMode: input.authMode ?? existing?.authMode ?? "",
    addedAt: existing?.addedAt ?? input.addedAt ?? now,
    lastConnectedAt: input.lastConnectedAt ?? existing?.lastConnectedAt ?? 0,
  });
  if (!merged) throw new Error("Invalid host profile");
  const hosts = existing
    ? state.hosts.map((host) => (host.serverId === serverId ? merged : host))
    : [...state.hosts, merged];
  const activeServerId = state.activeServerId ?? serverId;
  const next: HostStoreState = { ...state, activeServerId, hosts };
  setState(next);
  await persistSnapshot(next);
  return merged;
}

export async function setActiveHost(serverId: string): Promise<void> {
  await hydrate();
  if (!state.hosts.some((host) => host.serverId === serverId)) return;
  if (state.activeServerId === serverId) return;
  const next: HostStoreState = { ...state, activeServerId: serverId };
  setState(next);
  await persistSnapshot(next);
}

export async function updateHostConnection(
  serverId: string,
  patch: HostConnectionPatch,
): Promise<HostProfile | null> {
  await hydrate();
  const existing = state.hosts.find((host) => host.serverId === serverId);
  if (!existing) return null;
  const updated = normalizeHost({
    ...existing,
    ...(patch.serverName !== undefined ? { serverName: patch.serverName } : {}),
    ...(patch.candidateUrls !== undefined
      ? { candidateUrls: patch.candidateUrls }
      : {}),
    ...(patch.lastActiveUrl !== undefined
      ? { lastActiveUrl: patch.lastActiveUrl }
      : {}),
    ...(patch.token !== undefined ? { token: patch.token } : {}),
    ...(patch.deviceId !== undefined ? { deviceId: patch.deviceId } : {}),
    ...(patch.expiresAt !== undefined ? { expiresAt: patch.expiresAt } : {}),
    ...(patch.authMode !== undefined ? { authMode: patch.authMode } : {}),
    lastConnectedAt: patch.lastConnectedAt ?? Date.now(),
  });
  if (!updated) return null;
  const next: HostStoreState = {
    ...state,
    hosts: state.hosts.map((host) =>
      host.serverId === serverId ? updated : host,
    ),
  };
  setState(next);
  await persistSnapshot(next);
  return updated;
}

export async function clearHostToken(serverId: string): Promise<void> {
  await hydrate();
  const existing = state.hosts.find((host) => host.serverId === serverId);
  if (!existing) return;
  const next: HostStoreState = {
    ...state,
    hosts: state.hosts.map((host) =>
      host.serverId === serverId
        ? { ...host, token: "", expiresAt: 0, authMode: "" }
        : host,
    ),
  };
  setState(next);
  await persistSnapshot(next);
}

export async function removeHost(serverId: string): Promise<void> {
  await hydrate();
  if (!state.hosts.some((host) => host.serverId === serverId)) return;
  const hosts = state.hosts.filter((host) => host.serverId !== serverId);
  const activeServerId =
    state.activeServerId === serverId
      ? (hosts[0]?.serverId ?? null)
      : state.activeServerId;
  const next: HostStoreState = { ...state, activeServerId, hosts };
  setState(next);
  await persistSnapshot(next);
}

export function getActiveHost(): HostProfile | null {
  if (!state.activeServerId) return null;
  return (
    state.hosts.find((host) => host.serverId === state.activeServerId) ?? null
  );
}

export function getHost(serverId: string): HostProfile | null {
  return state.hosts.find((host) => host.serverId === serverId) ?? null;
}

/** Resets in-memory store state (tests or explicit sign-out). Storage is left intact unless cleared separately. */
export function resetHostStore(): void {
  hydratePromise = null;
  state = createInitialState();
  notify();
}

export function useHostStoreState(): HostStoreState {
  return useSyncExternalStore(
    subscribeHostStore,
    getHostStoreSnapshot,
    getHostStoreSnapshot,
  );
}

export const hostStore = {
  hydrate,
  upsertHost,
  setActiveHost,
  updateHostConnection,
  clearHostToken,
  removeHost,
  getActiveHost,
  getHost,
  getSnapshot: getHostStoreSnapshot,
  subscribe: subscribeHostStore,
  reset: resetHostStore,
};
