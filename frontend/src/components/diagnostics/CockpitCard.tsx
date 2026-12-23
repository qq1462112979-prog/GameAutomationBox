import { Activity, ChevronDown, Square } from "lucide-react";
import {
  useCallback,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  ApiError,
  stopActiveQueue,
  stopActiveSchedule,
  stopToolTask,
  stopToolWebService,
} from "../../api/client.js";
import type {
  QueueState,
  RunningToolSnapshot,
  ScheduleState,
} from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import type { ConfirmRequest } from "./DiagnosticsRail.js";

export interface CockpitCardProps {
  onRequestConfirm: (request: ConfirmRequest) => void;
}

type SignalTone = "default" | "ok" | "warn" | "err";
type TagTone = "info" | "warn" | "active" | "service" | "danger" | "muted";

interface GameSignal {
  label: string;
  tone: SignalTone;
  dot: boolean;
}

interface HeaderStatusTag {
  label: string;
  className: string;
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.status > 0
      ? `${fallback} (${error.status}): ${error.message}`
      : `${fallback}: ${error.message}`;
  }
  if (error instanceof Error) {
    return `${fallback}: ${error.message}`;
  }
  return fallback;
}

function signalToneClass(tone: SignalTone): string {
  if (tone === "ok") return "text-status-success";
  if (tone === "warn") return "text-status-warning";
  if (tone === "err") return "text-status-danger";
  return "text-ink-secondary";
}

function SignalPill({
  tone = "default",
  title,
  children,
}: {
  tone?: SignalTone;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={`inline-flex max-w-full items-center gap-1 truncate rounded-full bg-surface-3 px-2 py-0.5 font-mono text-[10px] ring-1 ring-divider/50 ${signalToneClass(tone)}`}
    >
      {children}
    </span>
  );
}

function tagClass(tone: TagTone): string {
  const toneClass =
    tone === "info"
      ? "text-accent-fg"
      : tone === "warn"
        ? "text-status-warning"
        : tone === "active"
          ? "text-status-success"
          : tone === "service"
            ? "text-status-info"
            : tone === "danger"
              ? "text-status-danger"
              : "text-ink-muted";
  return `inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-3 px-2 py-0.5 font-mono text-[10px] font-medium ring-1 ring-divider/50 ${toneClass}`;
}

function meterToneClass(percent: number): string {
  if (percent >= 85) return "bg-status-danger";
  if (percent >= 65) return "bg-status-warning";
  return "bg-status-info";
}

function percentOf(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((value / max) * 100)));
}

function MeterRow({
  label,
  valueText,
  percent,
  toneClass = "bg-status-info",
}: {
  label: string;
  valueText: string;
  percent?: number;
  toneClass?: string;
}) {
  const hasBar = typeof percent === "number";
  const clamped = hasBar ? Math.min(100, Math.max(0, percent)) : 0;
  return (
    <div className="mt-2 flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-ink-muted">
        <span>{label}</span>
        <span className="optical-tabular text-ink-secondary">{valueText}</span>
      </div>
      {hasBar ? (
        <div
          className="h-1 w-full overflow-hidden rounded-full bg-canvas"
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={clamped}
        >
          <div
            className={`h-full rounded-full transition-[width] duration-300 ${toneClass}`}
            style={{ width: `${clamped}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}

function gameSignal(tool: RunningToolSnapshot): GameSignal {
  const raw = (tool.game_status_label || "").trim();
  if (tool.game_crashed || raw === "已崩溃") {
    return { label: raw || "游戏异常", tone: "err", dot: true };
  }
  if (raw === "重启/重连中" || raw === "收尾确认中" || raw === "未启动") {
    return { label: raw, tone: "warn", dot: true };
  }
  if (
    tool.game_alive === true ||
    raw === "已完成" ||
    raw === "收尾中" ||
    raw === "在线"
  ) {
    return { label: raw || "游戏在线", tone: "ok", dot: true };
  }
  if (tool.game_alive === false || raw === "离线") {
    return { label: raw || "游戏离线", tone: "err", dot: true };
  }
  return { label: raw || "未绑", tone: "default", dot: false };
}

function GameSignalPill({ tool }: { tool: RunningToolSnapshot }) {
  const signal = gameSignal(tool);
  return (
    <SignalPill tone={signal.tone}>
      {signal.dot ? <span aria-hidden="true">●</span> : null}
      <span className="truncate">
        {signal.tone === "default" ? `游戏: ${signal.label}` : signal.label}
      </span>
    </SignalPill>
  );
}

function serviceKindLabel(tool: RunningToolSnapshot): string {
  if (typeof tool.web_port === "number" && tool.web_port > 0) return "Web服务";
  const mode = (tool.mode_label || "").toLowerCase();
  if (mode.includes("web") || mode.includes("网页")) return "Web服务";
  return "后台服务";
}

function headerStatusTag(
  taskCount: number,
  serviceCount: number,
  queueRunning: boolean,
  scheduleCount: number
): HeaderStatusTag {
  if (taskCount > 0) {
    return { label: "任务运行中", className: "text-status-success" };
  }
  if (serviceCount > 0) {
    return { label: "后台服务", className: "text-status-info" };
  }
  if (queueRunning) {
    return { label: "队列等待", className: "text-accent-fg" };
  }
  if (scheduleCount > 0) {
    return { label: "计划执行", className: "text-accent-fg" };
  }
  return { label: "空闲待命", className: "text-ink-muted" };
}

export function CockpitCard({ onRequestConfirm }: CockpitCardProps) {
  const { state, refreshState } = useGabStore();
  const toast = useGabToast();
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [open, setOpen] = useCollapseMemory("cockpit", true);
  const toggleOpen = useCallback(() => setOpen((prev) => !prev), [setOpen]);
  const handleHeaderKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggleOpen();
      }
    },
    [toggleOpen]
  );

  const runningTools = Object.values(state.running_tools ?? {});
  const taskTools = runningTools.filter((tool) => tool.run_kind !== "service");
  const serviceTools = runningTools.filter((tool) => tool.run_kind === "service");
  const queue: QueueState = state.queue_state ?? { running: false };
  const activeSchedules = Object.values(state.schedule_states ?? {}).filter(
    (schedule) => schedule.running !== false
  );
  const isEmpty =
    runningTools.length === 0 && !queue.running && activeSchedules.length === 0;
  const statusTag = headerStatusTag(
    taskTools.length,
    serviceTools.length,
    Boolean(queue.running),
    activeSchedules.length
  );

  // Legacy parity: queue/schedule cards only render when no tool card exists.
  const showQueueCard = Boolean(queue.running) && runningTools.length === 0;
  const showScheduleCards =
    !queue.running && runningTools.length === 0 && activeSchedules.length > 0;

  const reportFailure = useCallback(
    (title: string, error: unknown) => {
      toast({
        type: "error",
        title,
        description: describeError(error, "操作未完成"),
      });
    },
    [toast]
  );

  const requestStopTool = useCallback(
    (tool: RunningToolSnapshot) => {
      const name = tool.tool_name || tool.tool_id;
      onRequestConfirm({
        title: `停止任务 ${name}？`,
        message:
          "将终止正在运行的任务并结束其关联的游戏进程，未保存的进度可能丢失。",
        confirmText: "停止任务",
        isDanger: true,
        onConfirm: async () => {
          setPendingKey(`tool:${tool.tool_id}`);
          try {
            const res = await stopToolTask(tool.tool_id, true);
            if (res.success === false) {
              toast({
                type: "error",
                title: "停止任务失败",
                description: res.error || res.message || name,
              });
            } else {
              toast({ type: "success", title: "已请求停止任务", description: name });
            }
            await refreshState();
          } catch (error) {
            reportFailure("停止任务失败", error);
          } finally {
            setPendingKey(null);
          }
        },
      });
    },
    [onRequestConfirm, refreshState, reportFailure, toast]
  );

  const requestStopService = useCallback(
    (tool: RunningToolSnapshot) => {
      const name = tool.tool_name || tool.tool_id;
      onRequestConfirm({
        title: `停止服务 ${name}？`,
        message: "将停止托管中的后台服务并释放其监听端口，正在使用该服务的页面将无法访问。",
        confirmText: "停止服务",
        isDanger: true,
        onConfirm: async () => {
          setPendingKey(`service:${tool.tool_id}`);
          try {
            const res = await stopToolWebService(tool.tool_id);
            if (res.success === false) {
              toast({
                type: "error",
                title: "停止服务失败",
                description: res.error || res.message || name,
              });
            } else {
              toast({ type: "success", title: "已请求停止服务", description: name });
            }
            await refreshState();
          } catch (error) {
            reportFailure("停止服务失败", error);
          } finally {
            setPendingKey(null);
          }
        },
      });
    },
    [onRequestConfirm, refreshState, reportFailure, toast]
  );

  const requestStopQueue = useCallback(() => {
    const name = queue.queue_name || "当前队列";
    onRequestConfirm({
      title: `停止队列 ${name}？`,
      message: "将中止当前队列的后续步骤，正在执行的子任务也会被终止。",
      confirmText: "停止队列",
      isDanger: true,
      onConfirm: async () => {
        setPendingKey("queue");
        try {
          const res = await stopActiveQueue();
          if (res.success === false) {
            toast({
              type: "error",
              title: "停止队列失败",
              description: res.error || res.message || name,
            });
          } else {
            toast({ type: "success", title: "已请求停止队列", description: name });
          }
          await refreshState();
        } catch (error) {
          reportFailure("停止队列失败", error);
        } finally {
          setPendingKey(null);
        }
      },
    });
  }, [onRequestConfirm, queue.queue_name, refreshState, reportFailure, toast]);

  const requestStopSchedule = useCallback(
    (schedule: ScheduleState) => {
      const name = schedule.schedule_name || schedule.schedule_id;
      onRequestConfirm({
        title: `停止计划任务 ${name}？`,
        message: "将中止本次定时调度执行，后续触发不受影响。",
        confirmText: "停止调度",
        isDanger: true,
        onConfirm: async () => {
          setPendingKey(`schedule:${schedule.schedule_id}`);
          try {
            const res = await stopActiveSchedule(schedule.schedule_id);
            if (res.success === false) {
              toast({
                type: "error",
                title: "停止调度失败",
                description: res.error || res.message || name,
              });
            } else {
              toast({ type: "success", title: "已请求停止调度", description: name });
            }
            await refreshState();
          } catch (error) {
            reportFailure("停止调度失败", error);
          } finally {
            setPendingKey(null);
          }
        },
      });
    },
    [onRequestConfirm, refreshState, reportFailure, toast]
  );

  const waitRem = Number(queue.wait_remaining_seconds ?? 0);
  const waitTotal = Number(queue.wait_total_seconds ?? 0);
  const waitPct =
    waitTotal > 0
      ? Math.min(100, Math.max(0, Math.round(((waitTotal - waitRem) / waitTotal) * 100)))
      : 0;
  const stepNo = (queue.current_step_index ?? 0) + 1;
  const totalSteps = queue.total_steps || 1;
  const waitDesc =
    waitRem > 0
      ? `步间等待 ${waitRem}s · 下一项: ${queue.next_tool_name || "下一步"}`
      : `正在切换序列步骤 (${stepNo}/${totalSteps})...`;

  return (
    <section className="overflow-hidden rounded-xl bg-surface-2" aria-label="运行驾驶舱">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={toggleOpen}
        onKeyDown={handleHeaderKeyDown}
        className="flex w-full cursor-pointer select-none items-center justify-between gap-2 px-3.5 py-2.5 transition-colors hover:bg-surface-3/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-status-success/50"
      >
        <div className="flex min-w-0 items-center gap-2">
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
              open ? "rotate-0" : "-rotate-90"
            }`}
            aria-hidden="true"
          />
          <Activity className="h-[15px] w-[15px] shrink-0 text-ink-muted" aria-hidden="true" />
          <h2 className="truncate text-sm font-semibold text-ink-primary">运行驾驶舱</h2>
          <span
            className={`optical-tabular inline-flex shrink-0 items-center gap-1.5 rounded-full bg-surface-3 px-2 py-0.5 font-mono text-[10px] font-medium ${statusTag.className}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isEmpty ? "bg-ink-subtle" : "bg-status-info"
              }`}
              aria-hidden="true"
            />
            {statusTag.label}
          </span>
        </div>
      </div>

      <OpticalCollapse open={open}>
        <div className="px-3 pb-3 pt-1">
          {isEmpty ? (
            <p className="rounded-xl bg-surface-3/60 px-3 py-4 text-center text-xs text-ink-muted">
              当前空闲，无运行中任务
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {showQueueCard ? (
                <div className="rounded-xl bg-surface-3 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span
                          className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-status-info"
                          aria-hidden="true"
                        />
                        <span className="truncate text-xs font-medium text-ink-primary">
                          {queue.queue_name || "任务序列"}
                        </span>
                        <span className={tagClass("info")}>步间缓冲</span>
                      </div>
                      {queue.schedule_name ? (
                        <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-[10px] text-accent-fg">
                          <span className="inline-flex shrink-0 items-center rounded-full bg-accent-bg px-2 py-0.5 font-mono">
                            定时计划
                          </span>
                          <span className="truncate" title={queue.schedule_name}>
                            来源: 定时计划 · {queue.schedule_name}
                          </span>
                        </div>
                      ) : null}
                      <p className="mt-1 text-[11px] leading-4 text-ink-secondary">
                        {waitDesc}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={requestStopQueue}
                      disabled={pendingKey === "queue"}
                      className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                      aria-label="停止当前队列"
                    >
                      <Square className="h-3 w-3" aria-hidden="true" />
                      终止
                    </button>
                  </div>
                  {waitTotal > 0 ? (
                    <MeterRow
                      label="缓冲倒计时"
                      valueText={`${waitRem}s / ${waitTotal}s`}
                      percent={waitPct}
                      toneClass="bg-status-info"
                    />
                  ) : null}
                </div>
              ) : null}

              {showScheduleCards
                ? activeSchedules.map((schedule) => {
                    const label = schedule.schedule_name || schedule.schedule_id;
                    const stopping = pendingKey === `schedule:${schedule.schedule_id}`;
                    return (
                      <div key={`schedule-${schedule.schedule_id}`} className="rounded-xl bg-surface-3 p-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span
                                className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-status-info"
                                aria-hidden="true"
                              />
                              <span className="truncate text-xs font-medium text-ink-primary">
                                {schedule.schedule_name || "定时计划"}
                              </span>
                              <span className={tagClass("info")}>
                                {schedule.phase_label || "执行中"}
                              </span>
                            </div>
                            <p className="mt-1 text-[11px] leading-4 text-ink-secondary">
                              目标: {schedule.current_tool_name || "计划收尾阶段"} · 启动于{" "}
                              {schedule.started_at || "-"}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => requestStopSchedule(schedule)}
                            disabled={stopping}
                            className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                            aria-label={`停止计划任务 ${label}`}
                          >
                            <Square className="h-3 w-3" aria-hidden="true" />
                            中止
                          </button>
                        </div>
                      </div>
                    );
                  })
                : null}

              {runningTools.map((tool) => {
                const label = tool.tool_name || tool.tool_id;
                const elapsed = Number(tool.elapsed_seconds ?? 0);

                if (tool.run_kind === "service") {
                  const stopping = pendingKey === `service:${tool.tool_id}`;
                  const serviceLabel = serviceKindLabel(tool);
                  return (
                    <div key={`service-${tool.tool_id}`} className="rounded-xl bg-surface-3 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <span className="truncate text-xs font-medium text-ink-primary">
                              {label}
                            </span>
                            <span className={tagClass("service")}>{serviceLabel}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => requestStopService(tool)}
                          disabled={stopping}
                          className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                          aria-label={`停止服务 ${label}`}
                        >
                          <Square className="h-3 w-3" aria-hidden="true" />
                          停止服务
                        </button>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {typeof tool.web_port === "number" && tool.web_port > 0 ? (
                          <SignalPill tone="ok">● 端口 :{tool.web_port}</SignalPill>
                        ) : null}
                        <SignalPill>日志: {tool.log_channel_mode || "仅控制台"}</SignalPill>
                        <SignalPill>
                          PID: {typeof tool.pid === "number" ? tool.pid : "-"}
                        </SignalPill>
                      </div>
                      <MeterRow label="服务已运行" valueText={formatDuration(elapsed)} />
                    </div>
                  );
                }

                const stopping = pendingKey === `tool:${tool.tool_id}`;
                const idle = Number(tool.idle_seconds ?? 0);
                const maxDur = Number(tool.max_duration_seconds ?? 0);
                const maxIdle = Number(tool.log_idle_limit_seconds ?? 0);
                const durPct = percentOf(elapsed, maxDur);
                const idlePct = percentOf(idle, maxIdle);
                const retry =
                  typeof tool.max_attempts === "number" && tool.max_attempts > 1
                    ? `第 ${tool.attempt ?? 1}/${tool.max_attempts} 轮`
                    : null;
                const phaseTone: TagTone =
                  tool.phase === "preparing"
                    ? "info"
                    : tool.phase === "finishing"
                      ? "warn"
                      : "active";
                const showSource =
                  Boolean(tool.source_label) && tool.trigger_source !== "manual";

                return (
                  <div key={`tool-${tool.tool_id}`} className="rounded-xl bg-surface-3 p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-ink-primary">
                            {label}
                          </span>
                          <span className={tagClass(phaseTone)}>
                            {tool.mode_label || "直连"}
                          </span>
                          {retry ? <span className={tagClass("info")}>{retry}</span> : null}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => requestStopTool(tool)}
                        disabled={stopping}
                        className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                        aria-label={`停止任务 ${label}`}
                      >
                        <Square className="h-3 w-3" aria-hidden="true" />
                        终止
                      </button>
                    </div>

                    {showSource ? (
                      <div
                        className="mt-1.5 inline-flex max-w-full items-center gap-1 truncate rounded-opt-sm bg-accent-bg px-2 py-0.5 text-[10px] text-accent-fg"
                        title={tool.source_label}
                      >
                        来源: {tool.source_label}
                      </div>
                    ) : null}
                    {tool.target_label ? (
                      <div
                        className="mt-1.5 truncate text-[11px] leading-4 text-ink-secondary"
                        title={tool.target_label}
                      >
                        目标: {tool.target_label}
                      </div>
                    ) : null}

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <GameSignalPill tool={tool} />
                      <SignalPill>日志: {tool.log_channel_mode || "仅控制台"}</SignalPill>
                      <SignalPill>
                        PID: {typeof tool.pid === "number" ? tool.pid : "-"}
                      </SignalPill>
                    </div>

                    {maxDur > 0 ? (
                      <MeterRow
                        label="总耗时"
                        valueText={`${formatDuration(elapsed)} / ${formatDuration(maxDur)}`}
                        percent={durPct}
                        toneClass={meterToneClass(durPct)}
                      />
                    ) : (
                      <MeterRow label="已运行" valueText={formatDuration(elapsed)} />
                    )}
                    {maxIdle > 0 ? (
                      <MeterRow
                        label="日志静默"
                        valueText={`${formatDuration(idle)} / ${formatDuration(maxIdle)}`}
                        percent={idlePct}
                        toneClass={meterToneClass(idlePct)}
                      />
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </OpticalCollapse>
    </section>
  );
}
