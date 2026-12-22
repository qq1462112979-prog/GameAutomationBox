import { useCallback, useMemo, useState } from "react";
import {
  Clock,
  Copy,
  Monitor,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
} from "lucide-react";
import {
  ApiError,
  deleteSchedule,
  saveSchedule,
  stopActiveSchedule,
  triggerSchedule,
} from "../../api/client.js";
import type {
  ActionCondition,
  PostAction,
  ScheduleItem,
  ScheduleMode,
  ScheduleTargetType,
  TaskQueueConfig,
  WindowsSyncResult,
} from "../../api/types.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";
import {
  ACTION_CONDITION_OPTIONS,
  POST_ACTION_OPTIONS,
  cloneScheduleItem,
  createEmptySchedule,
  formatScheduleSummary,
  getActionConditionLabel,
  getPostActionLabel,
} from "./dashboardConstants.js";
import {
  ScheduleEditorModal,
  type ScheduleToolSummary,
} from "./ScheduleEditorModal.js";

const SCHEDULE_MODES: readonly ScheduleMode[] = [
  "daily",
  "weekly",
  "interval",
  "monthly",
  "once",
];

function isScheduleMode(value: unknown): value is ScheduleMode {
  return typeof value === "string" && SCHEDULE_MODES.includes(value as ScheduleMode);
}

function isPostAction(value: unknown): value is PostAction {
  return (
    typeof value === "string" &&
    POST_ACTION_OPTIONS.some((option) => option.value === value)
  );
}

function isActionCondition(value: unknown): value is ActionCondition {
  return (
    typeof value === "string" &&
    ACTION_CONDITION_OPTIONS.some((option) => option.value === value)
  );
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

function syncWarning(sync: WindowsSyncResult | undefined): string | null {
  if (!sync || sync.success) return null;
  return sync.error || sync.message || "Windows 任务计划同步未成功";
}

function normalizeSchedule(raw: Partial<ScheduleItem>): ScheduleItem | null {
  if (typeof raw.id !== "string" || !raw.id.trim()) return null;
  const fallback = createEmptySchedule("", "queue");
  const rawMode: unknown = raw.schedule_mode;
  const rawPostAction: unknown = raw.post_action;
  const rawActionCondition: unknown = raw.action_condition;
  const rawWeekdays: unknown = raw.weekdays;
  const rawMonthDays: unknown = raw.month_days;

  return {
    ...fallback,
    ...raw,
    id: raw.id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name : fallback.name,
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : fallback.enabled,
    target_type: raw.target_type === "tool" ? "tool" : "queue",
    target_id: typeof raw.target_id === "string" ? raw.target_id : "",
    schedule_mode: isScheduleMode(rawMode) ? rawMode : "daily",
    daily_time:
      typeof raw.daily_time === "string" && raw.daily_time.trim()
        ? raw.daily_time
        : fallback.daily_time,
    interval_minutes:
      typeof raw.interval_minutes === "number" &&
      Number.isFinite(raw.interval_minutes) &&
      raw.interval_minutes > 0
        ? Math.round(raw.interval_minutes)
        : fallback.interval_minutes,
    interval_window_enabled: raw.interval_window_enabled === true,
    interval_window_start:
      typeof raw.interval_window_start === "string" && raw.interval_window_start.trim()
        ? raw.interval_window_start
        : fallback.interval_window_start,
    interval_window_end:
      typeof raw.interval_window_end === "string" && raw.interval_window_end.trim()
        ? raw.interval_window_end
        : fallback.interval_window_end,
    weekdays: Array.isArray(rawWeekdays)
      ? rawWeekdays.filter(
          (day: unknown): day is number => typeof day === "number"
        )
      : [...fallback.weekdays],
    month_days: Array.isArray(rawMonthDays)
      ? rawMonthDays.filter(
          (day: unknown): day is number => typeof day === "number"
        )
      : [...fallback.month_days],
    monthly_last_day: raw.monthly_last_day === true,
    once_datetime: typeof raw.once_datetime === "string" ? raw.once_datetime : "",
    post_action: isPostAction(rawPostAction) ? rawPostAction : fallback.post_action,
    action_condition: isActionCondition(rawActionCondition)
      ? rawActionCondition
      : fallback.action_condition,
    sync_to_windows: raw.sync_to_windows === true,
    wake_to_run: raw.wake_to_run !== false,
  };
}

function resolveTargetLabel(
  schedule: ScheduleItem,
  queues: readonly TaskQueueConfig[],
  tools: readonly ScheduleToolSummary[]
): string {
  if (schedule.target_type === "queue") {
    const queue = queues.find((item) => item.id === schedule.target_id);
    return queue?.name || schedule.target_id || "未设置队列";
  }
  const tool = tools.find((item) => item.id === schedule.target_id);
  return tool?.name || schedule.target_id || "未设置脚本";
}

export function SchedulesSection() {
  const { state, refreshState } = useGabStore();
  const toast = useGabToast();

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<ScheduleItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [pendingIds, setPendingIds] = useState<Record<string, boolean>>({});
  const [deleteTarget, setDeleteTarget] = useState<ScheduleItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const queues = useMemo<TaskQueueConfig[]>(
    () =>
      (state.config.queues ?? []).map((queue) => ({
        id: queue.id,
        name: queue.name,
        steps: queue.steps ?? [],
        post_action: queue.post_action ?? "none",
        action_condition: queue.action_condition ?? "on_success",
      })),
    [state.config.queues]
  );

  const tools: readonly ScheduleToolSummary[] = state.config.tools ?? [];

  const schedules = useMemo<ScheduleItem[]>(() => {
    const rawList = state.config.schedules ?? [];
    return rawList
      .map((item) => normalizeSchedule(item))
      .filter((item): item is ScheduleItem => item !== null);
  }, [state.config.schedules]);

  const scheduleStates = state.schedule_states;
  const runningCount = useMemo(
    () => schedules.filter((item) => Boolean(scheduleStates?.[item.id]?.running)).length,
    [scheduleStates, schedules]
  );

  const setRowPending = useCallback((id: string, pending: boolean) => {
    setPendingIds((prev) => {
      if (pending) return { ...prev, [id]: true };
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const handleCreate = useCallback(() => {
    const defaultQueue = queues.length > 0 ? queues[0] : undefined;
    const defaultTool = tools.length > 0 ? tools[0] : undefined;
    const targetType: ScheduleTargetType = defaultQueue ? "queue" : "tool";
    const targetId = defaultQueue?.id ?? defaultTool?.id ?? "";
    const existingIds = new Set(schedules.map((item) => item.id));
    let fresh = createEmptySchedule(targetId, targetType);
    let guard = 0;
    while (existingIds.has(fresh.id) && guard < 5) {
      fresh = createEmptySchedule(targetId, targetType);
      guard += 1;
    }
    setEditingSchedule(fresh);
    setEditorOpen(true);
  }, [queues, schedules, tools]);

  const handleOpenEdit = useCallback((schedule: ScheduleItem) => {
    setEditingSchedule(schedule);
    setEditorOpen(true);
  }, []);

  const handleCloseEditor = useCallback(() => {
    if (saving) return;
    setEditorOpen(false);
    setEditingSchedule(null);
  }, [saving]);

  const handleSave = useCallback(
    async (schedule: ScheduleItem) => {
      const isNew = !schedules.some((item) => item.id === schedule.id);
      setSaving(true);
      try {
        const res = await saveSchedule(schedule);
        if (res.success === false) {
          toast({
            type: "error",
            title: "保存定时计划失败",
            description: res.error || res.message || "操作未完成",
          });
          return;
        }
        const saved = res.schedule ?? schedule;
        await refreshState();
        setEditorOpen(false);
        setEditingSchedule(null);
        const warning =
          schedule.sync_to_windows && schedule.enabled
            ? syncWarning(res.windows_sync)
            : null;
        if (warning) {
          toast({
            type: "warning",
            title: "计划已保存，但 Windows 同步失败",
            description: warning,
          });
        } else {
          toast({
            type: "success",
            title: isNew ? "已创建定时计划" : "已保存定时计划",
            description: saved.name || schedule.name,
          });
        }
      } catch (error) {
        toast({
          type: "error",
          title: "保存定时计划失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setSaving(false);
      }
    },
    [refreshState, schedules, toast]
  );

  const handleToggleEnabled = useCallback(
    async (schedule: ScheduleItem) => {
      const nextEnabled = !schedule.enabled;
      setRowPending(schedule.id, true);
      try {
        const res = await saveSchedule({ ...schedule, enabled: nextEnabled });
        if (res.success === false) {
          toast({
            type: "error",
            title: nextEnabled ? "启用定时计划失败" : "停用定时计划失败",
            description: res.error || res.message || "操作未完成",
          });
          return;
        }
        const saved = res.schedule ?? { ...schedule, enabled: nextEnabled };
        const warning = schedule.sync_to_windows ? syncWarning(res.windows_sync) : null;
        if (warning) {
          toast({
            type: "warning",
            title: nextEnabled
              ? "计划已启用，但 Windows 同步失败"
              : "计划已停用，但 Windows 任务移除失败",
            description: warning,
          });
        } else {
          toast({
            type: "success",
            title: nextEnabled ? "已启用定时计划" : "已停用定时计划",
            description: saved.name || schedule.name,
          });
        }
      } catch (error) {
        toast({
          type: "error",
          title: nextEnabled ? "启用定时计划失败" : "停用定时计划失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setRowPending(schedule.id, false);
        void refreshState();
      }
    },
    [refreshState, setRowPending, toast]
  );

  const handleRunToggle = useCallback(
    async (schedule: ScheduleItem, running: boolean) => {
      setRowPending(schedule.id, true);
      try {
        const res = running
          ? await stopActiveSchedule(schedule.id)
          : await triggerSchedule(schedule.id, false);
        if (res.success === false) {
          toast({
            type: "error",
            title: running ? "停止定时计划失败" : "立即运行定时计划失败",
            description: res.error || res.message || "操作未完成",
          });
        } else {
          toast({
            type: "success",
            title: running ? "已请求停止运行中的计划" : "已手动触发定时计划",
            description: res.message || schedule.name,
          });
        }
      } catch (error) {
        toast({
          type: "error",
          title: running ? "停止定时计划失败" : "立即运行定时计划失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setRowPending(schedule.id, false);
        void refreshState();
      }
    },
    [refreshState, setRowPending, toast]
  );

  const handleClone = useCallback(
    async (schedule: ScheduleItem) => {
      const existingNames = schedules.map((item) => item.name);
      const clone = cloneScheduleItem(schedule, existingNames);
      setRowPending(schedule.id, true);
      try {
        const res = await saveSchedule(clone);
        if (res.success === false) {
          toast({
            type: "error",
            title: "克隆定时计划失败",
            description: res.error || res.message || "操作未完成",
          });
          return;
        }
        const saved = res.schedule ?? clone;
        toast({
          type: "success",
          title: "已克隆定时计划",
          description: `${saved.name || clone.name}（默认停用）`,
        });
      } catch (error) {
        toast({
          type: "error",
          title: "克隆定时计划失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setRowPending(schedule.id, false);
        void refreshState();
      }
    },
    [refreshState, schedules, setRowPending, toast]
  );

  const handleConfirmDelete = useCallback(async () => {
    const target = deleteTarget;
    if (!target || deleting) return;
    setDeleting(true);
    try {
      const res = await deleteSchedule(target.id);
      if (res.success === false) {
        toast({
          type: "error",
          title: "删除定时计划失败",
          description: res.error || res.message || "操作未完成",
        });
      } else {
        const warning = target.sync_to_windows ? syncWarning(res.windows_sync) : null;
        if (warning) {
          toast({
            type: "warning",
            title: "计划已删除，但 Windows 任务移除失败",
            description: warning,
          });
        } else {
          toast({
            type: "success",
            title: "已删除定时计划",
            description: target.name,
          });
        }
      }
    } catch (error) {
      toast({
        type: "error",
        title: "删除定时计划失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setDeleting(false);
      setDeleteTarget(null);
      void refreshState();
    }
  }, [deleteTarget, deleting, refreshState, toast]);

  return (
    <>
      <section className="rounded-2xl bg-surface-1 p-4" aria-label="多周期定时计划">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="gab-eyebrow">Schedules</p>
            <h2 className="mt-1 flex items-center gap-1.5 text-sm font-medium text-ink-primary">
              <Clock className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
              多周期定时计划
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <span className="optical-tabular inline-flex h-7 items-center whitespace-nowrap rounded-full bg-surface-2 px-2.5 font-mono text-[10px] text-ink-muted">
              {schedules.length} 个计划
              {runningCount > 0 ? ` · ${runningCount} 运行中` : ""}
            </span>
            <button
              type="button"
              onClick={handleCreate}
              className="optical-btn-primary inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              新建计划
            </button>
          </div>
        </div>

        {schedules.length === 0 ? (
          <div className="mt-3 flex flex-col items-center justify-center rounded-xl bg-surface-2 px-4 py-7 text-center">
            <span
              className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-surface-3 text-ink-muted"
              aria-hidden="true"
            >
              <Clock className="h-4 w-4" />
            </span>
            <p className="mt-2.5 text-xs font-medium text-ink-primary">
              尚未配置多周期定时计划
            </p>
            <p className="mt-1 max-w-[340px] text-[11px] leading-5 text-ink-muted">
              按每日、每周、间隔、每月或单次时间自动执行流水线队列与脚本，并可同步至 Windows 任务计划程序。
            </p>
            <button
              type="button"
              onClick={handleCreate}
              className="optical-btn-primary mt-3.5 inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              创建第一个定时计划
            </button>
          </div>
        ) : (
          <div
            className="optical-luma-list mt-3 space-y-2"
            role="list"
            aria-label="定时计划列表"
          >
            {schedules.map((schedule) => {
              const runningState = scheduleStates?.[schedule.id];
              const running = Boolean(runningState?.running);
              const phase = runningState?.phase_label || runningState?.current_tool_name || "";
              const busy = Boolean(pendingIds[schedule.id]);
              const dotClass = running
                ? "bg-status-info"
                : schedule.enabled
                  ? "bg-status-success"
                  : "bg-ink-subtle";
              const targetLabel = resolveTargetLabel(schedule, queues, tools);

              return (
                <div
                  key={schedule.id}
                  role="listitem"
                  data-selected="false"
                  aria-busy={busy || undefined}
                  className="optical-luma-item flex flex-col gap-3 rounded-xl bg-surface-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <span
                      className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${dotClass}`}
                      aria-hidden="true"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span
                          className={`truncate text-xs font-medium ${
                            schedule.enabled ? "text-ink-primary" : "text-ink-muted"
                          }`}
                        >
                          {schedule.name}
                        </span>
                        {running ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium text-status-info">
                            <span
                              className="h-1.5 w-1.5 rounded-full bg-status-info"
                              aria-hidden="true"
                            />
                            运行中
                          </span>
                        ) : null}
                        {schedule.sync_to_windows ? (
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] text-ink-muted"
                            title="已同步至 Windows 任务计划程序"
                          >
                            <Monitor className="h-2.5 w-2.5" aria-hidden="true" />
                            Windows 同步
                          </span>
                        ) : null}
                        {!schedule.enabled ? (
                          <span className="shrink-0 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] text-ink-subtle">
                            已停用
                          </span>
                        ) : null}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="optical-tabular font-mono text-[11px] text-ink-secondary">
                          {formatScheduleSummary(schedule)}
                        </span>
                        <span className="text-[10px] text-ink-subtle" aria-hidden="true">
                          ·
                        </span>
                        <span className="truncate text-[11px] text-ink-muted">
                          目标：{targetLabel}
                        </span>
                        {schedule.post_action !== "none" ? (
                          <span
                            className="inline-flex shrink-0 items-center rounded-full bg-surface-3 px-2 py-0.5 text-[10px] text-ink-muted"
                            title={`触发条件：${getActionConditionLabel(schedule.action_condition)}`}
                          >
                            {getPostActionLabel(schedule.post_action)} ·{" "}
                            {getActionConditionLabel(schedule.action_condition)}
                          </span>
                        ) : null}
                      </div>
                      {running && phase ? (
                        <p className="mt-1 truncate text-[10px] text-ink-subtle">
                          当前：{phase}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={schedule.enabled}
                      aria-label={`${schedule.enabled ? "停用" : "启用"}定时计划 ${schedule.name}`}
                      title={schedule.enabled ? "停用定时计划" : "启用定时计划"}
                      disabled={busy}
                      onClick={() => {
                        void handleToggleEnabled(schedule);
                      }}
                      className="optical-switch disabled:cursor-not-allowed disabled:opacity-50"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void handleRunToggle(schedule, running);
                      }}
                      aria-label={
                        running
                          ? `停止定时计划 ${schedule.name}`
                          : `立即运行定时计划 ${schedule.name}`
                      }
                      title={running ? "停止正在运行的计划" : "立即手动触发一次"}
                      className="optical-btn-tonal inline-flex h-7 min-w-[84px] items-center justify-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {running ? (
                        <Square className="h-3 w-3" aria-hidden="true" />
                      ) : (
                        <Play className="h-3 w-3" aria-hidden="true" />
                      )}
                      {running ? "停止" : "立即运行"}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleOpenEdit(schedule)}
                      aria-label={`编辑定时计划 ${schedule.name}`}
                      title="编辑计划"
                      className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void handleClone(schedule);
                      }}
                      aria-label={`克隆定时计划 ${schedule.name}`}
                      title="克隆计划"
                      className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setDeleteTarget(schedule)}
                      aria-label={`删除定时计划 ${schedule.name}`}
                      title="删除计划"
                      className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <ScheduleEditorModal
        open={editorOpen}
        initialSchedule={editingSchedule}
        queues={queues}
        tools={tools}
        saving={saving}
        onSave={handleSave}
        onClose={handleCloseEditor}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={`删除定时计划「${deleteTarget?.name ?? ""}」？`}
        description="删除后将停止该计划的周期调度，并移除已同步的 Windows 任务计划，此操作不可撤销。"
        confirmLabel="删除计划"
        tone="danger"
        busy={deleting}
        onConfirm={() => {
          void handleConfirmDelete();
        }}
        onCancel={() => {
          if (!deleting) setDeleteTarget(null);
        }}
      />
    </>
  );
}

export default SchedulesSection;
