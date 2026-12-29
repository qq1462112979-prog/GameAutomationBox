import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type TouchEvent as ReactTouchEvent,
} from "react";
import {
  Activity,
  Bell,
  CalendarDays,
  LayoutDashboard,
  LogOut,
  RefreshCw,
  Terminal,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  getRemoteAuthToken,
  logoutRemote,
  pairRemoteWithCode,
  setRemoteAuthToken,
} from "../../api/client.js";
import type { ResolvedProcess, RunHistoryRecord } from "../../api/types.js";
import { isTauriShell } from "../../lib/tauri.js";
import { OpticalSlideView } from "../../optical/react/index.js";
import {
  configStore,
  runtimeStore,
  useConfigSelector,
  useGames,
  useQueueState,
  useResolvedProcesses,
  useRuntimeSelector,
  useToolStates,
  useWatchdogAlerts,
  useWsStatus,
  wsBridge,
  type WsStatus,
} from "../../store/index.js";
import { registerMobileBackHandler } from "../../mobile/backNavigation.js";
import { useOfflineCache } from "../../mobile/offlineSyncStore.js";
import { getOverlayLockCount, useToast } from "../overlay/index.js";
import { RemoteAuthModal } from "../shell/RemoteAuthModal.js";
import { ShutdownBanner } from "../shell/ShutdownBanner.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabLogo } from "../ui/GabLogo.js";
import { GabBadge, GabButton, GabStatusText, type GabStatusTone } from "../ui/index.js";
import { MobileHistoryDetailView } from "./MobileHistoryDetailView.js";
import { MobileHistoryTab } from "./MobileHistoryTab.js";
import { MobileInboxView } from "./MobileInboxView.js";
import { MobileLibraryTab } from "./MobileLibraryTab.js";
import { MobileMonitorTab } from "./MobileMonitorTab.js";
import { MobileOverviewTab } from "./MobileOverviewTab.js";
import {
  MobileHeaderMergeContext,
  type MobileHeaderMergeRegistry,
} from "./MobileSectionHeader.js";

export type MobileTab = "overview" | "library" | "monitor" | "history" | "inbox";
export type MobileMonitorSubTab = "tasks" | "processes" | "terminal";
type ConnDisplay = WsStatus | "polling";

/** Standalone Android shell context injected by `MobileAppShell`. */
export interface MobileStandaloneContext {
  serverId: string;
  serverName: string;
  routeLabel: string;
  isOffline: boolean;
  offlineReason?: string | null;
  isSyncing?: boolean;
  onReconnect?: () => void;
  onOpenHostSwitcher?: () => void;
  onSyncNow?: () => void;
}

export interface MobileAppProps {
  standaloneContext?: MobileStandaloneContext;
}

const CONN_META: Record<ConnDisplay, { label: string; tone: GabStatusTone }> = {
  connecting: { label: "重连中", tone: "warning" },
  connected: { label: "实时已连接", tone: "success" },
  reconnecting: { label: "重连中", tone: "warning" },
  polling: { label: "轮询降级", tone: "info" },
  disconnected: { label: "已断开", tone: "danger" },
};

interface NavTabMeta {
  id: MobileTab;
  label: string;
  icon: typeof LayoutDashboard;
}

const MOBILE_TABS: readonly NavTabMeta[] = [
  { id: "overview", label: "总览", icon: LayoutDashboard },
  { id: "library", label: "脚本库", icon: Terminal },
  { id: "monitor", label: "监控", icon: Activity },
  { id: "history", label: "历史", icon: CalendarDays },
  { id: "inbox", label: "通知", icon: Bell },
];

const MOBILE_TAB_ORDER: readonly MobileTab[] = MOBILE_TABS.map((tab) => tab.id);

const SWIPE_EDGE_GUARD_PX = 24;
const SWIPE_MIN_DISTANCE_PX = 48;

function isIgnoredSwipeTarget(
  target: EventTarget | null,
  boundary: HTMLElement | null,
): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) return false;
  if (
    target.closest(
      '[data-testid="calendar-month-workspace"], [data-swipe-ignore="true"], input, select, textarea, [role="slider"]',
    )
  ) {
    return true;
  }
  let node: Element | null = target;
  while (node && node !== boundary) {
    if (typeof window !== "undefined") {
      const overflowX = window.getComputedStyle(node).overflowX;
      const horizontallyScrollable =
        overflowX === "auto" || overflowX === "scroll" || overflowX === "overlay";
      if (horizontallyScrollable && node.scrollWidth > node.clientWidth + 2) {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

function routeBadgeLabel(routeLabel: string, isOffline: boolean): string {
  if (isOffline) return "离线";
  const raw = (routeLabel || "").trim();
  const low = raw.toLowerCase();
  if (!raw) return "自定义";
  if (raw.includes("离线")) return "离线";
  if (low.includes("lan") || raw.includes("局域网")) return "LAN";
  if (low.includes("tailscale") || low.includes("astral") || low.includes("vpn")) return "VPN";
  return "自定义";
}

/**
 * Mobile `/m` PWA + Android Remote shell backed by `store/*`, `overlay/*`, and Optical Lens v3.0.
 * Strict docked viewport frame: `#optical-viewport` owns header + single scrollable `<main>`,
 * while the bottom nav is a sibling OUTSIDE `#optical-viewport` with z-[50] so Filter L2 DOF
 * scaling never detaches it and the scrollbar never extends behind the nav bar.
 */
export function MobileApp({ standaloneContext }: MobileAppProps = {}) {
  const isStandalone = Boolean(standaloneContext);
  const games = useGames();
  const tools = useResolvedProcesses();
  const toolIconRevs = useConfigSelector((s) => s.toolIconRevisions);
  const globalToolIconRev = useConfigSelector((s) => s.globalToolIconRevision);

  const wsStatus = useWsStatus();
  const pollingFallback = useRuntimeSelector((s) => s.pollingFallback);
  const authStatus = useRuntimeSelector((s) => s.authStatus);
  const offlineServerId = standaloneContext?.serverId ?? authStatus?.server_id ?? null;
  const isOffline = standaloneContext?.isOffline ?? false;
  const offlineCache = useOfflineCache(offlineServerId);
  const unreadReportCount = useMemo(() => {
    if (!offlineCache) return 0;
    return offlineCache.inboxItems.filter(
      (item) => item.kind === "daily_report" && item.seq > offlineCache.readSeq,
    ).length;
  }, [offlineCache]);
  const toolStates = useToolStates();
  const queueState = useQueueState();
  const anomalies = useWatchdogAlerts();

  const toast = useToast();

  const [activeTab, setActiveTab] = useState<MobileTab>("overview");
  const [slideDirection, setSlideDirection] = useState<-1 | 0 | 1>(0);
  const [monitorTerminalFilter, setMonitorTerminalFilter] = useState<string | null>(null);
  const [monitorInitialSection, setMonitorInitialSection] = useState<MobileMonitorSubTab | undefined>(
    undefined,
  );
  const [monitorJumpToken, setMonitorJumpToken] = useState(0);
  const [historyTarget, setHistoryTarget] = useState<{
    runId: string;
    record?: RunHistoryRecord | null;
  } | null>(null);
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0);
  const [hasToken, setHasToken] = useState(() => Boolean(getRemoteAuthToken()));
  const [busyLogout, setBusyLogout] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [activeMergedHeaderId, setActiveMergedHeaderId] = useState<string | null>(null);
  const [mergedSlotEl, setMergedSlotEl] = useState<HTMLDivElement | null>(null);
  const pairHandledRef = useRef(false);
  const headerRef = useRef<HTMLElement | null>(null);
  const mainScrollRef = useRef<HTMLElement | null>(null);
  const headerElementsRef = useRef<Map<string, HTMLElement | null>>(new Map());
  const activeMergedHeaderIdRef = useRef<string | null>(null);
  const pendingMonitorAnchorRef = useRef(false);
  const touchSwipeRef = useRef<{
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
  } | null>(null);

  // Mark document as mobile shell (locks root viewport to 100dvh and restores on unmount).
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

  const evaluateMergedHeader = useCallback(() => {
    const mainEl = mainScrollRef.current;
    if (!mainEl || mainEl.scrollTop <= 8) {
      if (activeMergedHeaderIdRef.current !== null) {
        activeMergedHeaderIdRef.current = null;
        setActiveMergedHeaderId(null);
      }
      return;
    }
    const headerBottom = headerRef.current?.getBoundingClientRect().bottom ?? 48;
    const threshold = headerBottom - 14;
    let candidateId: string | null = null;
    let candidateTop = -Infinity;
    for (const [id, el] of headerElementsRef.current.entries()) {
      if (!el || !el.isConnected) continue;
      const top = el.getBoundingClientRect().top;
      if (top <= threshold && top >= candidateTop) {
        candidateTop = top;
        candidateId = id;
      }
    }
    if (candidateId !== activeMergedHeaderIdRef.current) {
      activeMergedHeaderIdRef.current = candidateId;
      setActiveMergedHeaderId(candidateId);
    }
  }, []);

  const registerHeaderElement = useCallback((id: string, el: HTMLElement | null) => {
    headerElementsRef.current.set(id, el);
  }, []);

  const unregisterHeaderElement = useCallback((id: string) => {
    headerElementsRef.current.delete(id);
    if (activeMergedHeaderIdRef.current === id) {
      activeMergedHeaderIdRef.current = null;
      setActiveMergedHeaderId(null);
    }
  }, []);

  const handleMergedBackToTop = useCallback(() => {
    mainScrollRef.current?.scrollTo({
      top: 0,
      behavior: "smooth",
    });
  }, []);

  const headerMergeRegistry = useMemo<MobileHeaderMergeRegistry>(
    () => ({
      registerElement: registerHeaderElement,
      unregisterElement: unregisterHeaderElement,
      activeMergedId: activeMergedHeaderId,
      portalTarget: mergedSlotEl,
      onBackToTop: handleMergedBackToTop,
    }),
    [
      registerHeaderElement,
      unregisterHeaderElement,
      activeMergedHeaderId,
      mergedSlotEl,
      handleMergedBackToTop,
    ],
  );

  // Reset the single main scroll container & merged header on primary tab switches, unless jumping to a Monitor anchor.
  useEffect(() => {
    activeMergedHeaderIdRef.current = null;
    setActiveMergedHeaderId(null);
    if (activeTab === "monitor" && pendingMonitorAnchorRef.current) {
      pendingMonitorAnchorRef.current = false;
      return;
    }
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  const toolMap = useMemo(() => {
    const map = new Map<string, ResolvedProcess>();
    for (const tool of tools) map.set(tool.id, tool);
    return map;
  }, [tools]);

  const runningTools = useMemo(() => Object.values(toolStates), [toolStates]);
  const taskRunningCount = runningTools.filter((t) => t.run_kind !== "service").length;
  const runningProcessCount = runningTools.length;
  const isQueueRunning = Boolean(queueState.running);

  const handleSelectTab = useCallback(
    (tab: MobileTab) => {
      pendingMonitorAnchorRef.current = false;
      setMonitorInitialSection(undefined);
      const fromIndex = MOBILE_TAB_ORDER.indexOf(activeTab);
      const toIndex = MOBILE_TAB_ORDER.indexOf(tab);
      if (fromIndex !== -1 && toIndex !== -1 && fromIndex !== toIndex) {
        setSlideDirection(toIndex > fromIndex ? 1 : -1);
      } else {
        setSlideDirection(0);
      }
      setActiveTab(tab);
      if (tab === activeTab && mainScrollRef.current) {
        mainScrollRef.current.scrollTop = 0;
      }
    },
    [activeTab],
  );

  const handleJumpMonitor = useCallback(
    (subTab: MobileMonitorSubTab, toolId?: string) => {
      pendingMonitorAnchorRef.current = true;
      setMonitorInitialSection(subTab);
      setMonitorJumpToken((value) => value + 1);
      setMonitorTerminalFilter(toolId ?? null);
      const fromIndex = MOBILE_TAB_ORDER.indexOf(activeTab);
      const toIndex = MOBILE_TAB_ORDER.indexOf("monitor");
      setSlideDirection(fromIndex !== -1 && toIndex > fromIndex ? 1 : -1);
      setActiveTab("monitor");
    },
    [activeTab],
  );

  // Android Back: when no detail page or overlay is open, return to the overview tab.
  useEffect(() => {
    return registerMobileBackHandler(() => {
      if (historyTarget) return false;
      if (getOverlayLockCount() > 0) return false;
      if (activeTab === "overview") return false;
      pendingMonitorAnchorRef.current = false;
      setMonitorInitialSection(undefined);
      setSlideDirection(-1);
      setActiveTab("overview");
      return true;
    });
  }, [activeTab, historyTarget]);

  const handleMainTouchStart = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      const touch = event.touches[0];
      if (!touch || event.touches.length !== 1) {
        touchSwipeRef.current = null;
        return;
      }
      const viewportWidth =
        typeof window !== "undefined" ? window.innerWidth : 0;
      if (
        touch.clientX < SWIPE_EDGE_GUARD_PX ||
        (viewportWidth > 0 &&
          touch.clientX > viewportWidth - SWIPE_EDGE_GUARD_PX)
      ) {
        touchSwipeRef.current = null;
        return;
      }
      if (historyTarget || getOverlayLockCount() > 0) {
        touchSwipeRef.current = null;
        return;
      }
      if (isIgnoredSwipeTarget(event.target, mainScrollRef.current)) {
        touchSwipeRef.current = null;
        return;
      }
      touchSwipeRef.current = {
        startX: touch.clientX,
        startY: touch.clientY,
        lastX: touch.clientX,
        lastY: touch.clientY,
      };
    },
    [historyTarget],
  );

  const handleMainTouchMove = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      const state = touchSwipeRef.current;
      if (!state) return;
      const touch = event.touches[0];
      if (!touch || event.touches.length !== 1) {
        touchSwipeRef.current = null;
        return;
      }
      state.lastX = touch.clientX;
      state.lastY = touch.clientY;
    },
    [],
  );

  const handleMainTouchEnd = useCallback(
    (event: ReactTouchEvent<HTMLElement>) => {
      const state = touchSwipeRef.current;
      touchSwipeRef.current = null;
      if (!state) return;
      const touch = event.changedTouches[0];
      const endX = touch ? touch.clientX : state.lastX;
      const endY = touch ? touch.clientY : state.lastY;
      const dx = endX - state.startX;
      const dy = endY - state.startY;
      if (
        Math.abs(dx) < SWIPE_MIN_DISTANCE_PX ||
        Math.abs(dx) <= Math.abs(dy) * 1.25
      ) {
        return;
      }
      const currentIndex = MOBILE_TAB_ORDER.indexOf(activeTab);
      if (currentIndex === -1) return;
      const nextIndex = dx < 0 ? currentIndex + 1 : currentIndex - 1;
      if (nextIndex < 0 || nextIndex >= MOBILE_TAB_ORDER.length) return;
      const nextTab = MOBILE_TAB_ORDER[nextIndex];
      if (nextTab) handleSelectTab(nextTab);
    },
    [activeTab, handleSelectTab],
  );

  const handleMainTouchCancel = useCallback(() => {
    touchSwipeRef.current = null;
  }, []);

  const handleOpenHistoryLog = useCallback(
    (runId: string, record?: RunHistoryRecord | null) => {
      setHistoryTarget({ runId, record: record ?? null });
    },
    [],
  );

  const handleRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      if (isOffline) {
        standaloneContext?.onReconnect?.();
      } else {
        await Promise.allSettled([
          configStore.refreshConfig({ force: true }),
          runtimeStore.refreshRuntime(),
        ]);
        standaloneContext?.onSyncNow?.();
      }
      setHistoryRefreshToken((v) => v + 1);
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, isOffline, standaloneContext]);

  const handleLogout = useCallback(async () => {
    if (busyLogout) return;
    setBusyLogout(true);
    try {
      await logoutRemote();
      setHasToken(false);
      await wsBridge.bootstrap();
      toast.success("已退出远程登录");
    } catch (err) {
      toast.error("退出登录失败", describeError(err, "请稍后重试"));
    } finally {
      setBusyLogout(false);
    }
  }, [busyLogout, toast]);

  // Handle `?pair=<code>` BEFORE bootstrapping WS/stores so token is set without a 401 flash.
  useEffect(() => {
    if (isStandalone) return;
    let disposed = false;
    void (async () => {
      if (!pairHandledRef.current && typeof window !== "undefined") {
        pairHandledRef.current = true;
        const params = new URLSearchParams(window.location.search);
        const pairCode = params.get("pair");
        if (pairCode) {
          params.delete("pair");
          const q = params.toString();
          window.history.replaceState(
            {},
            "",
            `${window.location.pathname}${q ? `?${q}` : ""}${window.location.hash}`,
          );
          try {
            const res = await pairRemoteWithCode(pairCode, true);
            if (res.success === false) {
              toast.error("扫码配对失败", res.error || res.message || "配对码已失效");
            } else {
              if (typeof res.token === "string" && res.token.trim()) {
                setRemoteAuthToken(res.token);
                if (!disposed) setHasToken(true);
              }
              toast.success("扫码配对成功");
            }
          } catch (err) {
            toast.error("扫码配对失败", describeError(err, "配对请求异常"));
          }
        }
      }
      if (disposed) return;
      const ok = await wsBridge.bootstrap();
      if (!disposed && ok) void configStore.refreshAll().catch(() => {});
    })();
    return () => {
      disposed = true;
      wsBridge.stop();
    };
  }, [toast, isStandalone]);

  // Register PWA service worker in browsers (skip Tauri desktop shell and standalone app build).
  useEffect(() => {
    if (isStandalone) return;
    if (
      typeof navigator === "undefined" ||
      !("serviceWorker" in navigator) ||
      isTauriShell()
    ) {
      return;
    }
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, [isStandalone]);

  const connDisplay: ConnDisplay =
    pollingFallback && wsStatus !== "connected" ? "polling" : wsStatus;
  const conn = CONN_META[connDisplay];
  const showLogout = hasToken || authStatus?.is_local === false;

  const hasMergedSection = Boolean(activeMergedHeaderId);

  return (
    <>
      <div className="relative h-dvh overflow-hidden bg-canvas text-ink-primary">
        <div
          id="optical-viewport"
          className="relative h-full w-full overflow-hidden"
        >
          <header
            ref={headerRef}
            className="optical-flat-nav gab-mobile-safe-top absolute inset-x-0 top-0 z-50"
            data-testid="mobile-header"
            data-merged-section={hasMergedSection ? "true" : "false"}
          >
            <div className="mx-auto flex h-12 max-w-3xl items-center gap-2 px-3">
              <div
                ref={setMergedSlotEl}
                className={
                  hasMergedSection ? "flex min-w-0 flex-1 items-center gap-2" : "hidden"
                }
              />
              {!hasMergedSection ? (
                <div className="gab-mobile-header-swap flex min-w-0 flex-1 items-center gap-2">
                  {standaloneContext ? (
                    <button
                      type="button"
                      onClick={() => standaloneContext.onOpenHostSwitcher?.()}
                      data-testid="mobile-host-switcher-trigger"
                      aria-label="切换主机与线路"
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-opt-sm px-1 py-1 text-left transition-colors hover:bg-surface-2 focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
                    >
                      <GabLogo className="h-5 w-5 shrink-0 text-ink-primary" />
                      <span
                        className="min-w-0 truncate text-sm font-semibold tracking-tight text-ink-primary"
                        data-testid="mobile-host-name"
                      >
                        {standaloneContext.serverName || standaloneContext.serverId}
                      </span>
                      <GabBadge
                        size="sm"
                        mono
                        dot
                        tone={standaloneContext.isOffline ? "danger" : "success"}
                      >
                        {routeBadgeLabel(standaloneContext.routeLabel, standaloneContext.isOffline)}
                      </GabBadge>
                    </button>
                  ) : (
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <GabLogo className="h-5 w-5 shrink-0 text-ink-primary" />
                      <div
                        role="status"
                        aria-live="polite"
                        data-testid="mobile-conn-status"
                        className="min-w-0"
                      >
                        <GabStatusText tone={conn.tone} dot>
                          {wsStatus === "connected" ? (
                            <Wifi className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden="true" />
                          ) : (
                            <WifiOff className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden="true" />
                          )}
                          {conn.label}
                        </GabStatusText>
                      </div>
                    </div>
                  )}

                  <div className="ml-auto flex shrink-0 items-center gap-1.5">
                    <GabButton
                      variant="ghost"
                      size="sm"
                      iconOnly
                      disabled={refreshing}
                      onClick={() => void handleRefresh()}
                      aria-label="刷新数据"
                      title={isOffline ? "重连主机" : "刷新数据"}
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
                        aria-hidden="true"
                      />
                    </GabButton>
                    {showLogout ? (
                      <GabButton
                        variant="tonal"
                        size="sm"
                        disabled={busyLogout}
                        onClick={() => void handleLogout()}
                      >
                        <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                        退出授权
                      </GabButton>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </div>
          </header>

          <main
            ref={mainScrollRef}
            className="h-full w-full min-w-0 overflow-x-clip overflow-y-auto overscroll-y-contain px-3.5 pt-0 pb-0"
            data-testid={`mobile-page-${activeTab}`}
            onScroll={evaluateMergedHeader}
            onTouchStart={handleMainTouchStart}
            onTouchMove={handleMainTouchMove}
            onTouchEnd={handleMainTouchEnd}
            onTouchCancel={handleMainTouchCancel}
          >
            <MobileHeaderMergeContext.Provider value={headerMergeRegistry}>
              <OpticalSlideView
                activeKey={activeTab}
                direction={slideDirection}
                className="min-w-0 w-full"
                paneClassName="min-w-0 w-full"
              >
                <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-3 pt-[calc(3rem+env(safe-area-inset-top,0px))] pb-[calc(4.75rem+env(safe-area-inset-bottom,0px))]">
                  <ShutdownBanner />

              {standaloneContext?.isOffline ? (
                <div
                  data-testid="mobile-offline-banner"
                  className="flex items-center justify-between gap-2 rounded-opt-lg bg-surface-1 px-3 py-2"
                >
                  <div className="min-w-0">
                    <GabStatusText tone="warning" dot>
                      离线缓存模式
                    </GabStatusText>
                    <p className="mt-1 text-[10px] leading-4 text-ink-muted">
                      {standaloneContext.offlineReason ||
                        "当前展示本地缓存日报与历史，联网后可重连主机或切换线路。"}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                    <GabButton
                      variant="tonal"
                      size="sm"
                      onClick={() => standaloneContext.onReconnect?.()}
                    >
                      重连主机
                    </GabButton>
                    <GabButton
                      variant="tonal"
                      size="sm"
                      onClick={() => standaloneContext.onOpenHostSwitcher?.()}
                    >
                      切换主机
                    </GabButton>
                  </div>
                </div>
              ) : null}

              {activeTab === "overview" ? (
                <MobileOverviewTab
                  isOffline={isOffline}
                  onJumpMonitor={handleJumpMonitor}
                  onJumpTab={handleSelectTab}
                />
              ) : activeTab === "library" ? (
                <MobileLibraryTab
                  isOffline={isOffline}
                  onJumpMonitor={handleJumpMonitor}
                  onJumpTab={handleSelectTab}
                />
              ) : activeTab === "monitor" ? (
                <MobileMonitorTab
                  initialSection={monitorInitialSection}
                  initialSectionToken={monitorJumpToken}
                  terminalFilterToolId={monitorTerminalFilter}
                  isOffline={isOffline}
                  onOpenHistoryLog={handleOpenHistoryLog}
                  onJumpTab={handleSelectTab}
                />
              ) : activeTab === "history" ? (
                <MobileHistoryTab
                  games={games}
                  toolMap={toolMap}
                  toolIconRevisions={toolIconRevs}
                  globalToolIconRevision={globalToolIconRev}
                  refreshToken={historyRefreshToken}
                  offlineServerId={offlineServerId}
                  isOffline={isOffline}
                  onOpenHistoryLog={handleOpenHistoryLog}
                />
              ) : (
                <MobileInboxView
                  serverId={offlineServerId}
                  isOffline={isOffline}
                  isSyncing={standaloneContext?.isSyncing}
                  onSyncNow={standaloneContext?.onSyncNow}
                  onOpenHistory={handleOpenHistoryLog}
                />
              )}
                </div>
            </OpticalSlideView>
            </MobileHeaderMergeContext.Provider>
          </main>
        </div>

        {/* Overlaid bottom liquid-glass nav sits OUTSIDE #optical-viewport so DOF scaling never detaches it,
            while full-height <main> scrolls directly underneath to trigger real backdrop-filter refraction. */}
        <nav
          aria-label="移动端主导航"
          data-testid="mobile-bottom-nav"
          className="optical-liquid-glass absolute inset-x-0 bottom-0 z-50 pb-[env(safe-area-inset-bottom,0px)]"
        >
          <div className="mx-auto grid max-w-3xl grid-cols-5 gap-1 px-2 py-1.5">
            {MOBILE_TABS.map((tab) => {
              const active = activeTab === tab.id;
              const Icon = tab.icon;
              const badgeCount =
                tab.id === "library"
                  ? runningProcessCount
                  : tab.id === "monitor"
                    ? taskRunningCount + anomalies.length
                    : tab.id === "inbox"
                      ? unreadReportCount
                      : 0;
              const showDot = tab.id === "overview" && isQueueRunning;
              const showBadge = badgeCount > 0;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`mobile-nav-tab-${tab.id}`}
                  aria-current={active ? "page" : undefined}
                  onClick={() => handleSelectTab(tab.id)}
                  className={`relative flex h-11 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-opt-md text-[11px] font-medium transition-colors focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)] ${
                    active
                      ? "bg-surface-3 text-ink-primary"
                      : "text-ink-muted hover:text-ink-primary"
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  <span>{tab.label}</span>
                  {showDot ? (
                    <span
                      className="absolute right-[calc(50%-16px)] top-1.5 h-1.5 w-1.5 rounded-full bg-status-info"
                      data-testid="mobile-nav-running-dot"
                      aria-hidden="true"
                    />
                  ) : null}
                  {showBadge ? (
                    <span
                      className="optical-tabular absolute right-[calc(50%-20px)] top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-surface-3 px-1 font-mono text-[9px] font-semibold leading-none text-ink-primary"
                      data-testid={`mobile-nav-badge-${tab.id}`}
                      aria-hidden="true"
                    >
                      {badgeCount > 99 ? "99+" : badgeCount}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </nav>
      </div>

      <MobileHistoryDetailView
        runId={historyTarget?.runId ?? null}
        record={historyTarget?.record ?? null}
        isOffline={isOffline}
        offlineServerId={offlineServerId}
        onClose={() => setHistoryTarget(null)}
      />
      <RemoteAuthModal />
    </>
  );
}

export default MobileApp;
