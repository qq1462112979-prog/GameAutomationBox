import { Activity, Square } from "lucide-react";
import { useCallback, useState } from "react";
import {
  ApiError,
  stopActiveQueue,
  stopActiveSchedule,
  stopToolTask,
} from "../../api/client.js";
import type { RunningToolSnapshot, ScheduleState } from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import type { ConfirmRequest } from "./DiagnosticsRail.js";

export interface CockpitCardProps {
  onRequestConfirm: (request: ConfirmRequest) => void;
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

function gameDotClass(tool: RunningToolSnapshot): string {
  if (tool.game_crashed) return "bg-status-danger";
  if (tool.game_alive === true) return "bg-status-success";
  if (tool.game_alive === false) return "bg-status-warning";
  return "bg-ink-subtle";
}

function gameStatusLabel(tool: RunningToolSnapshot): string {
  if (tool.game_status_label) return tool.game_status_label;
  if (tool.game_crashed) return "游戏异常";
  if (tool.game_alive === true) return "游戏运行中";
  if (tool.game_alive === false) return "游戏未运行";
  return "";
}

function attemptLabel(tool: RunningToolSnapshot): string | null {
  if (tool.attempt === undefined && tool.max_attempts === undefined) return null;
  return `${tool.attempt ?? 1}/${tool.max_attempts ?? 1}`;
}

export function CockpitCard({ onRequestConfirm }: CockpitCardProps) {
  const { state, refreshState } = useGabStore();
  const toast = useGabToast();
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  const runningTools = Object.values(state.running_tools);
  const queue = state.queue_state;
  const activeSchedules = Object.values(state.schedule_states).filter(
    (schedule) => schedule.running !== false
  );
  const isEmpty = runningTools.length === 0 && !queue.running && activeSchedules.length === 0;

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
        message: "将终止正在运行的任务并结束其关联的游戏进程，未保存的进度可能丢失。",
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

  const activeCount = runningTools.length + (queue.running ? 1 : 0) + activeSchedules.length;

  return (
    <section className="rounded-2xl bg-surface-1 p-4" aria-label="运行驾驶舱">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="gab-eyebrow">Live Cockpit</p>
          <h2 className="mt-1 flex items-center gap-1.5 text-sm font-medium text-ink-primary">
            <Activity className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
            运行驾驶舱
          </h2>
        </div>
        <span className="optical-tabular inline-flex shrink-0 items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] text-ink-muted">
          <span
            className={`h-1.5 w-1.5 rounded-full ${isEmpty ? "bg-ink-subtle" : "bg-status-info"}`}
            aria-hidden="true"
          />
          {activeCount} 活动
        </span>
      </div>

      {isEmpty ? (
        <p className="mt-3 rounded-xl bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
          当前空闲，无运行中任务
        </p>
      ) : (
        <div className="mt-3 flex flex-col gap-2">
          {runningTools.map((tool) => {
            const label = tool.tool_name || tool.tool_id;
            const attempt = attemptLabel(tool);
            const gameLabel = gameStatusLabel(tool);
            const stopping = pendingKey === `tool:${tool.tool_id}`;
            return (
              <div key={`tool-${tool.tool_id}`} className="rounded-xl bg-surface-2 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${gameDotClass(tool)}`}
                        aria-hidden="true"
                      />
                      <span className="truncate text-xs font-medium text-ink-primary">{label}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-ink-subtle">
                      {tool.phase ? (
                        <span className="rounded-full bg-surface-3 px-2 py-0.5 text-ink-secondary">
                          {tool.phase}
                        </span>
                      ) : null}
                      {tool.mode_label ? (
                        <span className="rounded-full bg-surface-3 px-2 py-0.5 text-ink-secondary">
                          {tool.mode_label}
                        </span>
                      ) : null}
                      {gameLabel ? <span className="truncate">{gameLabel}</span> : null}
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
                    停止
                  </button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-ink-muted">
                  <span>
                    运行{" "}
                    <span className="optical-tabular text-ink-secondary">
                      {formatDuration(tool.elapsed_seconds)}
                    </span>
                  </span>
                  <span>
                    空闲{" "}
                    <span className="optical-tabular text-ink-secondary">
                      {formatDuration(tool.idle_seconds)}
                    </span>
                  </span>
                  {attempt ? (
                    <span>
                      尝试 <span className="optical-tabular text-ink-secondary">{attempt}</span>
                    </span>
                  ) : null}
                  {typeof tool.pid === "number" ? (
                    <span>
                      PID <span className="optical-tabular text-ink-secondary">{tool.pid}</span>
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })}

          {queue.running ? (
            <div className="rounded-xl bg-surface-2 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-info" aria-hidden="true" />
                    <span className="truncate text-xs font-medium text-ink-primary">
                      {queue.queue_name || "队列执行中"}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-ink-muted">
                    <span>
                      步骤{" "}
                      <span className="optical-tabular text-ink-secondary">
                        {(queue.current_step_index ?? 0) + 1}/{queue.total_steps ?? 0}
                      </span>
                    </span>
                    {queue.current_tool_name ? (
                      <span className="truncate text-ink-secondary">{queue.current_tool_name}</span>
                    ) : null}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={requestStopQueue}
                  disabled={pendingKey === "queue"}
                  className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                  aria-label="停止当前队列"
                >
                  <Square className="h-3 w-3" aria-hidden="true" />
                  停止队列
                </button>
              </div>
              {(queue.wait_remaining_seconds ?? 0) > 0 ? (
                <div className="mt-2 font-mono text-[11px] text-ink-muted">
                  等待{" "}
                  <span className="optical-tabular text-ink-secondary">
                    {formatDuration(queue.wait_remaining_seconds)}
                  </span>
                  {queue.next_tool_name ? (
                    <span className="truncate text-ink-subtle"> · 下一步 {queue.next_tool_name}</span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {activeSchedules.map((schedule) => {
            const label = schedule.schedule_name || schedule.schedule_id;
            const stopping = pendingKey === `schedule:${schedule.schedule_id}`;
            return (
              <div key={`schedule-${schedule.schedule_id}`} className="rounded-xl bg-surface-2 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-info" aria-hidden="true" />
                      <span className="truncate text-xs font-medium text-ink-primary">{label}</span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-ink-subtle">
                      {schedule.phase_label ? (
                        <span className="rounded-full bg-surface-3 px-2 py-0.5 text-ink-secondary">
                          {schedule.phase_label}
                        </span>
                      ) : null}
                      {schedule.current_tool_name ? (
                        <span className="truncate">{schedule.current_tool_name}</span>
                      ) : null}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => requestStopSchedule(schedule)}
                    disabled={stopping}
                    className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                    aria-label={`停止计划任务 ${label}`}
                  >
                    <Square className="h-3 w-3" aria-hidden="true" />
                    停止
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
