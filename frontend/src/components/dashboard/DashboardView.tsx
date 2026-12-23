import { useId, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  Activity,
  ChevronDown,
  ChevronRight,
  RefreshCw,
} from "lucide-react";
import type { NavView, RunHistoryRecord } from "../../api/types.js";
import { ToolAvatar } from "../../lib/icons.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { useGabStore } from "../../store/realtimeStore.js";
import { HistoryLogDrawer } from "../diagnostics/HistoryLogDrawer.js";
import { PipelineSection } from "./PipelineSection.js";
import { SchedulesSection } from "./SchedulesSection.js";

export interface DashboardViewProps {
  onNavigate?: (view: NavView) => void;
}

interface MetricTileProps {
  label: string;
  value: string;
  subtitle: string;
  action?: ReactNode;
  onClick?: () => void;
  ariaLabel?: string;
  title?: string;
  tone?: "default" | "danger";
}

function MetricTile({
  label,
  value,
  subtitle,
  action,
  onClick,
  ariaLabel,
  title,
  tone = "default",
}: MetricTileProps) {
  const valueClass =
    tone === "danger"
      ? "text-status-danger"
      : "text-ink-primary";
  const body = (
    <>
      <p className="gab-eyebrow">{label}</p>
      <p
        className={`optical-tabular mt-1 truncate font-mono text-lg font-medium ${valueClass}`}
      >
        {value}
      </p>
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 break-words text-[11px] leading-4 text-ink-subtle">
          {subtitle}
        </p>
        {action}
      </div>
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel ?? label}
        title={title ?? ariaLabel ?? label}
        className="min-w-0 cursor-pointer rounded-xl bg-surface-2 px-3.5 py-3 text-left transition-colors duration-150 hover:bg-surface-hover"
      >
        {body}
      </button>
    );
  }

  return (
    <div className="min-w-0 rounded-xl bg-surface-2 px-3.5 py-3">
      {body}
    </div>
  );
}

function countWindowsSynced(schedules: readonly unknown[]): number {
  return schedules.filter((item) => {
    if (typeof item !== "object" || item === null) return false;
    return (
      (item as { sync_to_windows?: unknown }).sync_to_windows === true
    );
  }).length;
}

interface HistoryRecordExtras extends RunHistoryRecord {
  command_line?: string;
}

function historyCommandLine(record: RunHistoryRecord): string {
  const raw = (record as HistoryRecordExtras).command_line;
  return typeof raw === "string" ? raw.trim() : "";
}

interface HistoryStatusMeta {
  label: string;
  text: string;
  dot: string;
}

function historyStatusMeta(record: RunHistoryRecord): HistoryStatusMeta {
  const status = (record.status || "").toLowerCase();
  if (status === "completed" || status === "success" || status === "done") {
    return {
      label: "正常完成 (0)",
      text: "text-status-success",
      dot: "bg-status-success",
    };
  }
  if (status === "running" || status === "started") {
    return { label: "运行中", text: "text-status-info", dot: "bg-status-info" };
  }
  if (status === "stuck") {
    return {
      label: "卡死拦截",
      text: "text-status-danger",
      dot: "bg-status-danger",
    };
  }
  if (status === "failed" || status === "error") {
    const code = record.exit_code;
    return {
      label:
        typeof code === "number" && Number.isFinite(code)
          ? `异常 (${code})`
          : "异常",
      text: "text-status-danger",
      dot: "bg-status-danger",
    };
  }
  if (status === "terminated" || status === "cancelled" || status === "aborted") {
    return {
      label: "手动终止",
      text: "text-ink-secondary",
      dot: "bg-ink-subtle",
    };
  }
  return {
    label: record.status || "未知",
    text: "text-ink-secondary",
    dot: "bg-ink-subtle",
  };
}

function formatHistoryDuration(seconds: number | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return "-";
  }
  return `${Math.round(seconds)}s`;
}

/**
 * Dashboard main view: compact Z1 KPI strip above the borderless Z1 pipeline,
 * schedules, and collapsible run-history sections driven by the realtime store.
 */
export function DashboardView({ onNavigate }: DashboardViewProps) {
  const store = useGabStore();
  const {
    state,
    stateLoaded,
    refreshState,
    focusRightSection,
    toolIconRevisions,
    globalToolIconRevision,
  } = store;
  const [historyOpen, setHistoryOpen] = useCollapseMemory(
    "dashboard_history",
    true
  );
  const [selectedHistory, setSelectedHistory] =
    useState<RunHistoryRecord | null>(null);
  const historyBodyId = useId();

  const queues = state.config?.queues ?? [];
  const queueState = state.queue_state ?? { running: false };
  const queueRunning = Boolean(queueState.running);
  const waitSeconds = Number(queueState.wait_remaining_seconds ?? 0);
  const queueStatusLabel = queueRunning
    ? waitSeconds > 0
      ? "队列等待"
      : "正在执行"
    : "空闲待命";
  const queueStatusTone = queueRunning
    ? waitSeconds > 0
      ? "text-status-warning"
      : "text-status-info"
    : "text-ink-muted";
  const queueStatusDot = queueRunning
    ? waitSeconds > 0
      ? "bg-status-warning"
      : "bg-status-info"
    : "bg-ink-subtle";

  const activeQueue =
    queues.find((queue) => {
      if (
        typeof queueState.queue_id === "string" &&
        queueState.queue_id.length > 0 &&
        queue.id === queueState.queue_id
      ) {
        return true;
      }
      return Boolean(queueState.queue_name) && queue.name === queueState.queue_name;
    }) ?? queues[0];

  const activeSteps = activeQueue?.steps ?? [];
  const totalSteps = activeSteps.length;
  const enabledSteps = activeSteps.filter((step) => step.enabled !== false).length;

  const schedules = state.config?.schedules ?? [];
  const totalSchedules = schedules.length;
  const enabledSchedules = schedules.filter(
    (schedule) => schedule.enabled !== false
  ).length;
  const windowsSynced = countWindowsSynced(schedules);

  const tools = state.config?.tools ?? [];
  const toolCount = tools.length;
  const gameCount = state.config?.games?.length ?? 0;

  const runningCount = Object.values(state.running_tools ?? {}).filter(
    (item) => item?.run_kind !== "service"
  ).length;
  const anomalies = state.anomalies ?? [];
  const anomalyCount = anomalies.length;

  const history = state.history ?? [];
  const visibleHistory = history.slice(0, 20);
  const toolMap = useMemo(() => {
    const map = new Map<string, (typeof tools)[number]>();
    for (const tool of tools) map.set(tool.id, tool);
    return map;
  }, [tools]);

  return (
    <div className="space-y-5" data-testid="view-dashboard">
      <section
        className="rounded-2xl bg-surface-1 p-4"
        aria-label="运行概览"
      >
        <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="gab-eyebrow">OVERVIEW</p>
            <h1 className="mt-1 text-base font-medium text-ink-primary">
              运行总览
            </h1>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <span
              data-testid="dashboard-queue-status"
              title={
                queueRunning && waitSeconds > 0
                  ? `步间等待 (${waitSeconds}s)`
                  : queueStatusLabel
              }
              className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-1 text-[11px] font-medium ${queueStatusTone}`}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${queueStatusDot}`}
                aria-hidden="true"
              />
              {queueStatusLabel}
            </span>
            <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-ink-subtle">
              {stateLoaded ? "已同步 /api/state" : "等待首次同步"}
            </span>
          </div>
        </header>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
          <MetricTile
            label="运行中任务"
            value={String(runningCount)}
            subtitle={queueRunning ? "任务执行中" : "当前无任务运行"}
          />
          <MetricTile
            label="流水线步骤"
            value={`${enabledSteps} / ${totalSteps}`}
            subtitle={
              activeQueue?.name || queueState.queue_name || "未配置队列"
            }
          />
          <MetricTile
            label="定时计划"
            value={`${enabledSchedules} / ${totalSchedules}`}
            subtitle={`${windowsSynced} 个已同步 Windows`}
          />
          <MetricTile
            label="已纳管脚本"
            value={String(toolCount)}
            subtitle={`${gameCount} 个游戏`}
            action={
              toolCount === 0 ? (
                <button
                  type="button"
                  onClick={() => onNavigate?.("tools")}
                  className="optical-btn-ghost inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-full px-2 text-[11px]"
                >
                  前往脚本库
                </button>
              ) : undefined
            }
          />
          <MetricTile
            label="累计拦截异常"
            value={String(anomalyCount)}
            subtitle={anomalyCount > 0 ? "点击查看诊断" : "运行平稳"}
            tone={anomalyCount > 0 ? "danger" : "default"}
            onClick={() => focusRightSection?.("diagnostics")}
            ariaLabel="累计拦截异常"
            title="查看异常诊断"
          />
        </div>
      </section>

      <PipelineSection />
      <SchedulesSection />

      <section
        className="rounded-2xl bg-surface-1 p-4"
        aria-label="运行历史记录"
      >
        <header className="flex items-start justify-between gap-2">
          <button
            type="button"
            aria-expanded={historyOpen}
            aria-controls={historyBodyId}
            onClick={() => setHistoryOpen(!historyOpen)}
            title={historyOpen ? "收起运行历史记录" : "展开运行历史记录"}
            className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left"
          >
            <span className="min-w-0 flex-1">
              <span className="gab-eyebrow block">Run History</span>
              <span className="mt-1 flex flex-wrap items-center gap-1.5 text-sm font-medium text-ink-primary">
                <Activity className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                运行历史记录
                <span className="optical-tabular rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-ink-muted">
                  {history.length} 条记录
                </span>
              </span>
            </span>
            <ChevronDown
              className={`mt-1 h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
                historyOpen ? "" : "-rotate-90"
              }`}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            onClick={() => {
              void refreshState?.();
            }}
            aria-label="刷新历史记录"
            title="刷新历史记录"
            className="optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </header>

        <OpticalCollapse open={historyOpen}>
          <div id={historyBodyId} className="pt-3">
            <div className="overflow-x-auto gab-scroll-thin rounded-xl bg-surface-1/60">
              <table className="optical-table w-full min-w-[720px] border-collapse text-left text-xs">
                <thead className="bg-surface-2/60 text-[11px] font-medium tracking-wider text-text-muted">
                  <tr>
                    <th scope="col" className="px-3 py-2.5">
                      脚本工具
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      启动时间
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      结束时间
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      耗时
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      命令 / 参数
                    </th>
                    <th scope="col" className="px-3 py-2.5">
                      状态
                    </th>
                    <th
                      scope="col"
                      className="w-8 px-2 py-2.5"
                      aria-label="日志"
                    />
                  </tr>
                </thead>
                <tbody>
                  {visibleHistory.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-3 py-6 text-center text-xs text-ink-muted"
                      >
                        暂无运行记录，可点击顶部【一键启动日常序列】。
                      </td>
                    </tr>
                  ) : (
                    visibleHistory.map((record) => {
                      const tool = record.tool_id
                        ? toolMap.get(record.tool_id)
                        : undefined;
                      const avatarTool =
                        tool ??
                        (record.tool_id
                          ? { id: record.tool_id, name: record.tool_name }
                          : null);
                      const revision =
                        (record.tool_id
                          ? toolIconRevisions?.[record.tool_id]
                          : undefined) ??
                        globalToolIconRevision ??
                        0;
                      const statusMeta = historyStatusMeta(record);
                      const commandLine = historyCommandLine(record);
                      return (
                        <tr
                          key={record.run_id}
                          onClick={() => setSelectedHistory(record)}
                          tabIndex={0}
                          role="button"
                          aria-label={`查看 ${record.tool_name || record.tool_id || "未知任务"} 运行日志`}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              setSelectedHistory(record);
                            }
                          }}
                          className="group cursor-pointer border-t border-divider/60 focus-visible:outline-none focus-visible:bg-surface-hover"
                        >
                          <td className="px-3 py-2.5 align-middle">
                            <div className="flex min-w-0 items-center gap-2">
                              <ToolAvatar
                                tool={avatarTool}
                                size={24}
                                revision={revision}
                              />
                              <span
                                className="truncate text-xs font-medium text-ink-primary"
                                title={record.tool_name || record.tool_id || "未知任务"}
                              >
                                {record.tool_name || record.tool_id || "未知任务"}
                              </span>
                            </div>
                          </td>
                          <td className="optical-tabular whitespace-nowrap px-3 py-2.5 align-middle font-mono text-[11px] tabular-nums text-ink-secondary">
                            {record.start_time || "-"}
                          </td>
                          <td className="optical-tabular whitespace-nowrap px-3 py-2.5 align-middle font-mono text-[11px] tabular-nums text-ink-secondary">
                            {record.end_time || "-"}
                          </td>
                          <td className="optical-tabular whitespace-nowrap px-3 py-2.5 align-middle font-mono text-[11px] tabular-nums text-ink-secondary">
                            {formatHistoryDuration(record.duration_seconds)}
                          </td>
                          <td className="px-3 py-2.5 align-middle">
                            <code
                              className="block max-w-[220px] truncate rounded-opt-sm bg-surface-3 px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary"
                              title={commandLine || undefined}
                            >
                              {commandLine || "-"}
                            </code>
                          </td>
                          <td className="px-3 py-2.5 align-middle">
                            <span
                              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium ${statusMeta.text}`}
                            >
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusMeta.dot}`}
                                aria-hidden="true"
                              />
                              {statusMeta.label}
                            </span>
                          </td>
                          <td className="w-8 px-2 py-2.5 align-middle">
                            <ChevronRight
                              className="h-3.5 w-3.5 text-text-muted/60 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-text-primary"
                              aria-hidden="true"
                            />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </OpticalCollapse>
      </section>

      <HistoryLogDrawer
        record={selectedHistory}
        onClose={() => setSelectedHistory(null)}
      />
    </div>
  );
}

export default DashboardView;
