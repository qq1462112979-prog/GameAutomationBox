import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ExternalLink,
  Globe,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Square,
} from "lucide-react";
import {
  fetchGameProcesses,
  stopToolWebService,
  takeoverToolWeb,
} from "../../api/client.js";
import type {
  RunningToolSnapshot,
  ToolEntry,
  WebTakeoverResponse,
} from "../../api/types.js";
import { ToolAvatar } from "../../lib/icons.js";
import {
  canUseNativeChildWebview,
  closeChildWebview,
  mountChildWebview,
  resizeChildWebview,
  setChildWebviewVisible,
  type ChildWebviewRect,
} from "../../lib/tauri.js";
import {
  configStore,
  runtimeStore,
  setActiveWebuiToolId,
  useActiveWebuiToolId,
  useConfigSelector,
  useGames,
  useProcesses,
  useToolStates,
  useTools,
  useWebuiServices,
} from "../../store/index.js";
import {
  getOverlayLockCount,
  subscribeOverlayStack,
  useToast,
} from "../overlay/index.js";
import { SectionGroup, describeError, openExternalUrl } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, GabTabs, PageHeader, type GabTabItem } from "../ui/index.js";

const OPEN_TABS_STORAGE_KEY = "gab_open_webui_tool_ids";
const BLANK_TAB_ID = "__blank__";

/**
 * Module-level sequential IPC queue ensuring Tauri child-webview commands
 * (`mount`, `resize`, `setVisible`, `close`) execute strictly in order and
 * can never race across rapid tab switches, unmounts, or overlay toggles.
 */
let childWebviewIpcQueue: Promise<unknown> = Promise.resolve();

function enqueueWebviewIpc<T>(task: () => Promise<T>): Promise<T> {
  const next = childWebviewIpcQueue.then(task, task);
  childWebviewIpcQueue = next.catch(() => {});
  return next;
}

interface WebSessionState {
  ready: boolean;
  url: string;
  port: number | null;
  embeddable: boolean;
  blockReason: string;
  managedByGab: boolean;
}

type BusyAction = "takeover" | "stop" | null;

function parsePortFromUrl(url: string | undefined): number | null {
  if (!url) return null;
  const match = /:(\d{2,5})(?:[/?#]|$)/.exec(url);
  if (!match) return null;
  const port = Number(match[1]);
  return Number.isFinite(port) && port > 0 ? port : null;
}

function isServiceRunning(snapshot: RunningToolSnapshot | undefined): boolean {
  if (!snapshot) return false;
  if (snapshot.run_kind === "service") return true;
  return typeof snapshot.web_port === "number" && snapshot.web_port > 0;
}

function isPresenceWebRunning(presence: unknown): boolean {
  if (!presence || typeof presence !== "object") return false;
  return (presence as Record<string, unknown>).web_running === true;
}

function isWebUiCapable(
  tool: ToolEntry,
  snapshot: RunningToolSnapshot | undefined,
  hasWebService: boolean,
): boolean {
  return (
    Boolean(tool.web_ui_url && tool.web_ui_url.trim()) ||
    isServiceRunning(snapshot) ||
    hasWebService
  );
}

function isOpticalViewportInert(): boolean {
  if (typeof document === "undefined") return false;
  const viewport = document.getElementById("optical-viewport") as
    | (HTMLElement & { inert?: boolean })
    | null;
  if (!viewport) return false;
  return viewport.hasAttribute("inert") || viewport.inert === true;
}

function hasOpenPopoverOrMenu(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(
    document.querySelector(".optical-popover[data-open='true'], .optical-popover"),
  );
}

function shouldHideNativeWebviewForOverlay(): boolean {
  return (
    getOverlayLockCount() > 0 ||
    isOpticalViewportInert() ||
    hasOpenPopoverOrMenu()
  );
}

function readStoredOpenTabIds(): string[] {
  try {
    if (typeof window === "undefined" || !window.localStorage) return [];
    const raw = window.localStorage.getItem(OPEN_TABS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is string => typeof item === "string" && item.length > 0,
    );
  } catch {
    return [];
  }
}

function toSessionState(res: WebTakeoverResponse): WebSessionState {
  return {
    ready: Boolean(res.ready),
    url: res.url?.trim() || "",
    port: typeof res.port === "number" ? res.port : null,
    embeddable: res.embeddable !== false,
    blockReason: res.block_reason?.trim() || "",
    managedByGab: Boolean(res.managed_by_gab),
  };
}

function rectsEqual(a: ChildWebviewRect | null, b: ChildWebviewRect): boolean {
  return (
    a !== null &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

/**
 * WebUI Takeover workspace (`Vercel × Optical Lens v3.0`):
 * - Uses upstream `.optical-file-tab` bar with a blank launcher tab (`+`).
 * - Native Tauri v2 child-webview mode uses a serialized IPC queue, stable
 *   primitive effect dependencies, rAF-throttled ResizeObserver + window resize
 *   + capture-phase scroll rect sync, and immediate hiding whenever any overlay
 *   (modal, confirm, drawer, or popover) is open.
 * - Browser / fallback iframe mode keeps opened online iframes alive in the DOM
 *   and toggles visibility with CSS so switching tabs preserves page state.
 */
export function WebuiView() {
  const tools = useTools();
  const processes = useProcesses();
  const games = useGames();
  const configLoaded = useConfigSelector((s) => s.loaded);
  const toolIconRevisions = useConfigSelector((s) => s.toolIconRevisions);
  const runningTools = useToolStates();
  const webuiServices = useWebuiServices();
  const requestedWebuiToolId = useActiveWebuiToolId();
  const toast = useToast();

  const gameNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const game of games) {
      map.set(game.id, game.name || game.id);
    }
    return map;
  }, [games]);

  const { processIdsByToolId, processToToolId } = useMemo(() => {
    const byTool = new Map<string, string[]>();
    const toTool = new Map<string, string>();
    for (const proc of processes) {
      if (!proc.tool_id) continue;
      toTool.set(proc.id, proc.tool_id);
      const list = byTool.get(proc.tool_id);
      if (list) {
        list.push(proc.id);
      } else {
        byTool.set(proc.tool_id, [proc.id]);
      }
    }
    return { processIdsByToolId: byTool, processToToolId: toTool };
  }, [processes]);

  const getRelatedIds = useCallback(
    (toolId: string): string[] => [
      toolId,
      ...(processIdsByToolId.get(toolId) ?? []),
    ],
    [processIdsByToolId],
  );

  const getRunningSnapshot = useCallback(
    (toolId: string): RunningToolSnapshot | undefined => {
      for (const id of getRelatedIds(toolId)) {
        const snap = runningTools[id];
        if (snap) return snap;
      }
      return undefined;
    },
    [getRelatedIds, runningTools],
  );

  const getServiceSnapshot = useCallback(
    (toolId: string) => {
      for (const id of getRelatedIds(toolId)) {
        const svc = webuiServices[id];
        if (svc) return svc;
      }
      return undefined;
    },
    [getRelatedIds, webuiServices],
  );

  const [openTabIds, setOpenTabIds] = useState<string[]>(() =>
    readStoredOpenTabIds(),
  );
  const [activeTabId, setActiveTabId] = useState<string | null>(() => {
    const stored = readStoredOpenTabIds();
    return stored.length > 0 ? stored[0] : null;
  });
  const [sessions, setSessions] = useState<Record<string, WebSessionState>>({});
  const [presence, setPresence] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState<BusyAction>(null);
  const [iframeKeys, setIframeKeys] = useState<Record<string, number>>({});
  const [nativeFallback, setNativeFallback] = useState<boolean>(false);

  const isToolPresenceWebRunning = useCallback(
    (toolId: string): boolean =>
      getRelatedIds(toolId).some((id) => isPresenceWebRunning(presence[id])),
    [getRelatedIds, presence],
  );

  const viewportRef = useRef<HTMLElement | null>(null);
  const probedRef = useRef<Set<string>>(new Set());
  const lastRectRef = useRef<ChildWebviewRect | null>(null);
  const lastVisibleRef = useRef<boolean | null>(null);
  const nativeAvailable = canUseNativeChildWebview();

  const refreshPresence = useCallback(async () => {
    try {
      const res = await fetchGameProcesses();
      if (
        res &&
        res.tool_presence &&
        typeof res.tool_presence === "object" &&
        !Array.isArray(res.tool_presence)
      ) {
        setPresence(res.tool_presence);
      }
    } catch {
      // Presence probing is a best-effort enrichment for online badges.
    }
  }, []);

  useEffect(() => {
    void refreshPresence();
  }, [refreshPresence]);

  const webuiTools = useMemo(
    () =>
      tools.filter(
        (tool) =>
          isWebUiCapable(
            tool,
            getRunningSnapshot(tool.id),
            Boolean(getServiceSnapshot(tool.id)?.running),
          ) || isToolPresenceWebRunning(tool.id),
      ),
    [tools, getRunningSnapshot, getServiceSnapshot, isToolPresenceWebRunning],
  );

  // Persist opened tab IDs (the blank launcher tab is never persisted).
  useEffect(() => {
    try {
      if (typeof window === "undefined" || !window.localStorage) return;
      window.localStorage.setItem(
        OPEN_TABS_STORAGE_KEY,
        JSON.stringify(openTabIds),
      );
    } catch {
      // Storage unavailable; tabs remain in memory.
    }
  }, [openTabIds]);

  // Normalize legacy process-ID tab keys to ToolEntry IDs and prune stale tabs once config loads.
  useEffect(() => {
    if (!configLoaded) return;
    const validIds = new Set(webuiTools.map((tool) => tool.id));
    setOpenTabIds((prev) => {
      const seen = new Set<string>();
      const next: string[] = [];
      for (const rawId of prev) {
        const mapped = validIds.has(rawId)
          ? rawId
          : processToToolId.get(rawId) ?? "";
        if (mapped && validIds.has(mapped) && !seen.has(mapped)) {
          seen.add(mapped);
          next.push(mapped);
        }
      }
      if (
        next.length === prev.length &&
        next.every((id, index) => id === prev[index])
      ) {
        return prev;
      }
      return next;
    });
  }, [configLoaded, webuiTools, processToToolId]);

  // Keep active tab valid when a tab is pruned; blank tab stays blank.
  useEffect(() => {
    setActiveTabId((prev) => {
      if (prev === null) return null;
      if (openTabIds.includes(prev)) return prev;
      const mapped = processToToolId.get(prev);
      if (mapped && openTabIds.includes(mapped)) return mapped;
      return openTabIds[0] ?? null;
    });
  }, [openTabIds, processToToolId]);

  const activeTool = useMemo(() => {
    if (!activeTabId) return null;
    return webuiTools.find((tool) => tool.id === activeTabId) ?? null;
  }, [activeTabId, webuiTools]);

  const activeToolId = activeTool?.id ?? "";
  const runningSnapshot = activeToolId
    ? getRunningSnapshot(activeToolId)
    : undefined;
  const serviceSnapshot = activeToolId
    ? getServiceSnapshot(activeToolId)
    : undefined;
  const savedSession = activeToolId ? sessions[activeToolId] : undefined;

  const getToolUrl = useCallback(
    (tool: ToolEntry): string => {
      const session = sessions[tool.id];
      if (session?.url) return session.url;
      const svc = getServiceSnapshot(tool.id);
      if (svc?.url) return svc.url;
      const snapshot = getRunningSnapshot(tool.id);
      if (
        snapshot &&
        typeof snapshot.web_port === "number" &&
        snapshot.web_port > 0
      ) {
        return `http://127.0.0.1:${snapshot.web_port}`;
      }
      return tool.web_ui_url?.trim() ?? "";
    },
    [sessions, getServiceSnapshot, getRunningSnapshot],
  );

  const getToolPort = useCallback(
    (tool: ToolEntry): number | null => {
      const session = sessions[tool.id];
      const svc = getServiceSnapshot(tool.id);
      const snapshot = getRunningSnapshot(tool.id);
      return (
        session?.port ??
        svc?.port ??
        (snapshot && typeof snapshot.web_port === "number"
          ? snapshot.web_port
          : null) ??
        parsePortFromUrl(session?.url || svc?.url || tool.web_ui_url)
      );
    },
    [sessions, getServiceSnapshot, getRunningSnapshot],
  );

  const isToolOnline = useCallback(
    (toolId: string) =>
      Boolean(sessions[toolId]?.ready) ||
      Boolean(getServiceSnapshot(toolId)?.running) ||
      isServiceRunning(getRunningSnapshot(toolId)) ||
      isToolPresenceWebRunning(toolId),
    [sessions, getServiceSnapshot, getRunningSnapshot, isToolPresenceWebRunning],
  );

  const resolvedUrl = activeTool ? getToolUrl(activeTool) : "";
  const isOnline = activeToolId ? isToolOnline(activeToolId) : false;
  const embeddable = savedSession?.embeddable !== false;
  const blockReason = savedSession?.blockReason ?? "";
  const managedByGab = Boolean(
    savedSession?.managedByGab ||
      serviceSnapshot?.managedByGab ||
      isServiceRunning(runningSnapshot),
  );

  const statusLabel = !embeddable
    ? "内嵌受限"
    : isOnline
      ? "服务在线"
      : busy === "takeover"
        ? "检测中"
        : "未连接";
  const nativeModeActive = Boolean(
    activeToolId &&
      resolvedUrl &&
      nativeAvailable &&
      !nativeFallback &&
      isOnline &&
      embeddable,
  );
  const iframeModeActive = Boolean(
    activeToolId &&
      resolvedUrl &&
      (!nativeAvailable || nativeFallback) &&
      isOnline &&
      embeddable,
  );
  const embedBlocked = !embeddable;
  const canStop = isOnline || managedByGab;

  const probeTool = useCallback(
    async (toolId: string): Promise<WebTakeoverResponse | null> => {
      if (!toolId) return null;
      probedRef.current.add(toolId);
      try {
        const res = await takeoverToolWeb(toolId, false);
        if (!res || typeof res !== "object" || res.success === false) {
          return null;
        }
        const nextSession = toSessionState(res);
        setSessions((prev) => ({
          ...prev,
          [toolId]: nextSession,
        }));
        if (nextSession.ready) {
          runtimeStore.upsertWebuiService({
            toolId,
            toolName:
              tools.find((t) => t.id === toolId)?.name || toolId,
            url: nextSession.url || undefined,
            port: nextSession.port,
            running: true,
            managedByGab: nextSession.managedByGab,
            embeddable: nextSession.embeddable,
          });
        }
        return res;
      } catch {
        return null;
      }
    },
    [tools],
  );

  const takeoverTool = useCallback(
    async (tool: ToolEntry | null) => {
      if (!tool || busy) return;
      const toolId = tool.id;
      setBusy("takeover");
      probedRef.current.add(toolId);
      try {
        const res = await takeoverToolWeb(toolId, true);
        if (res.success === false) {
          probedRef.current.delete(toolId);
          toast.error(
            "接管 WebUI 失败",
            res.error || res.message || "未能启动目标 Web 服务",
          );
          return;
        }
        const nextSession = toSessionState(res);
        setNativeFallback(false);
        setSessions((prev) => ({ ...prev, [toolId]: nextSession }));
        if (nextSession.ready) {
          runtimeStore.upsertWebuiService({
            toolId,
            toolName: tool.name || toolId,
            url: nextSession.url || undefined,
            port: nextSession.port,
            running: true,
            managedByGab: nextSession.managedByGab,
            embeddable: nextSession.embeddable,
          });
        }
        setIframeKeys((prev) => ({
          ...prev,
          [toolId]: (prev[toolId] ?? 0) + 1,
        }));
        await Promise.allSettled([
          configStore.refreshConfig(),
          runtimeStore.refreshRuntime(),
        ]);
        void refreshPresence();
        if (nextSession.ready) {
          toast.success(
            "WebUI 已就绪",
            res.message || nextSession.url || tool.name || toolId,
          );
        } else {
          toast.warning(
            "WebUI 尚未就绪",
            res.message || nextSession.blockReason || tool.name || toolId,
          );
        }
      } catch (error) {
        probedRef.current.delete(toolId);
        toast.error(
          "接管 WebUI 失败",
          describeError(error, "请求失败，请稍后重试"),
        );
      } finally {
        setBusy(null);
      }
    },
    [busy, refreshPresence, toast],
  );

  const openToolTab = useCallback(
    (toolId: string, autoTakeover = false) => {
      if (!toolId) return;
      const tool = webuiTools.find((item) => item.id === toolId);
      if (!tool) return;
      setOpenTabIds((prev) =>
        prev.includes(toolId) ? prev : [...prev, toolId],
      );
      setActiveTabId(toolId);
      if (autoTakeover) {
        void takeoverTool(tool);
      } else if (!probedRef.current.has(toolId)) {
        void probeTool(toolId);
      }
    },
    [probeTool, takeoverTool, webuiTools],
  );

  const closeToolTab = useCallback(
    (toolId: string) => {
      const index = openTabIds.indexOf(toolId);
      if (index === -1) return;
      const nextOpen = openTabIds.filter((id) => id !== toolId);
      setOpenTabIds(nextOpen);
      if (activeTabId === toolId) {
        const nextActive = nextOpen[index] ?? nextOpen[index - 1] ?? null;
        setActiveTabId(nextActive);
        if (nextActive === null && canUseNativeChildWebview()) {
          lastRectRef.current = null;
          lastVisibleRef.current = null;
          void enqueueWebviewIpc(() => closeChildWebview());
        }
      }
    },
    [activeTabId, openTabIds],
  );

  // Reset native fallback flag when switching active tool.
  useEffect(() => {
    setNativeFallback(false);
  }, [activeToolId]);

  // Consume deep-link requests from Tools workspace or Process Monitor (supports ToolEntry.id or ProcessConfig.id).
  useEffect(() => {
    if (!requestedWebuiToolId || !configLoaded) return;
    const resolvedToolId = webuiTools.some((tool) => tool.id === requestedWebuiToolId)
      ? requestedWebuiToolId
      : processToToolId.get(requestedWebuiToolId) ?? "";
    if (resolvedToolId && webuiTools.some((tool) => tool.id === resolvedToolId)) {
      openToolTab(resolvedToolId, false);
    }
    setActiveWebuiToolId(null);
  }, [requestedWebuiToolId, configLoaded, webuiTools, processToToolId, openToolTab]);

  // Auto-probe (auto_start=false) when an unprobed tool tab becomes active.
  useEffect(() => {
    if (!activeToolId || probedRef.current.has(activeToolId)) return;
    void probeTool(activeToolId);
  }, [activeToolId, probeTool]);

  // Native Tauri child-webview lifecycle: strictly keyed on STABLE PRIMITIVES
  // `[nativeModeActive, activeToolId, resolvedUrl]` — NEVER on `activeTool` object!
  useEffect(() => {
    if (!nativeModeActive || !activeToolId || !resolvedUrl) return;
    const el = viewportRef.current;
    if (!el) return;

    let cancelled = false;
    let mounted = false;
    let rafId: number | null = null;
    lastRectRef.current = null;
    lastVisibleRef.current = null;

    const computeRect = (): ChildWebviewRect => {
      const rect = el.getBoundingClientRect();
      return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    };

    const fallbackToIframe = () => {
      if (cancelled) return;
      setNativeFallback(true);
      lastRectRef.current = null;
      lastVisibleRef.current = null;
      void enqueueWebviewIpc(() => closeChildWebview());
    };

    const pushVisibility = () => {
      if (cancelled || !mounted) return;
      const shouldShow = !shouldHideNativeWebviewForOverlay();
      if (lastVisibleRef.current === shouldShow) return;
      lastVisibleRef.current = shouldShow;
      void enqueueWebviewIpc(() => setChildWebviewVisible(shouldShow));
    };

    const syncRect = (forceReload: boolean) => {
      if (cancelled) return;
      const rect = computeRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      if (!forceReload && mounted && rectsEqual(lastRectRef.current, rect)) {
        return;
      }
      lastRectRef.current = rect;

      if (forceReload || !mounted) {
        void enqueueWebviewIpc(async () => {
          if (cancelled) return false;
          const ok = await mountChildWebview({
            ...rect,
            url: resolvedUrl,
            forceReload,
          });
          if (cancelled) return ok;
          if (!ok) {
            fallbackToIframe();
            return false;
          }
          mounted = true;
          const shouldShow = !shouldHideNativeWebviewForOverlay();
          lastVisibleRef.current = shouldShow;
          if (!shouldShow) {
            await setChildWebviewVisible(false);
          }
          return true;
        });
      } else {
        void enqueueWebviewIpc(async () => {
          if (cancelled || !mounted) return true;
          const ok = await resizeChildWebview(rect);
          if (!cancelled && !ok) {
            fallbackToIframe();
          }
          return ok;
        });
      }
    };

    const scheduleRectSync = () => {
      if (cancelled || rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        syncRect(false);
      });
    };

    syncRect(true);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(scheduleRectSync)
        : null;
    resizeObserver?.observe(el);

    window.addEventListener("resize", scheduleRectSync);
    window.addEventListener("scroll", scheduleRectSync, true);

    // Overlay visibility bus: hide HWND child webview whenever ANY modal,
    // confirm dialog, drawer, or popover/context-menu is open!
    const unsubOverlayStack = subscribeOverlayStack(pushVisibility);

    const viewportEl = document.getElementById("optical-viewport");
    const viewportObserver =
      viewportEl && typeof MutationObserver !== "undefined"
        ? new MutationObserver(pushVisibility)
        : null;
    viewportObserver?.observe(viewportEl!, {
      attributes: true,
      attributeFilter: ["inert"],
    });

    const bodyObserver =
      typeof MutationObserver !== "undefined" && document.body
        ? new MutationObserver(pushVisibility)
        : null;
    bodyObserver?.observe(document.body, {
      childList: true,
    });

    return () => {
      cancelled = true;
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      resizeObserver?.disconnect();
      window.removeEventListener("resize", scheduleRectSync);
      window.removeEventListener("scroll", scheduleRectSync, true);
      unsubOverlayStack();
      viewportObserver?.disconnect();
      bodyObserver?.disconnect();
      lastRectRef.current = null;
      lastVisibleRef.current = null;
      void enqueueWebviewIpc(() => closeChildWebview());
    };
  }, [nativeModeActive, activeToolId, resolvedUrl]);

  // Hide native child webview immediately when switching to blank launcher tab.
  useEffect(() => {
    if (activeTabId !== null) return;
    if (canUseNativeChildWebview()) {
      lastVisibleRef.current = false;
      void enqueueWebviewIpc(() => setChildWebviewVisible(false));
    }
  }, [activeTabId]);

  // Close native child webview cleanly when leaving WebuiView entirely.
  useEffect(() => {
    return () => {
      if (canUseNativeChildWebview()) {
        lastRectRef.current = null;
        lastVisibleRef.current = null;
        void enqueueWebviewIpc(() => closeChildWebview());
      }
    };
  }, []);

  const handleTakeover = useCallback(async () => {
    await takeoverTool(activeTool);
  }, [activeTool, takeoverTool]);

  const handleReload = useCallback(async () => {
    if (!activeTool) return;
    const toolId = activeTool.id;
    const probeRes = await probeTool(toolId);
    const nextUrl = probeRes?.url?.trim() || resolvedUrl;
    if (!nextUrl) return;
    if (probeRes && probeRes.ready === false) return;
    if (probeRes && probeRes.embeddable === false) return;

    if (nativeModeActive) {
      const el = viewportRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const computed: ChildWebviewRect = {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        };
        const ok = await enqueueWebviewIpc(() =>
          mountChildWebview({
            ...computed,
            url: nextUrl,
            forceReload: true,
          }),
        );
        if (!ok) {
          setNativeFallback(true);
          void enqueueWebviewIpc(() => closeChildWebview());
          setIframeKeys((prev) => ({
            ...prev,
            [toolId]: (prev[toolId] ?? 0) + 1,
          }));
          return;
        }
        lastRectRef.current = computed;
        const shouldShow = !shouldHideNativeWebviewForOverlay();
        lastVisibleRef.current = shouldShow;
        void enqueueWebviewIpc(() => setChildWebviewVisible(shouldShow));
        return;
      }
    }

    setIframeKeys((prev) => ({
      ...prev,
      [toolId]: (prev[toolId] ?? 0) + 1,
    }));
  }, [activeTool, nativeModeActive, probeTool, resolvedUrl]);

  const handleOpenExternal = useCallback(() => {
    if (!resolvedUrl) return;
    void openExternalUrl(resolvedUrl);
  }, [resolvedUrl]);

  const handleStop = useCallback(async () => {
    if (!activeTool || busy) return;
    const toolId = activeTool.id;
    setBusy("stop");
    try {
      const res = await stopToolWebService(toolId);
      if (canUseNativeChildWebview()) {
        await enqueueWebviewIpc(() => closeChildWebview());
      }
      lastRectRef.current = null;
      lastVisibleRef.current = null;
      for (const relatedId of getRelatedIds(toolId)) {
        runtimeStore.removeWebuiService(relatedId);
      }
      setSessions((prev) => {
        if (!(toolId in prev)) return prev;
        const next = { ...prev };
        delete next[toolId];
        return next;
      });
      await Promise.allSettled([
        configStore.refreshConfig(),
        runtimeStore.refreshRuntime(),
      ]);
      void refreshPresence();
      if (res.success === false) {
        toast.error(
          "停止 Web 服务失败",
          res.error || res.message || "服务端未确认停止结果",
        );
      } else {
        toast.success(
          "已停止 Web 服务",
          res.message || activeTool.name || toolId,
        );
      }
    } catch (error) {
      toast.error(
        "停止 Web 服务失败",
        describeError(error, "请求失败，请稍后重试"),
      );
    } finally {
      setBusy(null);
    }
  }, [activeTool, busy, getRelatedIds, refreshPresence, toast]);

  const openTools = useMemo(
    () =>
      openTabIds
        .map((id) => webuiTools.find((tool) => tool.id === id))
        .filter((tool): tool is ToolEntry => Boolean(tool)),
    [openTabIds, webuiTools],
  );

  // In browser / fallback iframe mode, keep ALL opened online embeddable tabs
  // mounted in the DOM and toggle visibility via CSS so switching tabs preserves state!
  const persistentIframeEntries = useMemo(() => {
    if (nativeAvailable && !nativeFallback) return [];
    return openTools
      .map((tool) => {
        const url = getToolUrl(tool);
        const online = isToolOnline(tool.id);
        const isEmbed = sessions[tool.id]?.embeddable !== false;
        if (!url || !online || !isEmbed) return null;
        return {
          toolId: tool.id,
          title: tool.name || tool.id,
          url,
          reloadKey: iframeKeys[tool.id] ?? 0,
        };
      })
      .filter(
        (
          item,
        ): item is {
          toolId: string;
          title: string;
          url: string;
          reloadKey: number;
        } => item !== null,
      );
  }, [
    nativeAvailable,
    nativeFallback,
    openTools,
    getToolUrl,
    isToolOnline,
    sessions,
    iframeKeys,
  ]);

  const isBlankTab = activeTool === null;

  const webuiTabItems = useMemo<GabTabItem[]>(() => {
    const items: GabTabItem[] = openTools.map((tool) => {
      const port = getToolPort(tool);
      const displayName = tool.name || tool.id;
      return {
        id: tool.id,
        label: displayName,
        icon: (
          <ToolAvatar
            tool={tool}
            size={15}
            revision={toolIconRevisions[tool.id]}
          />
        ),
        count: port !== null ? port : undefined,
        onClose: () => closeToolTab(tool.id),
        closeAriaLabel: `关闭 ${displayName}`,
      };
    });
    items.push({
      id: BLANK_TAB_ID,
      label: "空白标签页",
      icon: <Plus className="h-3.5 w-3.5" aria-hidden="true" />,
    });
    return items;
  }, [closeToolTab, getToolPort, openTools, toolIconRevisions]);

  const handleTabChange = useCallback(
    (id: string) => {
      if (id === BLANK_TAB_ID) {
        setActiveTabId(null);
        return;
      }
      setActiveTabId(id);
      if (!probedRef.current.has(id)) {
        void probeTool(id);
      }
    },
    [probeTool]
  );

  const statusTone = !embeddable
    ? "warning"
    : isOnline
      ? "success"
      : busy === "takeover"
        ? "running"
        : "neutral";

  const onlineWebuiCount = useMemo(
    () => webuiTools.filter((tool) => isToolOnline(tool.id)).length,
    [webuiTools, isToolOnline]
  );

  return (
    <div className="space-y-4" data-testid="view-webui">
      <PageHeader
        title="WebUI 接管"
        meta={`${onlineWebuiCount} 在线 · ${webuiTools.length} 可用`}
      />

      <div className="flex h-[calc(100dvh_-_9rem)] min-h-[420px] flex-col">
      <div className="shrink-0">
        <GabTabs
          items={webuiTabItems}
          value={activeTabId ?? BLANK_TAB_ID}
          onChange={handleTabChange}
          variant="browser"
          size="sm"
          ariaLabel="WebUI 标签页"
        />
      </div>

      {!isBlankTab && activeTool ? (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <GabBadge tone={statusTone} size="sm" dot>
              {statusLabel}
            </GabBadge>
            {managedByGab ? (
              <GabBadge tone="neutral" size="sm">
                GAB 托管
              </GabBadge>
            ) : null}
            <span
              className="gab-type-code min-w-0 flex-1 truncate text-ink-secondary"
              title={resolvedUrl || "尚未解析到 WebUI 地址"}
            >
              {resolvedUrl || "尚未解析到 WebUI 地址"}
            </span>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <GabButton
              size="sm"
              variant={isOnline ? "secondary" : "primary"}
              onClick={() => {
                void handleTakeover();
              }}
              disabled={busy !== null}
            >
              {busy === "takeover" ? (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              接管 / 启动 WebUI
            </GabButton>
            <GabButton
              size="sm"
              variant="secondary"
              onClick={() => {
                void handleReload();
              }}
              disabled={!isOnline || busy !== null || embedBlocked}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              重新加载
            </GabButton>
            {!embedBlocked ? (
              <GabButton
                size="sm"
                variant="ghost"
                onClick={handleOpenExternal}
                disabled={!resolvedUrl}
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                在系统浏览器中打开
              </GabButton>
            ) : null}
            {canStop ? (
              <GabButton
                size="sm"
                variant="danger"
                onClick={() => {
                  void handleStop();
                }}
                disabled={!canStop || busy !== null}
              >
                {busy === "stop" ? (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Square className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                停止 Web 服务
              </GabButton>
            ) : null}
          </div>
        </div>
      ) : null}

      <section
        ref={viewportRef}
        className="relative min-h-0 flex-1 overflow-hidden bg-canvas"
      >
        {/* Keep mounted browser iframes alive across tab switches via CSS visibility */}
        {persistentIframeEntries.map((entry) => {
          const isVisible =
            !isBlankTab && iframeModeActive && activeToolId === entry.toolId;
          return (
            <iframe
              key={`${entry.toolId}:${entry.reloadKey}`}
              title={entry.title}
              src={entry.url}
              className={`h-full w-full bg-canvas ${isVisible ? "block" : "hidden"}`}
            />
          );
        })}

        {isBlankTab ? (
          <div className="gab-scroll-thin absolute inset-0 overflow-y-auto bg-canvas p-6">
            {webuiTools.length === 0 ? (
              <div className="flex h-full w-full items-center justify-center">
                <div className="text-center">
                  <Globe
                    className="mx-auto h-7 w-7 text-ink-muted"
                    aria-hidden="true"
                  />
                  <p className="mt-2.5 text-sm font-medium text-ink-primary">
                    暂无支持 WebUI 的脚本
                  </p>
                  <p className="mt-1.5 text-xs text-ink-muted">
                    请在脚本库绑定支持 WebUI 的适配器。
                  </p>
                </div>
              </div>
            ) : (
              <div className="mx-auto max-w-5xl">
                <SectionGroup
                  title="选择要接管的 WebUI 工具"
                  actions={
                    <span className="gab-type-meta optical-tabular">
                      共 {webuiTools.length} 个
                    </span>
                  }
                >
                  <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,288px),1fr))]">
                    {webuiTools.map((tool) => {
                      const online = isToolOnline(tool.id);
                      const session = sessions[tool.id];
                      const managed = Boolean(
                        session?.managedByGab ||
                          getServiceSnapshot(tool.id)?.managedByGab,
                      );
                      const statusText = online
                        ? managed
                          ? "GAB 托管"
                          : "服务在线"
                        : "未连接";
                      const url = getToolUrl(tool);
                      const port = getToolPort(tool);
                      const displayUrl =
                        url ||
                        (port !== null
                          ? `http://127.0.0.1:${port}`
                          : "等待探测端口");
                      const name = tool.name || tool.id;
                      const gameName = tool.game_id
                        ? gameNameById.get(tool.game_id) ?? ""
                        : "";
                      return (
                        <div
                          key={tool.id}
                          className="gab-subpanel optical-prism prism-hover flex min-w-0 flex-col justify-between gap-3 overflow-hidden p-4"
                        >
                          <div className="flex min-w-0 items-start justify-between gap-2">
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <ToolAvatar
                                tool={tool}
                                size={32}
                                revision={toolIconRevisions[tool.id]}
                              />
                              <div className="min-w-0 flex-1">
                                <div
                                  className="gab-type-card truncate"
                                  title={name}
                                >
                                  {name}
                                </div>
                                {gameName ? (
                                  <div
                                    className="gab-type-meta mt-0.5 truncate"
                                    title={gameName}
                                  >
                                    {gameName}
                                  </div>
                                ) : null}
                              </div>
                            </div>
                            <GabBadge
                              tone={
                                online
                                  ? managed
                                    ? "running"
                                    : "success"
                                  : "neutral"
                              }
                              size="sm"
                              dot
                              className="shrink-0"
                            >
                              {statusText}
                            </GabBadge>
                          </div>

                          <code
                            className="gab-type-code block truncate text-ink-muted"
                            title={displayUrl}
                          >
                            {displayUrl}
                          </code>

                          <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                            <GabButton
                              size="sm"
                              variant="ghost"
                              onClick={() => openToolTab(tool.id, false)}
                            >
                              打开页签
                            </GabButton>
                            <GabButton
                              size="sm"
                              variant="primary"
                              onClick={() => openToolTab(tool.id, true)}
                              disabled={busy !== null}
                            >
                              {busy === "takeover" ? (
                                <Loader2
                                  className="h-3.5 w-3.5 animate-spin"
                                  aria-hidden="true"
                                />
                              ) : (
                                <Play
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                              )}
                              拉起并接管
                            </GabButton>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </SectionGroup>
              </div>
            )}
          </div>
        ) : nativeModeActive ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
            <p className="optical-tabular max-w-lg break-all text-center font-mono text-[11px] text-ink-muted">
              原生 Tauri WebView 已挂载 ({resolvedUrl})
            </p>
          </div>
        ) : iframeModeActive ? (
          nativeFallback ? (
            <div
              className="absolute left-1/2 top-3 z-10 max-w-[90%] -translate-x-1/2 rounded-opt-sm bg-surface-3 px-3 py-1.5 text-center text-[11px] font-medium text-status-warning"
              role="status"
            >
              原生子 WebView 挂载失败，已自动回退为内嵌框架模式
            </div>
          ) : null
        ) : embedBlocked ? (
          <div className="flex h-full w-full items-center justify-center p-6">
            <div className="w-full max-w-md rounded-opt-md bg-surface-1 px-5 py-5 text-center">
              <Globe
                className="mx-auto h-7 w-7 text-ink-muted"
                aria-hidden="true"
              />
              <h3 className="mt-2.5 text-sm font-medium text-ink-primary">
                目标服务禁止内嵌
              </h3>
              <p className="mt-1.5 break-words text-xs leading-5 text-ink-muted">
                {blockReason ||
                  "目标服务设置了禁止内嵌（X-Frame-Options / CSP）"}
              </p>
              <GabButton
                size="md"
                variant="primary"
                onClick={handleOpenExternal}
                disabled={!resolvedUrl}
                className="mt-3"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                在系统浏览器中打开
              </GabButton>
            </div>
          </div>
        ) : (
          <div className="flex h-full w-full items-center justify-center p-6">
            <div className="w-full max-w-md rounded-opt-md bg-surface-1 px-5 py-5 text-center">
              <Globe
                className="mx-auto h-7 w-7 text-ink-muted"
                aria-hidden="true"
              />
              <h3 className="mt-2.5 text-sm font-medium text-ink-primary">
                WebUI 服务未连接
              </h3>
              <p className="mt-1.5 text-xs text-ink-muted">
                {resolvedUrl ? "已配置 WebUI 地址" : "尚未暴露 Web 服务端口"}
              </p>
              <GabButton
                size="md"
                variant="primary"
                onClick={() => {
                  void handleTakeover();
                }}
                disabled={busy !== null}
                className="mt-3"
              >
                {busy === "takeover" ? (
                  <Loader2
                    className="h-3.5 w-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                启动并接管
              </GabButton>
            </div>
          </div>
        )}
      </section>
      </div>
    </div>
  );
}

export default WebuiView;
