import type { HistoryCalendarDay, RunHistoryRecord } from "../api/types.js";
import type { GabBadgeTone } from "../components/ui/index.js";

/**
 * 日历单元格精简 4 态判定：
 * - none: 无运行历史
 * - all_success: 全部成功
 * - partial: 部分成功（同时存在成功与异常，或仅进行中）
 * - all_failed: 全部失败（存在异常且无成功）
 */
export type CalendarDayVerdict = "none" | "all_success" | "partial" | "all_failed";

export const DAY_VERDICT_LABELS: Record<CalendarDayVerdict, string> = {
  none: "无运行历史",
  all_success: "全部成功",
  partial: "部分成功",
  all_failed: "全部失败",
};

export type CalendarIntensityLevel = 0 | 1 | 2 | 3 | 4;
export type CalendarIntensityMetric = "completed" | "abnormal";

export interface CalendarGridCell {
  date: string;
  dayOfMonth: number;
  inRange: boolean;
  isToday: boolean;
  verdict: CalendarDayVerdict;
  intensity: CalendarIntensityLevel;
  stats: HistoryCalendarDay | null;
}

export interface YearMonthLabel {
  month: number;
  label: string;
  weekIndex: number;
}

export interface YearHeatmapMatrix {
  weeks: CalendarGridCell[][];
  monthLabels: YearMonthLabel[];
}

export const WEEKDAY_LABELS_MON_FIRST = ["一", "二", "三", "四", "五", "六", "日"] as const;

const WEEKDAY_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function getCurrentLocalMonth(refDate: Date = new Date()): string {
  return `${refDate.getFullYear()}-${pad2(refDate.getMonth() + 1)}`;
}

export function getCurrentLocalDate(refDate: Date = new Date()): string {
  return `${refDate.getFullYear()}-${pad2(refDate.getMonth() + 1)}-${pad2(refDate.getDate())}`;
}

export function getCurrentLocalYear(refDate: Date = new Date()): number {
  return refDate.getFullYear();
}

export function parseMonthParts(month: string): { year: number; mon: number } | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month.trim());
  if (!match) return null;
  return { year: Number(match[1]), mon: Number(match[2]) };
}

export function shiftMonth(month: string, delta: number): string {
  const parts = parseMonthParts(month);
  if (!parts) return getCurrentLocalMonth();
  const shifted = new Date(parts.year, parts.mon - 1 + delta, 1);
  return `${shifted.getFullYear()}-${pad2(shifted.getMonth() + 1)}`;
}

export function formatMonthHeading(month: string): string {
  const parts = parseMonthParts(month);
  if (!parts) return month;
  return `${parts.year}年 ${parts.mon}月`;
}

export function formatYearHeading(year: number): string {
  return `${year}年`;
}

export function formatDateHeading(dateStr: string): string {
  const match = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(dateStr.trim());
  if (!match) return dateStr;
  const year = Number(match[1]);
  const mon = Number(match[2]);
  const day = Number(match[3]);
  const weekday = WEEKDAY_ZH[new Date(year, mon - 1, day).getDay()] ?? "";
  return `${mon}月${day}日 · ${weekday}`;
}

export function formatCompactDuration(seconds: number | undefined | null): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return "0s";
  }
  const totalSec = Math.round(seconds);
  if (totalSec < 60) return `${totalSec}s`;
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  }
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function formatClockTime(timestamp: string | undefined | null): string {
  if (!timestamp) return "--:--";
  const match = /(\d{2}:\d{2})(?::\d{2})?/.exec(timestamp);
  return match ? match[1] : timestamp;
}

/**
 * 将单日统计收敛为 4 种精简状态
 */
export function resolveDayVerdict(
  stats: HistoryCalendarDay | null | undefined
): CalendarDayVerdict {
  if (!stats || stats.total <= 0) return "none";
  if (stats.completed > 0 && stats.abnormal === 0) return "all_success";
  if (stats.completed === 0 && stats.abnormal > 0) return "all_failed";
  return "partial";
}

/**
 * 将单日运行次数映射为统一 0-4 级热力颜色梯度（0=无记录，1-4=相对峰值强度）
 */
export function resolveDayIntensityLevel(
  total: number,
  maxDailyRuns: number
): CalendarIntensityLevel {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const ceiling = Math.max(1, maxDailyRuns);
  if (ceiling <= 4) {
    return Math.min(4, Math.max(1, Math.round(total))) as CalendarIntensityLevel;
  }
  const ratio = total / ceiling;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

export function formatDayCellTooltip(
  dateKey: string,
  verdict: CalendarDayVerdict,
  stats: HistoryCalendarDay | null
): string {
  const verdictLabel = DAY_VERDICT_LABELS[verdict];
  if (!stats || stats.total <= 0) {
    return `${dateKey} · ${verdictLabel}`;
  }
  return `${dateKey} · 共 ${stats.total} 次（完成 ${stats.completed}，异常 ${stats.abnormal}）`;
}

function readIntensityCount(
  stats: HistoryCalendarDay | null | undefined,
  metric: CalendarIntensityMetric
): number {
  if (!stats) return 0;
  return metric === "abnormal" ? stats.abnormal : stats.completed;
}

/**
 * 构建周一为首列的完整月历色块网格（35 或 42 格）
 * 默认仅按成功次数（completed）判定热力梯度；在「仅异常」视图下按异常次数（abnormal）判定。
 */
export function buildMonthGridCells(
  month: string,
  dayMap: ReadonlyMap<string, HistoryCalendarDay>,
  todayStr: string,
  metric: CalendarIntensityMetric = "completed"
): CalendarGridCell[] {
  const parts = parseMonthParts(month);
  if (!parts) return [];
  const { year, mon } = parts;
  const firstOfMonth = new Date(year, mon - 1, 1);
  const daysInMonth = new Date(year, mon, 0).getDate();
  const leadingEmpty = (firstOfMonth.getDay() + 6) % 7;
  const totalVisible = Math.ceil((leadingEmpty + daysInMonth) / 7) * 7;

  let peak = 0;
  for (const item of dayMap.values()) {
    const val = readIntensityCount(item, metric);
    if (val > peak) peak = val;
  }

  const cells: CalendarGridCell[] = [];
  for (let idx = 0; idx < totalVisible; idx += 1) {
    const dayOffset = idx - leadingEmpty + 1;
    const cellDate = new Date(year, mon - 1, dayOffset);
    const cellYear = cellDate.getFullYear();
    const cellMon = cellDate.getMonth() + 1;
    const cellDay = cellDate.getDate();
    const dateKey = `${cellYear}-${pad2(cellMon)}-${pad2(cellDay)}`;
    const inRange = cellYear === year && cellMon === mon;
    const stats = inRange ? (dayMap.get(dateKey) ?? null) : null;
    cells.push({
      date: dateKey,
      dayOfMonth: cellDay,
      inRange,
      isToday: inRange && dateKey === todayStr,
      verdict: inRange ? resolveDayVerdict(stats) : "none",
      intensity: inRange
        ? resolveDayIntensityLevel(readIntensityCount(stats, metric), peak)
        : 0,
      stats,
    });
  }
  return cells;
}

/**
 * 构建全年 52-53 周 × 7 天（周一到周日）的贡献热力矩阵 + 底部月份坐标
 */
export function buildYearHeatmapMatrix(
  year: number,
  dayMap: ReadonlyMap<string, HistoryCalendarDay>,
  todayStr: string,
  metric: CalendarIntensityMetric = "completed"
): YearHeatmapMatrix {
  const jan1 = new Date(year, 0, 1);
  const dec31 = new Date(year, 11, 31);
  const leadingEmpty = (jan1.getDay() + 6) % 7;
  const trailingEmpty = 6 - ((dec31.getDay() + 6) % 7);

  let peak = 0;
  for (const item of dayMap.values()) {
    const val = readIntensityCount(item, metric);
    if (val > peak) peak = val;
  }

  const startCursor = new Date(year, 0, 1 - leadingEmpty);
  const endCursor = new Date(year, 11, 31 + trailingEmpty);

  const weeks: CalendarGridCell[][] = [];
  const monthLabels: YearMonthLabel[] = [];
  const seenMonths = new Set<number>();

  let currentWeek: CalendarGridCell[] = [];
  const cursor = new Date(startCursor.getTime());

  while (cursor <= endCursor) {
    const cYear = cursor.getFullYear();
    const cMon = cursor.getMonth() + 1;
    const cDay = cursor.getDate();
    const dateKey = `${cYear}-${pad2(cMon)}-${pad2(cDay)}`;
    const inRange = cYear === year;
    const stats = inRange ? (dayMap.get(dateKey) ?? null) : null;

    if (inRange && cDay === 1 && !seenMonths.has(cMon)) {
      seenMonths.add(cMon);
      monthLabels.push({
        month: cMon,
        label: `${cMon}月`,
        weekIndex: weeks.length,
      });
    }

    currentWeek.push({
      date: dateKey,
      dayOfMonth: cDay,
      inRange,
      isToday: inRange && dateKey === todayStr,
      verdict: inRange ? resolveDayVerdict(stats) : "none",
      intensity: inRange
        ? resolveDayIntensityLevel(readIntensityCount(stats, metric), peak)
        : 0,
      stats,
    });

    if (currentWeek.length === 7) {
      weeks.push(currentWeek);
      currentWeek = [];
    }

    cursor.setDate(cursor.getDate() + 1);
  }

  if (currentWeek.length > 0) {
    weeks.push(currentWeek);
  }

  return { weeks, monthLabels };
}

export function pickDefaultSelectedDate(
  month: string,
  days: readonly HistoryCalendarDay[],
  todayStr: string
): string {
  if (todayStr.startsWith(`${month}-`)) {
    return todayStr;
  }
  for (let i = days.length - 1; i >= 0; i -= 1) {
    if (days[i].total > 0) {
      return days[i].date;
    }
  }
  return `${month}-01`;
}

export function shiftDateWithinMonth(dateStr: string, deltaDays: number, month: string): string {
  const parts = parseMonthParts(month);
  const match = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.exec(dateStr);
  if (!parts || !match) return `${month}-01`;
  const daysInMonth = new Date(parts.year, parts.mon, 0).getDate();
  const nextDay = Math.max(1, Math.min(daysInMonth, Number(match[3]) + deltaDays));
  return `${parts.year}-${pad2(parts.mon)}-${pad2(nextDay)}`;
}

export function resolveHistoryStatusMeta(record: RunHistoryRecord): {
  label: string;
  tone: GabBadgeTone;
} {
  const status = (record.effective_status || record.status || "").toLowerCase();
  if (status === "completed" || status === "success" || status === "done") {
    return { label: "正常完成 (0)", tone: "success" };
  }
  if (status === "running" || status === "started") {
    return { label: "运行中", tone: "running" };
  }
  if (status === "stuck") {
    return { label: "卡死拦截", tone: "warning" };
  }
  if (status === "failed" || status === "error") {
    const code = record.exit_code;
    return {
      label:
        typeof code === "number" && Number.isFinite(code)
          ? `异常 (${code})`
          : "异常",
      tone: "danger",
    };
  }
  if (
    status === "terminated" ||
    status === "cancelled" ||
    status === "aborted"
  ) {
    return { label: "手动终止", tone: "neutral" };
  }
  return { label: record.status || "未知", tone: "neutral" };
}
