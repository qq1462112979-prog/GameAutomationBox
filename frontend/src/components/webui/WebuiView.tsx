import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLink, Globe, Loader2, Play, RefreshCw, Square } from "lucide-react";
import { stopToolWebService, takeoverToolWeb } from "../../api/client.js";
import type { RunningToolSnapshot, ToolConfig } from "../../api/types.js";
import {
  canUseNativeChildWebview,
  closeChildWebview,
  mountChildWebview,
  resizeChildWebview,
  setChildWebviewVisible,
} from "../../lib/tauri.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";

const PRIMARY_BTN_CLASS =
  "optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const GHOST_BTN_CLASS =
  "optical-btn-ghost inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const DANGER_BTN_CLASS =
  "optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium text-status-danger disabled:cursor-not-allowed disabled:opacity-50";

interface WebSessionState {
  ready: boolean;
  url: string;
  port: number | null;
  embeddable: boolean;
  blockReason: string;
  managedByGab: boolean;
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

/**
 * WebUI Takeover workspace (`Vercel × Optical Lens v3.0`): Z1 pill switcher
 * for WebUI-capable tools, Z1 control bar, and a borderless viewport that
 * mounts a native Tauri v2 child webview when available or falls back to an
 * `<iframe>` in browsers.
 */
export function WebuiView() {
  const { state, refreshState } = useGabStore();
  const toast = useGabToast();

  const tools = (state?.config?.tools ?? []) as unknown as readonly ToolConfig[];
  const runningTools = state?.running_tools ?? {};

  const [selectedToolId, setSelectedToolId] = useState<string>("");
  const [showAllTools, setShowAllTools] = useState<boolean>(false);
  const [sessions, setSessions] = useState<Record<string, WebSessionState>>({});
  const [busy, setBusy] = useState<BusyAction>(null);
  const [iframeKey, setIframeKey] = useState<number>(0);

  const viewportRef = useRef<HTMLElement | null>(null);
  const nativeAvailable = canUseNativeChildWebview();

  const capableTools = useMemo(
    () => tools.filter((tool) => isWebUiCapable(tool, runningTools[tool.id])),
    [tools, runningTools]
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

  const isOnline = Boolean(savedSession?.ready) || isServiceRunning(runningSnapshot);
  const embeddable = savedSession?.embeddable !== false;
  const blockReason = savedSession?.blockReason ?? "";
  const managedByGab = Boolean(savedSession?.managedByGab);

  const statusLabel = !embeddable
    ? "内嵌受限"
    : isOnline
      ? "服务在线"
      : "未连接";
  const statusDotClass = !embeddable
    ? "bg-status-warning"
    : isOnline
      ? "bg-status-success"
      : "bg-ink-subtle";

  const nativeModeActive = nativeAvailable && isOnline && embeddable;
  const iframeModeActive = !nativeAvailable && isOnline && embeddable;
  const embedBlocked = !embeddable;
  const canStop = isOnline || managedByGab;

  // Reset iframe refresh counter whenever the active tool changes.
  useEffect(() => {
    setIframeKey(0);
  }, [activeToolId]);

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

    const syncRect = async (forceReload: boolean) => {
      if (cancelled) return;
      const rect = computeRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (forceReload || !mounted) {
        const ok = await mountChildWebview({
          ...rect,
          url: resolvedUrl,
          forceReload,
        });
        if (ok) mounted = true;
      } else {
        await resizeChildWebview(rect);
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
      const res = await takeoverToolWeb(toolId, true);
      if (res.success === false) {
        toast({
          type: "error",
          title: "接管 WebUI 失败",
          description: res.error || res.message || "未能启动目标 Web 服务",
        });
        return;
      }
      const nextSession: WebSessionState = {
        ready: Boolean(res.ready),
        url: res.url?.trim() || activeTool.web_ui_url?.trim() || "",
        port: typeof res.port === "number" ? res.port : null,
        embeddable: res.embeddable !== false,
        blockReason: res.block_reason?.trim() || "",
        managedByGab: Boolean(res.managed_by_gab),
      };
      setSessions((prev) => ({ ...prev, [toolId]: nextSession }));
      setIframeKey((k) => k + 1);
      await refreshState();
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
  }, [activeTool, busy, refreshState, toast]);

  const handleReload = useCallback(async () => {
    if (!activeTool || !resolvedUrl) return;
    if (nativeModeActive) {
      const el = viewportRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        await mountChildWebview({
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          url: resolvedUrl,
          forceReload: true,
        });
        void setChildWebviewVisible(!isOpticalViewportInert());
        return;
      }
    }
    setIframeKey((k) => k + 1);
  }, [activeTool, resolvedUrl, nativeModeActive]);

  const handleOpenExternal = useCallback(() => {
    if (!resolvedUrl) return;
    window.open(resolvedUrl, "_blank", "noopener,noreferrer");
  }, [resolvedUrl]);

  const handleStop = useCallback(async () => {
    if (!activeTool || busy) return;
    const toolId = activeTool.id;
    setBusy("stop");
    try {
      const res = await stopToolWebService(toolId);
      await closeChildWebview();
      setSessions((prev) => {
        if (!(toolId in prev)) return prev;
        const next = { ...prev };
        delete next[toolId];
        return next;
      });
      await refreshState();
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
  }, [activeTool, busy, refreshState, toast]);

  const nonCapableCount = tools.length - capableTools.length;

  return (
    <div className="space-y-4" data-testid="view-webui">
      <header className="space-y-1">
        <p className="gab-eyebrow">PHASE 2C · WEBUI TAKEOVER</p>
        <h1 className="text-lg font-semibold text-ink-primary">WebUI 接管</h1>
        <p className="text-xs leading-5 text-ink-muted">
          选择已绑定 WebUI 的脚本，一键接管并启动本机 Web 服务；桌面端优先使用原生
          Tauri 子 WebView，浏览器端自动回退为内嵌框架。
        </p>
      </header>

      {capableTools.length > 0 || (showAllTools && tools.length > 0) ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-surface-1 p-2">
          {visibleTools.map((tool) => {
            const snap = runningTools[tool.id];
            const session = sessions[tool.id];
            const online = Boolean(session?.ready) || isServiceRunning(snap);
            const port =
              session?.port ??
              (snap && typeof snap.web_port === "number" ? snap.web_port : null) ??
              parsePortFromUrl(session?.url || tool.web_ui_url);
            const selected = activeTool?.id === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => setSelectedToolId(tool.id)}
                aria-pressed={selected}
                className={`inline-flex h-8 max-w-full shrink-0 cursor-pointer items-center gap-2 rounded-full px-3.5 text-xs font-medium transition-colors ${
                  selected
                    ? "bg-accent-bg text-ink-primary"
                    : "bg-surface-2 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    online ? "bg-status-success" : "bg-ink-subtle"
                  }`}
                  aria-hidden="true"
                />
                <span className="max-w-[180px] truncate">
                  {tool.name || tool.id}
                </span>
                {port !== null ? (
                  <span className="optical-tabular font-mono text-[11px] text-ink-muted">
                    :{port}
                  </span>
                ) : null}
              </button>
            );
          })}
          {nonCapableCount > 0 ? (
            <button
              type="button"
              onClick={() => setShowAllTools((prev) => !prev)}
              aria-pressed={showAllTools}
              className="optical-btn-ghost ml-auto inline-flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-full px-3.5 text-xs font-medium"
            >
              {showAllTools ? "仅显示 WebUI 脚本" : "显示全部脚本"}
            </button>
          ) : null}
        </div>
      ) : null}

      {capableTools.length === 0 && !showAllTools ? (
        <section className="rounded-2xl bg-surface-1 px-6 py-12 text-center">
          <Globe
            className="mx-auto h-8 w-8 text-ink-subtle"
            aria-hidden="true"
          />
          <h2 className="mt-3 text-sm font-medium text-ink-primary">
            尚未配置 WebUI 工具
          </h2>
          <p className="mx-auto mt-1.5 max-w-lg text-xs leading-5 text-ink-muted">
            请先前往「游戏与脚本」工作区，为脚本卡片绑定支持 WebUI 的适配器，或在卡片配置中填写{" "}
            <span className="font-mono text-[11px] text-ink-secondary">
              web_ui_url
            </span>{" "}
            （例如{" "}
            <span className="font-mono text-[11px] text-ink-secondary">
              http://127.0.0.1:8080
            </span>
            ）。配置完成后即可在此一键接管并启动 Web 服务。
          </p>
        </section>
      ) : null}

      {activeTool ? (
        <>
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-1 px-4 py-3">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <h2 className="min-w-0 truncate text-sm font-medium text-ink-primary">
                  {activeTool.name || activeTool.id}
                </h2>
                <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-0.5 text-[11px] text-ink-secondary">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${statusDotClass}`}
                    aria-hidden="true"
                  />
                  {statusLabel}
                </span>
                {managedByGab ? (
                  <span className="shrink-0 whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-0.5 text-[11px] text-ink-muted">
                    GAB 托管
                  </span>
                ) : null}
              </div>
              <p
                className="optical-tabular mt-0.5 truncate font-mono text-[11px] text-ink-muted"
                title={resolvedUrl}
              >
                {resolvedUrl || "尚未解析到 WebUI 地址"}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void handleTakeover();
                }}
                disabled={busy !== null}
                className={PRIMARY_BTN_CLASS}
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
              <button
                type="button"
                onClick={handleOpenExternal}
                disabled={!resolvedUrl}
                className={GHOST_BTN_CLASS}
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                浏览器打开
              </button>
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
            </div>
          </section>

          <section
            ref={viewportRef}
            className="relative h-[calc(100vh-260px)] min-h-[540px] overflow-hidden rounded-2xl bg-surface-1"
          >
            {nativeModeActive ? (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                <p className="optical-tabular max-w-lg break-all text-center font-mono text-[11px] text-ink-muted">
                  原生 Tauri WebView 已挂载 ({resolvedUrl})
                </p>
              </div>
            ) : iframeModeActive ? (
              <iframe
                key={iframeKey}
                title={activeTool.name || activeTool.id}
                src={resolvedUrl}
                className="h-full w-full border-0 bg-canvas"
              />
            ) : embedBlocked ? (
              <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
                <Globe
                  className="h-8 w-8 text-ink-subtle"
                  aria-hidden="true"
                />
                <h3 className="mt-3 text-sm font-medium text-ink-primary">
                  目标服务禁止内嵌
                </h3>
                <p className="mx-auto mt-1.5 max-w-lg break-words text-xs leading-5 text-ink-muted">
                  {blockReason ||
                    "目标服务设置了禁止内嵌（X-Frame-Options / CSP）"}
                </p>
                <button
                  type="button"
                  onClick={handleOpenExternal}
                  disabled={!resolvedUrl}
                  className={`${PRIMARY_BTN_CLASS} mt-4`}
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  在系统浏览器中打开
                </button>
              </div>
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
                <Globe
                  className="h-8 w-8 text-ink-subtle"
                  aria-hidden="true"
                />
                <h3 className="mt-3 text-sm font-medium text-ink-primary">
                  WebUI 服务未连接
                </h3>
                <p className="mx-auto mt-1.5 max-w-lg text-xs leading-5 text-ink-muted">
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
                  className={`${PRIMARY_BTN_CLASS} mt-4`}
                >
                  {busy === "takeover" ? (
                    <Loader2
                      className="h-3.5 w-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : (
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  一键接管并启动 WebUI
                </button>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}

export default WebuiView;
