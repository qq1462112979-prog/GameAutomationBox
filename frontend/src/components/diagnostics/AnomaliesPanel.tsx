import { ChevronDown, History, Trash2 } from "lucide-react";
import { useCallback, useState } from "react";
import { ApiError, clearAllAnomalies } from "../../api/client.js";
import type { AnomalyReport, RunHistoryRecord } from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";

export interface AnomaliesPanelProps {
  onOpenHistoryLog: (record: RunHistoryRecord) => void;
}

interface AnomalyMeta {
  label: string;
  dot: string;
}

const ANOMALY_META: Record<string, AnomalyMeta> = {
  timeout_stuck: { label: "执行超时卡死", dot: "bg-status-warning" },
  log_idle_stuck: { label: "日志静默卡顿", dot: "bg-status-warning" },
  crash_exit: { label: "进程异常崩溃", dot: "bg-status-danger" },
  start_failed: { label: "启动失败", dot: "bg-status-danger" },
};

const FALLBACK_ANOMALY_META: AnomalyMeta = { label: "未知异常", dot: "bg-status-danger" };

const MAX_RECENT_HISTORY = 8;

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.status > 0 ? `${fallback} (${error.status}): ${error.message}` : `${fallback}: ${error.message}`;
  }
  if (error instanceof Error) {
    return `${fallback}: ${error.message}`;
  }
  return fallback;
}

function anomalyMeta(type: string): AnomalyMeta {
  return ANOMALY_META[type] ?? FALLBACK_ANOMALY_META;
}

function historyDotClass(status: string): string {
  const low = (status || "").toLowerCase();
  if (
    low.includes("fail") ||
    low.includes("error") ||
    low.includes("abort") ||
    low.includes("cancel") ||
    status.includes("失败") ||
    status.includes("异常")
  ) {
    return "bg-status-danger";
  }
  if (low.includes("run") || low.includes("start") || status.includes("运行") || status.includes("执行")) {
    return "bg-status-info";
  }
  if (
    low.includes("success") ||
    low.includes("done") ||
    low.includes("ok") ||
    low.includes("complete") ||
    status.includes("成功") ||
    status.includes("完成")
  ) {
    return "bg-status-success";
  }
  return "bg-ink-subtle";
}

export function AnomaliesPanel({ onOpenHistoryLog }: AnomaliesPanelProps) {
  const { state, refreshState } = useGabStore();
  const toast = useGabToast();
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [clearing, setClearing] = useState(false);

  const anomalies = state.anomalies;
  const recentHistory = state.history.slice(0, MAX_RECENT_HISTORY);

  const handleClear = useCallback(async () => {
    setClearing(true);
    try {
      const res = await clearAllAnomalies();
      if (res.success === false) {
        toast({
          type: "error",
          title: "清空异常失败",
          description: res.error || res.message || "操作未完成",
        });
      } else {
        setExpandedOverrides({});
        toast({ type: "success", title: "已清空异常诊断记录" });
      }
      await refreshState();
    } catch (error) {
      toast({
        type: "error",
        title: "清空异常失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setClearing(false);
    }
  }, [refreshState, toast]);

  const toggleAnomaly = (anomaly: AnomalyReport, index: number) => {
    const current = expandedOverrides[anomaly.id] ?? index === 0;
    setExpandedOverrides((prev) => ({ ...prev, [anomaly.id]: !current }));
  };

  return (
    <section className="rounded-2xl bg-surface-1 p-4" aria-label="异常诊断与运行历史">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="gab-eyebrow">Watchdog &amp; History</p>
          <h2 className="mt-1 flex items-center gap-1.5 text-sm font-medium text-ink-primary">
            <History className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
            异常诊断
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="optical-tabular rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] text-ink-muted">
            {anomalies.length} 异常
          </span>
          <button
            type="button"
            onClick={() => {
              void handleClear();
            }}
            disabled={clearing}
            className="optical-btn-tonal inline-flex h-7 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
            aria-label="清空异常记录"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            清空异常
          </button>
        </div>
      </div>

      <div className="mt-3">
        {anomalies.length === 0 ? (
          <p className="rounded-xl bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
            运行平稳，暂无异常报告。
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {anomalies.map((anomaly, index) => {
              const meta = anomalyMeta(anomaly.anomaly_type);
              const label = meta.label;
              const toolName = anomaly.tool_name || anomaly.tool_id || "未知工具";
              const expanded = expandedOverrides[anomaly.id] ?? index === 0;
              const tailLogs = anomaly.tail_logs ?? [];
              const runtime =
                typeof anomaly.runtime_seconds === "number"
                  ? formatDuration(anomaly.runtime_seconds)
                  : "—";
              return (
                <div key={anomaly.id} className="rounded-xl bg-surface-2 p-3">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => toggleAnomaly(anomaly, index)}
                    className="flex w-full cursor-pointer items-start justify-between gap-2 text-left"
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dot}`}
                          aria-hidden="true"
                        />
                        <span className="truncate text-xs font-medium text-ink-primary">
                          {label}
                        </span>
                        <span className="truncate text-[10px] text-ink-subtle">{toolName}</span>
                      </span>
                      <span className="optical-tabular mt-1 block truncate font-mono text-[10px] text-ink-subtle">
                        运行 {runtime} · 退出码 {anomaly.exit_code ?? "N/A"}
                        {anomaly.timestamp ? ` · ${anomaly.timestamp}` : ""}
                      </span>
                    </span>
                    <ChevronDown
                      className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
                        expanded ? "rotate-180" : ""
                      }`}
                      aria-hidden="true"
                    />
                  </button>

                  <p className="mt-2 text-[11px] leading-5 text-ink-secondary">{anomaly.summary}</p>
                  {anomaly.policy_taken ? (
                    <p className="mt-1 text-[10px] leading-4 text-ink-subtle">
                      处置：{anomaly.policy_taken}
                    </p>
                  ) : null}

                  <OpticalCollapse open={expanded}>
                    <div className="pt-2">
                      {tailLogs.length > 0 ? (
                        <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-opt-md bg-surface-3 p-2 font-mono text-[10px] leading-relaxed text-ink-secondary">
                          {tailLogs.join("\n")}
                        </pre>
                      ) : (
                        <p className="rounded-opt-md bg-surface-3 px-2 py-1.5 text-[10px] text-ink-subtle">
                          无日志快照
                        </p>
                      )}
                    </div>
                  </OpticalCollapse>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="mt-4">
        <div className="flex items-center justify-between px-1 pb-1">
          <span className="gab-eyebrow">最近运行</span>
          <span className="optical-tabular font-mono text-[10px] text-ink-subtle">
            {recentHistory.length}/{state.history.length}
          </span>
        </div>
        {recentHistory.length === 0 ? (
          <p className="rounded-xl bg-surface-2 px-3 py-3 text-center text-xs text-ink-muted">
            暂无运行历史
          </p>
        ) : (
          <div className="optical-luma-list space-y-0.5" role="list" aria-label="最近运行历史">
            {recentHistory.map((record, index) => {
              const status = record.status || "unknown";
              const duration =
                typeof record.duration_seconds === "number"
                  ? formatDuration(record.duration_seconds)
                  : "—";
              return (
                <button
                  key={`${record.run_id}-${index}`}
                  type="button"
                  role="listitem"
                  data-selected="false"
                  onClick={() => onOpenHistoryLog(record)}
                  className="optical-luma-item flex w-full cursor-pointer items-center gap-2.5 rounded-opt-sm px-2.5 py-2 text-left"
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${historyDotClass(status)}`}
                    aria-hidden="true"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-xs font-medium text-ink-primary">
                      {record.tool_name || record.tool_id || "未命名任务"}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[10px] text-ink-subtle">
                      {status}
                      {record.start_time ? ` · ${record.start_time}` : ""}
                    </span>
                  </span>
                  <span className="optical-tabular shrink-0 font-mono text-[11px] text-ink-secondary">
                    {duration}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
