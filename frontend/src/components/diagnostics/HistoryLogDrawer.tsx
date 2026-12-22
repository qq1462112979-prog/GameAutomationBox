import { Check, Copy, ExternalLink, X } from "lucide-react";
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

  // Toggle the optical viewport overlay state while the drawer is open.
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
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  const content = logData?.content ?? "";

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
  const logPath = logData?.log_path;
  const commandLine = logData?.command_line;

  return createPortal(
    <>
      <div
        className="optical-backdrop"
        data-open="true"
        aria-hidden="true"
        onClick={onClose}
      />
      <aside
        className="optical-drawer flex w-[min(560px,calc(100vw-24px))] flex-col overflow-hidden rounded-2xl bg-surface-2"
        data-open="true"
        role="dialog"
        aria-modal="true"
        aria-label={`运行历史日志 · ${displayName}`}
      >
        <div className="flex items-start justify-between gap-3 p-4">
          <div className="min-w-0">
            <p className="gab-eyebrow">Run History Log</p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <h2 className="truncate text-base font-medium text-ink-primary">{displayName}</h2>
              <span
                className={`inline-flex items-center gap-1 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium ${tone.text}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${tone.dot}`} aria-hidden="true" />
                {tone.label}
              </span>
              <span className="optical-tabular font-mono text-[11px] text-ink-muted">
                {duration}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
            aria-label="关闭日志抽屉"
            title="关闭"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {logPath || commandLine ? (
          <div className="flex flex-col gap-1 px-4 pb-3 font-mono text-[10px] leading-4 text-ink-subtle">
            {logPath ? (
              <p className="break-all">
                <span className="text-ink-muted">log_path</span>{" "}
                <span className="text-ink-secondary">{logPath}</span>
              </p>
            ) : null}
            {commandLine ? (
              <p className="break-all">
                <span className="text-ink-muted">command_line</span>{" "}
                <span className="text-ink-secondary">{commandLine}</span>
              </p>
            ) : null}
          </div>
        ) : null}

        <OpticalScrollArea
          className="mx-4 min-h-0 flex-1 rounded-xl bg-surface-3"
          viewportClassName="h-full p-3 font-mono text-[12px] leading-relaxed text-ink-secondary"
        >
          {loading ? (
            <p className="text-[11px] text-ink-muted">正在加载日志…</p>
          ) : error ? (
            <p className="text-[11px] text-status-danger" role="status">
              {error}
            </p>
          ) : content ? (
            <pre className="whitespace-pre-wrap break-words font-mono">{content}</pre>
          ) : (
            <p className="text-[11px] text-ink-muted">日志为空或文件不可用。</p>
          )}
        </OpticalScrollArea>

        <div className="flex items-center justify-end gap-2 p-4">
          <button
            type="button"
            onClick={() => {
              void handleCopy();
            }}
            disabled={!content}
            className="optical-btn-tonal inline-flex h-8 min-w-[84px] items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium disabled:opacity-50"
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
            className="optical-btn-tonal inline-flex h-8 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium disabled:opacity-50"
            aria-label="本地打开日志文件"
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            <span>本地打开</span>
          </button>
        </div>
      </aside>
    </>,
    document.body
  );
}
