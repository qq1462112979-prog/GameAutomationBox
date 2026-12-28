import {
  ChevronDown,
  EyeOff,
  FileText,
  History,
  RotateCcw,
  ShieldAlert,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useId,
  useMemo,
  useState,
} from "react";
import { clearAllAnomalies } from "../../api/client.js";
import type { AnomalyReport, RunHistoryRecord } from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import {
  clearWatchdogAlerts,
  runtimeStore,
  useConfigSelector,
  useRunHistory,
  useWatchdogAlerts,
} from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, GabCollapsible } from "../ui/index.js";

export interface AnomaliesPanelProps {
  onOpenHistoryLog?: (runId: string) => void;
}

const ANOMALY_LABELS: Record<string, string> = {
  timeout_stuck: "执行超时卡死",
  log_idle_stuck: "日志静默卡顿",
  crash_exit: "进程异常崩溃",
  start_failed: "启动失败",
};

const MAX_RECENT_HISTORY = 8;

function readOptionalString(
  value: unknown,
  keys: readonly string[],
): string | null {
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
  return (value ?? "").replace(/[^A-Za-z0-9_-]/g, "_") || "unknown";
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

function findLinkedHistoryRunId(
  anomaly: AnomalyReport,
  history: readonly RunHistoryRecord[],
): string | null {
  for (const record of history) {
    if (readOptionalString(record, ["anomaly_id"]) === anomaly.id) {
      return record.run_id;
    }
  }
  return null;
}

function buildMarkdownReport(
  anomaly: AnomalyReport,
  reportPath: string,
): string {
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
    low.includes("stuck") ||
    status.includes("失败") ||
    status.includes("异常")
  ) {
    return "bg-status-danger";
  }
  if (
    low.includes("run") ||
    low.includes("start") ||
    status.includes("运行") ||
    status.includes("执行")
  ) {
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
  const toast = useToast();
  const confirm = useConfirm();
  const anomalies = useWatchdogAlerts();
  const history = useRunHistory();
  const confirmBeforeDelete = useConfigSelector(
    (s) => s.settings?.confirm_before_delete !== false,
  );

  const sectionBodyId = useId();
  const [sectionOpen, setSectionOpen] = useCollapseMemory("anomalies", true);

  const [historyOpen, setHistoryOpen] = useState(true);
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [dismissedIds, setDismissedIds] = useState<Record<string, boolean>>({});
  const [clearing, setClearing] = useState(false);

  const visibleAnomalies = useMemo(
    () => anomalies.filter((item) => !dismissedIds[item.id]),
    [anomalies, dismissedIds],
  );
  const dismissedCount = anomalies.length - visibleAnomalies.length;
  const recentHistory = useMemo(
    () => history.slice(0, MAX_RECENT_HISTORY),
    [history],
  );

  const executeClear = useCallback(async () => {
    setClearing(true);
    try {
      const res = await clearAllAnomalies();
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "清空异常失败",
          description: res.error || res.message || "操作未完成",
        });
      } else {
        clearWatchdogAlerts();
        setExpandedLogs({});
        setDismissedIds({});
        setPreviewId(null);
        toast.success("已清空异常诊断记录");
      }
      await runtimeStore.refreshRuntime();
    } catch (error) {
      toast.push({
        tone: "error",
        title: "清空异常失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setClearing(false);
    }
  }, [toast]);

  const requestClear = useCallback(() => {
    if (clearing || anomalies.length === 0) return;
    if (!confirmBeforeDelete) {
      void executeClear();
      return;
    }
    void confirm({
      title: "清空异常记录",
      description: "确定要清空所有历史异常诊断记录吗？",
      details: [
        `将清空 ${anomalies.length} 条异常诊断记录`,
        "已生成的历史运行日志不受影响",
      ],
      confirmLabel: "清空",
      tone: "danger",
      onConfirm: executeClear,
    });
  }, [anomalies.length, clearing, confirm, confirmBeforeDelete, executeClear]);

  return (
    <GabCollapsible
      title="异常诊断"
      icon={<ShieldAlert className="h-4 w-4" aria-hidden="true" />}
      ariaLabel="异常诊断与运行历史"
      surface="plain"
      open={sectionOpen}
      onOpenChange={setSectionOpen}
      meta={
        <span
          className={`optical-tabular font-mono ${
            anomalies.length > 0 ? "text-status-danger" : ""
          }`}
        >
          {anomalies.length} 异常
        </span>
      }
      actions={
        <GabButton
          variant="ghost"
          size="sm"
          iconOnly
          onClick={requestClear}
          disabled={clearing || anomalies.length === 0}
          aria-label="清空异常记录"
          title="清空异常记录"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </GabButton>
      }
      bodyClassName="pt-1.5"
    >
      <div id={sectionBodyId} className="pb-1">
        {visibleAnomalies.length === 0 ? (
          <div className="py-2 text-center text-xs text-ink-muted">
            <p>
              {anomalies.length === 0
                ? "运行平稳，暂无异常报告。"
                : "已忽略全部异常报告。"}
            </p>
            {dismissedCount > 0 ? (
              <GabButton
                variant="secondary"
                size="sm"
                onClick={() => setDismissedIds({})}
                className="mt-2"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                恢复显示 {dismissedCount} 条
              </GabButton>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {visibleAnomalies.map((anomaly) => {
              const typeLabel =
                ANOMALY_LABELS[anomaly.anomaly_type] ?? "未知异常";
              const toolName =
                anomaly.tool_name || anomaly.tool_id || "未知工具";
              const logsOpen = expandedLogs[anomaly.id] ?? false;
              const previewOpen = previewId === anomaly.id;
              const tailLogs = anomaly.tail_logs ?? [];
              const runtime =
                typeof anomaly.runtime_seconds === "number"
                  ? formatDuration(anomaly.runtime_seconds)
                  : "—";
              const summaryText = anomaly.summary || "无诊断摘要";
              const reportPath = anomalyReportPath(anomaly);
              const linkedRunId = findLinkedHistoryRunId(anomaly, history);

              return (
                <div
                  key={anomaly.id}
                  className="rounded-opt-md bg-surface-2 px-3 py-2.5"
                >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <GabBadge tone="danger" size="sm" mono>
                        {anomaly.anomaly_type}
                      </GabBadge>
                      <span className="min-w-0 truncate text-[13px] font-semibold text-ink-primary">
                        {toolName}
                      </span>
                      <time className="optical-tabular ml-auto shrink-0 font-mono text-xs text-ink-muted tabular-nums">
                        {anomaly.timestamp || "未知时间"}
                      </time>
                    </div>

                    <p
                      className="mt-1.5 truncate text-[13px] text-ink-primary"
                      title={summaryText}
                    >
                      {summaryText}
                    </p>

                    <div className="optical-tabular mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 font-mono text-xs text-ink-secondary tabular-nums">
                      <span>{typeLabel}</span>
                      <span>·</span>
                      <span>{runtime}</span>
                      <span>·</span>
                      <span>退出码 {anomaly.exit_code ?? "N/A"}</span>
                      {anomaly.policy_taken ? (
                        <>
                          <span>·</span>
                          <span className="truncate">
                            处置 {anomaly.policy_taken}
                          </span>
                        </>
                      ) : null}
                      <span className="ml-auto inline-flex shrink-0 items-center gap-1">
                        {linkedRunId && onOpenHistoryLog ? (
                          <GabButton
                            variant="ghost"
                            size="sm"
                            iconOnly
                            onClick={() => onOpenHistoryLog(linkedRunId)}
                            aria-label={`打开 ${toolName} 的运行日志`}
                            title="打开日志"
                          >
                            <History className="h-3.5 w-3.5" aria-hidden="true" />
                          </GabButton>
                        ) : null}
                        <GabButton
                          variant="ghost"
                          size="sm"
                          iconOnly
                          onClick={() =>
                            setPreviewId((prev) =>
                              prev === anomaly.id ? null : anomaly.id,
                            )
                          }
                          aria-expanded={previewOpen}
                          aria-label={`查看异常报告 ${toolName}`}
                          title={reportPath}
                        >
                          <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        </GabButton>
                        <GabButton
                          variant="ghost"
                          size="sm"
                          iconOnly
                          onClick={() => {
                            setDismissedIds((prev) => ({
                              ...prev,
                              [anomaly.id]: true,
                            }));
                            setPreviewId((prev) =>
                              prev === anomaly.id ? null : prev,
                            );
                          }}
                          aria-label={`忽略异常 ${toolName}`}
                          title="忽略"
                        >
                          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                        </GabButton>
                        <GabButton
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            setExpandedLogs((prev) => ({
                              ...prev,
                              [anomaly.id]: !prev[anomaly.id],
                            }))
                          }
                          aria-expanded={logsOpen}
                          className="ml-0.5"
                        >
                          {logsOpen ? "收起快照" : "日志快照"}
                        </GabButton>
                      </span>
                    </div>

                    {previewOpen ? (
                      <div
                        className="mt-2 rounded-opt-md bg-surface-1 p-2.5"
                        role="region"
                        aria-label={`异常诊断报告预览 ${toolName}`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-ink-secondary">
                            报告预览
                          </span>
                          <GabButton
                            variant="ghost"
                            size="sm"
                            iconOnly
                            onClick={() => setPreviewId(null)}
                            aria-label="关闭报告预览"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </GabButton>
                        </div>
                        <p className="mt-1 break-all font-mono text-xs text-ink-muted">
                          路径:{" "}
                          <span className="text-ink-primary">{reportPath}</span>
                        </p>
                        <pre className="mt-2 max-h-56 overflow-y-auto gab-scroll-thin whitespace-pre-wrap break-words rounded-opt-md bg-[var(--gab-bg-terminal)] p-2.5 font-mono text-xs leading-5 text-[var(--gab-terminal-fg)]">
                          {buildMarkdownReport(anomaly, reportPath)}
                        </pre>
                      </div>
                    ) : null}

                    {logsOpen ? (
                      <div className="mt-2">
                        {tailLogs.length > 0 ? (
                          <pre className="max-h-52 overflow-y-auto gab-scroll-thin whitespace-pre-wrap break-words rounded-opt-md bg-[var(--gab-bg-terminal)] p-2.5 font-mono text-xs leading-5 text-[var(--gab-terminal-fg)]">
                            {tailLogs.join("\n")}
                          </pre>
                        ) : (
                          <p className="rounded-opt-md bg-surface-1 px-2.5 py-2 font-mono text-xs text-ink-muted">
                            无日志快照
                          </p>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {dismissedCount > 0 ? (
                <GabButton
                  variant="secondary"
                  size="sm"
                  onClick={() => setDismissedIds({})}
                  className="self-start"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  恢复已忽略的 {dismissedCount} 条异常
                </GabButton>
              ) : null}
            </div>
          )}

          {/* Recent history list (no nested OpticalCollapse) */}
          <div className="mt-3">
            <div className="flex items-center justify-between gap-2 px-1 pb-1">
              <GabButton
                variant="ghost"
                size="sm"
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen((prev) => !prev)}
              >
                <ChevronDown
                  className={`h-3.5 w-3.5 text-ink-muted transition-transform duration-200 ${
                    historyOpen ? "rotate-0" : "-rotate-90"
                  }`}
                  aria-hidden="true"
                />
                最近运行
              </GabButton>
              <span className="optical-tabular font-mono text-xs text-ink-muted tabular-nums">
                {recentHistory.length}/{history.length}
              </span>
            </div>

            {historyOpen ? (
              recentHistory.length === 0 ? (
                <p className="px-2 py-2.5 text-center text-xs text-ink-muted">
                  暂无运行历史
                </p>
              ) : (
                <div
                  className="optical-luma-list divide-y divide-divider border-t border-b border-divider"
                  role="list"
                  aria-label="最近运行历史"
                >
                  {recentHistory.map((record) => {
                    const status = record.status || "unknown";
                    const duration =
                      typeof record.duration_seconds === "number"
                        ? formatDuration(record.duration_seconds)
                        : "—";
                    return (
                      <button
                        key={record.run_id}
                        type="button"
                        role="listitem"
                        onClick={() => onOpenHistoryLog?.(record.run_id)}
                        title={`${record.tool_name || record.tool_id || "未命名任务"} · ${status}`}
                        className="optical-luma-item flex w-full cursor-pointer items-center gap-2 px-1.5 py-2 text-left"
                      >
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${historyDotClass(status)}`}
                          aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink-primary">
                          {record.tool_name || record.tool_id || "未命名任务"}
                        </span>
                        <span className="max-w-[112px] shrink-0 truncate font-mono text-xs text-ink-muted">
                          {status}
                          {record.start_time ? ` · ${record.start_time}` : ""}
                        </span>
                        <span className="optical-tabular shrink-0 font-mono text-xs text-ink-secondary tabular-nums">
                          {duration}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )
            ) : null}
          </div>
      </div>
    </GabCollapsible>
  );
}

export default AnomaliesPanel;
