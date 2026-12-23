import { Check, Copy, ExternalLink, FileText, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ApiError,
  fetchHistoryLog,
  openHistoryLogFile,
  type HistoryLogResponse,
} from "../../api/client.js";
import type { RunHistoryRecord } from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import { OpticalScrollArea } from "../../optical/react/index.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";
import { useGabToast } from "../../store/realtimeStore.js";

export interface HistoryLogDrawerProps {
  record: RunHistoryRecord | null;
  onClose: () => void;
}

// Matches ANSI CSI/OSC escape sequences emitted by colored CLI tools.
const ANSI_REGEX =
  /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g;

function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, "");
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.status > 0 ? `${fallback} (${error.status}): ${error.message}` : `${fallback}: ${error.message}`;
  }
  if (error instanceof Error) {
    return `${fallback}: ${error.message}`;
  }
  return fallback;
}

function statusTone(status: string): { label: string; text: string; dot: string } {
  const low = (status || "").toLowerCase();
  if (
    low.includes("fail") ||
    low.includes("error") ||
    low.includes("abort") ||
    low.includes("cancel") ||
    status.includes("失败") ||
    status.includes("异常")
  ) {
    return { label: status || "失败", text: "text-status-danger", dot: "bg-status-danger" };
  }
  if (low.includes("run") || low.includes("start") || status.includes("运行") || status.includes("执行")) {
    return { label: status || "运行中", text: "text-status-info", dot: "bg-status-info" };
  }
  if (
    low.includes("success") ||
    low.includes("done") ||
    low.includes("ok") ||
    low.includes("complete") ||
    status.includes("成功") ||
    status.includes("完成")
  ) {
    return { label: status || "成功", text: "text-status-success", dot: "bg-status-success" };
  }
  return { label: status || "unknown", text: "text-ink-secondary", dot: "bg-ink-subtle" };
}

export function HistoryLogDrawer({ record, onClose }: HistoryLogDrawerProps) {
  const toast = useGabToast();
  const opticalContext = useOpticalContext();
  const setOverlayOpen = opticalContext?.setOverlayOpen ?? setViewportOverlayState;

  const open = record !== null;
  const runId = record?.run_id ?? null;

  const [logData, setLogData] = useState<HistoryLogResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [openingFile, setOpeningFile] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  // Toggle the optical viewport overlay state while the modal is open.
  useEffect(() => {
    if (!open) return;
    setOverlayOpen(true);
    return () => setOverlayOpen(false);
  }, [open, setOverlayOpen]);

  // Fetch the full history log whenever the selected run changes.
  useEffect(() => {
    setCopied(false);
    if (!runId) {
      setLogData(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    setLogData(null);
    fetchHistoryLog(runId)
      .then((res) => {
        if (!cancelled) setLogData(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(describeError(err, "历史日志加载失败"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  const content = stripAnsi(logData?.content ?? "");
  const lineCount = content ? content.split(/\r?\n/).length : 0;

  const handleCopy = useCallback(async () => {
    if (!content) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("当前环境不支持剪贴板写入");
      }
      await navigator.clipboard.writeText(content);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1800);
    } catch (err) {
      toast({
        type: "error",
        title: "复制失败",
        description: describeError(err, "剪贴板不可用"),
      });
    }
  }, [content, toast]);

  const handleOpenFile = useCallback(async () => {
    if (!runId || openingFile) return;
    setOpeningFile(true);
    try {
      const res = await openHistoryLogFile(runId);
      if (res.success === false) {
        toast({
          type: "error",
          title: "打开日志文件失败",
          description: res.error || res.message || "文件不存在或已被清理",
        });
      } else {
        toast({ type: "success", title: "已在本机打开日志文件" });
      }
    } catch (err) {
      toast({
        type: "error",
        title: "打开日志文件失败",
        description: describeError(err, "操作未完成"),
      });
    } finally {
      setOpeningFile(false);
    }
  }, [openingFile, runId, toast]);

  if (!record || typeof document === "undefined") return null;

  const displayName = logData?.tool_name || record.tool_name || record.tool_id || "未知任务";
  const status = logData?.status || record.status || "unknown";
  const tone = statusTone(status);
  const durationSeconds = logData?.duration_seconds ?? record.duration_seconds;
  const duration =
    typeof durationSeconds === "number" ? formatDuration(durationSeconds) : "—";
  const startTime = logData?.start_time ?? record.start_time;
  const endTime = record.end_time;
  const exitCode = record.exit_code;
  const logPath = logData?.log_path;
  const commandLine = logData?.command_line;

  const footerSummary = loading
    ? "正在加载日志…"
    : error
      ? "日志加载失败"
      : content
        ? `共 ${lineCount} 行`
        : "暂无日志内容";

  return createPortal(
    <>
      <div
        className="optical-backdrop optical-backdrop-frosted gab-backdrop-enter"
        data-open="true"
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        className="optical-dialog-layer items-center justify-center p-4 sm:p-6"
        data-open="true"
      >
        <div
          className="optical-dialog flex h-[min(84vh,780px)] w-[min(960px,92vw)] flex-col overflow-hidden rounded-opt-lg bg-surface-2 shadow-[var(--gab-shadow-modal)] gab-modal-enter"
          data-open="true"
          role="dialog"
          aria-modal="true"
          aria-label={`运行历史日志 · ${displayName}`}
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 bg-surface-2 px-5 py-3.5 sm:flex-nowrap">
            <div className="flex min-w-0 items-center gap-2.5">
              <span
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-opt-md bg-surface-3 text-ink-secondary"
                aria-hidden="true"
              >
                <FileText className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-2">
                  <h2 className="truncate text-base font-medium text-ink-primary">{displayName}</h2>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium ${tone.text}`}
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden="true" />
                    {tone.label}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  void handleCopy();
                }}
                disabled={!content}
                className="optical-btn-tonal inline-flex h-8 min-w-[84px] items-center justify-center gap-1.5 rounded-opt-md px-3 text-xs font-medium disabled:cursor-not-allowed disabled:bg-surface-3 disabled:text-ink-muted"
                aria-label="复制日志"
              >
                {copied ? (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copied ? "已复制" : "复制日志"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleOpenFile();
                }}
                disabled={openingFile}
                className="optical-btn-tonal inline-flex h-8 items-center justify-center gap-1.5 rounded-opt-md px-3 text-xs font-medium disabled:cursor-not-allowed disabled:bg-surface-3 disabled:text-ink-muted"
                aria-label="本地打开日志文件"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                <span>本地打开</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-opt-md"
                aria-label="关闭"
                title="关闭"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 bg-surface-3 px-5 py-2 text-xs text-ink-muted">
            <span className="inline-flex min-w-0 items-center gap-1">
              <span className="text-ink-muted">运行 ID</span>
              <span className="truncate font-mono text-ink-primary">{runId}</span>
            </span>
            {startTime ? (
              <span className="inline-flex min-w-0 items-center gap-1">
                <span className="text-ink-muted">开始</span>
                <span className="optical-tabular font-mono text-ink-primary">{startTime}</span>
              </span>
            ) : null}
            {endTime ? (
              <span className="inline-flex min-w-0 items-center gap-1">
                <span className="text-ink-muted">结束</span>
                <span className="optical-tabular font-mono text-ink-primary">{endTime}</span>
              </span>
            ) : null}
            <span className="inline-flex items-center gap-1">
              <span className="text-ink-muted">耗时</span>
              <span className="optical-tabular font-mono text-ink-primary">{duration}</span>
            </span>
            {typeof exitCode === "number" ? (
              <span className="inline-flex items-center gap-1">
                <span className="text-ink-muted">退出码</span>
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
              <span className="inline-flex min-w-0 items-center gap-1">
                <span className="shrink-0 text-ink-muted">日志路径</span>
                <span className="min-w-0 break-all font-mono text-ink-primary">{logPath}</span>
              </span>
            ) : null}
            {commandLine ? (
              <span
                className="w-full truncate font-mono text-[11px] text-ink-muted"
                title={commandLine}
              >
                命令 {commandLine}
              </span>
            ) : null}
          </div>

          <div className="min-h-0 flex-1 overflow-hidden bg-surface-3 p-3.5">
            <OpticalScrollArea
              className="h-full w-full overflow-hidden rounded-opt-md bg-[var(--gab-bg-terminal)] text-[var(--gab-terminal-fg)]"
              viewportClassName="h-full overflow-y-auto p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-[var(--gab-terminal-fg)]"
            >
              {loading ? (
                <div
                  className="flex h-full flex-col items-center justify-center gap-2 text-[var(--gab-terminal-fg)]"
                  role="status"
                >
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <p className="text-[11px]">正在加载日志…</p>
                </div>
              ) : error ? (
                <div className="flex h-full items-center justify-center" role="status">
                  <p className="max-w-full break-words rounded-opt-md bg-surface-3 px-3 py-2 text-[11px] text-status-danger">
                    {error}
                  </p>
                </div>
              ) : content ? (
                <pre className="whitespace-pre-wrap break-words font-mono">{content}</pre>
              ) : (
                <div className="flex h-full items-center justify-center">
                  <p className="text-[11px] text-[var(--gab-terminal-fg)]">日志为空或文件不可用。</p>
                </div>
              )}
            </OpticalScrollArea>
          </div>

          <div className="flex shrink-0 items-center justify-between gap-3 bg-surface-2 px-5 py-3">
            <span className="min-w-0 truncate text-[11px] text-ink-muted">{footerSummary}</span>
            <button
              type="button"
              onClick={onClose}
              className="optical-btn-tonal inline-flex h-8 min-w-[72px] shrink-0 items-center justify-center rounded-opt-md px-3.5 text-xs font-medium"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </>,
    document.body
  );
}
