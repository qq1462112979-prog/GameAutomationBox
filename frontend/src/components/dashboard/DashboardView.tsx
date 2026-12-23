import { useId, useMemo, useState } from "react";
import type { ReactNode } from "react";
import {
  CalendarClock,
  ChevronRight,
  History,
  Play,
  RefreshCw,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import type { NavView, RunHistoryRecord } from "../../api/types.js";
import { ToolAvatar } from "../../lib/icons.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { useGabStore } from "../../store/realtimeStore.js";
import { HistoryLogDrawer } from "../diagnostics/HistoryLogDrawer.js";
import { SectionHeader } from "../common/SectionHeader.js";
import { PipelineSection } from "./PipelineSection.js";
import { SchedulesSection } from "./SchedulesSection.js";

export interface DashboardViewProps {
  onNavigate?: (view: NavView) => void;
}

type MetricTone = "blue" | "green" | "info" | "danger";

const METRIC_TONE_CLASS: Record<MetricTone, string> = {
  blue: "bg-[var(--gab-primary-soft)] text-[var(--gab-primary)]",
  green: "bg-[var(--gab-success-soft)] text-[var(--gab-success-fg)]",
  info: "bg-[var(--gab-info-soft)] text-[var(--gab-info)]",
  danger: "bg-[var(--gab-danger-soft)] text-[var(--gab-danger-fg)]",
};

interface MetricTileProps {
  label: string;
  value: string;
  subtitle: string;
  icon: ReactNode;
  tone?: MetricTone;
  action?: ReactNode;
  onClick?: () => void;
  ariaLabel?: string;
  title?: string;
  valueTone?: "default" | "danger";
}

function MetricTile({
  label,
  value,
  subtitle,
  icon,
  tone = "blue",
  action,
  onClick,
  ariaLabel,
  title,
  valueTone = "default",
}: MetricTileProps) {
  const valueClass =
    valueTone === "danger"
      ? "text-[var(--gab-danger-fg)]"
      : "text-ink-primary";
  const cardClass =
    "gab-card min-w-0 p-4 text-left transition-colors duration-150 hover:border-[var(--gab-border-hover)]! focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gab-primary)]";
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-xs text-ink-muted">{label}</p>
          <p
            className={`optical-tabular mt-1 truncate text-[26px] font-semibold tabular-nums leading-8 ${valueClass}`}
          >
            {value}
          </p>
        </div>
        <span
          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] ${METRIC_TONE_CLASS[tone]}`}
          aria-hidden="true"
        >
          {icon}
        </span>
      </div>
      <p className="mt-1 break-words text-xs leading-5 text-ink-muted">
        {subtitle}
      </p>
      {action ? <div className="mt-2 flex items-center">{action}</div> : null}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel ?? label}
        title={title ?? ariaLabel ?? label}
        className={`${cardClass} cursor-pointer`}
      >
        {body}
      </button>
    );
  }

  return <div className={cardClass}>{body}</div>;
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
  badge: string;
}

function historyStatusMeta(record: RunHistoryRecord): HistoryStatusMeta {
  const status = (record.status || "").toLowerCase();
  if (status === "completed" || status === "success" || status === "done") {
    return { label: "正常完成 (0)", badge: "gab-badge-green" };
  }
  if (status === "running" || status === "started") {
    return { label: "运行中", badge: "gab-badge-blue" };
  }
  if (status === "stuck") {
    return { label: "卡死拦截", badge: "gab-badge-red" };
  }
  if (status === "failed" || status === "error") {
    const code = record.exit_code;
    return {
      label:
        typeof code === "number" && Number.isFinite(code)
          ? `异常 (${code})`
          : "异常",
      badge: "gab-badge-red",
    };
  }
  if (status === "terminated" || status === "cancelled" || status === "aborted") {
    return { label: "手动终止", badge: "gab-badge-gray" };
  }
  return {
    label: record.status || "未知",
    badge: "gab-badge-gray",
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
  const queueBadgeClass = queueRunning
    ? waitSeconds > 0
      ? "gab-badge-amber"
      : "gab-badge-blue"
    : "gab-badge-gray";
  const queueStatusDot = queueRunning
    ? waitSeconds > 0
      ? "bg-status-warning"
      : "bg-status-info"
    : "bg-ink-muted";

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
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-base font-semibold tracking-tight text-ink-primary sm:text-lg">
            运行总览
          </h1>
          <p className="mt-1 text-[13px] text-ink-secondary">
            自动化流水线、定时计划与最近运行记录一览
          </p>
        </div>
        <span
          data-testid="dashboard-queue-status"
          title={
            queueRunning && waitSeconds > 0
              ? `步间等待 (${waitSeconds}s)`
              : queueStatusLabel
          }
          className={`gab-badge ${queueBadgeClass}`}
        >
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${queueStatusDot}`}
            aria-hidden="true"
          />
          {queueStatusLabel}
        </span>
      </header>

      <section
        aria-label="关键指标"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        <MetricTile
          label="已纳管工具"
          value={String(toolCount)}
          subtitle={`${gameCount} 个游戏`}
          icon={<Terminal className="h-[18px] w-[18px]" aria-hidden="true" />}
          tone="blue"
          action={
            toolCount === 0 ? (
              <button
                type="button"
                onClick={() => onNavigate?.("tools")}
                className="gab-btn gab-btn-blue-outline gab-btn-sm whitespace-nowrap"
              >
                前往脚本库
              </button>
            ) : undefined
          }
        />
        <MetricTile
          label="运行中任务"
          value={String(runningCount)}
          subtitle={
            queueRunning
              ? activeQueue?.name || queueState.queue_name || "任务执行中"
              : "当前无任务运行"
          }
          icon={<Play className="h-[18px] w-[18px]" aria-hidden="true" />}
          tone="green"
        />
        <MetricTile
          label="启用中的计划"
          value={`${enabledSchedules} / ${totalSchedules}`}
          subtitle={`${windowsSynced} 个已同步 Windows`}
          icon={
            <CalendarClock className="h-[18px] w-[18px]" aria-hidden="true" />
          }
          tone="info"
        />
        <MetricTile
          label="累计拦截异常"
          value={String(anomalyCount)}
          subtitle={anomalyCount > 0 ? "点击查看诊断" : "运行平稳"}
          icon={<ShieldAlert className="h-[18px] w-[18px]" aria-hidden="true" />}
          tone="danger"
          valueTone={anomalyCount > 0 ? "danger" : "default"}
          onClick={() => focusRightSection?.("diagnostics")}
          ariaLabel="累计拦截异常"
          title="查看异常诊断"
        />
      </section>

      <PipelineSection />
      <SchedulesSection />

      <section className="gab-card overflow-hidden" aria-label="运行历史记录">
        <SectionHeader
          collapsible
          open={historyOpen}
          onToggle={() => setHistoryOpen(!historyOpen)}
          icon={<History className="h-4 w-4" />}
          title="运行历史记录"
          ariaLabel={historyOpen ? "收起运行历史记录" : "展开运行历史记录"}
          badge={
            <span className="gab-badge gab-badge-gray optical-tabular font-mono tabular-nums">
              {history.length} 条记录
            </span>
          }
          actions={
            <button
              type="button"
              onClick={() => {
                void refreshState?.();
              }}
              aria-label="刷新历史记录"
              title="刷新历史记录"
              className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          }
        />

        <OpticalCollapse open={historyOpen}>
          <div id={historyBodyId} className="px-4 pb-4">
            <div className="overflow-x-auto gab-scroll-thin">
              <table className="optical-table w-full min-w-[720px] border-collapse text-left">
                <thead className="text-xs font-medium text-ink-secondary">
                  <tr className="border-b border-divider">
                    <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
                      脚本工具
                    </th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
                      启动时间
                    </th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
                      结束时间
                    </th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
                      耗时
                    </th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
                      命令 / 参数
                    </th>
                    <th scope="col" className="whitespace-nowrap px-3 py-2.5 font-medium">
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
                        className="px-3 py-8 text-center text-xs text-ink-muted"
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
                            className="group cursor-pointer transition-colors duration-150 hover:bg-surface-3/70 focus-visible:outline-none focus-visible:bg-surface-3/70"
                          >
                            <td className="px-3 py-2.5 align-middle">
                              <div className="flex min-w-0 items-center gap-2">
                                <ToolAvatar
                                  tool={avatarTool}
                                  size={24}
                                  revision={revision}
                                />
                                <span
                                  className="truncate text-[13px] font-medium text-ink-primary"
                                  title={record.tool_name || record.tool_id || "未知任务"}
                                >
                                  {record.tool_name || record.tool_id || "未知任务"}
                                </span>
                              </div>
                            </td>
                            <td className="optical-tabular whitespace-nowrap px-3 py-2.5 align-middle font-mono text-xs tabular-nums text-ink-secondary">
                              {record.start_time || "-"}
                            </td>
                            <td className="optical-tabular whitespace-nowrap px-3 py-2.5 align-middle font-mono text-xs tabular-nums text-ink-secondary">
                              {record.end_time || "-"}
                            </td>
                            <td className="optical-tabular whitespace-nowrap px-3 py-2.5 align-middle font-mono text-xs tabular-nums text-ink-secondary">
                              {formatHistoryDuration(record.duration_seconds)}
                            </td>
                            <td className="px-3 py-2.5 align-middle">
                              <code
                                className="block max-w-[220px] truncate rounded-opt-sm bg-surface-3 px-1.5 py-0.5 font-mono text-xs text-ink-secondary"
                                title={commandLine || undefined}
                              >
                                {commandLine || "-"}
                              </code>
                            </td>
                            <td className="px-3 py-2.5 align-middle">
                              <span
                                className={`gab-badge ${statusMeta.badge}`}
                              >
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-current"
                                  aria-hidden="true"
                                />
                                {statusMeta.label}
                              </span>
                            </td>
                            <td className="w-8 px-2 py-2.5 align-middle">
                              <ChevronRight
                                className="h-3.5 w-3.5 text-ink-muted transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink-primary"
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
