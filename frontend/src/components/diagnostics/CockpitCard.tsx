import { Activity, Square } from "lucide-react";
import {
  useCallback,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  stopActiveQueue,
  stopActiveSchedule,
  stopProcess,
  stopProcessWebService,
} from "../../api/client.js";
import type { RunningToolSnapshot, ScheduleState } from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import {
  runtimeStore,
  useLiveToolDelta,
  useQueueState,
  useRuntimeSelector,
  useToolStates,
} from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, GabCollapsible, type GabBadgeTone } from "../ui/index.js";

type SignalTone = "default" | "ok" | "warn" | "err";
type TagTone = "info" | "warn" | "active" | "service" | "danger" | "muted";

interface GameSignal {
  label: string;
  tone: SignalTone;
  dot: boolean;
}

function signalTone(tone: SignalTone): GabBadgeTone {
  if (tone === "ok") return "success";
  if (tone === "warn") return "warning";
  if (tone === "err") return "danger";
  return "neutral";
}

function SignalPill({
  tone = "default",
  title,
  dot = false,
  children,
}: {
  tone?: SignalTone;
  title?: string;
  dot?: boolean;
  children: ReactNode;
}) {
  return (
    <GabBadge
      tone={signalTone(tone)}
      size="sm"
      mono
      dot={dot}
      title={title}
      className="max-w-full truncate"
    >
      {children}
    </GabBadge>
  );
}

function tagTone(tone: TagTone): GabBadgeTone {
  if (tone === "info") return "running";
  if (tone === "warn") return "warning";
  if (tone === "active") return "success";
  if (tone === "service") return "running";
  if (tone === "danger") return "danger";
  return "neutral";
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
      <div className="flex items-center justify-between gap-2 font-mono text-xs text-ink-muted">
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

function serviceKindLabel(tool: RunningToolSnapshot): string {
  if (typeof tool.web_port === "number" && tool.web_port > 0) return "Web服务";
  const mode = (tool.mode_label || "").toLowerCase();
  if (mode.includes("web") || mode.includes("网页")) return "Web服务";
  return "后台服务";
}

function resolveHeaderStatus(
  taskCount: number,
  queueRunning: boolean,
  scheduleCount: number,
  serviceCount: number,
): { label: string; className: string; active: boolean } {
  if (taskCount > 0) {
    return { label: "任务运行中", className: "text-status-success", active: true };
  }
  if (queueRunning) {
    return { label: "队列等待", className: "text-accent-fg", active: true };
  }
  if (scheduleCount > 0) {
    return { label: "计划执行", className: "text-accent-fg", active: true };
  }
  if (serviceCount > 0) {
    return { label: `后台服务 (${serviceCount})`, className: "text-status-info", active: false };
  }
  return { label: "空闲待命", className: "text-ink-muted", active: false };
}

export function CockpitCard() {
  const toast = useToast();
  const confirm = useConfirm();
  const toolStates = useToolStates();
  const queue = useQueueState();
  const scheduleStates = useRuntimeSelector((s) => s.scheduleStates);

  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [open, setOpen] = useCollapseMemory("cockpit", true);

  const runningTools = useMemo(() => Object.values(toolStates), [toolStates]);
  // Gate task readiness strictly on actual task tools (exclude background service tools).
  const taskTools = useMemo(
    () => runningTools.filter((tool) => tool.run_kind !== "service"),
    [runningTools],
  );
  const serviceTools = useMemo(
    () => runningTools.filter((tool) => tool.run_kind === "service"),
    [runningTools],
  );
  const activeSchedules = useMemo(
    () =>
      Object.values(scheduleStates).filter(
        (schedule) => schedule.running !== false,
      ),
    [scheduleStates],
  );

  const hasTaskActivity =
    taskTools.length > 0 || Boolean(queue.running) || activeSchedules.length > 0;
  const isEmpty = !hasTaskActivity && serviceTools.length === 0;
  const statusTag = resolveHeaderStatus(
    taskTools.length,
    Boolean(queue.running),
    activeSchedules.length,
    serviceTools.length,
  );

  const handleStaleRuntime = useCallback(() => {
    void runtimeStore.refreshRuntime().catch(() => {});
  }, []);
  const liveDeltaSec = useLiveToolDelta(
    runningTools.length > 0,
    handleStaleRuntime,
  );

  // Queue & schedule cards gate on taskTools.length === 0 so background services never mask queue/schedule state.
  const showQueueCard = Boolean(queue.running) && taskTools.length === 0;
  const showScheduleCards =
    !queue.running && taskTools.length === 0 && activeSchedules.length > 0;

  const reportFailure = useCallback(
    (title: string, error: unknown) => {
      toast.push({
        tone: "error",
        title,
        description: describeError(error, "操作未完成"),
      });
    },
    [toast],
  );

  const requestStopTool = useCallback(
    (tool: RunningToolSnapshot) => {
      const name = tool.tool_name || tool.tool_id;
      void confirm({
        title: `停止任务 ${name}？`,
        description:
          "将终止正在运行的任务并结束其关联的游戏进程，未保存的进度可能丢失。",
        confirmLabel: "停止任务",
        tone: "danger",
        onConfirm: async () => {
          setPendingKey(`tool:${tool.tool_id}`);
          try {
            const res = await stopProcess(tool.tool_id, true);
            if (res.success === false) {
              toast.push({
                tone: "error",
                title: "停止任务失败",
                description: res.error || res.message || name,
              });
            } else {
              toast.push({
                tone: "success",
                title: "已请求停止任务",
                description: name,
              });
            }
            await runtimeStore.refreshRuntime();
          } catch (error) {
            reportFailure("停止任务失败", error);
          } finally {
            setPendingKey(null);
          }
        },
      });
    },
    [confirm, reportFailure, toast],
  );

  const requestStopService = useCallback(
    (tool: RunningToolSnapshot) => {
      const name = tool.tool_name || tool.tool_id;
      void confirm({
        title: `停止服务 ${name}？`,
        description:
          "将停止托管中的后台服务并释放其监听端口，正在使用该服务的页面将无法访问。",
        confirmLabel: "停止服务",
        tone: "danger",
        onConfirm: async () => {
          setPendingKey(`service:${tool.tool_id}`);
          try {
            const res = await stopProcessWebService(tool.tool_id);
            if (res.success === false) {
              toast.push({
                tone: "error",
                title: "停止服务失败",
                description: res.error || res.message || name,
              });
            } else {
              toast.push({
                tone: "success",
                title: "已请求停止服务",
                description: name,
              });
            }
            await runtimeStore.refreshRuntime();
          } catch (error) {
            reportFailure("停止服务失败", error);
          } finally {
            setPendingKey(null);
          }
        },
      });
    },
    [confirm, reportFailure, toast],
  );

  const requestStopQueue = useCallback(() => {
    const name = queue.queue_name || "当前队列";
    void confirm({
      title: `停止队列 ${name}？`,
      description: "将中止当前队列的后续步骤，正在执行的子任务也会被终止。",
      confirmLabel: "停止队列",
      tone: "danger",
      onConfirm: async () => {
        setPendingKey("queue");
        try {
          const res = await stopActiveQueue();
          if (res.success === false) {
            toast.push({
              tone: "error",
              title: "停止队列失败",
              description: res.error || res.message || name,
            });
          } else {
            toast.push({
              tone: "success",
              title: "已请求停止队列",
              description: name,
            });
          }
          await runtimeStore.refreshRuntime();
        } catch (error) {
          reportFailure("停止队列失败", error);
        } finally {
          setPendingKey(null);
        }
      },
    });
  }, [confirm, queue.queue_name, reportFailure, toast]);

  const requestStopSchedule = useCallback(
    (schedule: ScheduleState) => {
      const name = schedule.schedule_name || schedule.schedule_id;
      void confirm({
        title: `停止计划任务 ${name}？`,
        description: "将中止本次定时调度执行，后续触发不受影响。",
        confirmLabel: "停止调度",
        tone: "danger",
        onConfirm: async () => {
          setPendingKey(`schedule:${schedule.schedule_id}`);
          try {
            const res = await stopActiveSchedule(schedule.schedule_id);
            if (res.success === false) {
              toast.push({
                tone: "error",
                title: "停止调度失败",
                description: res.error || res.message || name,
              });
            } else {
              toast.push({
                tone: "success",
                title: "已请求停止调度",
                description: name,
              });
            }
            await runtimeStore.refreshRuntime();
          } catch (error) {
            reportFailure("停止调度失败", error);
          } finally {
            setPendingKey(null);
          }
        },
      });
    },
    [confirm, reportFailure, toast],
  );

  const waitRem = Number(queue.wait_remaining_seconds ?? 0);
  const waitTotal = Number(queue.wait_total_seconds ?? 0);
  const waitPct =
    waitTotal > 0
      ? Math.min(
          100,
          Math.max(0, Math.round(((waitTotal - waitRem) / waitTotal) * 100)),
        )
      : 0;
  const stepNo = (queue.current_step_index ?? 0) + 1;
  const totalSteps = queue.total_steps || 1;
  const waitDesc =
    waitRem > 0
      ? `步间等待 ${waitRem}s · 下一项: ${queue.next_tool_name || "下一步"}`
      : `正在切换序列步骤 (${stepNo}/${totalSteps})...`;

  const headerBadgeTone =
    taskTools.length > 0
      ? "success"
      : queue.running || activeSchedules.length > 0
        ? "running"
        : "neutral";

  const statusDotClass =
    headerBadgeTone === "success"
      ? "bg-status-success"
      : headerBadgeTone === "running"
        ? "bg-status-info animate-pulse"
        : "bg-ink-subtle/70";

  return (
    <GabCollapsible
      title="运行驾驶舱"
      icon={<Activity className="h-4 w-4" aria-hidden="true" />}
      ariaLabel="运行驾驶舱"
      surface="plain"
      open={open}
      onOpenChange={setOpen}
      meta={
        <span className="inline-flex items-center gap-1.5 optical-tabular font-mono">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDotClass}`}
            aria-hidden="true"
          />
          <span>{statusTag.label}</span>
        </span>
      }
      bodyClassName="pt-1.5"
    >
      <div className="pb-1">
        {isEmpty ? (
          <p className="py-2 text-center text-xs text-ink-muted">
            当前空闲，无运行中任务
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            {showQueueCard ? (
              <div className="optical-prism prism-hover prism-active gab-running-prism rounded-opt-md bg-surface-2 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span
                          className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-status-info"
                          aria-hidden="true"
                        />
                        <span className="truncate text-[13px] font-medium text-ink-primary">
                          {queue.queue_name || "任务序列"}
                        </span>
                        <GabBadge size="sm" mono tone={tagTone("info")}>
                          步间缓冲
                        </GabBadge>
                      </div>
                      {queue.schedule_name ? (
                        <div className="mt-1.5 flex min-w-0 items-center gap-1.5 text-xs text-accent-fg">
                          <GabBadge size="sm" mono tone="running">
                            定时计划
                          </GabBadge>
                          <span className="truncate" title={queue.schedule_name}>
                            来源: {queue.schedule_name}
                          </span>
                        </div>
                      ) : null}
                      <p className="mt-1 text-xs leading-5 text-ink-secondary">
                        {waitDesc}
                      </p>
                    </div>
                    <GabButton
                      variant="danger"
                      size="sm"
                      onClick={requestStopQueue}
                      disabled={pendingKey === "queue"}
                      aria-label="停止当前队列"
                    >
                      <Square className="h-3.5 w-3.5" aria-hidden="true" />
                      终止
                    </GabButton>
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
                    const stopping =
                      pendingKey === `schedule:${schedule.schedule_id}`;
                    return (
                      <div
                        key={`schedule-${schedule.schedule_id}`}
                        className="optical-prism prism-hover prism-active gab-running-prism rounded-opt-md bg-surface-2 p-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span
                                className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-status-info"
                                aria-hidden="true"
                              />
                              <span className="truncate text-[13px] font-medium text-ink-primary">
                                {schedule.schedule_name || "定时计划"}
                              </span>
                              <GabBadge size="sm" mono tone={tagTone("info")}>
                                {schedule.phase_label || "执行中"}
                              </GabBadge>
                            </div>
                            <p className="mt-1 text-xs leading-5 text-ink-secondary">
                              目标: {schedule.current_tool_name || "计划收尾阶段"}{" "}
                              · 启动于 {schedule.started_at || "-"}
                            </p>
                          </div>
                          <GabButton
                            variant="danger"
                            size="sm"
                            onClick={() => requestStopSchedule(schedule)}
                            disabled={stopping}
                            aria-label={`停止计划任务 ${label}`}
                          >
                            <Square className="h-3.5 w-3.5" aria-hidden="true" />
                            中止
                          </GabButton>
                        </div>
                      </div>
                    );
                  })
                : null}

              {taskTools.map((tool) => {
                const label = tool.tool_name || tool.tool_id;
                const stopping = pendingKey === `tool:${tool.tool_id}`;
                const elapsed = Number(tool.elapsed_seconds ?? 0) + liveDeltaSec;
                const idle = Number(tool.idle_seconds ?? 0) + liveDeltaSec;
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
                  Boolean(tool.source_label) &&
                  tool.trigger_source !== "manual";
                const signal = gameSignal(tool);

                return (
                  <div
                    key={`tool-${tool.tool_id}`}
                    className="optical-prism prism-hover prism-active gab-running-prism rounded-opt-md bg-surface-2 p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-ink-primary">
                          {label}
                        </span>
                        <GabBadge size="sm" mono tone={tagTone(phaseTone)}>
                          {tool.mode_label || "直连"}
                        </GabBadge>
                        {retry ? (
                          <GabBadge size="sm" mono tone={tagTone("info")}>
                            {retry}
                          </GabBadge>
                        ) : null}
                      </div>
                      <GabButton
                        variant="danger"
                        size="sm"
                        onClick={() => requestStopTool(tool)}
                        disabled={stopping}
                        aria-label={`停止任务 ${label}`}
                      >
                        <Square className="h-3.5 w-3.5" aria-hidden="true" />
                        终止
                      </GabButton>
                    </div>

                    {showSource ? (
                      <div className="mt-1.5 flex">
                        <GabBadge
                          size="sm"
                          tone="running"
                          title={tool.source_label}
                          className="max-w-full truncate"
                        >
                          来源: {tool.source_label}
                        </GabBadge>
                      </div>
                    ) : null}
                    {tool.target_label ? (
                      <div
                        className="mt-1 truncate text-xs leading-5 text-ink-secondary"
                        title={tool.target_label}
                      >
                        目标: {tool.target_label}
                      </div>
                    ) : null}

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <SignalPill tone={signal.tone} dot={signal.dot}>
                        <span className="truncate">
                          {signal.tone === "default"
                            ? `游戏: ${signal.label}`
                            : signal.label}
                        </span>
                      </SignalPill>
                      <SignalPill>
                        日志: {tool.log_channel_mode || "仅控制台"}
                      </SignalPill>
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
                      <MeterRow
                        label="已运行"
                        valueText={formatDuration(elapsed)}
                      />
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

              {serviceTools.map((tool) => {
                const label = tool.tool_name || tool.tool_id;
                const stopping = pendingKey === `service:${tool.tool_id}`;
                const elapsed = Number(tool.elapsed_seconds ?? 0) + liveDeltaSec;
                return (
                  <div
                    key={`service-${tool.tool_id}`}
                    className="optical-prism prism-hover rounded-opt-md bg-surface-2 p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[13px] font-medium text-ink-primary">
                          {label}
                        </span>
                        <GabBadge size="sm" mono tone={tagTone("service")}>
                          {serviceKindLabel(tool)}
                        </GabBadge>
                      </div>
                      <GabButton
                        variant="danger"
                        size="sm"
                        onClick={() => requestStopService(tool)}
                        disabled={stopping}
                        aria-label={`停止服务 ${label}`}
                      >
                        <Square className="h-3.5 w-3.5" aria-hidden="true" />
                        停止服务
                      </GabButton>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      {typeof tool.web_port === "number" &&
                      tool.web_port > 0 ? (
                        <SignalPill tone="ok" dot>
                          端口 :{tool.web_port}
                        </SignalPill>
                      ) : null}
                      <SignalPill>
                        日志: {tool.log_channel_mode || "仅控制台"}
                      </SignalPill>
                      <SignalPill>
                        PID: {typeof tool.pid === "number" ? tool.pid : "-"}
                      </SignalPill>
                    </div>
                    <MeterRow
                      label="服务已运行"
                      valueText={formatDuration(elapsed)}
                    />
                  </div>
                );
              })}
        </div>
      )}
      </div>
    </GabCollapsible>
  );
}

export default CockpitCard;
