import {
  ChevronDown,
  EyeOff,
  FileText,
  History,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useId, useState } from "react";
import { ApiError, clearAllAnomalies } from "../../api/client.js";
import type { AnomalyReport, RunHistoryRecord } from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";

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

function readOptionalString(value: unknown, keys: readonly string[]): string | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

function sanitizeReportComponent(value: string | undefined): string {
  const cleaned = (value ?? "").replace(/[^A-Za-z0-9_-]/g, "_");
  return cleaned || "unknown";
}

function anomalyReportPath(anomaly: AnomalyReport): string {
  return (
    readOptionalString(anomaly, [
      "report_path",
      "report_file",
      "markdown_path",
      "md_path",
    ]) ??
    `data/reports/anomaly_${sanitizeReportComponent(anomaly.id)}_${sanitizeReportComponent(anomaly.tool_id)}.md`
  );
}

function findLinkedHistoryRecord(
  anomaly: AnomalyReport,
  history: RunHistoryRecord[],
): RunHistoryRecord | null {
  for (const record of history) {
    const anomalyId = readOptionalString(record, ["anomaly_id"]);
    if (anomalyId === anomaly.id) return record;
  }
  return null;
}

function buildMarkdownReport(anomaly: AnomalyReport, reportPath: string): string {
  const toolName = anomaly.tool_name || anomaly.tool_id || "未知工具";
  const tailText = (anomaly.tail_logs ?? []).slice(-40).join("\n");
  const runtime =
    typeof anomaly.runtime_seconds === "number"
      ? `${anomaly.runtime_seconds.toFixed(1)} 秒`
      : "—";
  const exitCode = anomaly.exit_code ?? "N/A";
  return [
    `# 异常诊断报告 (${toolName})`,
    "",
    `- **报告路径**: \`${reportPath}\``,
    `- **报告 ID**: \`${anomaly.id}\``,
    `- **发生时间**: ${anomaly.timestamp || "—"}`,
    `- **工具名称**: ${toolName}`,
    `- **异常类型**: \`${anomaly.anomaly_type}\``,
    `- **持续时长**: ${runtime}`,
    `- **进程退出码**: \`${exitCode}\``,
    `- **自动处置策略**: \`${anomaly.policy_taken || "—"}\``,
    `- **诊断摘要**: ${anomaly.summary || "无诊断摘要"}`,
    "",
    "## 异常发生前最后日志片段",
    "",
    "```text",
    tailText,
    "```",
  ].join("\n");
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
  const sectionBodyId = useId();
  const [sectionOpen, setSectionOpen] = useCollapseMemory("anomalies", true);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [previewAnomalyId, setPreviewAnomalyId] = useState<string | null>(null);
  const [dismissedIds, setDismissedIds] = useState<Record<string, boolean>>({});
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);

  const anomalies = state.anomalies;
  const visibleAnomalies = anomalies.filter((anomaly) => !dismissedIds[anomaly.id]);
  const dismissedCount = anomalies.length - visibleAnomalies.length;
  const recentHistory = state.history.slice(0, MAX_RECENT_HISTORY);
  const confirmBeforeDelete = state.config.settings?.confirm_before_delete !== false;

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
        setDismissedIds({});
        setPreviewAnomalyId(null);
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
      setConfirmClearOpen(false);
    }
  }, [refreshState, toast]);

  const requestClear = useCallback(() => {
    if (clearing) return;
    if (confirmBeforeDelete) {
      setConfirmClearOpen(true);
      return;
    }
    void handleClear();
  }, [clearing, confirmBeforeDelete, handleClear]);

  const toggleAnomaly = useCallback((anomaly: AnomalyReport, index: number) => {
    setExpandedOverrides((prev) => {
      const current = prev[anomaly.id] ?? index === 0;
      return { ...prev, [anomaly.id]: !current };
    });
  }, []);

  const togglePreview = useCallback((anomalyId: string) => {
    setPreviewAnomalyId((prev) => (prev === anomalyId ? null : anomalyId));
  }, []);

  const dismissAnomaly = useCallback((anomalyId: string) => {
    setDismissedIds((prev) => ({ ...prev, [anomalyId]: true }));
    setPreviewAnomalyId((prev) => (prev === anomalyId ? null : prev));
  }, []);

  const restoreDismissed = useCallback(() => {
    setDismissedIds({});
  }, []);

  return (
    <>
      <section className="rounded-2xl bg-surface-1 p-4" aria-label="异常诊断与运行历史">
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            aria-expanded={sectionOpen}
            aria-controls={sectionBodyId}
            onClick={() => setSectionOpen(!sectionOpen)}
            className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left"
            title={sectionOpen ? "收起异常诊断" : "展开异常诊断"}
          >
            <span className="min-w-0 flex-1">
              <span className="gab-eyebrow block">Watchdog &amp; History</span>
              <span className="mt-1 flex items-center gap-1.5 text-sm font-medium text-ink-primary">
                <History className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                异常诊断
              </span>
            </span>
            <ChevronDown
              className={`mt-1 h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
                sectionOpen ? "rotate-180" : ""
              }`}
              aria-hidden="true"
            />
          </button>
          <div className="flex shrink-0 items-center gap-1.5">
            <span
              className={`optical-tabular rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] ${
                anomalies.length > 0 ? "text-status-danger" : "text-ink-muted"
              }`}
            >
              {anomalies.length} 异常
            </span>
            <button
              type="button"
              onClick={requestClear}
              disabled={clearing || anomalies.length === 0}
              className="optical-btn-tonal inline-flex h-7 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
              aria-label="清空异常记录"
            >
              <Trash2 className="h-3 w-3" aria-hidden="true" />
              清空异常
            </button>
          </div>
        </div>

        <OpticalCollapse open={sectionOpen}>
          <div id={sectionBodyId} className="pt-3">
            {visibleAnomalies.length === 0 ? (
              <div className="rounded-xl bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
                <p>
                  {anomalies.length === 0
                    ? "运行平稳，暂无异常报告。"
                    : "已忽略全部异常报告。"}
                </p>
                {dismissedCount > 0 ? (
                  <button
                    type="button"
                    onClick={restoreDismissed}
                    className="optical-btn-tonal mt-2 inline-flex h-7 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium"
                    aria-label="恢复显示已忽略的异常"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    恢复显示 {dismissedCount} 条
                  </button>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {visibleAnomalies.map((anomaly, index) => {
                  const meta = anomalyMeta(anomaly.anomaly_type);
                  const label = meta.label;
                  const toolName = anomaly.tool_name || anomaly.tool_id || "未知工具";
                  const expanded = expandedOverrides[anomaly.id] ?? index === 0;
                  const tailLogs = anomaly.tail_logs ?? [];
                  const runtime =
                    typeof anomaly.runtime_seconds === "number"
                      ? formatDuration(anomaly.runtime_seconds)
                      : "—";
                  const reportPath = anomalyReportPath(anomaly);
                  const previewOpen = previewAnomalyId === anomaly.id;
                  const linkedHistory = findLinkedHistoryRecord(anomaly, state.history);
                  return (
                    <div key={anomaly.id} className="rounded-xl bg-surface-2 p-3">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => toggleAnomaly(anomaly, index)}
                        className="flex w-full cursor-pointer items-start justify-between gap-2 text-left"
                      >
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${meta.dot}`}
                              aria-hidden="true"
                            />
                            <span className="truncate text-xs font-medium text-ink-primary">
                              {label}
                            </span>
                            <span className="truncate text-[10px] text-ink-subtle">{toolName}</span>
                            <span className="rounded-full bg-surface-3 px-1.5 py-0.5 font-mono text-[9px] text-ink-subtle">
                              {anomaly.anomaly_type}
                            </span>
                          </span>
                          <span className="optical-tabular mt-1 block font-mono text-[10px] text-ink-subtle">
                            运行 {runtime} · 退出码 {anomaly.exit_code ?? "N/A"} ·{" "}
                            <time>{anomaly.timestamp || "未知时间"}</time>
                          </span>
                        </span>
                        <ChevronDown
                          className={`mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
                            expanded ? "rotate-180" : ""
                          }`}
                          aria-hidden="true"
                        />
                      </button>

                      <p className="mt-2 text-[11px] leading-5 text-ink-secondary">
                        {anomaly.summary || "无诊断摘要"}
                      </p>
                      {anomaly.policy_taken ? (
                        <p className="mt-1 text-[10px] leading-4 text-ink-subtle">
                          处置：{anomaly.policy_taken}
                        </p>
                      ) : null}

                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {linkedHistory ? (
                          <button
                            type="button"
                            onClick={() => onOpenHistoryLog(linkedHistory)}
                            className="optical-btn-tonal inline-flex h-7 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium"
                            aria-label={`在日志抽屉中打开 ${toolName} 的运行日志`}
                          >
                            <History className="h-3 w-3" aria-hidden="true" />
                            打开日志
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => togglePreview(anomaly.id)}
                          aria-expanded={previewOpen}
                          title={reportPath}
                          className="optical-btn-tonal inline-flex h-7 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium"
                          aria-label={`查看异常报告 ${toolName}`}
                        >
                          <FileText className="h-3 w-3" aria-hidden="true" />
                          {previewOpen ? "收起报告" : "查看报告"}
                        </button>
                        <button
                          type="button"
                          onClick={() => dismissAnomaly(anomaly.id)}
                          className="optical-btn-ghost inline-flex h-7 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium text-ink-muted"
                          aria-label={`忽略异常 ${toolName}`}
                        >
                          <EyeOff className="h-3 w-3" aria-hidden="true" />
                          忽略
                        </button>
                      </div>

                      <OpticalCollapse open={previewOpen}>
                        <div
                          className="mt-2 rounded-opt-md bg-surface-3 p-2"
                          role="region"
                          aria-label={`异常诊断报告预览 ${toolName}`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="gab-eyebrow">Report Preview</span>
                            <button
                              type="button"
                              onClick={() => togglePreview(anomaly.id)}
                              aria-label="关闭报告预览"
                              title="关闭报告预览"
                              className="optical-btn-ghost inline-flex h-6 w-6 items-center justify-center rounded-full"
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </div>
                          <p className="mt-1 break-all font-mono text-[10px] text-ink-subtle">
                            报告路径：
                            <span className="text-ink-secondary">{reportPath}</span>
                          </p>
                          <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-opt-sm bg-surface-2 p-2 font-mono text-[10px] leading-relaxed text-ink-secondary">
                            {buildMarkdownReport(anomaly, reportPath)}
                          </pre>
                        </div>
                      </OpticalCollapse>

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
                {dismissedCount > 0 ? (
                  <button
                    type="button"
                    onClick={restoreDismissed}
                    className="optical-btn-ghost inline-flex h-7 items-center justify-center gap-1 self-start rounded-full px-2.5 text-[11px] font-medium text-ink-muted"
                    aria-label="恢复显示已忽略的异常"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    恢复已忽略的 {dismissedCount} 条异常
                  </button>
                ) : null}
              </div>
            )}

            <div className="mt-4">
              <div className="flex items-center justify-between gap-2 px-1 pb-1">
                <button
                  type="button"
                  aria-expanded={historyOpen}
                  onClick={() => setHistoryOpen((prev) => !prev)}
                  className="flex cursor-pointer items-center gap-1 text-left"
                  title={historyOpen ? "收起最近运行" : "展开最近运行"}
                >
                  <ChevronDown
                    className={`h-3 w-3 text-ink-muted transition-transform duration-200 ${
                      historyOpen ? "rotate-180" : ""
                    }`}
                    aria-hidden="true"
                  />
                  <span className="gab-eyebrow">最近运行</span>
                </button>
                <span className="optical-tabular font-mono text-[10px] text-ink-subtle">
                  {recentHistory.length}/{state.history.length}
                </span>
              </div>
              <OpticalCollapse open={historyOpen}>
                <div className="pt-0.5">
                  {recentHistory.length === 0 ? (
                    <p className="rounded-xl bg-surface-2 px-3 py-3 text-center text-xs text-ink-muted">
                      暂无运行历史
                    </p>
                  ) : (
                    <div
                      className="optical-luma-list space-y-0.5"
                      role="list"
                      aria-label="最近运行历史"
                    >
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
                            title={`${record.tool_name || record.tool_id || "未命名任务"} · ${status}`}
                            className="optical-luma-item flex w-full cursor-pointer items-center gap-2 rounded-opt-sm px-2.5 py-1.5 text-left"
                          >
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${historyDotClass(status)}`}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-ink-primary">
                              {record.tool_name || record.tool_id || "未命名任务"}
                            </span>
                            <span className="max-w-[112px] shrink-0 truncate font-mono text-[10px] text-ink-subtle">
                              {status}
                              {record.start_time ? ` · ${record.start_time}` : ""}
                            </span>
                            <span className="optical-tabular shrink-0 font-mono text-[10px] text-ink-secondary">
                              {duration}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </OpticalCollapse>
            </div>
          </div>
        </OpticalCollapse>
      </section>

      <ConfirmDialog
        open={confirmClearOpen}
        title="清空异常记录"
        description="确定要清空所有历史异常诊断记录吗？"
        details={
          anomalies.length > 0
            ? [`将清空 ${anomalies.length} 条异常诊断记录`, "已生成的历史运行日志不受影响"]
            : undefined
        }
        confirmLabel="清空"
        tone="danger"
        busy={clearing}
        onConfirm={() => {
          void handleClear();
        }}
        onCancel={() => {
          if (!clearing) setConfirmClearOpen(false);
        }}
      />
    </>
  );
}
