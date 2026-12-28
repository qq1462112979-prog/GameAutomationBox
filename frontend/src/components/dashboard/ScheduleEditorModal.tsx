import { Trash2 } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import type {
  ActionCondition,
  PostAction,
  ScheduleItem,
  ScheduleMode,
  ScheduleTargetType,
  TaskQueueConfig,
} from "../../api/types.js";
import { useAutoSave } from "../../hooks/useAutoSave.js";
import {
  OpticalCollapse,
  OpticalSelect,
  OpticalSlideView,
} from "../../optical/react/index.js";
import {
  FlowPicker,
  type FlowPickerAdapter,
  type FlowPickerGame,
  type FlowPickerSelection,
  type FlowPickerTool,
} from "../common/FlowPicker.js";
import { TimePicker, normalizeTimeStr } from "../common/TimePicker.js";
import { ModalShell, useToast } from "../overlay/index.js";
import {
  Field,
  SectionGroup,
  SwitchRow,
  describeError,
} from "../ui/FormPrimitives.js";
import { GabButton, GabTabs, OpticalInput, type GabTabItem } from "../ui/index.js";
import {
  ACTION_CONDITION_OPTIONS,
  POST_ACTION_OPTIONS,
  SCHEDULE_MODE_OPTIONS,
  WEEKDAY_OPTIONS,
  createEmptySchedule,
} from "./dashboardConstants.js";

export type ScheduleToolSummary = FlowPickerTool;
export type ScheduleSavePayload = ScheduleItem;

export interface ScheduleEditorModalProps {
  open: boolean;
  isNew?: boolean;
  initialSchedule: ScheduleItem | null;
  queues: readonly TaskQueueConfig[];
  tools: readonly ScheduleToolSummary[];
  games?: readonly FlowPickerGame[];
  adapters?: readonly FlowPickerAdapter[];
  gameIconRevision?: number | string;
  toolIconRevisions?: Readonly<Record<string, number | string>>;
  saving?: boolean;
  onSave: (payload: ScheduleSavePayload) => Promise<void> | void;
  onAutoSave?: (
    payload: ScheduleItem,
  ) => Promise<ScheduleItem | void> | ScheduleItem | void;
  onClose: () => void;
  onDelete?: () => void;
}

type IntervalUnit = "minutes" | "hours";

export interface ScheduleDraft {
  name: string;
  target_type: ScheduleTargetType;
  target_id: string;
  schedule_mode: ScheduleMode;
  daily_time: string;
  interval_value: string;
  interval_unit: IntervalUnit;
  interval_window_enabled: boolean;
  interval_window_start: string;
  interval_window_end: string;
  weekdays: number[];
  month_days: number[];
  monthly_last_day: boolean;
  once_date: string;
  once_time: string;
  post_action: PostAction;
  action_condition: ActionCondition;
  enabled: boolean;
  sync_to_windows: boolean;
  wake_to_run: boolean;
}

const HHMM_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DAILY_TIME_PRESETS: readonly string[] = ["04:00", "04:30", "08:00", "20:00"];
const MONTH_DAYS: readonly number[] = Array.from({ length: 31 }, (_, i) => i + 1);
const EMPTY_GAMES: readonly FlowPickerGame[] = [];
const EMPTY_ADAPTERS: readonly FlowPickerAdapter[] = [];
const EMPTY_TOOL_REVISIONS: Readonly<Record<string, number | string>> = {};

const WEEKLY_PRESETS: readonly { label: string; days: readonly number[] }[] = [
  { label: "每天", days: [0, 1, 2, 3, 4, 5, 6] },
  { label: "工作日", days: [0, 1, 2, 3, 4] },
  { label: "周末", days: [5, 6] },
  { label: "每周一", days: [0] },
];

const MONTHLY_PRESETS: readonly { label: string; days: readonly number[] }[] = [
  { label: "每月1日", days: [1] },
  { label: "1日与16日", days: [1, 16] },
];

const MODE_TABS: readonly GabTabItem[] = SCHEDULE_MODE_OPTIONS.map((option) => ({
  id: option.value,
  label: option.label,
}));

const SCHEDULE_MODE_ORDER: readonly ScheduleMode[] = SCHEDULE_MODE_OPTIONS.map(
  (option) => option.value,
);

const INTERVAL_UNIT_TABS: readonly GabTabItem[] = [
  { id: "minutes", label: "分钟" },
  { id: "hours", label: "小时" },
];

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function getNextDayDateString(): string {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return `${tomorrow.getFullYear()}-${pad2(tomorrow.getMonth() + 1)}-${pad2(tomorrow.getDate())}`;
}

function splitOnceDateTime(
  value: string | undefined,
): { date: string; time: string } | null {
  const match =
    /^(\d{4}-\d{2}-\d{2})[T ]((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?$/.exec(
      (value ?? "").trim(),
    );
  if (!match) return null;
  return { date: match[1] ?? "", time: match[2] ?? "" };
}

function sameDaySet(left: readonly number[], right: readonly number[]): boolean {
  const a = [...new Set(left)].sort((x, y) => x - y);
  const b = [...new Set(right)].sort((x, y) => x - y);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function buildScheduleDraft(source: ScheduleItem): ScheduleDraft {
  const rawInterval =
    Number.isFinite(source.interval_minutes) && source.interval_minutes > 0
      ? Math.round(source.interval_minutes)
      : 240;
  const useHours = rawInterval >= 60 && rawInterval % 60 === 0;
  const weekdays = Array.isArray(source.weekdays)
    ? [...new Set(source.weekdays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(
        (a, b) => a - b,
      )
    : [];
  const monthDays = Array.isArray(source.month_days)
    ? [
        ...new Set(
          source.month_days.filter((d) => Number.isInteger(d) && d >= 1 && d <= 31),
        ),
      ].sort((a, b) => a - b)
    : [];
  const onceParts = splitOnceDateTime(source.once_datetime);

  return {
    name: source.name ?? "",
    target_type: source.target_type === "tool" ? "tool" : "queue",
    target_id: source.target_id ?? "",
    schedule_mode: source.schedule_mode ?? "daily",
    daily_time: normalizeTimeStr(source.daily_time, "04:30"),
    interval_value: useHours ? String(rawInterval / 60) : String(rawInterval),
    interval_unit: useHours ? "hours" : "minutes",
    interval_window_enabled: Boolean(source.interval_window_enabled),
    interval_window_start: normalizeTimeStr(source.interval_window_start, "08:00"),
    interval_window_end: normalizeTimeStr(source.interval_window_end, "23:00"),
    weekdays,
    month_days: monthDays,
    monthly_last_day: Boolean(source.monthly_last_day),
    once_date: onceParts?.date ?? getNextDayDateString(),
    once_time: onceParts?.time ?? "08:00",
    post_action: source.post_action ?? "none",
    action_condition: source.action_condition ?? "always",
    enabled: Boolean(source.enabled),
    sync_to_windows: Boolean(source.sync_to_windows),
    wake_to_run: source.wake_to_run !== false,
  };
}

function resolveIntervalMinutes(draft: ScheduleDraft): number | null {
  const raw = Number(draft.interval_value);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  if (draft.interval_unit === "minutes") {
    if (!Number.isInteger(raw) || raw < 1) return null;
    return raw;
  }
  const minutes = Math.round(raw * 60);
  return minutes >= 1 ? minutes : null;
}

export function buildSchedulePayload(
  draft: ScheduleDraft,
  baseSchedule: ScheduleItem,
): ScheduleItem | string {
  const name = draft.name.trim();
  if (!name) return "请输入定时计划名称";
  const targetId = draft.target_id.trim();
  if (!targetId) {
    return draft.target_type === "queue"
      ? "请选择要执行的流水线队列"
      : "请选择要执行的单个脚本";
  }

  const dailyTimeRaw = draft.daily_time.trim();
  const intervalMinutes = resolveIntervalMinutes(draft);
  const windowStartRaw = draft.interval_window_start.trim();
  const windowEndRaw = draft.interval_window_end.trim();
  let onceDateTime = "";

  switch (draft.schedule_mode) {
    case "daily":
    case "weekly":
    case "monthly": {
      if (!HHMM_PATTERN.test(dailyTimeRaw)) {
        return "请设置有效的触发时间 (HH:MM)";
      }
      if (draft.schedule_mode === "weekly" && draft.weekdays.length === 0) {
        return "每周模式至少需要选择一天";
      }
      if (
        draft.schedule_mode === "monthly" &&
        draft.month_days.length === 0 &&
        !draft.monthly_last_day
      ) {
        return "每月模式至少选择一个日期，或启用月末最后一天";
      }
      break;
    }
    case "interval": {
      if (intervalMinutes === null) {
        return draft.interval_unit === "minutes"
          ? "间隔分钟数必须为不小于 1 的整数"
          : "间隔小时数换算后至少为 1 分钟";
      }
      if (draft.interval_window_enabled) {
        if (
          !HHMM_PATTERN.test(windowStartRaw) ||
          !HHMM_PATTERN.test(windowEndRaw)
        ) {
          return "限定触发时段的开始与结束时间格式无效";
        }
        if (windowStartRaw === windowEndRaw) {
          return "限定触发时段的开始与结束时间不能相同";
        }
      }
      break;
    }
    case "once": {
      const combined =
        draft.once_date.trim() && draft.once_time.trim()
          ? `${draft.once_date.trim()} ${draft.once_time.trim()}`
          : "";
      const parts = splitOnceDateTime(combined);
      if (!parts) return "请选择单次执行的日期与时间";
      onceDateTime = `${parts.date} ${parts.time}`;
      break;
    }
    default:
      return "不支持的周期模式";
  }

  const fallbackInterval =
    Number.isFinite(baseSchedule.interval_minutes) &&
    baseSchedule.interval_minutes > 0
      ? Math.round(baseSchedule.interval_minutes)
      : 240;

  return {
    ...baseSchedule,
    id: baseSchedule.id,
    name,
    enabled: draft.enabled,
    target_type: draft.target_type,
    target_id: targetId,
    schedule_mode: draft.schedule_mode,
    daily_time: HHMM_PATTERN.test(dailyTimeRaw)
      ? dailyTimeRaw
      : normalizeTimeStr(baseSchedule.daily_time, "04:30"),
    interval_minutes:
      draft.schedule_mode === "interval"
        ? (intervalMinutes ?? 240)
        : (intervalMinutes ?? fallbackInterval),
    interval_window_enabled: draft.interval_window_enabled,
    interval_window_start: HHMM_PATTERN.test(windowStartRaw)
      ? windowStartRaw
      : normalizeTimeStr(baseSchedule.interval_window_start, "08:00"),
    interval_window_end: HHMM_PATTERN.test(windowEndRaw)
      ? windowEndRaw
      : normalizeTimeStr(baseSchedule.interval_window_end, "23:00"),
    weekdays: [...new Set(draft.weekdays)]
      .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
      .sort((a, b) => a - b),
    month_days: [...new Set(draft.month_days)]
      .filter((d) => Number.isInteger(d) && d >= 1 && d <= 31)
      .sort((a, b) => a - b),
    monthly_last_day: draft.monthly_last_day,
    once_datetime:
      draft.schedule_mode === "once"
        ? onceDateTime
        : (baseSchedule.once_datetime ?? ""),
    post_action: draft.post_action,
    action_condition: draft.action_condition,
    sync_to_windows: draft.sync_to_windows,
    wake_to_run: draft.wake_to_run,
  };
}

/**
 * Clean modal schedule editor:
 * - Existing schedules auto-save in real time (500ms debounce for name/time/number edits,
 *   immediate flush for toggles/selects/mode changes) with validation guard + rollback.
 * - New schedules keep explicit "创建计划" / "取消" actions so incomplete drafts never persist.
 * - All inputs/selects use borderless Optical prism fields (`OpticalInput` / `OpticalSelect`); segmented pickers use `GabTabs`.
 */
export function ScheduleEditorModal({
  open,
  isNew = false,
  initialSchedule,
  queues,
  tools,
  games = EMPTY_GAMES,
  adapters = EMPTY_ADAPTERS,
  gameIconRevision,
  toolIconRevisions = EMPTY_TOOL_REVISIONS,
  saving = false,
  onSave,
  onAutoSave,
  onClose,
  onDelete,
}: ScheduleEditorModalProps) {
  const toast = useToast();
  const formId = useId();
  const nameId = useId();
  const dailyTimeId = useId();
  const intervalValueId = useId();
  const windowStartId = useId();
  const windowEndId = useId();
  const onceDateId = useId();
  const onceTimeId = useId();

  const baseSchedule = useMemo(
    () => initialSchedule ?? createEmptySchedule("", "queue"),
    [initialSchedule],
  );

  const [draft, setDraft] = useState<ScheduleDraft>(() =>
    buildScheduleDraft(baseSchedule),
  );
  const [error, setError] = useState<string | null>(null);

  const draftRef = useRef<ScheduleDraft>(draft);
  draftRef.current = draft;
  const lastSavedRef = useRef<ScheduleItem>(baseSchedule);
  const queuesRef = useRef(queues);
  queuesRef.current = queues;
  const toolsRef = useRef(tools);
  toolsRef.current = tools;

  const baseScheduleRef = useRef<ScheduleItem>(baseSchedule);
  baseScheduleRef.current = baseSchedule;
  const targetScheduleId = initialSchedule?.id ?? null;

  const autoSave = useAutoSave<ScheduleDraft>({
    debounceMs: 500,
    rollbackOnValidationError: false,
    validate: (value) => {
      const result = buildSchedulePayload(value, lastSavedRef.current);
      return typeof result === "string" ? result : null;
    },
    save: async (value) => {
      if (!onAutoSave) throw new Error("未配置自动保存接口");
      const result = buildSchedulePayload(value, lastSavedRef.current);
      if (typeof result === "string") throw new Error(result);
      const saved = await onAutoSave(result);
      lastSavedRef.current =
        saved && typeof saved === "object" ? saved : result;
    },
    onRollback: () => {
      const restored = buildScheduleDraft(lastSavedRef.current);
      draftRef.current = restored;
      setDraft(restored);
    },
    onError: (err) => {
      toast.push({
        tone: "error",
        title: "保存定时计划失败",
        description: describeError(err, "操作未完成"),
      });
    },
  });
  const {
    schedule: scheduleAutoSave,
    flush: flushAutoSave,
    cancel: cancelAutoSave,
    status: autoSaveStatus,
    errorMessage: autoSaveError,
    clearStatus: clearAutoSaveStatus,
  } = autoSave;

  useEffect(() => {
    if (!open) {
      cancelAutoSave();
      return;
    }
    cancelAutoSave();
    const targetSchedule = baseScheduleRef.current;
    const next = buildScheduleDraft(targetSchedule);
    if (!next.target_id) {
      if (next.target_type === "queue" && queuesRef.current[0]?.id) {
        next.target_id = queuesRef.current[0].id;
      } else if (toolsRef.current[0]?.id) {
        next.target_type = "tool";
        next.target_id = toolsRef.current[0].id;
      }
    }
    lastSavedRef.current = targetSchedule;
    draftRef.current = next;
    setDraft(next);
    setError(null);
    clearAutoSaveStatus();
  }, [open, targetScheduleId, isNew, cancelAutoSave, clearAutoSaveStatus]);

  const pushDraft = (
    patch: Partial<ScheduleDraft>,
    mode: "schedule" | "flush" | "none" = "schedule",
  ) => {
    setError(null);
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    if (isNew || mode === "none") return;
    if (mode === "flush") void flushAutoSave(next);
    else scheduleAutoSave(next);
  };

  const handleTargetChange = (next: FlowPickerSelection) => {
    pushDraft(
      {
        target_type: next.targetType === "tool" ? "tool" : "queue",
        target_id: next.targetId,
      },
      "flush",
    );
  };

  const handleModeChange = (nextMode: ScheduleMode) => {
    if (nextMode === draftRef.current.schedule_mode) return;
    const current = draftRef.current;
    const patch: Partial<ScheduleDraft> = { schedule_mode: nextMode };
    if (nextMode === "weekly" && current.weekdays.length === 0) {
      patch.weekdays = [0, 1, 2, 3, 4];
    } else if (nextMode === "daily") {
      patch.weekdays = [0, 1, 2, 3, 4, 5, 6];
    } else if (
      nextMode === "monthly" &&
      current.month_days.length === 0 &&
      !current.monthly_last_day
    ) {
      patch.month_days = [1];
    } else if (nextMode === "once" && (!current.once_date || !current.once_time)) {
      patch.once_date = getNextDayDateString();
      patch.once_time = "08:00";
    }
    pushDraft(patch, "flush");
  };

  const handleIntervalUnitChange = (nextUnit: IntervalUnit) => {
    const current = draftRef.current;
    if (nextUnit === current.interval_unit) return;
    const numeric = Number(current.interval_value);
    let nextValue = current.interval_value;
    if (Number.isFinite(numeric) && numeric > 0) {
      nextValue =
        nextUnit === "hours"
          ? String(Math.max(0.01, Math.round((numeric / 60) * 100) / 100))
          : String(Math.max(1, Math.round(numeric * 60)));
    }
    pushDraft({ interval_unit: nextUnit, interval_value: nextValue }, "flush");
  };

  const toggleWeekday = (day: number) => {
    const current = draftRef.current;
    const selected = current.weekdays.includes(day);
    if (selected && current.weekdays.length <= 1) {
      setError("每周模式至少需要选择一天");
      return;
    }
    pushDraft(
      {
        weekdays: selected
          ? current.weekdays.filter((d) => d !== day)
          : [...current.weekdays, day].sort((a, b) => a - b),
      },
      "flush",
    );
  };

  const toggleMonthDay = (day: number) => {
    const current = draftRef.current;
    const selected = current.month_days.includes(day);
    if (selected && current.month_days.length <= 1 && !current.monthly_last_day) {
      setError("每月模式至少选择一个日期，或启用月末最后一天");
      return;
    }
    pushDraft(
      {
        month_days: selected
          ? current.month_days.filter((d) => d !== day)
          : [...current.month_days, day].sort((a, b) => a - b),
      },
      "flush",
    );
  };

  const toggleMonthlyLastDay = (next: boolean) => {
    if (!next && draftRef.current.month_days.length === 0) {
      setError("每月模式至少选择一个日期，或启用月末最后一天");
      return;
    }
    pushDraft({ monthly_last_day: next }, "flush");
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isNew) return;
    if (saving) return;
    const payload = buildSchedulePayload(draftRef.current, lastSavedRef.current);
    if (typeof payload === "string") {
      setError(payload);
      return;
    }
    setError(null);
    void Promise.resolve()
      .then(() => onSave(payload))
      .catch((err: unknown) => {
        setError(
          err instanceof Error ? err.message : "保存定时计划失败，请稍后重试",
        );
      });
  };

  const windowIsOvernight = Boolean(
    draft.interval_window_enabled &&
      HHMM_PATTERN.test(draft.interval_window_start) &&
      HHMM_PATTERN.test(draft.interval_window_end) &&
      draft.interval_window_end < draft.interval_window_start,
  );
  const syncLabel =
    autoSaveStatus === "saving"
      ? "保存中…"
      : autoSaveStatus === "error"
        ? "保存失败"
        : "已实时保存";

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      busy={isNew && saving}
      size="lg"
      heightMode="fixed"
      eyebrow={isNew ? "NEW SCHEDULE" : "EDIT SCHEDULE"}
      title={isNew ? "新建定时计划" : `编辑定时计划 · ${baseSchedule.name}`}
      footer={
        isNew ? (
          <div className="flex w-full flex-wrap items-center justify-end gap-2">
            {error ? (
              <span
                role="alert"
                className="gab-type-meta min-w-0 flex-1 truncate text-status-danger"
              >
                {error}
              </span>
            ) : null}
            <GabButton
              variant="ghost"
              size="md"
              onClick={onClose}
              disabled={saving}
            >
              取消
            </GabButton>
            <GabButton
              variant="primary"
              size="md"
              type="submit"
              form={formId}
              disabled={saving}
            >
              {saving ? "创建中…" : "创建计划"}
            </GabButton>
          </div>
        ) : (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {onDelete ? (
                <GabButton variant="danger" size="md" onClick={onDelete}>
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  删除计划
                </GabButton>
              ) : null}
              {autoSaveStatus === "error" && autoSaveError ? (
                <span
                  role="alert"
                  className="gab-type-meta min-w-0 truncate text-status-danger"
                >
                  {autoSaveError}
                </span>
              ) : null}
            </div>
            <span
              role="status"
              aria-live="polite"
              data-testid="schedule-autosave-status"
              className={`gab-type-meta inline-block min-w-[5rem] shrink-0 text-right ${
                autoSaveStatus === "error"
                  ? "text-status-danger"
                  : "text-ink-muted"
              }`}
            >
              {syncLabel}
            </span>
          </div>
        )
      }
    >
      <form id={formId} onSubmit={handleSubmit} noValidate className="optical-section-scope space-y-5">
        <SectionGroup
          indexed
          title="基本信息"
          bodyClassName="grid grid-cols-1 gap-3 sm:grid-cols-2"
        >
          <Field label="计划名称" htmlFor={nameId} required>
            <OpticalInput
              id={nameId}
              type="text"
              surface="z2"
              value={draft.name}
              maxLength={80}
              disabled={saving}
              onChange={(event) => pushDraft({ name: event.target.value })}
              placeholder="例如：每日二游日常清理"
              wrapperClassName="h-8"
              className="h-8 text-xs"
            />
          </Field>

          <Field label="目标流程" required>
            <FlowPicker
              games={games}
              tools={tools}
              queues={queues}
              includeQueues
              compact
              surface="z2"
              value={{ targetType: draft.target_type, targetId: draft.target_id }}
              onChange={handleTargetChange}
              gameIconRevision={gameIconRevision}
              toolIconRevisions={toolIconRevisions}
              adapters={adapters}
              disabled={saving}
              placeholder="选择流水线队列或单个脚本"
              ariaLabel="选择目标流程"
              className="w-full"
            />
          </Field>
        </SectionGroup>

        <SectionGroup
          indexed
          title="触发周期"
          divider
          actions={
            <GabTabs
              items={MODE_TABS}
              value={draft.schedule_mode}
              onChange={(id) => handleModeChange(id as ScheduleMode)}
              variant="segmented"
              size="sm"
              ariaLabel="周期模式"
            />
          }
        >
          <OpticalCollapse
            open
            contentKey={draft.schedule_mode}
            className="-mx-1"
            contentClassName="px-1 py-0.5"
          >
            <OpticalSlideView
              activeKey={draft.schedule_mode}
              order={SCHEDULE_MODE_ORDER}
            >
            {draft.schedule_mode === "daily" ? (
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[156px_minmax(0,1fr)]">
                <Field label="每日触发时间" htmlFor={dailyTimeId}>
                  <TimePicker
                    id={dailyTimeId}
                    value={draft.daily_time}
                    onChange={(next) => pushDraft({ daily_time: next })}
                    disabled={saving}
                    className="w-full"
                  />
                </Field>
                <div className="flex min-h-8 flex-wrap items-center gap-1.5">
                  <span className="gab-type-meta text-ink-muted">快捷</span>
                  {DAILY_TIME_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={draft.daily_time === preset}
                      disabled={saving}
                      onClick={() => pushDraft({ daily_time: preset }, "flush")}
                      className="optical-tabular gab-chip h-7 px-2.5 font-mono text-[11px] font-medium"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {draft.schedule_mode === "weekly" ? (
              <div className="space-y-3">
                <Field
                  label="每周触发日（至少选择 1 天）"
                  action={
                    <div className="flex flex-wrap items-center gap-1">
                      {WEEKLY_PRESETS.map((preset) => {
                        const active = sameDaySet(draft.weekdays, preset.days);
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            aria-pressed={active}
                            disabled={saving}
                            onClick={() =>
                              pushDraft({ weekdays: [...preset.days] }, "flush")
                            }
                            className="gab-chip h-7 px-2.5 text-[11px] font-medium"
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  }
                >
                  <div
                    role="group"
                    aria-label="每周触发日"
                    className="grid grid-cols-7 gap-1.5"
                  >
                    {WEEKDAY_OPTIONS.map((day) => {
                      const active = draft.weekdays.includes(day.value);
                      return (
                        <button
                          key={day.value}
                          type="button"
                          aria-pressed={active}
                          aria-label={day.label}
                          title={day.label}
                          disabled={saving}
                          onClick={() => toggleWeekday(day.value)}
                          className="gab-chip h-8 w-full justify-center text-xs font-medium"
                        >
                          {day.short}
                        </button>
                      );
                    })}
                  </div>
                </Field>

                <Field label="触发时间" htmlFor={dailyTimeId}>
                  <TimePicker
                    id={dailyTimeId}
                    value={draft.daily_time}
                    onChange={(next) => pushDraft({ daily_time: next })}
                    disabled={saving}
                    className="w-[156px]"
                  />
                </Field>
              </div>
            ) : null}

            {draft.schedule_mode === "interval" ? (
              <div className="space-y-3">
                <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-[156px_minmax(0,1fr)]">
                  <Field label="间隔执行周期" htmlFor={intervalValueId}>
                    <OpticalInput
                      id={intervalValueId}
                      type="number"
                      inputMode="decimal"
                      surface="z2"
                      min={draft.interval_unit === "minutes" ? 1 : 0.01}
                      step={draft.interval_unit === "minutes" ? 1 : "any"}
                      value={draft.interval_value}
                      disabled={saving}
                      onChange={(event) =>
                        pushDraft({ interval_value: event.target.value })
                      }
                      wrapperClassName="h-8 w-full"
                      className="optical-tabular h-8 font-mono text-xs"
                    />
                  </Field>
                  <Field label="时间单位">
                    <GabTabs
                      items={INTERVAL_UNIT_TABS}
                      value={draft.interval_unit}
                      onChange={(id) =>
                        handleIntervalUnitChange(id as IntervalUnit)
                      }
                      variant="segmented"
                      size="sm"
                      ariaLabel="间隔时间单位"
                    />
                  </Field>
                </div>

                <div className="pt-1">
                  <SwitchRow
                    label="限定触发时段"
                    checked={draft.interval_window_enabled}
                    onChange={(next) =>
                      pushDraft({ interval_window_enabled: next }, "flush")
                    }
                    disabled={saving}
                  />
                  <OpticalCollapse open={draft.interval_window_enabled}>
                    <div className="space-y-2 pt-2.5">
                      <div className="grid grid-cols-2 gap-3">
                        <Field label="时段开始" htmlFor={windowStartId}>
                          <TimePicker
                            id={windowStartId}
                            value={draft.interval_window_start}
                            onChange={(next) =>
                              pushDraft({ interval_window_start: next })
                            }
                            disabled={saving}
                          />
                        </Field>
                        <Field label="时段结束" htmlFor={windowEndId}>
                          <TimePicker
                            id={windowEndId}
                            value={draft.interval_window_end}
                            onChange={(next) =>
                              pushDraft({ interval_window_end: next })
                            }
                            disabled={saving}
                          />
                        </Field>
                      </div>
                      {windowIsOvernight ? (
                        <p className="gab-type-meta text-status-warning">
                          跨夜窗口（次日 {draft.interval_window_end} 结束）
                        </p>
                      ) : null}
                    </div>
                  </OpticalCollapse>
                </div>
              </div>
            ) : null}

            {draft.schedule_mode === "monthly" ? (
              <div className="space-y-3">
                <Field
                  label="每月触发日期"
                  action={
                    <div className="flex flex-wrap items-center gap-1">
                      {MONTHLY_PRESETS.map((preset) => {
                        const active =
                          !draft.monthly_last_day &&
                          sameDaySet(draft.month_days, preset.days);
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            aria-pressed={active}
                            disabled={saving}
                            onClick={() =>
                              pushDraft(
                                {
                                  month_days: [...preset.days],
                                  monthly_last_day: false,
                                },
                                "flush",
                              )
                            }
                            className="gab-chip h-7 px-2.5 text-[11px] font-medium"
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  }
                >
                  <div
                    role="group"
                    aria-label="每月触发日期"
                    className="grid grid-cols-7 gap-1.5"
                  >
                    {MONTH_DAYS.map((day) => {
                      const active = draft.month_days.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          aria-pressed={active}
                          aria-label={`${day}日`}
                          disabled={saving}
                          onClick={() => toggleMonthDay(day)}
                          className="optical-tabular gab-chip h-7 w-full justify-center text-[11px] font-medium"
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                </Field>

                <div className="space-y-3 pt-1">
                  <SwitchRow
                    label="月末最后一天"
                    checked={draft.monthly_last_day}
                    onChange={toggleMonthlyLastDay}
                    disabled={saving}
                  />

                  <Field label="触发时间" htmlFor={dailyTimeId}>
                    <TimePicker
                      id={dailyTimeId}
                      value={draft.daily_time}
                      onChange={(next) => pushDraft({ daily_time: next })}
                      disabled={saving}
                      className="w-[156px]"
                    />
                  </Field>
                </div>
              </div>
            ) : null}

            {draft.schedule_mode === "once" ? (
              <div className="space-y-2.5">
                <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-2">
                  <Field label="单次执行日期" htmlFor={onceDateId}>
                    <OpticalInput
                      id={onceDateId}
                      type="date"
                      surface="z2"
                      value={draft.once_date}
                      disabled={saving}
                      onChange={(event) =>
                        pushDraft({ once_date: event.target.value })
                      }
                      wrapperClassName="h-8 w-full"
                      className="optical-tabular h-8 font-mono text-xs"
                    />
                  </Field>
                  <Field label="单次执行时间" htmlFor={onceTimeId}>
                    <TimePicker
                      id={onceTimeId}
                      value={draft.once_time}
                      onChange={(next) => pushDraft({ once_time: next })}
                      disabled={saving}
                      className="w-full"
                    />
                  </Field>
                </div>
              </div>
            ) : null}
            </OpticalSlideView>
          </OpticalCollapse>
        </SectionGroup>

        <SectionGroup
          indexed
          title="终局与系统托管"
          divider
          bodyClassName="space-y-3"
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="完成后动作">
              <OpticalSelect<PostAction>
                options={POST_ACTION_OPTIONS}
                value={draft.post_action}
                onChange={(value) => pushDraft({ post_action: value }, "flush")}
                ariaLabel="完成后动作"
                disabled={saving}
                surface="z2"
                size="md"
                className="flex w-full"
                triggerClassName="w-full"
              />
            </Field>
            <Field label="动作触发条件">
              <OpticalSelect<ActionCondition>
                options={ACTION_CONDITION_OPTIONS}
                value={draft.action_condition}
                onChange={(value) =>
                  pushDraft({ action_condition: value }, "flush")
                }
                ariaLabel="动作触发条件"
                disabled={saving || draft.post_action === "none"}
                surface="z2"
                size="md"
                className="flex w-full"
                triggerClassName="w-full"
              />
            </Field>
          </div>

          <div className="space-y-1.5">
            <SwitchRow
              label="启用定时计划"
              checked={draft.enabled}
              onChange={(next) => pushDraft({ enabled: next }, "flush")}
              disabled={saving}
            />
            <SwitchRow
              label="同步至 Windows 任务计划程序"
              checked={draft.sync_to_windows}
              onChange={(next) => pushDraft({ sync_to_windows: next }, "flush")}
              disabled={saving}
            />
            {draft.sync_to_windows ? (
              <SwitchRow
                label="唤醒处于睡眠状态的电脑执行"
                checked={draft.wake_to_run}
                onChange={(next) => pushDraft({ wake_to_run: next }, "flush")}
                disabled={saving}
              />
            ) : null}
          </div>
        </SectionGroup>
      </form>
    </ModalShell>
  );
}

export default ScheduleEditorModal;
