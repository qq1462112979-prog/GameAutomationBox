import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type {
  ActionCondition,
  AppConfigSummary,
  PostAction,
  ScheduleItem,
  ScheduleMode,
  ScheduleTargetType,
  TaskQueueConfig,
} from "../../api/types.js";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import {
  OpticalCollapse,
  OpticalSegmentedControl,
  OpticalSelect,
  type OpticalSegmentedOption,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";
import {
  FlowPicker,
  type FlowPickerAdapter,
  type FlowPickerGame,
  type FlowPickerSelection,
} from "../common/FlowPicker.js";
import { TimePicker, normalizeTimeStr } from "../common/TimePicker.js";
import {
  ACTION_CONDITION_OPTIONS,
  POST_ACTION_OPTIONS,
  SCHEDULE_MODE_OPTIONS,
  WEEKDAY_OPTIONS,
  createEmptySchedule,
} from "./dashboardConstants.js";

export type ScheduleToolSummary = NonNullable<AppConfigSummary["tools"]>[number];

export interface ScheduleEditorModalProps {
  open: boolean;
  initialSchedule: ScheduleItem | null;
  queues: readonly TaskQueueConfig[];
  tools: readonly ScheduleToolSummary[];
  games?: readonly FlowPickerGame[];
  adapters?: readonly FlowPickerAdapter[];
  gameIconRevision?: number | string;
  toolIconRevisions?: Readonly<Record<string, number | string>>;
  saving?: boolean;
  onSave: (schedule: ScheduleItem) => Promise<void> | void;
  onClose: () => void;
}

type IntervalUnit = "minutes" | "hours";

interface ScheduleDraft {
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
const MONTH_DAYS: readonly number[] = Array.from({ length: 31 }, (_, index) => index + 1);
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

const TARGET_TYPE_OPTIONS: readonly OpticalSegmentedOption<ScheduleTargetType>[] = [
  { value: "queue", label: "流水线队列" },
  { value: "tool", label: "单个脚本" },
];

const MODE_OPTIONS: readonly OpticalSegmentedOption<ScheduleMode>[] =
  SCHEDULE_MODE_OPTIONS.map((option) => ({ value: option.value, label: option.label }));

const INTERVAL_UNIT_OPTIONS: readonly OpticalSegmentedOption<IntervalUnit>[] = [
  { value: "minutes", label: "分钟" },
  { value: "hours", label: "小时" },
];

const POST_ACTION_SELECT_OPTIONS: readonly OpticalSelectOption<PostAction>[] =
  POST_ACTION_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));

const ACTION_CONDITION_SELECT_OPTIONS: readonly OpticalSelectOption<ActionCondition>[] =
  ACTION_CONDITION_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));

const INPUT_CLASS =
  "h-9 w-full rounded-lg bg-surface-3 px-3 text-xs text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-subtle focus:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-60";
const INPUT_MONO_CLASS = `${INPUT_CLASS} optical-tabular font-mono`;

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function getNextDayDateString(): string {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return `${tomorrow.getFullYear()}-${pad2(tomorrow.getMonth() + 1)}-${pad2(tomorrow.getDate())}`;
}

function splitOnceDateTime(value: string | undefined): { date: string; time: string } | null {
  const match = /^(\d{4}-\d{2}-\d{2})[T ]((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?$/.exec(
    (value ?? "").trim()
  );
  if (!match) return null;
  return { date: match[1] ?? "", time: match[2] ?? "" };
}

function normalizeOnceDateTime(value: string): string | null {
  const parts = splitOnceDateTime(value);
  return parts ? `${parts.date} ${parts.time}` : null;
}

function sameDaySet(left: readonly number[], right: readonly number[]): boolean {
  const a = [...new Set(left)].sort((x, y) => x - y);
  const b = [...new Set(right)].sort((x, y) => x - y);
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function buildDraft(source: ScheduleItem): ScheduleDraft {
  const rawInterval =
    Number.isFinite(source.interval_minutes) && source.interval_minutes > 0
      ? Math.round(source.interval_minutes)
      : 240;
  const useHours = rawInterval >= 60 && rawInterval % 60 === 0;
  const weekdays = Array.isArray(source.weekdays)
    ? [...new Set(source.weekdays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))]
        .sort((a, b) => a - b)
    : [];
  const monthDays = Array.isArray(source.month_days)
    ? [...new Set(source.month_days.filter((day) => Number.isInteger(day) && day >= 1 && day <= 31))]
        .sort((a, b) => a - b)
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

function FieldLabel({
  children,
  htmlFor,
}: {
  children: ReactNode;
  htmlFor?: string;
}) {
  if (htmlFor) {
    return (
      <label htmlFor={htmlFor} className="mb-1.5 block text-[11px] font-medium text-ink-muted">
        {children}
      </label>
    );
  }
  return (
    <span className="mb-1.5 block text-[11px] font-medium text-ink-muted">{children}</span>
  );
}

function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="optical-switch disabled:cursor-not-allowed disabled:opacity-50"
    />
  );
}

function TimeField({
  id,
  value,
  onChange,
  disabled = false,
  className = "w-full",
}: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = wrapRef.current;
    if (!node) return;
    const handleInput = (event: Event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      const next = target.value.trim();
      if (HHMM_PATTERN.test(next)) onChange(next);
    };
    node.addEventListener("input", handleInput, true);
    node.addEventListener("change", handleInput, true);
    return () => {
      node.removeEventListener("input", handleInput, true);
      node.removeEventListener("change", handleInput, true);
    };
  }, [onChange]);

  return (
    <div ref={wrapRef} className={className}>
      <TimePicker
        id={id}
        value={value}
        onChange={onChange}
        disabled={disabled}
        className="w-full"
      />
    </div>
  );
}

/**
 * Schedule editor modal rendered as a Z3.5 frosted backdrop + Z2 solid surface dialog portal.
 * Locks `#optical-viewport` through `setOverlayOpen` while open and covers 100% of the
 * backend `ScheduleItem` contract with inline Chinese validation.
 */
export function ScheduleEditorModal({
  open,
  initialSchedule,
  queues,
  tools,
  games = EMPTY_GAMES,
  adapters = EMPTY_ADAPTERS,
  gameIconRevision,
  toolIconRevisions = EMPTY_TOOL_REVISIONS,
  saving = false,
  onSave,
  onClose,
}: ScheduleEditorModalProps) {
  const titleId = useId();
  const nameId = useId();
  const dailyTimeId = useId();
  const intervalValueId = useId();
  const windowStartId = useId();
  const windowEndId = useId();
  const onceDateId = useId();
  const onceTimeId = useId();
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;

  const baseSchedule = useMemo(
    () => initialSchedule ?? createEmptySchedule("", "queue"),
    [initialSchedule]
  );

  const [draft, setDraft] = useState<ScheduleDraft>(() => buildDraft(baseSchedule));
  const [error, setError] = useState<string | null>(null);

  const queueOptions = useMemo<readonly OpticalSelectOption[]>(
    () => queues.map((queue) => ({ value: queue.id, label: queue.name || queue.id })),
    [queues]
  );
  const toolOptions = useMemo<readonly OpticalSelectOption[]>(
    () => tools.map((tool) => ({ value: tool.id, label: tool.name || tool.id })),
    [tools]
  );

  useEffect(() => {
    if (!open) return;
    const next = buildDraft(baseSchedule);
    if (!next.target_id) {
      if (next.target_type === "queue") {
        const firstQueueId = queues[0]?.id;
        const firstToolId = tools[0]?.id;
        if (firstQueueId) {
          next.target_id = firstQueueId;
        } else if (firstToolId) {
          next.target_type = "tool";
          next.target_id = firstToolId;
        }
      } else {
        next.target_id = tools[0]?.id ?? "";
      }
    }
    setDraft(next);
    setError(null);
    // Intentionally reset only when the dialog opens or the edited schedule identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, baseSchedule]);

  useEffect(() => {
    if (!open) return;
    setOverlayOpen(true);
    return () => {
      setOverlayOpen(false);
    };
  }, [open, setOverlayOpen]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (saving) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, saving, onClose]);

  useEffect(() => {
    if (!open) return;
    nameInputRef.current?.focus({ preventScroll: true });
  }, [open]);

  if (typeof document === "undefined") return null;

  const patchDraft = (patch: Partial<ScheduleDraft>) => {
    setError(null);
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const handleBackdropClick = () => {
    if (!open || saving) return;
    onClose();
  };

  const handleTargetTypeChange = (nextType: ScheduleTargetType) => {
    if (nextType === draft.target_type) return;
    const nextOptions = nextType === "queue" ? queueOptions : toolOptions;
    patchDraft({
      target_type: nextType,
      target_id: nextOptions[0]?.value ?? "",
    });
  };

  const handleTargetChange = (next: FlowPickerSelection) => {
    patchDraft({
      target_type: next.targetType === "tool" ? "tool" : "queue",
      target_id: next.targetId,
    });
  };

  const handleModeChange = (nextMode: ScheduleMode) => {
    if (nextMode === draft.schedule_mode) return;
    const patch: Partial<ScheduleDraft> = { schedule_mode: nextMode };
    if (nextMode === "weekly") {
      if (draft.weekdays.length === 0) patch.weekdays = [0, 1, 2, 3, 4];
    } else if (nextMode === "daily") {
      patch.weekdays = [0, 1, 2, 3, 4, 5, 6];
    } else if (nextMode === "monthly") {
      if (draft.month_days.length === 0 && !draft.monthly_last_day) patch.month_days = [1];
    } else if (nextMode === "once") {
      if (!draft.once_date || !draft.once_time) {
        patch.once_date = getNextDayDateString();
        patch.once_time = "08:00";
      }
    }
    patchDraft(patch);
  };

  const handleIntervalUnitChange = (nextUnit: IntervalUnit) => {
    if (nextUnit === draft.interval_unit) return;
    const numeric = Number(draft.interval_value);
    let nextValue = draft.interval_value;
    if (Number.isFinite(numeric) && numeric > 0) {
      if (nextUnit === "hours") {
        nextValue = String(Math.max(0.01, Math.round((numeric / 60) * 100) / 100));
      } else {
        nextValue = String(Math.max(1, Math.round(numeric * 60)));
      }
    }
    patchDraft({ interval_unit: nextUnit, interval_value: nextValue });
  };

  const toggleWeekday = (day: number) => {
    const selected = draft.weekdays.includes(day);
    if (selected && draft.weekdays.length <= 1) {
      setError("每周模式至少需要选择一天");
      return;
    }
    setError(null);
    setDraft((prev) => ({
      ...prev,
      weekdays: selected
        ? prev.weekdays.filter((value) => value !== day)
        : [...prev.weekdays, day].sort((a, b) => a - b),
    }));
  };

  const toggleMonthDay = (day: number) => {
    const selected = draft.month_days.includes(day);
    if (selected && draft.month_days.length <= 1 && !draft.monthly_last_day) {
      setError("每月模式至少选择一个日期，或启用月末最后一天");
      return;
    }
    setError(null);
    setDraft((prev) => ({
      ...prev,
      month_days: selected
        ? prev.month_days.filter((value) => value !== day)
        : [...prev.month_days, day].sort((a, b) => a - b),
    }));
  };

  const toggleMonthlyLastDay = (next: boolean) => {
    if (!next && draft.month_days.length === 0) {
      setError("每月模式至少选择一个日期，或启用月末最后一天");
      return;
    }
    patchDraft({ monthly_last_day: next });
  };

  const windowIsOvernight = Boolean(
    draft.interval_window_enabled &&
      HHMM_PATTERN.test(draft.interval_window_start) &&
      HHMM_PATTERN.test(draft.interval_window_end) &&
      draft.interval_window_end < draft.interval_window_start
  );

  const buildSchedulePayload = (): ScheduleItem | string => {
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
        if (!HHMM_PATTERN.test(dailyTimeRaw)) return "请设置有效的触发时间 (HH:MM)";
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
          if (!HHMM_PATTERN.test(windowStartRaw) || !HHMM_PATTERN.test(windowEndRaw)) {
            return "限定触发时段的开始与结束时间格式无效";
          }
          if (windowStartRaw === windowEndRaw) {
            return "限定触发时段的开始与结束时间不能相同";
          }
        }
        break;
      }
      case "once": {
        const combined = draft.once_date.trim() && draft.once_time.trim()
          ? `${draft.once_date.trim()} ${draft.once_time.trim()}`
          : "";
        const normalized = normalizeOnceDateTime(combined);
        if (!normalized) return "请选择单次执行的日期与时间";
        onceDateTime = normalized;
        break;
      }
      default:
        return "不支持的周期模式";
    }

    const baseDailyTime = normalizeTimeStr(baseSchedule.daily_time, "04:30");
    const dailyTime = HHMM_PATTERN.test(dailyTimeRaw) ? dailyTimeRaw : baseDailyTime;
    const windowStart = HHMM_PATTERN.test(windowStartRaw)
      ? windowStartRaw
      : normalizeTimeStr(baseSchedule.interval_window_start, "08:00");
    const windowEnd = HHMM_PATTERN.test(windowEndRaw)
      ? windowEndRaw
      : normalizeTimeStr(baseSchedule.interval_window_end, "23:00");
    const fallbackInterval =
      Number.isFinite(baseSchedule.interval_minutes) && baseSchedule.interval_minutes > 0
        ? Math.round(baseSchedule.interval_minutes)
        : 240;
    const finalInterval = draft.schedule_mode === "interval" ? (intervalMinutes ?? 240) : (intervalMinutes ?? fallbackInterval);
    const finalOnce =
      draft.schedule_mode === "once"
        ? onceDateTime
        : (baseSchedule.once_datetime ?? "");

    const weekdays = [...new Set(draft.weekdays)]
      .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
      .sort((a, b) => a - b);
    const monthDays = [...new Set(draft.month_days)]
      .filter((day) => Number.isInteger(day) && day >= 1 && day <= 31)
      .sort((a, b) => a - b);

    return {
      ...baseSchedule,
      id: baseSchedule.id,
      name,
      enabled: draft.enabled,
      target_type: draft.target_type,
      target_id: targetId,
      schedule_mode: draft.schedule_mode,
      daily_time: dailyTime,
      interval_minutes: finalInterval,
      interval_window_enabled: draft.interval_window_enabled,
      interval_window_start: windowStart,
      interval_window_end: windowEnd,
      weekdays,
      month_days: monthDays,
      monthly_last_day: draft.monthly_last_day,
      once_datetime: finalOnce,
      post_action: draft.post_action,
      action_condition: draft.action_condition,
      sync_to_windows: draft.sync_to_windows,
      wake_to_run: draft.wake_to_run,
    };
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    const payload = buildSchedulePayload();
    if (typeof payload === "string") {
      setError(payload);
      return;
    }
    setError(null);
    void Promise.resolve()
      .then(() => onSave(payload))
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "保存定时计划失败，请稍后重试");
      });
  };

  const handleClose = () => {
    if (saving) return;
    onClose();
  };

  const intervalPreview = (() => {
    if (draft.schedule_mode !== "interval") return null;
    const minutes = resolveIntervalMinutes(draft);
    if (minutes === null) return null;
    return `等效每 ${minutes} 分钟执行一次`;
  })();

  return createPortal(
    <>
      <div
        className="optical-backdrop optical-backdrop-frosted gab-backdrop-enter"
        data-open={open ? "true" : "false"}
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <div
        className="optical-dialog-layer"
        data-open={open ? "true" : "false"}
        aria-hidden={open ? undefined : "true"}
      >
        <div
          className="optical-dialog gab-modal-enter flex max-h-[82dvh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl bg-surface-2 shadow-2xl"
          data-open={open ? "true" : "false"}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-busy={saving || undefined}
        >
          <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 items-start justify-between gap-3 px-5 pb-3 pt-5">
              <div className="min-w-0">
                <p className="gab-eyebrow">Schedule Editor</p>
                <h2 id={titleId} className="mt-1 truncate text-base font-medium text-ink-primary">
                  {initialSchedule === null ? "新建定时计划" : "配置定时计划"}
                </h2>
              </div>
              <button
                type="button"
                onClick={handleClose}
                disabled={saving}
                className="optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
                aria-label="关闭定时计划编辑器"
                title="关闭"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="gab-scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-4">
              <div>
                <FieldLabel htmlFor={nameId}>名称</FieldLabel>
                <input
                  ref={nameInputRef}
                  id={nameId}
                  type="text"
                  value={draft.name}
                  maxLength={80}
                  disabled={saving}
                  onChange={(event) => patchDraft({ name: event.target.value })}
                  placeholder="例如：每日二游日常清理"
                  className={INPUT_CLASS}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <FieldLabel>执行目标</FieldLabel>
                  <FlowPicker
                    games={games}
                    tools={tools}
                    queues={queues}
                    includeQueues={true}
                    value={{ targetType: draft.target_type, targetId: draft.target_id }}
                    onChange={handleTargetChange}
                    gameIconRevision={gameIconRevision}
                    toolIconRevisions={toolIconRevisions}
                    adapters={adapters}
                    disabled={saving}
                    placeholder={
                      draft.target_type === "queue" ? "选择流水线队列" : "选择单个脚本"
                    }
                    ariaLabel={draft.target_type === "queue" ? "选择流水线队列" : "选择单个脚本"}
                    className="w-full"
                  />
                </div>
                <div>
                  <FieldLabel>执行目标类型</FieldLabel>
                  <OpticalSegmentedControl<ScheduleTargetType>
                    options={TARGET_TYPE_OPTIONS}
                    value={draft.target_type}
                    onChange={handleTargetTypeChange}
                    ariaLabel="执行目标类型"
                  />
                </div>
              </div>

              <div>
                <FieldLabel>周期模式</FieldLabel>
                <OpticalSegmentedControl<ScheduleMode>
                  options={MODE_OPTIONS}
                  value={draft.schedule_mode}
                  onChange={handleModeChange}
                  ariaLabel="周期模式"
                />
              </div>

              {draft.schedule_mode === "daily" ? (
                <div className="flex flex-wrap items-end gap-3 rounded-xl bg-surface-3 px-3.5 py-3">
                  <div>
                    <FieldLabel htmlFor={dailyTimeId}>每日触发时间</FieldLabel>
                    <TimeField
                      id={dailyTimeId}
                      value={draft.daily_time}
                      onChange={(next) => patchDraft({ daily_time: next })}
                      disabled={saving}
                      className="w-[132px]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 pb-0.5">
                    <span className="text-[10px] text-ink-subtle">快捷</span>
                    {DAILY_TIME_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        disabled={saving}
                        onClick={() => patchDraft({ daily_time: preset })}
                        className={`optical-tabular inline-flex h-7 items-center justify-center whitespace-nowrap rounded-full px-2.5 font-mono text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                          draft.daily_time === preset
                            ? "bg-accent-bg text-ink-primary"
                            : "optical-btn-tonal"
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {draft.schedule_mode === "weekly" ? (
                <div className="rounded-xl bg-surface-3 px-3.5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <FieldLabel>每周触发日（至少选择 1 天）</FieldLabel>
                    <div
                      role="group"
                      aria-label="每周快捷预设"
                      className="mb-1.5 flex flex-wrap items-center gap-1.5"
                    >
                      {WEEKLY_PRESETS.map((preset) => {
                        const active = sameDaySet(draft.weekdays, preset.days);
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            aria-pressed={active}
                            disabled={saving}
                            onClick={() => patchDraft({ weekdays: [...preset.days] })}
                            className={`inline-flex h-7 items-center justify-center whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                              active ? "bg-accent-bg text-ink-primary" : "optical-btn-tonal"
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div role="group" aria-label="每周触发日" className="flex flex-wrap gap-1.5">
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
                          className={`inline-flex h-8 w-9 items-center justify-center rounded-full text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                            active ? "bg-accent-bg text-ink-primary" : "optical-btn-tonal"
                          }`}
                        >
                          {day.short}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-3">
                    <FieldLabel htmlFor={dailyTimeId}>触发时间</FieldLabel>
                    <TimeField
                      id={dailyTimeId}
                      value={draft.daily_time}
                      onChange={(next) => patchDraft({ daily_time: next })}
                      disabled={saving}
                      className="w-[132px]"
                    />
                  </div>
                </div>
              ) : null}

              {draft.schedule_mode === "interval" ? (
                <div className="rounded-xl bg-surface-3 px-3.5 py-3">
                  <div className="flex flex-wrap items-end gap-3">
                    <div>
                      <FieldLabel htmlFor={intervalValueId}>间隔执行周期</FieldLabel>
                      <input
                        id={intervalValueId}
                        type="number"
                        inputMode="decimal"
                        min={draft.interval_unit === "minutes" ? 1 : 0.01}
                        step={draft.interval_unit === "minutes" ? 1 : "any"}
                        value={draft.interval_value}
                        disabled={saving}
                        onChange={(event) => patchDraft({ interval_value: event.target.value })}
                        className={`${INPUT_MONO_CLASS} w-[132px]`}
                      />
                    </div>
                    <div>
                      <FieldLabel>时间单位</FieldLabel>
                      <OpticalSegmentedControl<IntervalUnit>
                        options={INTERVAL_UNIT_OPTIONS}
                        value={draft.interval_unit}
                        onChange={handleIntervalUnitChange}
                        ariaLabel="间隔时间单位"
                      />
                    </div>
                  </div>
                  {intervalPreview ? (
                    <p className="optical-tabular mt-2 font-mono text-[10px] text-ink-subtle">
                      {intervalPreview}
                    </p>
                  ) : null}

                  <div className="mt-3 flex items-center justify-between gap-3 border-t border-divider pt-3">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-ink-primary">限定触发时段</p>
                      <p className="mt-0.5 text-[10px] text-ink-subtle">
                        仅在每日指定的起止时间窗口内按间隔触发
                      </p>
                    </div>
                    <ToggleSwitch
                      checked={draft.interval_window_enabled}
                      onChange={(next) => patchDraft({ interval_window_enabled: next })}
                      ariaLabel="限定触发时段"
                      disabled={saving}
                    />
                  </div>
                  {draft.interval_window_enabled ? (
                    <>
                      <div className="mt-3 grid grid-cols-2 gap-3">
                        <div>
                          <FieldLabel htmlFor={windowStartId}>时段开始</FieldLabel>
                          <TimeField
                            id={windowStartId}
                            value={draft.interval_window_start}
                            onChange={(next) => patchDraft({ interval_window_start: next })}
                            disabled={saving}
                          />
                        </div>
                        <div>
                          <FieldLabel htmlFor={windowEndId}>时段结束</FieldLabel>
                          <TimeField
                            id={windowEndId}
                            value={draft.interval_window_end}
                            onChange={(next) => patchDraft({ interval_window_end: next })}
                            disabled={saving}
                          />
                        </div>
                      </div>
                      {windowIsOvernight ? (
                        <p className="mt-2 text-[10px] leading-4 text-status-warning">
                          跨夜窗口（次日 {draft.interval_window_end} 结束）
                        </p>
                      ) : null}
                    </>
                  ) : null}
                </div>
              ) : null}

              {draft.schedule_mode === "monthly" ? (
                <div className="rounded-xl bg-surface-3 px-3.5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <FieldLabel>每月触发日期（至少选择 1 日或启用月末）</FieldLabel>
                    <div
                      role="group"
                      aria-label="每月快捷预设"
                      className="mb-1.5 flex flex-wrap items-center gap-1.5"
                    >
                      {MONTHLY_PRESETS.map((preset) => {
                        const active =
                          !draft.monthly_last_day && sameDaySet(draft.month_days, preset.days);
                        return (
                          <button
                            key={preset.label}
                            type="button"
                            aria-pressed={active}
                            disabled={saving}
                            onClick={() =>
                              patchDraft({
                                month_days: [...preset.days],
                                monthly_last_day: false,
                              })
                            }
                            className={`inline-flex h-7 items-center justify-center whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                              active ? "bg-accent-bg text-ink-primary" : "optical-btn-tonal"
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div role="group" aria-label="每月触发日期" className="grid grid-cols-7 gap-1.5">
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
                          className={`optical-tabular inline-flex h-7 items-center justify-center rounded-opt-sm text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                            active ? "bg-accent-bg text-ink-primary" : "optical-btn-tonal"
                          }`}
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-3 border-t border-divider pt-3">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-ink-primary">月末最后一天</p>
                      <p className="mt-0.5 text-[10px] text-ink-subtle">
                        自动适配当月 28 / 29 / 30 / 31 日
                      </p>
                    </div>
                    <ToggleSwitch
                      checked={draft.monthly_last_day}
                      onChange={toggleMonthlyLastDay}
                      ariaLabel="月末最后一天"
                      disabled={saving}
                    />
                  </div>
                  <div className="mt-3">
                    <FieldLabel htmlFor={dailyTimeId}>触发时间</FieldLabel>
                    <TimeField
                      id={dailyTimeId}
                      value={draft.daily_time}
                      onChange={(next) => patchDraft({ daily_time: next })}
                      disabled={saving}
                      className="w-[132px]"
                    />
                  </div>
                </div>
              ) : null}

              {draft.schedule_mode === "once" ? (
                <div className="rounded-xl bg-surface-3 px-3.5 py-3">
                  <div className="flex flex-wrap items-end gap-3">
                    <div>
                      <FieldLabel htmlFor={onceDateId}>单次执行日期</FieldLabel>
                      <input
                        id={onceDateId}
                        type="date"
                        value={draft.once_date}
                        disabled={saving}
                        onChange={(event) => patchDraft({ once_date: event.target.value })}
                        className={`${INPUT_MONO_CLASS} w-[180px]`}
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor={onceTimeId}>单次执行时间</FieldLabel>
                      <TimeField
                        id={onceTimeId}
                        value={draft.once_time}
                        onChange={(next) => patchDraft({ once_time: next })}
                        disabled={saving}
                        className="w-[132px]"
                      />
                    </div>
                  </div>
                  <p className="mt-1.5 text-[10px] text-ink-subtle">
                    按本机本地时间执行一次，保存后将转换为 YYYY-MM-DD HH:MM。
                  </p>
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <FieldLabel>完成后动作</FieldLabel>
                  <OpticalSelect<PostAction>
                    options={POST_ACTION_SELECT_OPTIONS}
                    value={draft.post_action}
                    onChange={(value) => patchDraft({ post_action: value })}
                    ariaLabel="完成后动作"
                    disabled={saving}
                    size="md"
                    className="flex w-full"
                    triggerClassName="w-full"
                  />
                </div>
                <div>
                  <FieldLabel>动作触发条件</FieldLabel>
                  <OpticalSelect<ActionCondition>
                    options={ACTION_CONDITION_SELECT_OPTIONS}
                    value={draft.action_condition}
                    onChange={(value) => patchDraft({ action_condition: value })}
                    ariaLabel="动作触发条件"
                    disabled={saving || draft.post_action === "none"}
                    size="md"
                    className="flex w-full"
                    triggerClassName="w-full"
                  />
                  {draft.post_action === "none" ? (
                    <p className="mt-1 text-[10px] text-ink-subtle">
                      未选择完成后动作时无需触发条件。
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-3 rounded-xl bg-surface-3 px-3.5 py-2.5">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-ink-primary">保存后立即启用定时计划</p>
                    <p className="mt-0.5 text-[10px] text-ink-subtle">
                      关闭后保留配置，但不会按周期自动触发
                    </p>
                  </div>
                  <ToggleSwitch
                    checked={draft.enabled}
                    onChange={(next) => patchDraft({ enabled: next })}
                    ariaLabel="保存后立即启用定时计划"
                    disabled={saving}
                  />
                </div>

                <div className="rounded-xl bg-surface-3 px-3.5 py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-ink-primary">
                        同步至 Windows 任务计划程序 (支持息屏/休眠唤醒)
                      </p>
                      <p className="mt-0.5 text-[10px] text-ink-subtle">
                        即使退出 GAB 进程也能由系统计划任务准时拉起执行
                      </p>
                    </div>
                    <ToggleSwitch
                      checked={draft.sync_to_windows}
                      onChange={(next) => patchDraft({ sync_to_windows: next })}
                      ariaLabel="同步至 Windows 任务计划程序"
                      disabled={saving}
                    />
                  </div>
                  <div className="mt-2 flex items-center gap-1.5 text-[10px]">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        draft.sync_to_windows ? "bg-status-success" : "bg-ink-subtle"
                      }`}
                      aria-hidden="true"
                    />
                    <span
                      className={
                        draft.sync_to_windows ? "text-status-success" : "text-ink-subtle"
                      }
                    >
                      {draft.sync_to_windows
                        ? "已托管至 Windows 计划任务"
                        : "仅 GAB 运行时触发"}
                    </span>
                  </div>
                  <OpticalCollapse open={draft.sync_to_windows}>
                    <div className="pt-3">
                      <div className="flex items-center justify-between gap-3 border-t border-divider pt-3">
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-ink-primary">
                            唤醒处于睡眠状态的电脑执行
                          </p>
                          <p className="mt-0.5 text-[10px] text-ink-subtle">
                            允许 Windows 计划任务在睡眠或休眠状态下唤醒本机
                          </p>
                        </div>
                        <ToggleSwitch
                          checked={draft.wake_to_run}
                          onChange={(next) => patchDraft({ wake_to_run: next })}
                          ariaLabel="唤醒处于睡眠状态的电脑执行"
                          disabled={saving}
                        />
                      </div>
                    </div>
                  </OpticalCollapse>
                </div>
              </div>
            </div>

            <div className="shrink-0 border-t border-divider px-5 py-3.5">
              {error ? (
                <div
                  role="alert"
                  className="mb-3 rounded-lg bg-surface-3 px-3 py-2 text-[11px] leading-5 text-status-danger"
                >
                  {error}
                </div>
              ) : null}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={saving}
                  className="optical-btn-tonal inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="optical-btn-primary inline-flex h-8 min-w-[96px] items-center justify-center whitespace-nowrap rounded-full px-4 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {saving ? "保存中…" : "保存计划"}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </>,
    document.body
  );
}

export default ScheduleEditorModal;
