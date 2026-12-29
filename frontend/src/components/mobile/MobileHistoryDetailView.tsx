import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  Loader2,
  WifiOff,
} from "lucide-react";
import { getHistoryLog } from "../../api/client.js";
import type { HistoryLogResponse, RunHistoryRecord } from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { ToolAvatar } from "../../lib/icons.js";
import { registerMobileBackHandler } from "../../mobile/backNavigation.js";
import {
  getOfflineRecentRecords,
  useOfflineCache,
} from "../../mobile/offlineSyncStore.js";
import {
  stripAnsi,
  useConfigSelector,
  useResolvedProcesses,
  useRunHistory,
  useRuntimeSelector,
  useTools,
} from "../../store/index.js";
import { getOverlayLockCount, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, type GabBadgeTone } from "../ui/index.js";

const DEFAULT_TAIL_BYTES = 262_144;
const CLOSE_ANIMATION_MS = 240;

export interface MobileHistoryDetailViewProps {
  runId: string | null;
  record?: RunHistoryRecord | null;
  isOffline?: boolean;
  offlineServerId?: string | null;
  onClose: () => void;
}

type SlideState = "open" | "closing";

function formatBytes(bytes: number | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function prefersReducedMotion(): boolean {
  if (typeof document !== "undefined") {
    if (document.documentElement.getAttribute("data-optical-reduced") === "true") {
      return true;
    }
  }
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return false;
    }
  }
  return false;
}

function resolveStatusTone(status: string | undefined): {
  label: string;
  tone: GabBadgeTone;
} {
  const raw = (status || "").trim();
  const low = raw.toLowerCase();
  if (
    low.includes("fail") ||
    low.includes("error") ||
    low.includes("stuck") ||
    raw.includes("失败") ||
    raw.includes("异常") ||
    raw.includes("卡死")
  ) {
    return { label: raw || "失败", tone: "danger" };
  }
  if (
    low.includes("abort") ||
    low.includes("terminat") ||
    low.includes("cancel") ||
    low.includes("stop") ||
    raw.includes("中止") ||
    raw.includes("终止")
  ) {
    return { label: raw || "已中止", tone: "warning" };
  }
  if (
    low.includes("run") ||
    low.includes("start") ||
    raw.includes("运行") ||
    raw.includes("执行")
  ) {
    return { label: raw || "运行中", tone: "running" };
  }
  if (
    low.includes("success") ||
    low.includes("done") ||
    low.includes("ok") ||
    low.includes("complete") ||
    raw.includes("成功") ||
    raw.includes("完成")
  ) {
    return { label: raw || "成功", tone: "success" };
  }
  return { label: raw || "未知", tone: "neutral" };
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  if (typeof document === "undefined") {
    throw new Error("当前环境不支持剪贴板写入");
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  textarea.remove();
  if (!ok) throw new Error("剪贴板复制失败");
}

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  return false;
}

interface MetaRowProps {
  label: string;
  children: ReactNode;
}

function MetaRow({ label, children }: MetaRowProps) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-3 py-1.5">
      <span className="gab-type-meta shrink-0 text-ink-muted">{label}</span>
      <span className="min-w-0 flex-1 break-words text-right text-xs text-ink-primary">
        {children}
      </span>
    </div>
  );
}

/**
 * Full-page mobile run-history log view (slide-in/out overlay replacing the desktop Drawer).
 * Supports browser/Android Back navigation, offline metadata resolution, and natural page scroll.
 */
export function MobileHistoryDetailView({
  runId,
  record = null,
  isOffline = false,
  offlineServerId = null,
  onClose,
}: MobileHistoryDetailViewProps) {
  const toast = useToast();
  const liveHistory = useRunHistory();
  const resolvedProcesses = useResolvedProcesses();
  const tools = useTools();
  const toolIconRevisions = useConfigSelector((s) => s.toolIconRevisions);
  const globalToolIconRevision = useConfigSelector((s) => s.globalToolIconRevision);
  const authServerId = useRuntimeSelector((s) => s.authStatus?.server_id ?? null);
  const cacheServerId = offlineServerId ?? authServerId;
  const offlineCache = useOfflineCache(cacheServerId);

  const [visibleRunId, setVisibleRunId] = useState<string | null>(
    runId ?? null,
  );
  const [slideState, setSlideState] = useState<SlideState>("open");
  const [logData, setLogData] = useState<HistoryLogResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingFull, setLoadingFull] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const closingRef = useRef(false);
  const pushedHistoryRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const fullControllerRef = useRef<AbortController | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const finishClose = useCallback(() => {
    closingRef.current = false;
    setVisibleRunId(null);
    onCloseRef.current();
  }, []);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    setSlideState("closing");
    if (pushedHistoryRef.current) {
      pushedHistoryRef.current = false;
      try {
        window.history.back();
      } catch {
        // History API unavailable (restricted webview): close visually.
      }
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (prefersReducedMotion()) {
      finishClose();
      return;
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      finishClose();
    }, CLOSE_ANIMATION_MS);
  }, [finishClose]);

  const requestCloseRef = useRef(requestClose);
  requestCloseRef.current = requestClose;

  // Open / switch active run id.
  useEffect(() => {
    if (!runId) return;
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    closingRef.current = false;
    setVisibleRunId(runId);
    setSlideState("open");
  }, [runId]);

  // Parent cleared runId externally: run the slide-out animation once.
  useEffect(() => {
    if (runId) return;
    if (!visibleRunId || closingRef.current) return;
    requestCloseRef.current();
  }, [runId, visibleRunId]);

  // Browser / Android Back support via pushState + popstate (double-pop guarded).
  useEffect(() => {
    if (!visibleRunId) return;
    try {
      window.history.pushState(
        { ...(window.history.state ?? {}), gabMobileDetail: visibleRunId },
        "",
      );
      pushedHistoryRef.current = true;
    } catch {
      pushedHistoryRef.current = false;
    }
    const handlePopState = () => {
      if (!pushedHistoryRef.current) return;
      pushedHistoryRef.current = false;
      requestCloseRef.current();
    };
    window.addEventListener("popstate", handlePopState);
    return () => {
      window.removeEventListener("popstate", handlePopState);
    };
  }, [visibleRunId]);

  // LIFO Android hardware Back handler: native edge-swipe/Back slides out this detail page.
  useEffect(() => {
    if (!visibleRunId) return;
    return registerMobileBackHandler(() => {
      if (closingRef.current) return true;
      if (getOverlayLockCount() > 0) return false;
      requestCloseRef.current();
      return true;
    });
  }, [visibleRunId]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      fullControllerRef.current?.abort();
    };
  }, []);

  const resolvedRecord = useMemo<RunHistoryRecord | null>(() => {
    if (!visibleRunId) return record ?? null;
    if (record && record.run_id === visibleRunId) return record;
    const live = liveHistory.find((item) => item.run_id === visibleRunId);
    if (live) return live;
    if (cacheServerId) {
      void offlineCache;
      const cached = getOfflineRecentRecords(cacheServerId, 300).find(
        (item) => item.run_id === visibleRunId,
      );
      if (cached) return cached;
    }
    return record ?? null;
  }, [visibleRunId, record, liveHistory, cacheServerId, offlineCache]);

  // Fetch log tail when online; offline keeps cached metadata only.
  useEffect(() => {
    setCopied(false);
    fullControllerRef.current?.abort();
    fullControllerRef.current = null;
    setLoadingFull(false);

    if (!visibleRunId || isOffline) {
      setLogData(null);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setLogData(null);

    getHistoryLog(visibleRunId, {
      tailBytes: DEFAULT_TAIL_BYTES,
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setLogData(res);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setError(describeError(err, "历史日志加载失败"));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
      fullControllerRef.current?.abort();
      fullControllerRef.current = null;
    };
  }, [visibleRunId, isOffline]);

  const cleanContent = useMemo(
    () => stripAnsi(logData?.content ?? ""),
    [logData?.content],
  );
  const lineCount = useMemo(
    () => (cleanContent ? cleanContent.split(/\r?\n/).length : 0),
    [cleanContent],
  );

  const handleLoadFull = useCallback(async () => {
    if (!visibleRunId || loadingFull || isOffline) return;
    fullControllerRef.current?.abort();
    const controller = new AbortController();
    fullControllerRef.current = controller;
    setLoadingFull(true);
    setError(null);
    try {
      const res = await getHistoryLog(visibleRunId, {
        full: true,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setLogData(res);
      }
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      toast.push({
        tone: "error",
        title: "加载完整日志失败",
        description: describeError(err, "请求未完成"),
      });
    } finally {
      if (fullControllerRef.current === controller) {
        fullControllerRef.current = null;
      }
      if (!controller.signal.aborted) {
        setLoadingFull(false);
      }
    }
  }, [loadingFull, visibleRunId, isOffline, toast]);

  const handleCopy = useCallback(async () => {
    if (!cleanContent) return;
    try {
      await copyTextToClipboard(cleanContent);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch (err) {
      toast.push({
        tone: "error",
        title: "复制失败",
        description: describeError(err, "剪贴板不可用"),
      });
    }
  }, [cleanContent, toast]);

  const resolvedProc = useMemo(() => {
    const toolId = resolvedRecord?.tool_id;
    if (!toolId) return null;
    return (
      resolvedProcesses.find((proc) => proc.id === toolId) ??
      resolvedProcesses.find((proc) => proc.tool_id === toolId) ??
      null
    );
  }, [resolvedProcesses, resolvedRecord?.tool_id]);

  const parentTool = useMemo(() => {
    const toolId = resolvedProc?.tool_id || resolvedRecord?.tool_id || "";
    const matched = toolId ? tools.find((tool) => tool.id === toolId) : undefined;
    if (matched) return matched;
    if (toolId) {
      return {
        id: toolId,
        name:
          resolvedProc?.tool_name ||
          resolvedRecord?.tool_name ||
          toolId,
      };
    }
    return null;
  }, [tools, resolvedProc, resolvedRecord?.tool_id, resolvedRecord?.tool_name]);

  if (!visibleRunId) return null;

  const displayName =
    logData?.tool_name ||
    resolvedRecord?.tool_name ||
    resolvedRecord?.tool_id ||
    resolvedProc?.name ||
    "运行日志";
  const statusText =
    logData?.status ||
    resolvedRecord?.effective_status ||
    resolvedRecord?.status ||
    "unknown";
  const statusMeta = resolveStatusTone(statusText);
  const durationSeconds =
    logData?.duration_seconds ?? resolvedRecord?.duration_seconds;
  const durationLabel =
    typeof durationSeconds === "number"
      ? formatDuration(durationSeconds)
      : "—";
  const startTime = logData?.start_time ?? resolvedRecord?.start_time;
  const endTime = resolvedRecord?.end_time;
  const exitCode = resolvedRecord?.exit_code;
  const triggerSource = resolvedRecord?.trigger_source;
  const commandLine = logData?.command_line ?? resolvedRecord?.command_line;
  const logPath = logData?.log_path ?? logData?.path;
  const isTruncated = logData?.truncated === true;
  const toolRevision =
    (parentTool?.id ? toolIconRevisions[parentTool.id] : undefined) ??
    globalToolIconRevision;

  return (
    <div
      data-gab-mobile-page="true"
      data-state={slideState}
      data-testid="mobile-history-detail"
      className="fixed inset-0 z-[60] flex h-dvh flex-col overflow-hidden bg-canvas text-ink-primary"
    >
      <header className="gab-mobile-safe-top shrink-0 border-b border-divider bg-canvas/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-3xl items-center gap-2 px-3 py-2">
          <button
            type="button"
            onClick={() => requestClose()}
            className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center gap-1 rounded-opt-md px-1.5 text-sm font-medium text-ink-primary transition-colors hover:bg-surface-2 focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
            aria-label="返回执行记录"
          >
            <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>返回</span>
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <ToolAvatar
              tool={parentTool ?? { id: resolvedProc?.tool_id, name: displayName }}
              size={28}
              revision={toolRevision}
            />
            <div className="min-w-0 flex-1">
              <p
                className="gab-type-row-title min-w-0 truncate"
                title={displayName}
              >
                {displayName}
              </p>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <GabBadge size="sm" mono tone={statusMeta.tone}>
                  {statusMeta.label}
                </GabBadge>
                <span className="optical-tabular truncate font-mono text-[10px] text-ink-muted">
                  {visibleRunId}
                </span>
              </div>
            </div>
          </div>
          <GabButton
            variant="tonal"
            size="sm"
            onClick={() => void handleCopy()}
            disabled={!cleanContent}
            aria-label="复制日志"
            title="复制日志"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-status-success" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{copied ? "已复制" : "复制日志"}</span>
          </GabButton>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3.5 py-4 pb-[max(1.25rem,env(safe-area-inset-bottom,0px))]">
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          <section
            className="gab-card rounded-opt-lg p-3.5"
            aria-label="运行元数据"
            data-testid="mobile-history-detail-meta"
          >
            <div className="divide-y divide-divider">
              <MetaRow label="状态">
                <GabBadge size="sm" mono tone={statusMeta.tone}>
                  {statusMeta.label}
                </GabBadge>
              </MetaRow>
              <MetaRow label="耗时">
                <span className="optical-tabular font-mono">{durationLabel}</span>
              </MetaRow>
              <MetaRow label="开始时间">
                <span className="optical-tabular font-mono">{startTime || "—"}</span>
              </MetaRow>
              <MetaRow label="结束时间">
                <span className="optical-tabular font-mono">{endTime || "—"}</span>
              </MetaRow>
              <MetaRow label="退出码">
                {typeof exitCode === "number" ? (
                  <span
                    className={`optical-tabular font-mono ${
                      exitCode === 0 ? "text-status-success" : "text-status-danger"
                    }`}
                  >
                    {exitCode}
                  </span>
                ) : (
                  <span className="font-mono text-ink-muted">—</span>
                )}
              </MetaRow>
              <MetaRow label="触发来源">
                <span>{triggerSource || "—"}</span>
              </MetaRow>
              {logPath ? (
                <MetaRow label="日志路径">
                  <span className="break-all font-mono text-[11px]">{logPath}</span>
                </MetaRow>
              ) : null}
              {commandLine ? (
                <MetaRow label="启动命令">
                  <span className="break-all font-mono text-[11px] text-ink-secondary">
                    {commandLine}
                  </span>
                </MetaRow>
              ) : null}
            </div>
          </section>

          {isOffline ? (
            <div
              role="status"
              data-testid="mobile-history-detail-offline"
              className="flex items-start gap-2 rounded-opt-lg bg-surface-1 px-3.5 py-3 text-xs text-ink-secondary"
            >
              <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0 text-status-warning" aria-hidden="true" />
              <p className="min-w-0 leading-5">
                当前处于离线模式，仅展示缓存元数据；连接主机后可加载完整运行日志。
              </p>
            </div>
          ) : null}

          {isTruncated ? (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-opt-lg bg-[var(--gab-status-warning-bg)] px-3.5 py-2.5 text-xs text-[var(--gab-status-warning-fg)]"
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="optical-tabular">
                  日志过大，仅展示末尾 {formatBytes(logData?.returned_bytes)} / 共{" "}
                  {formatBytes(logData?.total_bytes)}
                </span>
              </span>
              <GabButton
                variant="tonal"
                size="sm"
                disabled={loadingFull}
                onClick={() => void handleLoadFull()}
              >
                {loadingFull ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : null}
                <span>{loadingFull ? "正在加载…" : "加载完整日志"}</span>
              </GabButton>
            </div>
          ) : null}

          <section className="gab-card rounded-opt-lg p-0" aria-label="运行日志">
            <div className="flex items-center justify-between gap-2 border-b border-divider px-3.5 py-2">
              <span className="gab-type-meta text-ink-muted">
                {loading
                  ? "正在加载日志…"
                  : error
                    ? "日志加载失败"
                    : cleanContent
                      ? `共 ${lineCount} 行${
                          typeof logData?.returned_bytes === "number"
                            ? ` · ${formatBytes(logData.returned_bytes)}`
                            : ""
                        }`
                      : isOffline
                        ? "离线缓存"
                        : "暂无日志内容"}
              </span>
            </div>
            <div
              data-testid="mobile-history-detail-log"
              className="bg-[var(--gab-bg-terminal)] p-3.5 font-mono text-[var(--gab-terminal-fg)]"
              style={{ fontSize: "var(--gab-terminal-font-size, 12px)" }}
            >
              {loading ? (
                <div
                  className="flex flex-col items-center justify-center gap-2 py-8 text-ink-muted"
                  role="status"
                >
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <p className="text-xs">正在加载日志…</p>
                </div>
              ) : error ? (
                <div role="alert" className="py-4">
                  <p className="break-words rounded-opt-md bg-[var(--gab-status-danger-bg)] px-3.5 py-2 text-xs text-[var(--gab-status-danger-fg)]">
                    {error}
                  </p>
                </div>
              ) : cleanContent ? (
                <pre className="m-0 whitespace-pre-wrap break-words font-mono leading-relaxed">
                  {cleanContent}
                </pre>
              ) : (
                <p className="py-6 text-center font-sans text-xs text-ink-muted">
                  {isOffline ? "离线状态下无法加载日志内容。" : "日志为空或文件不可用。"}
                </p>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export default MobileHistoryDetailView;
