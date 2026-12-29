import { ChevronRight } from "lucide-react";
import type {
  ResolvedProcess,
  RunHistoryRecord,
  ToolEntry,
} from "../../api/types.js";
import {
  formatClockTime,
  formatCompactDuration,
  resolveHistoryStatusMeta,
} from "../../lib/calendarUtils.js";
import { ToolAvatar, type ToolAvatarTool } from "../../lib/icons.js";
import { GabBadge } from "../ui/index.js";

export interface RunHistoryRecordListProps {
  records: readonly RunHistoryRecord[];
  toolMap: ReadonlyMap<string, ResolvedProcess>;
  /** Optional ToolEntry lookup (keyed by tool_id) for resolving parent tool icons. */
  toolsById?: ReadonlyMap<string, ToolEntry>;
  toolIconRevisions?: Record<string, number>;
  globalToolIconRevision?: number;
  /** When true (e.g. cross-day execution list), shows `YYYY-MM-DD HH:MM:SS` instead of clock time only. */
  showDate?: boolean;
  /** Optional `data-testid` prefix per row (e.g. `mobile-history-row-`). */
  rowTestIdPrefix?: string;
  onSelectRecord: (record: RunHistoryRecord) => void;
}

function formatRecordTimestamp(
  startTime: string | undefined,
  showDate: boolean,
): string {
  if (!showDate) return formatClockTime(startTime);
  const raw = (startTime || "").trim();
  if (!raw) return "--:--";
  return raw;
}

/**
 * Shared frameless run-history list SSOT (reused by both `RunHistoryCalendar` compact
 * day records and `MobileHistoryTab` execution history list).
 * Renders directly on canvas with `divide-y divide-divider` and zero outer card frame.
 */
export function RunHistoryRecordList({
  records,
  toolMap,
  toolsById,
  toolIconRevisions,
  globalToolIconRevision,
  showDate = false,
  rowTestIdPrefix,
  onSelectRecord,
}: RunHistoryRecordListProps) {
  return (
    <div className="divide-y divide-divider" role="list">
      {records.map((record) => {
        const proc = record.tool_id ? toolMap.get(record.tool_id) : undefined;
        const parentTool: ToolAvatarTool | null =
          (proc?.tool_id ? toolsById?.get(proc.tool_id) : undefined) ??
          (record.tool_id ? toolsById?.get(record.tool_id) : undefined) ??
          proc ??
          (record.tool_id
            ? { id: record.tool_id, name: record.tool_name }
            : null);

        const revKey = parentTool?.id || record.tool_id || "";
        const revision =
          (revKey ? toolIconRevisions?.[revKey] : undefined) ??
          (record.tool_id ? toolIconRevisions?.[record.tool_id] : undefined) ??
          globalToolIconRevision ??
          0;
        const statusMeta = resolveHistoryStatusMeta(record);
        const title = record.tool_name || record.tool_id || "未知任务";

        return (
          <button
            key={record.run_id}
            type="button"
            role="listitem"
            data-testid={
              rowTestIdPrefix ? `${rowTestIdPrefix}${record.run_id}` : undefined
            }
            onClick={() => onSelectRecord(record)}
            aria-label={`查看 ${title} 运行日志`}
            className="group flex w-full cursor-pointer items-center gap-2.5 px-1.5 py-2.5 text-left transition-colors hover:bg-surface-1/60 focus-visible:outline-[1.5px] focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--opt-focus-outline)]"
          >
            <ToolAvatar tool={parentTool} size={22} revision={revision} />
            <div className="min-w-0 flex-1">
              <p className="gab-type-body truncate font-medium text-ink-primary">
                {title}
              </p>
              <p className="optical-tabular mt-0.5 truncate font-mono text-[11px] tabular-nums text-ink-muted">
                {formatRecordTimestamp(record.start_time, showDate)} ·{" "}
                {formatCompactDuration(record.duration_seconds)}
              </p>
            </div>
            <GabBadge
              tone={statusMeta.tone}
              size="sm"
              dot
              className="shrink-0"
            >
              {statusMeta.label}
            </GabBadge>
            <ChevronRight
              className="h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink-primary"
              aria-hidden="true"
            />
          </button>
        );
      })}
    </div>
  );
}

export default RunHistoryRecordList;
