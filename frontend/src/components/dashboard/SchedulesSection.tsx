import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  Clock,
  Copy,
  ListChecks,
  Monitor,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  Zap,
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
  GameEntry,
  PostAction,
  ScheduleItem,
  ScheduleMode,
  ScheduleState,
  ScheduleTargetType,
  TaskQueueConfig,
  WindowsSyncResult,
} from "../../api/types.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";
import {
  isEditableContextTarget,
  useContextMenu,
  type ContextMenuContextValue,
  type ContextMenuItem,
  type ContextMenuMeta,
} from "../common/ContextMenu.js";
import type { FlowPickerAdapter } from "../common/FlowPicker.js";
import { ToolAvatar } from "../../lib/icons.js";
import { setCollapseState, useCollapseMemory } from "../../lib/uiMemory.js";
import {
  ACTION_CONDITION_OPTIONS,
  POST_ACTION_OPTIONS,
  cloneScheduleItem,
  createEmptySchedule,
  formatScheduleSummary,
  getActionConditionLabel,
  getPostActionLabel,
  getScheduleModeLabel,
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

const MENU_ICON_CLASS = "h-3.5 w-3.5 shrink-0";

interface FallbackMenuState {
  x: number;
  y: number;
  title: string;
  subtitle: string;
  items: readonly ContextMenuItem[];
}

interface ScheduleTargetInfo {
  kind: "queue" | "tool";
  label: string;
  gameName: string;
  displayName: string;
  tool: ScheduleToolSummary | null;
}

function useOptionalContextMenu(): ContextMenuContextValue | null {
  try {
    return useContextMenu();
  } catch {
    // ContextMenuProvider is optional for isolated renders of this section.
    return null;
  }
}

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

function isDangerousPostAction(action: PostAction | undefined): boolean {
  return action === "exit_gab" || action === "system_shutdown";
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

function resolveTargetInfo(
  schedule: ScheduleItem,
  queues: readonly TaskQueueConfig[],
  tools: readonly ScheduleToolSummary[],
  games: readonly GameEntry[]
): ScheduleTargetInfo {
  if (schedule.target_type === "queue") {
    const queue = queues.find((item) => item.id === schedule.target_id);
    const label = queue?.name || schedule.target_id || "任务序列";
    return {
      kind: "queue",
      label,
      gameName: "",
      displayName: label,
      tool: null,
    };
  }
  const tool = tools.find((item) => item.id === schedule.target_id) ?? null;
  if (!tool) {
    const label = "单个脚本";
    return {
      kind: "tool",
      label,
      gameName: "",
      displayName: label,
      tool: null,
    };
  }
  const game = tool.game_id ? games.find((item) => item.id === tool.game_id) : undefined;
  const gameName = (game?.name || tool.game_name || "").trim();
  const toolName = tool.name || tool.id || schedule.target_id;
  return {
    kind: "tool",
    label: toolName,
    gameName,
    displayName: gameName ? `[${gameName}] ${toolName}` : toolName,
    tool,
  };
}

function normalizeFlowAdapters(raw: unknown): FlowPickerAdapter[] {
  const collected: unknown[] = [];
  if (Array.isArray(raw)) {
    collected.push(...raw);
  } else if (raw && typeof raw === "object") {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (value && typeof value === "object") {
        collected.push({ adapter_id: key, ...(value as Record<string, unknown>) });
      }
    }
  }
  const result: FlowPickerAdapter[] = [];
  for (const item of collected) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const adapterId =
      typeof record.adapter_id === "string"
        ? record.adapter_id
        : typeof record.id === "string"
          ? record.id
          : "";
    if (!adapterId) continue;
    result.push({
      adapter_id: adapterId,
      name: typeof record.name === "string" ? record.name : undefined,
      execution_mode:
        typeof record.execution_mode === "string" ? record.execution_mode : undefined,
      has_cli_flags:
        typeof record.has_cli_flags === "boolean" ? record.has_cli_flags : undefined,
    });
  }
  return result;
}

function formatWindowDetail(schedule: ScheduleItem): string {
  if (!schedule.interval_window_enabled) return "全天 24 小时";
  const start = schedule.interval_window_start || "08:00";
  const end = schedule.interval_window_end || "23:00";
  return end < start ? `${start} – ${end}（次日结束）` : `${start} – ${end}`;
}

function formatPostActionDetail(schedule: ScheduleItem): string {
  if (schedule.post_action === "none") return "无操作";
  return `${getPostActionLabel(schedule.post_action)}（${getActionConditionLabel(schedule.action_condition)}）`;
}

function formatLastTriggered(schedule: ScheduleItem): string {
  if (schedule.last_triggered_date) return schedule.last_triggered_date;
  if (typeof schedule.last_triggered_ts === "number" && schedule.last_triggered_ts > 0) {
    const ms =
      schedule.last_triggered_ts > 1e12
        ? schedule.last_triggered_ts
        : schedule.last_triggered_ts * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? String(schedule.last_triggered_ts) : date.toLocaleString();
  }
  return "尚未触发";
}

function QueueGlyph() {
  return (
    <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-md bg-accent-bg text-accent-fg">
      <ListChecks className="h-3 w-3" aria-hidden="true" />
    </span>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-[11px]">
      <span className="shrink-0 text-ink-subtle">{label}</span>
      <span className="min-w-0 truncate text-ink-secondary" title={value}>
        {value}
      </span>
    </div>
  );
}

function FallbackContextMenu({
  menu,
  onClose,
}: {
  menu: FallbackMenuState | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!menu) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [menu, onClose]);

  if (!menu || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9990]"
      onPointerDown={onClose}
      onContextMenu={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div
        role="menu"
        aria-label={menu.title}
        data-context-menu="true"
        data-context-menu-key="schedule"
        style={{ left: menu.x, top: menu.y }}
        className="gab-popover-enter fixed min-w-[188px] max-w-[280px] overflow-y-auto rounded-xl border border-border-subtle bg-surface-2 p-1 text-ink-primary shadow-2xl"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="border-b border-divider/60 px-2.5 py-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
            <ListChecks className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
            <span className="truncate">{menu.title}</span>
          </div>
          <div className="mt-0.5 truncate text-[10px] text-ink-muted">{menu.subtitle}</div>
        </div>
        {menu.items.map((item, index) => {
          const itemType = item.type ?? "item";
          const key = item.id ?? `${itemType}-${index}`;
          if (itemType === "divider") {
            return <div key={key} role="separator" className="my-1 h-px bg-divider" />;
          }
          if (itemType === "label") {
            return (
              <div
                key={key}
                role="presentation"
                className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-ink-muted"
              >
                {item.label ?? ""}
              </div>
            );
          }
          const disabled = item.disabled === true;
          return (
            <button
              key={key}
              type="button"
              role="menuitem"
              disabled={disabled}
              data-context-menu-item={item.id ?? String(index)}
              onClick={() => {
                if (disabled) return;
                onClose();
                item.onSelect?.();
              }}
              className={`flex w-full items-center gap-2 rounded-opt-sm px-2.5 py-1.5 text-left text-xs transition-colors duration-100 select-none ${
                disabled
                  ? "cursor-not-allowed text-ink-subtle opacity-50"
                  : item.danger
                    ? "cursor-pointer text-status-danger hover:bg-status-danger/10"
                    : "cursor-pointer text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
              }`}
            >
              {item.icon ? (
                <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                  {item.icon}
                </span>
              ) : (
                <span
                  className="inline-block h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
              )}
              <span className="min-w-0 flex-1 truncate">{item.label ?? ""}</span>
              {item.hint ? (
                <span className="ml-auto shrink-0 font-mono text-[10px] text-ink-muted">
                  {item.hint}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
    </div>,
    document.body
  );
}

interface ScheduleCardProps {
  schedule: ScheduleItem;
  runState: ScheduleState | undefined;
  busy: boolean;
  targetInfo: ScheduleTargetInfo;
  isJustCloned: boolean;
  toolIconRevision: number | string | undefined;
  onToggleEnabled: (schedule: ScheduleItem) => void;
  onRunToggle: (schedule: ScheduleItem, running: boolean) => void;
  onOpenEdit: (schedule: ScheduleItem) => void;
  onClone: (schedule: ScheduleItem) => void;
  onRequestDelete: (schedule: ScheduleItem) => void;
  onToggleWindowsSync: (schedule: ScheduleItem) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>, schedule: ScheduleItem) => void;
}

function ScheduleCard({
  schedule,
  runState,
  busy,
  targetInfo,
  isJustCloned,
  toolIconRevision,
  onToggleEnabled,
  onRunToggle,
  onOpenEdit,
  onClone,
  onRequestDelete,
  onToggleWindowsSync,
  onContextMenu,
}: ScheduleCardProps) {
  const [detailsOpen, setDetailsOpen] = useCollapseMemory(
    `sched_drawer_${schedule.id}`,
    true
  );
  const drawerId = `sched_drawer_${schedule.id}`;
  const running = Boolean(runState && runState.running !== false);
  const phaseLabel = runState?.phase_label || "运行中";
  const liveDetail = runState?.current_tool_name
    ? `当前执行: ${runState.current_tool_name}`
    : runState?.phase_label || "正在执行中";
  const startedAt = runState?.started_at || "-";
  const dotClass = running
    ? "bg-status-info"
    : schedule.enabled
      ? "bg-status-success"
      : "bg-ink-subtle";
  const dangerousPost = isDangerousPostAction(schedule.post_action);

  return (
    <div
      id={`sched_box_${schedule.id}`}
      role="listitem"
      data-selected="false"
      data-schedule-id={schedule.id}
      aria-busy={busy || undefined}
      onClick={(event) => {
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest(
            "button,input,a,select,textarea,[role='switch'],[role='combobox'],[role='menu']"
          )
        ) {
          return;
        }
        setDetailsOpen((prev) => !prev);
      }}
      onContextMenu={(event) => onContextMenu(event, schedule)}
      className={`optical-luma-item flex flex-col rounded-xl bg-surface-2 px-4 py-3.5 transition-shadow ${
        running ? "running" : ""
      } ${
        isJustCloned
          ? "is-just-cloned ring-2 ring-accent-fg ring-offset-2 ring-offset-surface-1"
          : ""
      }`}
    >
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2 sm:flex-nowrap">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`}
              aria-hidden="true"
            />
            <span
              className={`min-w-0 flex-1 truncate text-xs font-medium ${
                schedule.enabled ? "text-ink-primary" : "text-ink-muted"
              }`}
              title={schedule.name}
            >
              {schedule.name}
            </span>
            {running ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium text-status-info">
                <span
                  className="h-1.5 w-1.5 rounded-full bg-status-info"
                  aria-hidden="true"
                />
                {phaseLabel}
              </span>
            ) : null}
            {!schedule.enabled ? (
              <span className="shrink-0 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] text-ink-subtle">
                已停用
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1 sm:justify-end">
            <button
              type="button"
              role="switch"
              aria-checked={schedule.enabled}
              aria-label={`${schedule.enabled ? "停用" : "启用"}定时计划 ${schedule.name}`}
              title={schedule.enabled ? "停用定时计划" : "启用定时计划"}
              disabled={busy}
              onClick={() => onToggleEnabled(schedule)}
              className="optical-switch disabled:cursor-not-allowed disabled:opacity-50"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => onRunToggle(schedule, running)}
              aria-label={
                running
                  ? `停止定时计划 ${schedule.name}`
                  : `立即运行定时计划 ${schedule.name}`
              }
              title={running ? "中止当前执行" : "立即执行"}
              className="optical-btn-tonal inline-flex h-7 min-w-[76px] items-center justify-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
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
              aria-pressed={schedule.sync_to_windows}
              aria-label={`${schedule.sync_to_windows ? "取消同步" : "同步"} Windows 计划任务 ${schedule.name}`}
              title={
                schedule.sync_to_windows
                  ? "同步 Windows 计划任务（已托管，点击取消）"
                  : "同步 Windows 计划任务"
              }
              onClick={() => onToggleWindowsSync(schedule)}
              className={`inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2 text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                schedule.sync_to_windows
                  ? "bg-accent-bg text-ink-primary"
                  : "optical-btn-tonal"
              }`}
            >
              <Monitor className="h-3 w-3" aria-hidden="true" />
              {schedule.sync_to_windows ? "已托管" : "Win同步"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onOpenEdit(schedule)}
              aria-label={`编辑定时计划 ${schedule.name}`}
              title="编辑计划"
              className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onClone(schedule)}
              aria-label={`克隆定时计划 ${schedule.name}`}
              title="克隆计划"
              className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onRequestDelete(schedule)}
              aria-label={`删除定时计划 ${schedule.name}`}
              title="删除计划"
              className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-expanded={detailsOpen}
              aria-controls={drawerId}
              aria-label={`${detailsOpen ? "收起" : "展开"}计划详情 ${schedule.name}`}
              title={detailsOpen ? "收起详情" : "展开详情"}
              onClick={() => setDetailsOpen(!detailsOpen)}
              className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full"
            >
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform duration-200 ${
                  detailsOpen ? "" : "-rotate-90"
                }`}
                aria-hidden="true"
              />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-4">
          <span className="optical-tabular font-mono text-[11px] text-ink-secondary">
            {formatScheduleSummary(schedule)}
          </span>
          <span className="text-[10px] text-ink-subtle" aria-hidden="true">
            ·
          </span>
          <span className="sr-only">目标：{targetInfo.label}</span>
          <span
            className="inline-flex min-w-0 items-center gap-1.5 text-[11px] text-ink-muted"
            aria-hidden="true"
            title={targetInfo.displayName}
          >
            {targetInfo.kind === "queue" ? (
              <QueueGlyph />
            ) : (
              <ToolAvatar
                tool={targetInfo.tool}
                size={16}
                revision={toolIconRevision}
              />
            )}
            <span className="truncate">{targetInfo.displayName}</span>
          </span>
          {schedule.post_action !== "none" ? (
            <span
              className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] ${
                dangerousPost
                  ? "is-danger bg-status-danger/10 font-medium text-status-danger"
                  : "bg-surface-3 text-ink-muted"
              }`}
              data-danger={dangerousPost ? "true" : undefined}
              title={`触发条件：${getActionConditionLabel(schedule.action_condition)}`}
            >
              {getPostActionLabel(schedule.post_action)} ·{" "}
              {getActionConditionLabel(schedule.action_condition)}
            </span>
          ) : null}
          {schedule.sync_to_windows ? (
            <span
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-bg px-2 py-0.5 text-[10px] font-medium text-ink-primary"
              title="已托管至 Windows 任务计划"
            >
              <Monitor className="h-2.5 w-2.5" aria-hidden="true" />
              Windows 同步
            </span>
          ) : null}
        </div>
        {running ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4 text-[10px] text-ink-subtle">
            <span>● {liveDetail}</span>
            <span>(始于 {startedAt})</span>
          </p>
        ) : null}
      </div>

      <OpticalCollapse open={detailsOpen}>
        <div className="pt-3">
          <div
            id={drawerId}
            data-collapsed={detailsOpen ? "false" : "true"}
            className="grid gap-2 rounded-lg bg-surface-3/50 px-3 py-2.5 sm:grid-cols-2"
          >
            <DetailRow
              label="目标类型"
              value={schedule.target_type === "queue" ? "流水线队列" : "单个脚本"}
            />
            <DetailRow label="目标标识" value={schedule.target_id || "未设置"} />
            <DetailRow label="周期模式" value={getScheduleModeLabel(schedule.schedule_mode)} />
            <DetailRow label="循环窗口" value={formatWindowDetail(schedule)} />
            <DetailRow label="完成后动作" value={formatPostActionDetail(schedule)} />
            <DetailRow
              label="Windows 任务计划"
              value={
                schedule.sync_to_windows
                  ? "已托管至 Windows 计划任务"
                  : "仅 GAB 运行时触发"
              }
            />
            <DetailRow
              label="睡眠/待机唤醒"
              value={schedule.wake_to_run !== false ? "已开启 (WakeToRun)" : "未开启"}
            />
            <DetailRow label="上次触发" value={formatLastTriggered(schedule)} />
          </div>
        </div>
      </OpticalCollapse>
    </div>
  );
}

export function SchedulesSection() {
  const { state, refreshState, focusRightSection, gameIconRevision, toolIconRevisions } =
    useGabStore();
  const toast = useGabToast();
  const contextMenu = useOptionalContextMenu();
  const sectionBodyId = useId();
  const [sectionOpen, setSectionOpen] = useCollapseMemory("dashboard_schedules", true);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<ScheduleItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [pendingIds, setPendingIds] = useState<Record<string, boolean>>({});
  const [deleteTarget, setDeleteTarget] = useState<ScheduleItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [triggerConfirmTarget, setTriggerConfirmTarget] = useState<ScheduleItem | null>(null);
  const [fallbackMenu, setFallbackMenu] = useState<FallbackMenuState | null>(null);
  const [justClonedId, setJustClonedId] = useState<string | null>(null);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      for (const timer of timersRef.current) {
        window.clearTimeout(timer);
      }
      timersRef.current = [];
    };
  }, []);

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
  const games: readonly GameEntry[] = state.config.games ?? [];
  const adapters = useMemo<FlowPickerAdapter[]>(
    () => normalizeFlowAdapters(state.adapters),
    [state.adapters]
  );

  const schedules = useMemo<ScheduleItem[]>(() => {
    const rawList = state.config.schedules ?? [];
    return rawList
      .map((item) => normalizeSchedule(item))
      .filter((item): item is ScheduleItem => item !== null);
  }, [state.config.schedules]);

  const scheduleStates = state.schedule_states;
  const runningCount = useMemo(
    () =>
      schedules.filter((item) => {
        const runState = scheduleStates?.[item.id];
        return Boolean(runState && runState.running !== false);
      }).length,
    [scheduleStates, schedules]
  );
  const confirmBeforeDelete = state.config.settings?.confirm_before_delete !== false;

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

  const handleToggleWindowsSync = useCallback(
    async (schedule: ScheduleItem) => {
      const nextSync = !schedule.sync_to_windows;
      setRowPending(schedule.id, true);
      try {
        const res = await saveSchedule({ ...schedule, sync_to_windows: nextSync });
        if (res.success === false) {
          toast({
            type: "error",
            title: nextSync ? "同步 Windows 计划任务失败" : "取消 Windows 托管失败",
            description: res.error || res.message || "操作未完成",
          });
          return;
        }
        const saved = res.schedule ?? { ...schedule, sync_to_windows: nextSync };
        const warning = syncWarning(res.windows_sync);
        if (warning) {
          toast({
            type: "warning",
            title: nextSync
              ? "计划已保存，但 Windows 同步失败"
              : "计划已保存，但 Windows 任务移除失败",
            description: warning,
          });
        } else {
          toast({
            type: "success",
            title: nextSync ? "已同步至 Windows 计划任务" : "已取消 Windows 任务托管",
            description: saved.name || schedule.name,
          });
        }
      } catch (error) {
        toast({
          type: "error",
          title: nextSync ? "同步 Windows 计划任务失败" : "取消 Windows 托管失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setRowPending(schedule.id, false);
        void refreshState();
      }
    },
    [refreshState, setRowPending, toast]
  );

  const executeRunToggle = useCallback(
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
          if (!running && typeof focusRightSection === "function") {
            focusRightSection("terminal");
          }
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
    [focusRightSection, refreshState, setRowPending, toast]
  );

  const requestRunToggle = useCallback(
    (schedule: ScheduleItem, running: boolean) => {
      if (running) {
        void executeRunToggle(schedule, true);
        return;
      }
      if (isDangerousPostAction(schedule.post_action)) {
        setTriggerConfirmTarget(schedule);
        return;
      }
      void executeRunToggle(schedule, false);
    },
    [executeRunToggle]
  );

  const handleConfirmTrigger = useCallback(async () => {
    const target = triggerConfirmTarget;
    if (!target) return;
    setTriggerConfirmTarget(null);
    await executeRunToggle(target, false);
  }, [executeRunToggle, triggerConfirmTarget]);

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
        const savedId = saved.id || clone.id;
        setCollapseState(`sched_drawer_${savedId}`, false);
        setJustClonedId(savedId);
        if (typeof window !== "undefined") {
          const scrollTimer = window.setTimeout(() => {
            const boxEl = document.getElementById(`sched_box_${savedId}`);
            if (boxEl && typeof boxEl.scrollIntoView === "function") {
              boxEl.scrollIntoView({ behavior: "smooth", block: "center" });
            }
          }, 120);
          const clearTimer = window.setTimeout(() => {
            setJustClonedId((prev) => (prev === savedId ? null : prev));
          }, 1760);
          timersRef.current.push(scrollTimer, clearTimer);
        }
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

  const deleteScheduleItem = useCallback(
    async (target: ScheduleItem) => {
      if (deleting) return;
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
        void refreshState();
      }
    },
    [deleting, refreshState, toast]
  );

  const requestDelete = useCallback(
    (schedule: ScheduleItem) => {
      if (deleting) return;
      if (!confirmBeforeDelete) {
        void deleteScheduleItem(schedule);
        return;
      }
      setDeleteTarget(schedule);
    },
    [confirmBeforeDelete, deleteScheduleItem, deleting]
  );

  const handleConfirmDelete = useCallback(async () => {
    const target = deleteTarget;
    if (!target || deleting) return;
    await deleteScheduleItem(target);
    setDeleteTarget(null);
  }, [deleteScheduleItem, deleteTarget, deleting]);

  const openScheduleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, schedule: ScheduleItem) => {
      if (isEditableContextTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      const runState = scheduleStates?.[schedule.id];
      const running = Boolean(runState && runState.running !== false);
      const busy = Boolean(pendingIds[schedule.id]);
      const targetInfo = resolveTargetInfo(schedule, queues, tools, games);
      const danger = isDangerousPostAction(schedule.post_action);
      const items: ContextMenuItem[] = [
        {
          id: "schedule-clone",
          label: "复制此计划",
          hint: "副本",
          icon: <Copy className={MENU_ICON_CLASS} aria-hidden="true" />,
          disabled: busy,
          onSelect: () => {
            void handleClone(schedule);
          },
        },
        { id: "schedule-divider-1", type: "divider" },
        running
          ? {
              id: "schedule-stop",
              label: "中止当前执行",
              icon: <Square className={MENU_ICON_CLASS} aria-hidden="true" />,
              danger: true,
              disabled: busy,
              onSelect: () => {
                void executeRunToggle(schedule, true);
              },
            }
          : {
              id: "schedule-run",
              label: "立即执行",
              icon: <Play className={MENU_ICON_CLASS} aria-hidden="true" />,
              danger,
              disabled: busy,
              onSelect: () => requestRunToggle(schedule, false),
            },
        {
          id: "schedule-toggle-enabled",
          label: schedule.enabled ? "暂停计划" : "启用计划",
          icon: <Zap className={MENU_ICON_CLASS} aria-hidden="true" />,
          disabled: busy,
          onSelect: () => {
            void handleToggleEnabled(schedule);
          },
        },
        {
          id: "schedule-windows",
          label: schedule.sync_to_windows ? "取消 Windows 托管" : "同步至 Windows",
          icon: <Monitor className={MENU_ICON_CLASS} aria-hidden="true" />,
          disabled: busy,
          onSelect: () => {
            void handleToggleWindowsSync(schedule);
          },
        },
        { id: "schedule-divider-2", type: "divider" },
        {
          id: "schedule-delete",
          label: "删除此计划",
          icon: <Trash2 className={MENU_ICON_CLASS} aria-hidden="true" />,
          danger: true,
          disabled: deleting || busy,
          onSelect: () => requestDelete(schedule),
        },
      ];
      const meta: ContextMenuMeta = {
        key: "schedule",
        targetId: schedule.id,
        title: schedule.name || "未命名计划",
        subtitle: `${formatScheduleSummary(schedule)} · ${targetInfo.displayName}`,
        icon: <ListChecks className={MENU_ICON_CLASS} aria-hidden="true" />,
      };
      if (contextMenu) {
        contextMenu.openMenu({ clientX: event.clientX, clientY: event.clientY }, items, meta);
      } else {
        setFallbackMenu({
          x: event.clientX,
          y: event.clientY,
          title: meta.title || schedule.name || "定时计划",
          subtitle: meta.subtitle || "",
          items,
        });
      }
    },
    [
      contextMenu,
      deleting,
      executeRunToggle,
      games,
      handleClone,
      handleToggleEnabled,
      handleToggleWindowsSync,
      pendingIds,
      queues,
      requestDelete,
      requestRunToggle,
      scheduleStates,
      tools,
    ]
  );

  const closeFallbackMenu = useCallback(() => setFallbackMenu(null), []);

  return (
    <>
      <section className="rounded-2xl bg-surface-1 p-4" aria-label="多周期定时计划">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <button
            type="button"
            aria-expanded={sectionOpen}
            aria-controls={sectionBodyId}
            onClick={() => setSectionOpen(!sectionOpen)}
            className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 text-left"
            title={sectionOpen ? "收起定时计划" : "展开定时计划"}
          >
            <span className="min-w-0 flex-1">
              <span className="gab-eyebrow block">Schedules</span>
              <span className="mt-1 flex items-center gap-1.5 text-sm font-medium text-ink-primary">
                <Clock className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                多周期定时计划
              </span>
            </span>
            <ChevronDown
              className={`mt-1 h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
                sectionOpen ? "" : "-rotate-90"
              }`}
              aria-hidden="true"
            />
          </button>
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

        <OpticalCollapse open={sectionOpen}>
          <div id={sectionBodyId} className="pt-3">
            {schedules.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl bg-surface-2 px-4 py-7 text-center">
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
                className="optical-luma-list space-y-1.5"
                role="list"
                aria-label="定时计划列表"
              >
                {schedules.map((schedule) => {
                  const runState = scheduleStates?.[schedule.id];
                  const busy = Boolean(pendingIds[schedule.id]);
                  const targetInfo = resolveTargetInfo(schedule, queues, tools, games);
                  const revisionKey = targetInfo.tool?.id ?? schedule.target_id;
                  const toolIconRevision = toolIconRevisions?.[revisionKey] ?? gameIconRevision;
                  return (
                    <ScheduleCard
                      key={schedule.id}
                      schedule={schedule}
                      runState={runState}
                      busy={busy}
                      targetInfo={targetInfo}
                      isJustCloned={justClonedId === schedule.id}
                      toolIconRevision={toolIconRevision}
                      onToggleEnabled={(target) => {
                        void handleToggleEnabled(target);
                      }}
                      onRunToggle={requestRunToggle}
                      onOpenEdit={handleOpenEdit}
                      onClone={(target) => {
                        void handleClone(target);
                      }}
                      onRequestDelete={requestDelete}
                      onToggleWindowsSync={(target) => {
                        void handleToggleWindowsSync(target);
                      }}
                      onContextMenu={openScheduleContextMenu}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </OpticalCollapse>
      </section>

      <ScheduleEditorModal
        open={editorOpen}
        initialSchedule={editingSchedule}
        queues={queues}
        tools={tools}
        games={games}
        adapters={adapters}
        gameIconRevision={gameIconRevision}
        toolIconRevisions={toolIconRevisions}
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

      <ConfirmDialog
        open={triggerConfirmTarget !== null}
        title={`立即执行定时计划「${triggerConfirmTarget?.name ?? ""}」？`}
        description={`该计划带有高风险完成后动作「${getPostActionLabel(
          triggerConfirmTarget?.post_action
        )}」，手动触发后将在完成后生效，请确认当前无需保留现场。`}
        details={[
          `触发条件：${getActionConditionLabel(triggerConfirmTarget?.action_condition)}`,
          `完成后动作：${getPostActionLabel(triggerConfirmTarget?.post_action)}`,
        ]}
        confirmLabel="立即执行"
        tone="danger"
        busy={Boolean(triggerConfirmTarget && pendingIds[triggerConfirmTarget.id])}
        onConfirm={() => {
          void handleConfirmTrigger();
        }}
        onCancel={() => {
          if (!triggerConfirmTarget || !pendingIds[triggerConfirmTarget.id]) {
            setTriggerConfirmTarget(null);
          }
        }}
      />

      <FallbackContextMenu menu={fallbackMenu} onClose={closeFallbackMenu} />
    </>
  );
}

export default SchedulesSection;
