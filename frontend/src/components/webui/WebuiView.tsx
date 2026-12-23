import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Globe, Loader2, Play, RefreshCw, Square } from "lucide-react";
import * as apiClient from "../../api/client.js";
import type {
  RunningToolSnapshot,
  ToolConfig,
  WebTakeoverResponse,
} from "../../api/types.js";
import { ToolAvatar } from "../../lib/icons.js";
import {
  canUseNativeChildWebview,
  closeChildWebview,
  mountChildWebview,
  resizeChildWebview,
  setChildWebviewVisible,
} from "../../lib/tauri.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";

const PRIMARY_BTN_CLASS =
  "optical-btn-primary inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const GHOST_BTN_CLASS =
  "optical-btn-ghost inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const DANGER_BTN_CLASS =
  "optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-xs font-medium text-status-danger disabled:cursor-not-allowed disabled:opacity-50";

interface WebSessionState {
  ready: boolean;
  url: string;
  port: number | null;
  embeddable: boolean;
  blockReason: string;
  managedByGab: boolean;
}

interface ToolProcessesPresencePayload {
  tool_presence?: Record<string, unknown>;
}

type BusyAction = "takeover" | "stop" | null;

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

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
  tool: ToolConfig,
  snapshot: RunningToolSnapshot | undefined
): boolean {
  return Boolean(tool.web_ui_url && tool.web_ui_url.trim()) || isServiceRunning(snapshot);
}

function isOpticalViewportInert(): boolean {
  const viewport = document.getElementById("optical-viewport") as
    | (HTMLElement & { inert?: boolean })
    | null;
  if (!viewport) return false;
  return viewport.hasAttribute("inert") || viewport.inert === true;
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

/**
 * WebUI Takeover workspace (`Vercel × Optical Lens v3.0`): Z1 pill switcher
 * for WebUI-capable tools, Z1 control bar, and a borderless viewport that
 * mounts a native Tauri v2 child webview when available or falls back to an
 * `<iframe>` in browsers.
 */
export function WebuiView() {
  const store = useGabStore();
  const { state, refreshState } = store;
  const toast = useGabToast();

  const requestedWebuiToolId = store.requestedWebuiToolId ?? null;
  const clearRequestedWebuiTool = store.clearRequestedWebuiTool;
  const toolIconRevisions = store.toolIconRevisions ?? {};
  const toolIconApiAvailable =
    typeof (apiClient as unknown as Record<string, unknown>).getToolIconUrl ===
    "function";

  const tools = (state?.config?.tools ?? []) as unknown as readonly ToolConfig[];
  const runningTools = state?.running_tools ?? {};

  const [selectedToolId, setSelectedToolId] = useState<string>("");
  const [showAllTools, setShowAllTools] = useState<boolean>(false);
  const [sessions, setSessions] = useState<Record<string, WebSessionState>>({});
  const [presence, setPresence] = useState<Record<string, unknown>>({});
  const [busy, setBusy] = useState<BusyAction>(null);
  const [iframeKey, setIframeKey] = useState<number>(0);
  const [nativeFallback, setNativeFallback] = useState<boolean>(false);
  const [probeNonce, setProbeNonce] = useState<number>(0);

  const viewportRef = useRef<HTMLElement | null>(null);
  const probedRef = useRef<Set<string>>(new Set());
  const nativeAvailable = canUseNativeChildWebview();

  const statePresence = useMemo(() => {
    const raw = (state as unknown as { tool_presence?: unknown } | undefined)
      ?.tool_presence;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return raw as Record<string, unknown>;
  }, [state]);
  const toolPresence = useMemo(
    () => ({ ...statePresence, ...presence }),
    [statePresence, presence]
  );

  const refreshPresence = useCallback(async () => {
    const namespace = apiClient as unknown as Record<string, unknown>;
    const fn = namespace.fetchGameProcesses;
    if (typeof fn !== "function") return;
    try {
      const res = await (fn as () => Promise<ToolProcessesPresencePayload>)();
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

  const capableTools = useMemo(
    () =>
      tools.filter(
        (tool) =>
          isWebUiCapable(tool, runningTools[tool.id]) ||
          isPresenceWebRunning(toolPresence[tool.id])
      ),
    [tools, runningTools, toolPresence]
  );
  const visibleTools = showAllTools ? tools : capableTools;

  const activeTool = useMemo(() => {
    if (visibleTools.length === 0) return null;
    return (
      visibleTools.find((tool) => tool.id === selectedToolId) ?? visibleTools[0]
    );
  }, [visibleTools, selectedToolId]);

  const activeToolId = activeTool?.id ?? "";
  const runningSnapshot = activeTool ? runningTools[activeTool.id] : undefined;
  const savedSession = activeTool ? sessions[activeTool.id] : undefined;

  const resolvedUrl = useMemo(() => {
    if (!activeTool) return "";
    if (savedSession?.url) return savedSession.url;
    if (
      runningSnapshot &&
      typeof runningSnapshot.web_port === "number" &&
      runningSnapshot.web_port > 0
    ) {
      return `http://127.0.0.1:${runningSnapshot.web_port}`;
    }
    return activeTool.web_ui_url?.trim() ?? "";
  }, [activeTool, savedSession, runningSnapshot]);

  const isOnline =
    Boolean(savedSession?.ready) ||
    isServiceRunning(runningSnapshot) ||
    isPresenceWebRunning(toolPresence[activeToolId]);
  const embeddable = savedSession?.embeddable !== false;
  const blockReason = savedSession?.blockReason ?? "";
  const managedByGab = Boolean(savedSession?.managedByGab);

  const statusLabel = !embeddable
    ? "内嵌受限"
    : isOnline
      ? "服务在线"
      : busy === "takeover"
        ? "检测中"
        : "未连接";
  const statusDotClass = !embeddable
    ? "bg-status-warning"
    : isOnline
      ? "bg-status-success"
      : "bg-ink-subtle";

  const nativeModeActive =
    nativeAvailable && !nativeFallback && isOnline && embeddable;
  const iframeModeActive = (!nativeAvailable || nativeFallback) && isOnline && embeddable;
  const embedBlocked = !embeddable;
  const canStop = isOnline || managedByGab;

  const probeTool = useCallback(
    async (toolId: string): Promise<WebTakeoverResponse | null> => {
      if (!toolId) return null;
      probedRef.current.add(toolId);
      try {
        const res = await apiClient.takeoverToolWeb(toolId, false);
        if (!res || typeof res !== "object" || res.success === false) return null;
        setSessions((prev) => ({
          ...prev,
          [toolId]: toSessionState(res),
        }));
        return res;
      } catch {
        return null;
      }
    },
    []
  );

  // Reset iframe refresh counter and native fallback whenever the active tool changes.
  useEffect(() => {
    setIframeKey(0);
    setNativeFallback(false);
  }, [activeToolId]);

  // Consume requested tool from external navigation (e.g. Process Monitor).
  useEffect(() => {
    if (!requestedWebuiToolId) return;
    if (tools.length === 0) return;
    const requestedId = String(requestedWebuiToolId);
    const target = tools.find((tool) => tool.id === requestedId);
    if (!target) {
      if (typeof clearRequestedWebuiTool === "function") {
        clearRequestedWebuiTool();
      }
      return;
    }
    if (
      !isWebUiCapable(target, runningTools[requestedId]) &&
      !isPresenceWebRunning(toolPresence[requestedId])
    ) {
      setShowAllTools(true);
    }
    setSelectedToolId(requestedId);
    probedRef.current.delete(requestedId);
    setProbeNonce((n) => n + 1);
    if (typeof clearRequestedWebuiTool === "function") {
      clearRequestedWebuiTool();
    }
  }, [
    requestedWebuiToolId,
    tools,
    runningTools,
    toolPresence,
    clearRequestedWebuiTool,
  ]);

  // Auto-probe (auto_start=false) on mount / tool select to detect external
  // already-running web services without launching anything.
  useEffect(() => {
    if (!activeToolId || probedRef.current.has(activeToolId)) return;
    void probeTool(activeToolId);
  }, [activeToolId, probeNonce, probeTool]);

  // Native Tauri child webview lifecycle: mount, track geometry, cleanup.
  useEffect(() => {
    if (!nativeModeActive || !activeTool || !resolvedUrl) return;
    const el = viewportRef.current;
    if (!el) return;

    let cancelled = false;
    let mounted = false;

    const computeRect = () => {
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
      void closeChildWebview();
    };

    const syncRect = async (forceReload: boolean) => {
      if (cancelled) return;
      const rect = computeRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      try {
        if (forceReload || !mounted) {
          const ok = await mountChildWebview({
            ...rect,
            url: resolvedUrl,
            forceReload,
          });
          if (cancelled) return;
          if (ok) {
            mounted = true;
          } else {
            fallbackToIframe();
          }
        } else {
          const ok = await resizeChildWebview(rect);
          if (!cancelled && !ok) fallbackToIframe();
        }
      } catch {
        fallbackToIframe();
      }
    };

    void syncRect(true);

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => {
            void syncRect(false);
          })
        : null;
    resizeObserver?.observe(el);

    const handleWindowResize = () => {
      void syncRect(false);
    };
    window.addEventListener("resize", handleWindowResize);

    return () => {
      cancelled = true;
      resizeObserver?.disconnect();
      window.removeEventListener("resize", handleWindowResize);
      void closeChildWebview();
    };
  }, [nativeModeActive, activeToolId, activeTool, resolvedUrl]);

  // Ensure the native child webview is closed when leaving the workspace.
  useEffect(() => {
    return () => {
      if (canUseNativeChildWebview()) {
        void closeChildWebview();
      }
    };
  }, []);

  // CRITICAL OVERLAY GUARD: hide native child webview while a modal/drawer
  // sets `inert` on `#optical-viewport` so it never paints over overlays.
  useEffect(() => {
    if (!nativeModeActive) return;
    const viewport = document.getElementById("optical-viewport");
    if (!viewport) return;

    const syncVisibility = () => {
      void setChildWebviewVisible(!isOpticalViewportInert());
    };
    syncVisibility();

    const observer = new MutationObserver(() => {
      syncVisibility();
    });
    observer.observe(viewport, {
      attributes: true,
      attributeFilter: ["inert"],
    });

    return () => {
      observer.disconnect();
    };
  }, [nativeModeActive, activeToolId]);

  const handleTakeover = useCallback(async () => {
    if (!activeTool || busy) return;
    const toolId = activeTool.id;
    setBusy("takeover");
    try {
      const res = await apiClient.takeoverToolWeb(toolId, true);
      if (res.success === false) {
        toast({
          type: "error",
          title: "接管 WebUI 失败",
          description: res.error || res.message || "未能启动目标 Web 服务",
        });
        return;
      }
      const nextSession = toSessionState(res);
      probedRef.current.add(toolId);
      setNativeFallback(false);
      setSessions((prev) => ({ ...prev, [toolId]: nextSession }));
      setIframeKey((k) => k + 1);
      await refreshState();
      void refreshPresence();
      toast({
        type: nextSession.ready ? "success" : "warning",
        title: nextSession.ready ? "WebUI 已就绪" : "WebUI 尚未就绪",
        description:
          res.message ||
          nextSession.blockReason ||
          nextSession.url ||
          activeTool.name ||
          toolId,
      });
    } catch (error) {
      toast({
        type: "error",
        title: "接管 WebUI 失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setBusy(null);
    }
  }, [activeTool, busy, refreshPresence, refreshState, toast]);

  const handleReload = useCallback(async () => {
    if (!activeTool) return;
    const toolId = activeTool.id;
    // Re-probe before reloading (legacy reloadSimpleWebuiFrame parity).
    const probeRes = await probeTool(toolId);
    const nextUrl = probeRes?.url?.trim() || resolvedUrl;
    if (!nextUrl) return;
    if (probeRes && probeRes.ready === false) return;
    if (probeRes && probeRes.embeddable === false) return;

    if (nativeModeActive) {
      const el = viewportRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        const ok = await mountChildWebview({
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          url: nextUrl,
          forceReload: true,
        });
        if (!ok) {
          setNativeFallback(true);
          void closeChildWebview();
          setIframeKey((k) => k + 1);
          return;
        }
        void setChildWebviewVisible(!isOpticalViewportInert());
        return;
      }
    }
    setIframeKey((k) => k + 1);
  }, [activeTool, nativeModeActive, probeTool, resolvedUrl]);

  const handleOpenExternal = useCallback(() => {
    if (!resolvedUrl) return;
    window.open(resolvedUrl, "_blank", "noopener,noreferrer");
  }, [resolvedUrl]);

  const handleStop = useCallback(async () => {
    if (!activeTool || busy) return;
    const toolId = activeTool.id;
    setBusy("stop");
    try {
      const res = await apiClient.stopToolWebService(toolId);
      await closeChildWebview();
      setSessions((prev) => {
        if (!(toolId in prev)) return prev;
        const next = { ...prev };
        delete next[toolId];
        return next;
      });
      await refreshState();
      void refreshPresence();
      if (res.success === false) {
        toast({
          type: "error",
          title: "停止 Web 服务失败",
          description: res.error || res.message || "服务端未确认停止结果",
        });
      } else {
        toast({
          type: "success",
          title: "已停止 Web 服务",
          description: res.message || activeTool.name || toolId,
        });
      }
    } catch (error) {
      toast({
        type: "error",
        title: "停止 Web 服务失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setBusy(null);
    }
  }, [activeTool, busy, refreshPresence, refreshState, toast]);

  const nonCapableCount = tools.length - capableTools.length;
  const hasTabStrip = visibleTools.length > 0 || nonCapableCount > 0;

  return (
    <div
      className="flex h-[calc(100dvh_-_5.75rem)] min-h-[460px] flex-col overflow-hidden rounded-2xl bg-surface-1"
      data-testid="view-webui"
    >
      {hasTabStrip ? (
        <div className="flex shrink-0 flex-col border-b border-divider/40 bg-surface-1">
          <div className="flex items-center gap-1.5 px-2.5 pb-1.5 pt-2">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:thin]">
              {visibleTools.map((tool) => {
                const snap = runningTools[tool.id];
                const session = sessions[tool.id];
                const online =
                  Boolean(session?.ready) ||
                  isServiceRunning(snap) ||
                  isPresenceWebRunning(toolPresence[tool.id]);
                const port =
                  session?.port ??
                  (snap && typeof snap.web_port === "number"
                    ? snap.web_port
                    : null) ??
                  parsePortFromUrl(session?.url || tool.web_ui_url);
                const selected = activeTool?.id === tool.id;
                return (
                  <button
                    key={tool.id}
                    type="button"
                    onClick={() => setSelectedToolId(tool.id)}
                    aria-pressed={selected}
                    className={`inline-flex h-7 max-w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors ${
                      selected
                        ? "bg-surface-2 text-ink-primary shadow-sm"
                        : "text-ink-secondary hover:bg-surface-2/60 hover:text-ink-primary"
                    }`}
                  >
                    {toolIconApiAvailable ? (
                      <ToolAvatar
                        tool={tool}
                        size={16}
                        revision={toolIconRevisions[tool.id]}
                      />
                    ) : null}
                    <span className="max-w-[160px] truncate">
                      {tool.name || tool.id}
                    </span>
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        online ? "bg-status-success" : "bg-ink-subtle"
                      }`}
                      aria-hidden="true"
                    />
                    {port !== null ? (
                      <span className="optical-tabular shrink-0 font-mono text-[11px] text-ink-muted">
                        :{port}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            {nonCapableCount > 0 ? (
              <div className="flex shrink-0 items-center gap-1.5 border-l border-divider/40 pl-2">
                <button
                  type="button"
                  onClick={() => setShowAllTools((prev) => !prev)}
                  aria-pressed={showAllTools}
                  className="optical-btn-ghost inline-flex h-7 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-full px-2.5 text-xs font-medium"
                >
                  {showAllTools ? "仅显示 WebUI 脚本" : "显示全部脚本"}
                </button>
              </div>
            ) : null}
          </div>

          {activeTool ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-divider/30 bg-surface-2/50 px-3 py-1.5">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-1 px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${statusDotClass}`}
                    aria-hidden="true"
                  />
                  {statusLabel}
                </span>
                {managedByGab ? (
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-surface-1 px-2 py-0.5 text-[11px] text-ink-muted">
                    GAB 托管
                  </span>
                ) : null}
                <span
                  className="optical-tabular min-w-0 flex-1 truncate font-mono text-[11px] text-ink-muted"
                  title={resolvedUrl || "尚未解析到 WebUI 地址"}
                >
                  {resolvedUrl || "尚未解析到 WebUI 地址"}
                </span>
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    void handleTakeover();
                  }}
                  disabled={busy !== null}
                  className={isOnline ? GHOST_BTN_CLASS : PRIMARY_BTN_CLASS}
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
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void handleReload();
                  }}
                  disabled={!isOnline || busy !== null || embedBlocked}
                  className={GHOST_BTN_CLASS}
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  重新加载
                </button>
                {!embedBlocked ? (
                  <button
                    type="button"
                    onClick={handleOpenExternal}
                    disabled={!resolvedUrl}
                    className={GHOST_BTN_CLASS}
                  >
                    <ExternalLink
                      className="h-3.5 w-3.5"
                      aria-hidden="true"
                    />
                    在系统浏览器中打开
                  </button>
                ) : null}
                {canStop ? (
                  <button
                    type="button"
                    onClick={() => {
                      void handleStop();
                    }}
                    disabled={!canStop || busy !== null}
                    className={DANGER_BTN_CLASS}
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
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <section
        ref={viewportRef}
        className="relative min-h-0 flex-1 overflow-hidden bg-canvas"
      >
        {!activeTool ? (
          <div className="flex h-full w-full items-center justify-center p-6">
            <div className="w-full max-w-sm rounded-xl border border-divider/60 bg-surface-1 px-5 py-5 text-center">
              <Globe
                className="mx-auto h-7 w-7 text-ink-subtle"
                aria-hidden="true"
              />
              <h3 className="mt-2.5 text-sm font-medium text-ink-primary">
                尚未配置 WebUI 工具
              </h3>
              <p className="mt-1.5 text-xs leading-5 text-ink-muted">
                请先在「游戏与脚本」为脚本卡片绑定支持 WebUI 的适配器，或填写
                <span className="font-mono text-[11px] text-ink-secondary">
                  {" "}web_ui_url
                </span>
                （例如
                <span className="font-mono text-[11px] text-ink-secondary">
                  {" "}http://127.0.0.1:8080
                </span>
                ）。
              </p>
            </div>
          </div>
        ) : nativeModeActive ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
            <p className="optical-tabular max-w-lg break-all text-center font-mono text-[11px] text-ink-muted">
              原生 Tauri WebView 已挂载 ({resolvedUrl})
            </p>
          </div>
        ) : iframeModeActive ? (
          <>
            {nativeFallback ? (
              <div
                className="absolute left-1/2 top-3 z-10 max-w-[90%] -translate-x-1/2 rounded-full bg-surface-2 px-3 py-1.5 text-center text-[11px] text-status-warning"
                role="status"
              >
                原生子 WebView 挂载失败，已自动回退为内嵌框架模式
              </div>
            ) : null}
            <iframe
              key={iframeKey}
              title={activeTool.name || activeTool.id}
              src={resolvedUrl}
              className="h-full w-full border-0 bg-white"
            />
          </>
        ) : embedBlocked ? (
          <div className="flex h-full w-full items-center justify-center p-6">
            <div className="w-full max-w-md rounded-xl border border-divider/60 bg-surface-1 px-5 py-5 text-center">
              <Globe
                className="mx-auto h-7 w-7 text-ink-subtle"
                aria-hidden="true"
              />
              <h3 className="mt-2.5 text-sm font-medium text-ink-primary">
                目标服务禁止内嵌
              </h3>
              <p className="mt-1.5 break-words text-xs leading-5 text-ink-muted">
                {blockReason ||
                  "目标服务设置了禁止内嵌（X-Frame-Options / CSP）"}
              </p>
              <button
                type="button"
                onClick={handleOpenExternal}
                disabled={!resolvedUrl}
                className={`${PRIMARY_BTN_CLASS} mt-3`}
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                在系统浏览器中打开
              </button>
            </div>
          </div>
        ) : (
          <div className="flex h-full w-full items-center justify-center p-6">
            <div className="w-full max-w-md rounded-xl border border-divider/60 bg-surface-1 px-5 py-5 text-center">
              <Globe
                className="mx-auto h-7 w-7 text-ink-subtle"
                aria-hidden="true"
              />
              <h3 className="mt-2.5 text-sm font-medium text-ink-primary">
                WebUI 服务未连接
              </h3>
              <p className="mt-1.5 text-xs leading-5 text-ink-muted">
                {resolvedUrl
                  ? `已配置地址 ${resolvedUrl}，点击下方按钮一键接管并启动 Web 服务。`
                  : "该脚本尚未暴露 Web 服务端口，点击下方按钮尝试接管并自动启动。"}
              </p>
              <button
                type="button"
                onClick={() => {
                  void handleTakeover();
                }}
                disabled={busy !== null}
                className={`${PRIMARY_BTN_CLASS} mt-3`}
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
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

export default WebuiView;
