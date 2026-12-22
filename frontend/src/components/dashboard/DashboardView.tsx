import type { ReactNode } from "react";
import type { NavView } from "../../api/types.js";
import { useGabStore } from "../../store/realtimeStore.js";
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
}

function MetricTile({ label, value, subtitle, action }: MetricTileProps) {
  return (
    <div className="min-w-0 rounded-xl bg-surface-2 px-3.5 py-3">
      <p className="gab-eyebrow">{label}</p>
      <p className="optical-tabular mt-1 truncate font-mono text-lg font-medium text-ink-primary">
        {value}
      </p>
      <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <p className="min-w-0 truncate text-[11px] text-ink-subtle">
          {subtitle}
        </p>
        {action}
      </div>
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

/**
 * Dashboard main view: compact Z1 KPI strip above the borderless Z1 pipeline
 * and schedules sections, all driven by the live realtime store.
 */
export function DashboardView({ onNavigate }: DashboardViewProps) {
  const { state, stateLoaded } = useGabStore();

  const queues = state.config?.queues ?? [];
  const queueState = state.queue_state ?? { running: false };
  const queueRunning = Boolean(queueState.running);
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

  const runningCount = Object.keys(state?.running_tools ?? {}).length;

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
          <span className="shrink-0 whitespace-nowrap font-mono text-[11px] text-ink-subtle">
            {stateLoaded ? "已同步 /api/state" : "等待首次同步"}
          </span>
        </header>

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <MetricTile
            label="运行中任务"
            value={String(runningCount)}
            subtitle={queueRunning ? "队列运行中" : "空闲待命"}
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
        </div>
      </section>

      <PipelineSection />
      <SchedulesSection />
    </div>
  );
}

export default DashboardView;
