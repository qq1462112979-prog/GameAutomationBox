import type {
  ActionCondition,
  PostAction,
  ScheduleItem,
  ScheduleMode,
  SequenceStep,
  TaskQueueConfig,
} from "../../api/types";

export const POST_ACTION_OPTIONS: {
  value: PostAction;
  label: string;
  description?: string;
}[] = [
  { value: "none", label: "无操作" },
  { value: "close_games", label: "关闭关联游戏/模拟器" },
  { value: "close_gab_window", label: "隐藏 GAB 窗口到托盘" },
  { value: "exit_gab", label: "彻底退出 GAB" },
  { value: "system_sleep", label: "系统睡眠" },
  { value: "system_shutdown", label: "系统关机（60s 倒计时）" },
];

export const ACTION_CONDITION_OPTIONS: {
  value: ActionCondition;
  label: string;
}[] = [
  { value: "on_success", label: "仅全部成功时执行" },
  { value: "always", label: "无论成功失败均执行" },
  { value: "on_failure", label: "仅存在失败时执行" },
];

export const SCHEDULE_MODE_OPTIONS: {
  value: ScheduleMode;
  label: string;
}[] = [
  { value: "daily", label: "每日" },
  { value: "weekly", label: "每周" },
  { value: "interval", label: "间隔循环" },
  { value: "monthly", label: "每月" },
  { value: "once", label: "单次定时" },
];

export const WEEKDAY_OPTIONS: Array<{
  value: number;
  short: string;
  label: string;
}> = [
  { value: 0, short: "一", label: "周一" },
  { value: 1, short: "二", label: "周二" },
  { value: 2, short: "三", label: "周三" },
  { value: 3, short: "四", label: "周四" },
  { value: 4, short: "五", label: "周五" },
  { value: 5, short: "六", label: "周六" },
  { value: 6, short: "日", label: "周日" },
];

function findOptionLabel<T extends string>(
  options: readonly { value: T; label: string }[],
  value: string | undefined,
  fallback: string
): string {
  const match = options.find((option) => option.value === value);
  if (match) return match.label;
  const raw = value?.trim();
  return raw ? raw : fallback;
}

export function getPostActionLabel(action?: string): string {
  return findOptionLabel(POST_ACTION_OPTIONS, action, "无操作");
}

export function getActionConditionLabel(condition?: string): string {
  return findOptionLabel(ACTION_CONDITION_OPTIONS, condition, "仅全部成功时执行");
}

export function getScheduleModeLabel(mode?: string): string {
  return findOptionLabel(SCHEDULE_MODE_OPTIONS, mode, "每日");
}

function normalizeWeekdays(days: readonly number[] | undefined): number[] {
  if (!Array.isArray(days)) return [];
  return [
    ...new Set(
      days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    ),
  ].sort((a, b) => a - b);
}

function normalizeMonthDays(days: readonly number[] | undefined): number[] {
  if (!Array.isArray(days)) return [];
  return [
    ...new Set(
      days.filter((day) => Number.isInteger(day) && day >= 1 && day <= 31)
    ),
  ].sort((a, b) => a - b);
}

function formatIntervalSummary(schedule: ScheduleItem): string {
  const raw = Number(schedule.interval_minutes);
  const minutes =
    Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 240;
  const cycle =
    minutes >= 60 && minutes % 60 === 0
      ? `每 ${minutes / 60} 小时`
      : `每 ${minutes} 分钟`;

  if (!schedule.interval_window_enabled) return cycle;

  const start = schedule.interval_window_start || "08:00";
  const end = schedule.interval_window_end || "23:00";
  return `${cycle} (${start}–${end})`;
}

export function getDefaultOnceDatetime(): {
  date: string;
  time: string;
  combined: string;
} {
  const now = new Date();
  const next = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    8,
    0,
    0,
    0
  );
  const y = next.getFullYear();
  const m = String(next.getMonth() + 1).padStart(2, "0");
  const d = String(next.getDate()).padStart(2, "0");
  const date = `${y}-${m}-${d}`;
  const time = "08:00";
  return { date, time, combined: `${date} ${time}` };
}

function formatOnceSummary(rawValue: string | undefined): string {
  const raw = (rawValue ?? "").trim().replace("T", " ");
  if (!raw) return "单次 未设置时间";
  const currentYear = String(new Date().getFullYear());
  const matched = raw.match(/^(\d{4})-(\d{2}-\d{2})\s+(\d{2}:\d{2})/);
  if (matched) {
    const year = matched[1] ?? "";
    const monthDayTime = `${matched[2] ?? ""} ${matched[3] ?? ""}`;
    return `单次 ${year === currentYear ? monthDayTime : `${year}-${monthDayTime}`}`;
  }
  return `单次 ${raw.slice(0, 16)}`;
}

export function formatScheduleSummary(schedule: ScheduleItem): string {
  const time = schedule.daily_time || "04:30";
  const weekdays = normalizeWeekdays(schedule.weekdays);
  const weekdayKey = weekdays.join(",");
  const weekdayText =
    weekdays
      .map((day) => WEEKDAY_OPTIONS[day]?.short ?? "")
      .filter(Boolean)
      .join("、") || "未选择";

  switch (schedule.schedule_mode) {
    case "weekly": {
      if (weekdays.length === 7) return `每周 每日 ${time}`;
      if (weekdayKey === "0,1,2,3,4") return `工作日 ${time}`;
      if (weekdayKey === "5,6") return `周末 ${time}`;
      return `每周 ${weekdayText} ${time}`;
    }
    case "interval":
      return formatIntervalSummary(schedule);
    case "monthly": {
      const dayParts = normalizeMonthDays(schedule.month_days).map(
        (day) => `${day}日`
      );
      if (schedule.monthly_last_day) dayParts.push("月末");
      if (dayParts.length === 0) dayParts.push("1日");
      const summary =
        dayParts.length > 3
          ? `${dayParts.slice(0, 3).join("、")}等 ${dayParts.length} 天`
          : dayParts.join("、");
      return `每月 ${summary} ${time}`;
    }
    case "once":
      return formatOnceSummary(schedule.once_datetime);
    case "daily":
    default:
      if (weekdays.length > 0 && weekdays.length < 7) {
        if (weekdayKey === "0,1,2,3,4") return `工作日 ${time}`;
        if (weekdayKey === "5,6") return `周末 ${time}`;
        return `每周 ${weekdayText} ${time}`;
      }
      return `每天 ${time}`;
  }
}

const ID_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const ID_RANDOM_LENGTH = 8;
const ID_PREFIX_MAX_LENGTH = 64 - ID_RANDOM_LENGTH - 1;

function randomIdPart(length: number): string {
  let result = "";
  for (let index = 0; index < length; index += 1) {
    result += ID_ALPHABET.charAt(Math.floor(Math.random() * ID_ALPHABET.length));
  }
  return result;
}

export function generateShortId(prefix?: string): string {
  const safePrefix = (prefix ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, ID_PREFIX_MAX_LENGTH);
  const randomPart = randomIdPart(ID_RANDOM_LENGTH);
  return safePrefix ? `${safePrefix}_${randomPart}` : randomPart;
}

export function createDefaultQueue(): TaskQueueConfig {
  return {
    id: "queue_daily_main",
    name: "日常集中执行序列",
    steps: [],
    post_action: "none",
    action_condition: "on_success",
  };
}

export function createStepForTool(
  toolId: string,
  overrides?: Partial<SequenceStep>
): SequenceStep {
  return {
    step_id: generateShortId("step"),
    tool_id: toolId,
    enabled: true,
    param_mode: "preset",
    override_args: "",
    use_gui_mode: false,
    wait_after_seconds: 10,
    ...(overrides ?? {}),
  };
}

export function createEmptySchedule(
  defaultTargetId: string,
  defaultTargetType: "queue" | "tool" = "queue"
): ScheduleItem {
  return {
    id: generateShortId("sched"),
    name: "新定时计划",
    enabled: true,
    target_type: defaultTargetType,
    target_id: defaultTargetId,
    schedule_mode: "daily",
    daily_time: "04:30",
    interval_minutes: 240,
    interval_window_enabled: false,
    interval_window_start: "08:00",
    interval_window_end: "23:00",
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    month_days: [1],
    monthly_last_day: false,
    once_datetime: "",
    post_action: "none",
    action_condition: "always",
    sync_to_windows: false,
    wake_to_run: true,
  };
}

function makeUniqueCloneName(
  sourceName: string,
  existingNames: readonly string[]
): string {
  const cleanedSource = sourceName
    .trim()
    .replace(/\s*(?:\(副本(?:\s+\d+)?\)|副本(?:\s+\d+)?)$/, "")
    .trim();
  const baseSourceName = cleanedSource || "定时计划";
  const existing = new Set(existingNames);
  const baseName = `${baseSourceName} 副本`;
  if (!existing.has(baseName)) return baseName;

  let suffix = 2;
  while (existing.has(`${baseName} ${suffix}`)) {
    suffix += 1;
  }
  return `${baseName} ${suffix}`;
}

export function cloneScheduleItem(
  source: ScheduleItem,
  existingNames: readonly string[]
): ScheduleItem {
  return {
    ...source,
    id: generateShortId("sched"),
    name: makeUniqueCloneName(source.name, existingNames),
    weekdays: [...(source.weekdays ?? [])],
    month_days: [...(source.month_days ?? [])],
    last_triggered_date: null,
    last_triggered_ts: 0,
    sync_to_windows: false,
  };
}
