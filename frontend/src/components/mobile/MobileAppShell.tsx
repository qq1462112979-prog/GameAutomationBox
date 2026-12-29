import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getRemoteAuthToken,
  setApiBaseUrl,
  setClientIdentityOverride,
  setRemoteAuthToken,
  setUnauthorizedHandler,
} from "../../api/client.js";
import type { RemoteInboxItem } from "../../api/types.js";
import { useOpticalConfig } from "../../optical/react/index.js";
import { runtimeStore, wsBridge } from "../../store/index.js";
import { onWsCustomEvent } from "../../store/wsBridge.js";
import {
  EndpointRaceError,
  raceHostEndpoints,
  type EndpointRaceAttempt,
  type EndpointRouteInfo,
} from "../../mobile/endpointRacer.js";
import {
  hostStore,
  useHostStoreState,
  type HostProfile,
} from "../../mobile/hostStore.js";
import { dispatchMobileBack } from "../../mobile/backNavigation.js";
import {
  getMobileClientMeta,
  minimizeNativeApp,
  subscribeNativeLifecycle,
  syncNativeStatusBar,
} from "../../mobile/nativeBridge.js";
import { offlineSyncStore } from "../../mobile/offlineSyncStore.js";
import { getTopEscapeHandler } from "../overlay/overlayLock.js";
import { useToast } from "../overlay/index.js";
import { HostSetupView } from "./HostSetupView.js";
import { HostSwitcherDrawer, hostRouteDisplayLabel } from "./HostSwitcherDrawer.js";
import { MobileApp, type MobileStandaloneContext } from "./MobileApp.js";

type ShellConnectionStatus = "idle" | "connecting" | "connected" | "offline";

interface ShellConnectionState {
  status: ShellConnectionStatus;
  matchedUrl: string | null;
  route: EndpointRouteInfo | null;
  attempts: EndpointRaceAttempt[];
  syncing: boolean;
  offlineReason: string | null;
}

const INITIAL_CONNECTION_STATE: ShellConnectionState = {
  status: "idle",
  matchedUrl: null,
  route: null,
  attempts: [],
  syncing: false,
  offlineReason: null,
};

function routeKindLabel(route: EndpointRouteInfo | null): string {
  if (!route) return "";
  if (route.kind === "lan") return "LAN";
  if (route.kind === "tailscale") return "Tailscale";
  if (route.kind === "astral") return "Astral";
  return route.label || "自定义远程";
}

function isTerminalStatusValue(value: unknown): boolean {
  if (typeof value !== "string" || !value.trim()) return false;
  const low = value.toLowerCase();
  return /fail|error|abort|stop|complet|success|done|terminat|stuck|cancel|失败|异常|完成|终止|卡死|成功/.test(
    low,
  );
}

function isTerminalStatusPayload(payload: Record<string, unknown>): boolean {
  if (isTerminalStatusValue(payload.status)) return true;
  const record = payload.record;
  if (record && typeof record === "object" && !Array.isArray(record)) {
    const rec = record as Record<string, unknown>;
    if (isTerminalStatusValue(rec.effective_status)) return true;
    if (isTerminalStatusValue(rec.status)) return true;
  }
  return false;
}

/**
 * Standalone Android Remote App orchestrator (`MODE === "mobile-app"`).
 * Owns multi-host selection, endpoint racing/failover, native lifecycle
 * self-healing, auth token persistence and offline cache hydration/sync.
 */
export function MobileAppShell() {
  const toast = useToast();
  const { config } = useOpticalConfig();
  const hostState = useHostStoreState();

  const [hydratedReady, setHydratedReady] = useState(false);
  const [connState, setConnState] =
    useState<ShellConnectionState>(INITIAL_CONNECTION_STATE);
  const [switcherOpen, setSwitcherOpen] = useState(false);

  const mountedRef = useRef(true);
  const raceGenRef = useRef(0);
  const lastBackRef = useRef(0);
  const switcherOpenRef = useRef(switcherOpen);
  switcherOpenRef.current = switcherOpen;

  const activeHost = useMemo<HostProfile | null>(
    () =>
      hostState.hosts.find((host) => host.serverId === hostState.activeServerId) ??
      null,
    [hostState.hosts, hostState.activeServerId],
  );
  const activeHostId = activeHost?.serverId ?? null;
  const activeHostRef = useRef<HostProfile | null>(activeHost);
  activeHostRef.current = activeHost;
  const connStateRef = useRef(connState);
  connStateRef.current = connState;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Lock the document viewport for the standalone mobile shell (including HostSetupView).
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const previous = root.getAttribute("data-gab-shell");
    root.setAttribute("data-gab-shell", "mobile");
    return () => {
      if (previous === null) root.removeAttribute("data-gab-shell");
      else root.setAttribute("data-gab-shell", previous);
    };
  }, []);

  useEffect(() => {
    return () => {
      raceGenRef.current += 1;
      setUnauthorizedHandler(null);
      wsBridge.stop();
    };
  }, []);

  // Hydrate stored hosts and install standalone native client identity.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const meta = await getMobileClientMeta();
        if (!cancelled) {
          setClientIdentityOverride({
            clientType: meta.clientType,
            deviceName: meta.deviceName,
            appVersion: meta.appVersion,
          });
        }
      } catch {
        // Browser preview / restricted environment: keep default identity.
      }
      try {
        await hostStore.hydrate();
      } catch {
        // Storage unavailable: in-memory host state remains authoritative.
      }
      if (!cancelled) setHydratedReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep Android status bar icon style synced with the active Optical theme.
  useEffect(() => {
    void syncNativeStatusBar(config.theme).catch(() => undefined);
  }, [config.theme]);

  const installUnauthorizedHandler = useCallback(() => {
    setUnauthorizedHandler(() => {
      const host = activeHostRef.current;
      if (host) {
        void hostStore.clearHostToken(host.serverId).catch(() => undefined);
      }
      runtimeStore.setAuthRequired(true);
      wsBridge.stop();
    });
  }, []);

  const syncActiveHost = useCallback(async (force = false): Promise<void> => {
    const host = activeHostRef.current;
    if (!host) return;
    if (connStateRef.current.status === "offline") return;
    if (mountedRef.current) {
      setConnState((prev) => (prev.syncing ? prev : { ...prev, syncing: true }));
    }
    try {
      await offlineSyncStore.syncHost(
        host.serverId,
        force ? { force: true } : undefined,
      );
    } catch {
      // Offline cache stays intact; next network/resume event retries.
    } finally {
      if (mountedRef.current) {
        setConnState((prev) => (prev.syncing ? { ...prev, syncing: false } : prev));
      }
    }
  }, []);

  const connectHost = useCallback(
    async (options?: {
      forceReconnect?: boolean;
      triggerSync?: boolean;
    }): Promise<void> => {
      const host = activeHostRef.current;
      if (!host) return;
      const gen = ++raceGenRef.current;
      const prev = connStateRef.current;
      const hasBaseContext = prev.status === "connected" && prev.matchedUrl !== null;
      if (mountedRef.current && !hasBaseContext) {
        setConnState((state) => ({ ...state, status: "connecting" }));
      }

      let racedResult: Awaited<ReturnType<typeof raceHostEndpoints>> | null = null;
      try {
        const result = await raceHostEndpoints({
          candidateUrls: host.candidateUrls,
          lastActiveUrl: host.lastActiveUrl || null,
          expectedServerId: host.serverId || null,
        });
        if (gen !== raceGenRef.current) return;
        racedResult = result;

        setApiBaseUrl(result.matchedUrl);
        setRemoteAuthToken(host.token || null);

        const routeChanged = prev.matchedUrl !== result.matchedUrl;
        const wasOffline =
          prev.status === "offline" || prev.status === "idle";
        const mustRestartWs =
          Boolean(options?.forceReconnect) ||
          routeChanged ||
          wasOffline ||
          !wsBridge.isRunning();

        void hostStore
          .updateHostConnection(host.serverId, {
            lastActiveUrl: result.matchedUrl,
            serverName:
              host.serverName || result.handshake.server_name || host.serverId,
            lastConnectedAt: Date.now(),
          })
          .catch(() => undefined);

        if (mustRestartWs) {
          installUnauthorizedHandler();
          if (wsBridge.isRunning()) wsBridge.stop();
          await wsBridge.bootstrap({ strict: true });
          if (gen !== raceGenRef.current) return;
          installUnauthorizedHandler();
        }

        const currentToken = getRemoteAuthToken();
        if (currentToken && currentToken !== host.token) {
          void hostStore
            .updateHostConnection(host.serverId, { token: currentToken })
            .catch(() => undefined);
        }

        if (mountedRef.current) {
          setConnState({
            status: "connected",
            matchedUrl: result.matchedUrl,
            route: result.route,
            attempts: result.attempts,
            syncing: false,
            offlineReason: null,
          });
        }

        if (options?.triggerSync !== false) {
          void syncActiveHost();
        }
      } catch (error) {
        if (gen !== raceGenRef.current) return;
        const attempts =
          error instanceof EndpointRaceError
            ? error.attempts
            : racedResult?.attempts ?? [];
        const offlineReason =
          racedResult !== null
            ? `主机握手可达，但状态同步被拦截或失败（${error instanceof Error ? error.message : "网络或跨域受阻"}），请确认电脑端已重启至最新后端。`
            : null;
        if (wsBridge.isRunning()) wsBridge.stop();
        setApiBaseUrl(host.lastActiveUrl || host.candidateUrls[0] || null);
        setRemoteAuthToken(host.token || null);
        if (mountedRef.current) {
          setConnState({
            status: "offline",
            matchedUrl: racedResult?.matchedUrl || host.lastActiveUrl || null,
            route: null,
            attempts,
            syncing: false,
            offlineReason,
          });
        }
      }
    },
    [installUnauthorizedHandler, syncActiveHost],
  );

  // Active host lifecycle: hydrate cache first (0ms offline), then race endpoints.
  useEffect(() => {
    if (!hydratedReady) return;
    if (!activeHostId) {
      raceGenRef.current += 1;
      wsBridge.stop();
      setConnState(INITIAL_CONNECTION_STATE);
      return;
    }
    void offlineSyncStore.hydrateHost(activeHostId).catch(() => undefined);
    void connectHost({ forceReconnect: true });
    return () => {
      raceGenRef.current += 1;
    };
  }, [hydratedReady, activeHostId, connectHost]);

  // Persist newly-issued tokens (RemoteAuthModal / remote login) and clear revoked tokens.
  useEffect(() => {
    return runtimeStore.subscribe(() => {
      const host = activeHostRef.current;
      if (!host) return;
      const snap = runtimeStore.getSnapshot();
      if (snap.authRequired) {
        if (host.token) {
          void hostStore.clearHostToken(host.serverId).catch(() => undefined);
        }
        return;
      }
      const token = getRemoteAuthToken();
      if (token && token !== host.token) {
        void hostStore
          .updateHostConnection(host.serverId, { token })
          .catch(() => undefined);
      }
    });
  }, []);

  // Live inbox ingestion + debounced incremental sync on terminal run transitions.
  useEffect(() => {
    const offInbox = onWsCustomEvent("remote_inbox_updated", (payload) => {
      const host = activeHostRef.current;
      if (!host) return;
      const item = payload.item;
      if (!item || typeof item !== "object") return;
      const record = item as RemoteInboxItem;
      if (typeof record.id !== "string" || typeof record.seq !== "number") return;
      const latest =
        typeof payload.latest_seq === "number" ? payload.latest_seq : undefined;
      void offlineSyncStore
        .ingestLiveInboxItem(host.serverId, record, latest)
        .catch(() => undefined);
    });

    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const offStatus = onWsCustomEvent("status_change", (payload) => {
      const host = activeHostRef.current;
      if (!host) return;
      if (connStateRef.current.status === "offline") return;
      if (!isTerminalStatusPayload(payload)) return;
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        syncTimer = null;
        void syncActiveHost();
      }, 1200);
    });

    return () => {
      offInbox();
      offStatus();
      if (syncTimer) clearTimeout(syncTimer);
    };
  }, [syncActiveHost]);

  const handleBackButton = useCallback(() => {
    if (switcherOpenRef.current) {
      setSwitcherOpen(false);
      return;
    }
    if (dispatchMobileBack()) return;
    const topEscape = getTopEscapeHandler();
    if (topEscape) {
      try {
        if (typeof KeyboardEvent !== "undefined") {
          topEscape(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        } else {
          topEscape({ key: "Escape" } as KeyboardEvent);
        }
      } catch {
        // Isolate overlay Escape handler failures.
      }
      return;
    }
    const now = Date.now();
    if (now - lastBackRef.current <= 2000) {
      lastBackRef.current = 0;
      void minimizeNativeApp();
      return;
    }
    lastBackRef.current = now;
    toast.info("再按一次退出 GAB Remote");
  }, [toast]);

  // Native resume / network-change self-healing + hardware back handling.
  useEffect(() => {
    const unsubscribe = subscribeNativeLifecycle({
      onResume: () => {
        if (!activeHostRef.current) return;
        void connectHost({ triggerSync: true });
      },
      onNetworkChange: (status) => {
        if (!status.connected || !activeHostRef.current) return;
        void connectHost({ triggerSync: true });
      },
      onBackButton: () => handleBackButton(),
    });
    return unsubscribe;
  }, [connectHost, handleBackButton]);

  const handleHostConnected = useCallback(
    (serverId: string) => {
      setSwitcherOpen(false);
      const previousActiveId = activeHostRef.current?.serverId ?? null;
      if (previousActiveId === serverId) {
        void connectHost({ forceReconnect: true });
      }
      // When the active host changed, the activeHostId effect races the new host.
    },
    [connectHost],
  );

  if (!hydratedReady) {
    return (
      <div
        className="gab-mobile-safe-top flex min-h-dvh items-center justify-center bg-canvas px-4 text-xs text-ink-muted"
        data-testid="mobile-shell-loading"
      >
        正在初始化…
      </div>
    );
  }

  if (!activeHost) {
    return (
      <div
        className="gab-mobile-safe-top flex h-dvh flex-col items-center overflow-y-auto bg-canvas px-4 py-8"
        data-testid="mobile-shell-onboarding"
      >
        <HostSetupView
          onConnected={handleHostConnected}
          className="shrink-0"
        />
      </div>
    );
  }

  const isOffline = connState.status === "offline";
  const isInitialConnecting =
    connState.status === "connecting" && connState.matchedUrl === null;

  if (isInitialConnecting || connState.status === "idle") {
    return (
      <div
        className="gab-mobile-safe-top flex min-h-dvh flex-col items-center justify-center gap-2 bg-canvas px-4 text-center"
        data-testid="mobile-shell-connecting"
      >
        <p className="text-sm font-medium text-ink-primary">
          {activeHost.serverName || activeHost.serverId}
        </p>
        <p className="text-xs text-ink-muted">正在探测最优线路…</p>
      </div>
    );
  }

  const routeLabel = isOffline
    ? "离线"
    : routeKindLabel(connState.route) ||
      hostRouteDisplayLabel(
        activeHost.lastActiveUrl || activeHost.candidateUrls[0] || "",
      );

  const standaloneContext: MobileStandaloneContext = {
    serverId: activeHost.serverId,
    serverName: activeHost.serverName || activeHost.serverId,
    routeLabel,
    isOffline,
    offlineReason: connState.offlineReason,
    isSyncing: connState.syncing,
    onReconnect: () => {
      void connectHost({ forceReconnect: true });
    },
    onOpenHostSwitcher: () => setSwitcherOpen(true),
    onSyncNow: () => {
      if (connStateRef.current.status === "offline") return;
      void syncActiveHost(true);
    },
  };

  return (
    <>
      <MobileApp standaloneContext={standaloneContext} />
      <HostSwitcherDrawer
        open={switcherOpen}
        onClose={() => setSwitcherOpen(false)}
        isOffline={isOffline}
        busy={connState.status === "connecting"}
        probeAttempts={connState.attempts}
        onSwitchHost={(serverId) => {
          setSwitcherOpen(false);
          void hostStore.setActiveHost(serverId).catch(() => undefined);
        }}
        onReprobe={() => {
          void connectHost({ forceReconnect: true });
        }}
        onHostConnected={handleHostConnected}
      />
    </>
  );
}

export default MobileAppShell;
