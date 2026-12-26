import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  FileText,
  Loader2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getHistoryLog,
  openHistoryLogFile,
  type HistoryLogResponse,
} from "../../api/client.js";
import type { RunHistoryRecord } from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { stripAnsi, useRunHistory } from "../../store/index.js";
import { DrawerShell, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, type GabBadgeTone } from "../ui/index.js";

const DEFAULT_TAIL_BYTES = 262_144;

export interface HistoryLogDrawerProps {
  runId: string | null;
  onClose: () => void;
}

function formatBytes(bytes: number | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  if (bytes < 1024) return `${Math.trunc(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function resolveStatusTone(status: string): {
  label: string;
  tone: GabBadgeTone;
} {
  const low = (status || "").toLowerCase();
  if (
    low.includes("fail") ||
    low.includes("error") ||
    low.includes("stuck") ||
    status.includes("失败") ||
    status.includes("异常") ||
    status.includes("卡死")
  ) {
    return { label: status || "失败", tone: "danger" };
  }
  if (
    low.includes("run") ||
    low.includes("start") ||
    status.includes("运行") ||
    status.includes("执行")
  ) {
    return { label: status || "运行中", tone: "running" };
  }
  if (
    low.includes("success") ||
    low.includes("done") ||
    low.includes("ok") ||
    low.includes("complete") ||
    status.includes("成功") ||
    status.includes("完成")
  ) {
    return { label: status || "成功", tone: "success" };
  }
  return { label: status || "未知", tone: "neutral" };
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

export function HistoryLogDrawer({ runId, onClose }: HistoryLogDrawerProps) {
  const toast = useToast();
  const history = useRunHistory();

  const record: RunHistoryRecord | null = useMemo(() => {
    if (!runId) return null;
    return history.find((item) => item.run_id === runId) ?? null;
  }, [history, runId]);

  const [logData, setLogData] = useState<HistoryLogResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingFull, setLoadingFull] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [openingFile, setOpeningFile] = useState(false);

  const copyTimerRef = useRef<number | null>(null);
  const fullControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setCopied(false);
    fullControllerRef.current?.abort();
    fullControllerRef.current = null;
    setLoadingFull(false);

    if (!runId) {
      setLogData(null);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setLogData(null);

    getHistoryLog(runId, {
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
  }, [runId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Memoize ANSI stripping & line count solely on raw content (never recomputes on unrelated WS updates).
  const rawContent = logData?.content ?? "";
  const { cleanContent, lines } = useMemo(() => {
    if (!rawContent) {
      return { cleanContent: "", lines: [] as string[] };
    }
    const stripped = stripAnsi(rawContent);
    return {
      cleanContent: stripped,
      lines: stripped.split(/\r?\n/),
    };
  }, [rawContent]);

  const handleLoadFull = useCallback(async () => {
    if (!runId || loadingFull) return;
    fullControllerRef.current?.abort();
    const controller = new AbortController();
    fullControllerRef.current = controller;
    setLoadingFull(true);
    setError(null);
    try {
      const res = await getHistoryLog(runId, {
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
  }, [loadingFull, runId, toast]);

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

  const handleOpenFile = useCallback(async () => {
    if (!runId || openingFile) return;
    setOpeningFile(true);
    try {
      const res = await openHistoryLogFile(runId);
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "打开本地文件失败",
          description: res.error || res.message || "日志文件不存在或已被清理",
        });
      } else {
        toast.success("已在本机打开日志文件");
      }
    } catch (err) {
      toast.push({
        tone: "error",
        title: "打开本地文件失败",
        description: describeError(err, "操作未完成"),
      });
    } finally {
      setOpeningFile(false);
    }
  }, [openingFile, runId, toast]);

  const displayName =
    logData?.tool_name || record?.tool_name || record?.tool_id || "运行日志";
  const statusText = logData?.status || record?.status || "unknown";
  const tone = resolveStatusTone(statusText);
  const durationSeconds = logData?.duration_seconds ?? record?.duration_seconds;
  const durationLabel =
    typeof durationSeconds === "number" ? formatDuration(durationSeconds) : "—";
  const startTime = logData?.start_time ?? record?.start_time;
  const endTime = record?.end_time;
  const exitCode = record?.exit_code;
  const logPath = logData?.log_path ?? logData?.path;
  const commandLine = logData?.command_line;
  const isTruncated = logData?.truncated === true;

  const footerSummary = loading
    ? "正在加载日志…"
    : error
      ? "日志加载失败"
      : cleanContent
        ? `共 ${lines.length} 行${
            typeof logData?.returned_bytes === "number"
              ? ` · ${formatBytes(logData.returned_bytes)}`
              : ""
          }`
        : "暂无日志内容";

  return (
    <DrawerShell
      open={runId !== null}
      onClose={onClose}
      side="right"
      eyebrow="RUN HISTORY LOG"
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          <FileText
            className="h-4 w-4 shrink-0 text-ink-muted"
            aria-hidden="true"
          />
          <span className="truncate">{displayName}</span>
          <GabBadge size="sm" tone={tone.tone}>
            {tone.label}
          </GabBadge>
        </span>
      }
      ariaLabel={`运行历史日志 · ${displayName}`}
      className="w-[min(860px,94vw)]"
      bodyClassName="flex flex-col gap-3 overflow-hidden p-4"
      headerActions={
        <>
          <GabButton
            variant="tonal"
            size="md"
            onClick={() => {
              void handleCopy();
            }}
            disabled={!cleanContent}
            aria-label="复制日志"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-status-success" aria-hidden="true" />
            ) : (
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{copied ? "已复制" : "复制"}</span>
          </GabButton>
          <GabButton
            variant="tonal"
            size="md"
            onClick={() => {
              void handleOpenFile();
            }}
            disabled={openingFile || !runId}
            aria-label="打开本地文件"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <span>打开本地文件</span>
          </GabButton>
        </>
      }
      footer={
        <div className="flex w-full items-center justify-between gap-3">
          <span className="optical-tabular min-w-0 truncate font-mono text-xs text-ink-muted">
            {footerSummary}
          </span>
          <GabButton
            variant="tonal"
            size="md"
            onClick={onClose}
            className="min-w-[72px] shrink-0"
          >
            关闭
          </GabButton>
        </div>
      }
    >
      {/* Metadata strip */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 rounded-opt-md bg-surface-3 px-3.5 py-2.5 text-xs text-ink-muted">
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span>运行 ID</span>
          <code className="truncate font-mono text-ink-primary">{runId}</code>
        </span>
        {startTime ? (
          <span className="inline-flex items-center gap-1.5">
            <span>开始</span>
            <span className="optical-tabular font-mono text-ink-primary">
              {startTime}
            </span>
          </span>
        ) : null}
        {endTime ? (
          <span className="inline-flex items-center gap-1.5">
            <span>结束</span>
            <span className="optical-tabular font-mono text-ink-primary">
              {endTime}
            </span>
          </span>
        ) : null}
        <span className="inline-flex items-center gap-1.5">
          <span>耗时</span>
          <span className="optical-tabular font-mono text-ink-primary">
            {durationLabel}
          </span>
        </span>
        {typeof exitCode === "number" ? (
          <span className="inline-flex items-center gap-1.5">
            <span>退出码</span>
            <span
              className={`optical-tabular font-mono ${
                exitCode === 0 ? "text-status-success" : "text-status-danger"
              }`}
            >
              {exitCode}
            </span>
          </span>
        ) : null}
        {logPath ? (
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <span className="shrink-0">路径</span>
            <span className="min-w-0 break-all font-mono text-ink-primary">
              {logPath}
            </span>
          </span>
        ) : null}
        {commandLine ? (
          <span
            className="w-full truncate font-mono text-[11px] text-ink-secondary"
            title={commandLine}
          >
            命令: {commandLine}
          </span>
        ) : null}
      </div>

      {/* Truncation banner */}
      {isTruncated ? (
        <div
          role="status"
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-opt-md bg-[var(--gab-status-warning-bg)] px-3.5 py-2 text-xs text-[var(--gab-status-warning-fg)]"
        >
          <span className="inline-flex min-w-0 items-center gap-2">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="optical-tabular">
              日志过大，仅展示末尾 {formatBytes(logData?.returned_bytes)} / 共{" "}
              {formatBytes(logData?.total_bytes)}
            </span>
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <GabButton
              variant="tonal"
              size="sm"
              disabled={loadingFull}
              onClick={() => {
                void handleLoadFull();
              }}
            >
              {loadingFull ? (
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
              ) : null}
              <span>{loadingFull ? "正在加载…" : "加载完整日志"}</span>
            </GabButton>
            <GabButton
              variant="ghost"
              size="sm"
              disabled={openingFile}
              onClick={() => {
                void handleOpenFile();
              }}
            >
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
              <span>打开本地文件</span>
            </GabButton>
          </div>
        </div>
      ) : null}

      {/* Native thin scrollable log viewport */}
      <div
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain gab-scroll-thin rounded-opt-md bg-[var(--gab-bg-terminal)] p-4 font-mono leading-relaxed text-[var(--gab-terminal-fg)]"
        style={{ fontSize: "var(--gab-terminal-font-size, 13px)" }}
      >
        {loading ? (
          <div
            className="flex h-full flex-col items-center justify-center gap-2 text-ink-muted"
            role="status"
          >
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <p className="text-xs">正在加载日志…</p>
          </div>
        ) : error ? (
          <div className="flex h-full items-center justify-center" role="alert">
            <p className="max-w-full break-words rounded-opt-md bg-[var(--gab-status-danger-bg)] px-3.5 py-2 text-xs text-[var(--gab-status-danger-fg)]">
              {error}
            </p>
          </div>
        ) : lines.length > 0 ? (
          <pre className="m-0 whitespace-pre-wrap break-words font-mono">
            {cleanContent}
          </pre>
        ) : (
          <div className="flex h-full items-center justify-center">
            <p className="text-xs text-ink-muted">日志为空或文件不可用。</p>
          </div>
        )}
      </div>
    </DrawerShell>
  );
}

export default HistoryLogDrawer;
