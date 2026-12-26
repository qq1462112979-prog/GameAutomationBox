import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type Ref,
} from "react";
import {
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
  ScheduleTargetType,
  TaskQueueConfig,
  WindowsSyncResult,
} from "../../api/types.js";
import { ToolAvatar } from "../../lib/icons.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import {
  configStore,
  focusRightRail,
  removeSchedule,
  runtimeStore,
  upsertSchedule,
  useAdapters,
  useConfigSelector,
  useGames,
  useQueues,
  useRuntimeSelector,
  useSchedules,
  useTools,
} from "../../store/index.js";
import {
  isEditableContextTarget,
  useContextMenu,
  type ContextMenuContextValue,
  type ContextMenuItem,
} from "../common/ContextMenu.js";
import type { FlowPickerAdapter } from "../common/FlowPicker.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, GabCollapsible, OpticalToggle } from "../ui/index.js";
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

const MENU_ICON_CLASS = "h-3.5 w-3.5 shrink-0";

export interface SchedulesSectionProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  sectionRef?: Ref<HTMLElement>;
}

interface ScheduleTargetInfo {
  kind: "queue" | "tool";
  label: string;
  displayName: string;
  tool: ScheduleToolSummary | null;
}

interface EditorModalState {
  open: boolean;
  isNew: boolean;
  schedule: ScheduleItem | null;
}

function useOptionalContextMenu(): ContextMenuContextValue | null {
  try {
    return useContextMenu();
  } catch {
    return null;
  }
}

function isScheduleMode(value: unknown): value is ScheduleMode {
  return (
    typeof value === "string" &&
    SCHEDULE_MODES.includes(value as ScheduleMode)
  );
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

function syncWarning(sync: WindowsSyncResult | undefined): string | null {
  if (!sync || sync.success) return null;
  return sync.error || sync.message || "Windows 任务计划同步未成功";
}

function normalizeSchedule(raw: Partial<ScheduleItem>): ScheduleItem | null {
  if (typeof raw.id !== "string" || !raw.id.trim()) return null;
  const fallback = createEmptySchedule("", "queue");
  return {
    ...fallback,
    ...raw,
    id: raw.id,
    name:
      typeof raw.name === "string" && raw.name.trim()
        ? raw.name
        : fallback.name,
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : fallback.enabled,
    target_type: raw.target_type === "tool" ? "tool" : "queue",
    target_id: typeof raw.target_id === "string" ? raw.target_id : "",
    schedule_mode: isScheduleMode(raw.schedule_mode)
      ? raw.schedule_mode
      : "daily",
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
      typeof raw.interval_window_start === "string" &&
      raw.interval_window_start.trim()
        ? raw.interval_window_start
        : fallback.interval_window_start,
    interval_window_end:
      typeof raw.interval_window_end === "string" &&
      raw.interval_window_end.trim()
        ? raw.interval_window_end
        : fallback.interval_window_end,
    weekdays: Array.isArray(raw.weekdays)
      ? raw.weekdays.filter((d): d is number => typeof d === "number")
      : [...fallback.weekdays],
    month_days: Array.isArray(raw.month_days)
      ? raw.month_days.filter((d): d is number => typeof d === "number")
      : [...fallback.month_days],
    monthly_last_day: raw.monthly_last_day === true,
    once_datetime:
      typeof raw.once_datetime === "string" ? raw.once_datetime : "",
    post_action: isPostAction(raw.post_action)
      ? raw.post_action
      : fallback.post_action,
    action_condition: isActionCondition(raw.action_condition)
      ? raw.action_condition
      : fallback.action_condition,
    sync_to_windows: raw.sync_to_windows === true,
    wake_to_run: raw.wake_to_run !== false,
  };
}

function resolveTargetInfo(
  schedule: ScheduleItem,
  queues: readonly TaskQueueConfig[],
  tools: readonly ScheduleToolSummary[],
  games: readonly GameEntry[],
): ScheduleTargetInfo {
  if (schedule.target_type === "queue") {
    const queue = queues.find((item) => item.id === schedule.target_id);
    const label = queue?.name || schedule.target_id || "任务序列";
    return { kind: "queue", label, displayName: label, tool: null };
  }
  const tool = tools.find((item) => item.id === schedule.target_id) ?? null;
  if (!tool) {
    return {
      kind: "tool",
      label: "单个脚本",
      displayName: "单个脚本",
      tool: null,
    };
  }
  const game = tool.game_id
    ? games.find((item) => item.id === tool.game_id)
    : undefined;
  const gameName = (game?.name || tool.game_name || "").trim();
  const toolName = tool.name || tool.id || schedule.target_id;
  return {
    kind: "tool",
    label: toolName,
    displayName: gameName ? `[${gameName}] ${toolName}` : toolName,
    tool,
  };
}

function QueueGlyph() {
  return (
    <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-md bg-accent-bg text-accent-fg">
      <ListChecks className="h-3 w-3" aria-hidden="true" />
    </span>
  );
}

export function SchedulesSection({
  open,
  onOpenChange,
  sectionRef,
}: SchedulesSectionProps = {}) {
  const toast = useToast();
  const confirm = useConfirm();
  const contextMenu = useOptionalContextMenu();

  const queues = useQueues();
  const tools = useTools() as readonly ScheduleToolSummary[];
  const games = useGames();
  const rawAdapters = useAdapters();
  const rawSchedules = useSchedules();
  const scheduleStates = useRuntimeSelector((s) => s.scheduleStates);
  const confirmBeforeDelete = useConfigSelector(
    (s) => s.settings?.confirm_before_delete !== false,
  );
  const gameIconRevision = useConfigSelector((s) => s.gameIconRevision);
  const toolIconRevisions = useConfigSelector((s) => s.toolIconRevisions);

  const sectionBodyId = useId();
  const [internalOpen, setInternalOpen] = useCollapseMemory(
    "dashboard_schedules",
    true,
  );
  const isControlled = open !== undefined;
  const sectionOpen = isControlled ? open : internalOpen;
  const setSectionOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange, setInternalOpen],
  );

  const [editorState, setEditorState] = useState<EditorModalState>({
    open: false,
    isNew: false,
    schedule: null,
  });
  const [saving, setSaving] = useState(false);
  const [pendingIds, setPendingIds] = useState<Record<string, boolean>>({});
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      for (const timer of timersRef.current) window.clearTimeout(timer);
      timersRef.current = [];
    };
  }, []);

  const adapters = useMemo<FlowPickerAdapter[]>(
    () =>
      rawAdapters.map((a) => ({
        adapter_id: a.adapter_id,
        name: a.name,
        execution_mode: a.execution_mode,
        has_cli_flags: a.has_cli_flags,
      })),
    [rawAdapters],
  );

  const schedules = useMemo<ScheduleItem[]>(
    () =>
      rawSchedules
        .map((item) => normalizeSchedule(item))
        .filter((item): item is ScheduleItem => item !== null),
    [rawSchedules],
  );

  const runningCount = useMemo(
    () =>
      schedules.filter((item) => {
        const runState = scheduleStates[item.id];
        return Boolean(runState && runState.running !== false);
      }).length,
    [scheduleStates, schedules],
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

  const openCreateModal = useCallback(() => {
    setSectionOpen(true);
    const defaultQueue = queues[0];
    const defaultTool = tools[0];
    const targetType: ScheduleTargetType = defaultQueue ? "queue" : "tool";
    const targetId = defaultQueue?.id ?? defaultTool?.id ?? "";
    const existingIds = new Set(schedules.map((item) => item.id));
    let fresh = createEmptySchedule(targetId, targetType);
    let guard = 0;
    while (existingIds.has(fresh.id) && guard < 5) {
      fresh = createEmptySchedule(targetId, targetType);
      guard += 1;
    }
    setEditorState({ open: true, isNew: true, schedule: fresh });
  }, [queues, schedules, setSectionOpen, tools]);

  const openEditModal = useCallback((schedule: ScheduleItem) => {
    setEditorState({ open: true, isNew: false, schedule });
  }, []);

  const handleSave = useCallback(
    async (schedule: ScheduleItem) => {
      const isNew = !schedules.some((item) => item.id === schedule.id);
      setSaving(true);
      try {
        const res = await saveSchedule(schedule);
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "保存定时计划失败",
            description: res.error || res.message || "操作未完成",
          });
          return;
        }
        const saved = res.schedule ?? schedule;
        upsertSchedule(saved);
        setEditorState({ open: false, isNew: false, schedule: null });
        const warning =
          schedule.sync_to_windows && schedule.enabled
            ? syncWarning(res.windows_sync)
            : null;
        if (warning) {
          toast.push({
            tone: "warning",
            title: "计划已保存，但 Windows 同步失败",
            description: warning,
          });
        } else {
          toast.push({
            tone: "success",
            title: isNew ? "已创建定时计划" : "已保存定时计划",
            description: saved.name || schedule.name,
          });
        }
        void configStore.refreshConfig();
      } catch (error) {
        toast.push({
          tone: "error",
          title: "保存定时计划失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setSaving(false);
      }
    },
    [schedules, toast],
  );

  const handleAutoSave = useCallback(
    async (schedule: ScheduleItem): Promise<ScheduleItem> => {
      const res = await saveSchedule(schedule);
      if (res.success === false) {
        throw new Error(res.error || res.message || "保存定时计划失败");
      }
      const saved = res.schedule ?? schedule;
      upsertSchedule(saved);
      const warning =
        schedule.sync_to_windows && schedule.enabled
          ? syncWarning(res.windows_sync)
          : null;
      if (warning) {
        toast.push({
          tone: "warning",
          title: "计划已保存，但 Windows 同步失败",
          description: warning,
        });
      }
      void configStore.refreshConfig();
      return saved;
    },
    [toast],
  );

  const handleToggleEnabled = useCallback(
    async (schedule: ScheduleItem) => {
      const nextEnabled = !schedule.enabled;
      setRowPending(schedule.id, true);
      try {
        const res = await saveSchedule({ ...schedule, enabled: nextEnabled });
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: nextEnabled ? "启用定时计划失败" : "停用定时计划失败",
            description: res.error || res.message || "操作未完成",
          });
          return;
        }
        const saved = res.schedule ?? { ...schedule, enabled: nextEnabled };
        upsertSchedule(saved);
        const warning = schedule.sync_to_windows
          ? syncWarning(res.windows_sync)
          : null;
        if (warning) {
          toast.push({
            tone: "warning",
            title: nextEnabled
              ? "计划已启用，但 Windows 同步失败"
              : "计划已停用，但 Windows 任务移除失败",
            description: warning,
          });
        } else {
          toast.push({
            tone: "success",
            title: nextEnabled ? "已启用定时计划" : "已停用定时计划",
            description: saved.name || schedule.name,
          });
        }
      } catch (error) {
        toast.push({
          tone: "error",
          title: nextEnabled ? "启用定时计划失败" : "停用定时计划失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setRowPending(schedule.id, false);
        void configStore.refreshConfig();
      }
    },
    [setRowPending, toast],
  );

  const handleToggleWindowsSync = useCallback(
    async (schedule: ScheduleItem) => {
      const nextSync = !schedule.sync_to_windows;
      setRowPending(schedule.id, true);
      try {
        const res = await saveSchedule({
          ...schedule,
          sync_to_windows: nextSync,
        });
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: nextSync ? "同步 Windows 计划任务失败" : "取消 Windows 托管失败",
            description: res.error || res.message || "操作未完成",
          });
          return;
        }
        const saved = res.schedule ?? { ...schedule, sync_to_windows: nextSync };
        upsertSchedule(saved);
        const warning = syncWarning(res.windows_sync);
        if (warning) {
          toast.push({
            tone: "warning",
            title: nextSync
              ? "计划已保存，但 Windows 同步失败"
              : "计划已保存，但 Windows 任务移除失败",
            description: warning,
          });
        } else {
          toast.push({
            tone: "success",
            title: nextSync ? "已同步至 Windows 计划任务" : "已取消 Windows 任务托管",
            description: saved.name || schedule.name,
          });
        }
      } catch (error) {
        toast.push({
          tone: "error",
          title: nextSync ? "同步 Windows 计划任务失败" : "取消 Windows 托管失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setRowPending(schedule.id, false);
        void configStore.refreshConfig();
      }
    },
    [setRowPending, toast],
  );

  const executeRunToggle = useCallback(
    async (schedule: ScheduleItem, running: boolean) => {
      setRowPending(schedule.id, true);
      try {
        const res = running
          ? await stopActiveSchedule(schedule.id)
          : await triggerSchedule(schedule.id, false);
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: running ? "停止定时计划失败" : "立即运行定时计划失败",
            description: res.error || res.message || "操作未完成",
          });
        } else {
          toast.push({
            tone: "success",
            title: running ? "已请求停止运行中的计划" : "已手动触发定时计划",
            description: res.message || schedule.name,
          });
          if (!running) {
            focusRightRail("terminal");
          }
        }
      } catch (error) {
        toast.push({
          tone: "error",
          title: running ? "停止定时计划失败" : "立即运行定时计划失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setRowPending(schedule.id, false);
        void runtimeStore.refreshRuntime();
      }
    },
    [setRowPending, toast],
  );

  const requestRunToggle = useCallback(
    (schedule: ScheduleItem, running: boolean) => {
      if (running) {
        void executeRunToggle(schedule, true);
        return;
      }
      if (isDangerousPostAction(schedule.post_action)) {
        void confirm({
          title: `立即执行定时计划「${schedule.name}」？`,
          description: `该计划带有高风险完成后动作「${getPostActionLabel(schedule.post_action)}」，手动触发后将在完成后生效，请确认当前无需保留现场。`,
          details: [
            `触发条件：${getActionConditionLabel(schedule.action_condition)}`,
            `完成后动作：${getPostActionLabel(schedule.post_action)}`,
          ],
          confirmLabel: "立即执行",
          tone: "danger",
          onConfirm: () => executeRunToggle(schedule, false),
        });
        return;
      }
      void executeRunToggle(schedule, false);
    },
    [confirm, executeRunToggle],
  );

  const handleClone = useCallback(
    async (schedule: ScheduleItem) => {
      const clone = cloneScheduleItem(
        schedule,
        schedules.map((item) => item.name),
      );
      setRowPending(schedule.id, true);
      try {
        const res = await saveSchedule(clone);
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "克隆定时计划失败",
            description: res.error || res.message || "操作未完成",
          });
          return;
        }
        const saved = res.schedule ?? clone;
        const savedId = saved.id || clone.id;
        upsertSchedule(saved);
        if (typeof window !== "undefined") {
          const scrollTimer = window.setTimeout(() => {
            document
              .getElementById(`sched_box_${savedId}`)
              ?.scrollIntoView({ behavior: "smooth", block: "center" });
          }, 120);
          timersRef.current.push(scrollTimer);
        }
        toast.push({
          tone: "success",
          title: "已克隆定时计划",
          description: `${saved.name || clone.name}（默认停用）`,
        });
      } catch (error) {
        toast.push({
          tone: "error",
          title: "克隆定时计划失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setRowPending(schedule.id, false);
        void configStore.refreshConfig();
      }
    },
    [schedules, setRowPending, toast],
  );

  const executeDelete = useCallback(
    async (target: ScheduleItem) => {
      setRowPending(target.id, true);
      try {
        const res = await deleteSchedule(target.id);
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "删除定时计划失败",
            description: res.error || res.message || "操作未完成",
          });
          return;
        }
        removeSchedule(target.id);
        setEditorState((prev) =>
          prev.schedule?.id === target.id
            ? { open: false, isNew: false, schedule: null }
            : prev,
        );
        const warning = target.sync_to_windows
          ? syncWarning(res.windows_sync)
          : null;
        if (warning) {
          toast.push({
            tone: "warning",
            title: "计划已删除，但 Windows 任务移除失败",
            description: warning,
          });
        } else {
          toast.push({
            tone: "success",
            title: "已删除定时计划",
            description: target.name,
          });
        }
      } catch (error) {
        toast.push({
          tone: "error",
          title: "删除定时计划失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setRowPending(target.id, false);
        void configStore.refreshConfig();
      }
    },
    [setRowPending, toast],
  );

  const requestDelete = useCallback(
    (schedule: ScheduleItem) => {
      if (!confirmBeforeDelete) {
        void executeDelete(schedule);
        return;
      }
      void confirm({
        title: `删除定时计划「${schedule.name}」？`,
        description:
          "删除后将停止该计划的周期调度，并移除已同步的 Windows 任务计划，此操作不可撤销。",
        confirmLabel: "删除计划",
        tone: "danger",
        onConfirm: () => executeDelete(schedule),
      });
    },
    [confirm, confirmBeforeDelete, executeDelete],
  );

  const openScheduleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, schedule: ScheduleItem) => {
      if (!contextMenu || isEditableContextTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();

      const runState = scheduleStates[schedule.id];
      const running = Boolean(runState && runState.running !== false);
      const busy = Boolean(pendingIds[schedule.id]);
      const targetInfo = resolveTargetInfo(schedule, queues, tools, games);
      const danger = isDangerousPostAction(schedule.post_action);

      const items: ContextMenuItem[] = [
        {
          id: "schedule-edit",
          label: "编辑计划",
          icon: <Pencil className={MENU_ICON_CLASS} aria-hidden="true" />,
          disabled: busy,
          onSelect: () => openEditModal(schedule),
        },
        {
          id: "schedule-clone",
          label: "复制此计划",
          hint: "默认停用",
          icon: <Copy className={MENU_ICON_CLASS} aria-hidden="true" />,
          disabled: busy,
          onSelect: () => {
            void handleClone(schedule);
          },
        },
        { id: "schedule-div-1", type: "divider" },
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
          label: schedule.enabled ? "停用计划" : "启用计划",
          icon: <Zap className={MENU_ICON_CLASS} aria-hidden="true" />,
          disabled: busy,
          onSelect: () => {
            void handleToggleEnabled(schedule);
          },
        },
        {
          id: "schedule-windows",
          label: schedule.sync_to_windows
            ? "取消 Windows 托管"
            : "同步至 Windows",
          icon: <Monitor className={MENU_ICON_CLASS} aria-hidden="true" />,
          disabled: busy,
          onSelect: () => {
            void handleToggleWindowsSync(schedule);
          },
        },
        { id: "schedule-div-2", type: "divider" },
        {
          id: "schedule-delete",
          label: "删除此计划",
          icon: <Trash2 className={MENU_ICON_CLASS} aria-hidden="true" />,
          danger: true,
          disabled: busy,
          onSelect: () => requestDelete(schedule),
        },
      ];

      contextMenu.openMenu(
        { clientX: event.clientX, clientY: event.clientY },
        items,
        {
          key: "schedule",
          targetId: schedule.id,
          title: schedule.name || "未命名计划",
          subtitle: `${formatScheduleSummary(schedule)} · ${targetInfo.displayName}`,
          icon: <ListChecks className={MENU_ICON_CLASS} aria-hidden="true" />,
        },
      );
    },
    [
      contextMenu,
      executeRunToggle,
      games,
      handleClone,
      handleToggleEnabled,
      handleToggleWindowsSync,
      openEditModal,
      pendingIds,
      queues,
      requestDelete,
      requestRunToggle,
      scheduleStates,
      tools,
    ],
  );

  return (
    <>
      <GabCollapsible
        title="多周期定时计划"
        icon={<Clock className="h-4 w-4" />}
        ariaLabel="多周期定时计划"
        meta={
          <span className="optical-tabular font-mono">
            {schedules.length} 个计划
            {runningCount > 0 ? ` · ${runningCount} 运行中` : ""}
          </span>
        }
        actions={
          <GabButton variant="primary" size="md" onClick={openCreateModal}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            新建定时计划
          </GabButton>
        }
        open={sectionOpen}
        onOpenChange={setSectionOpen}
        running={runningCount > 0}
        surface="plain"
        sectionRef={sectionRef}
        bodyClassName="pt-2.5"
      >
        <div id={sectionBodyId}>
          {schedules.length > 0 ? (
            <div
              className="flex flex-col gap-2 pb-1"
              role="list"
              aria-label="定时计划列表"
            >
              {schedules.map((schedule) => {
                const runState = scheduleStates[schedule.id];
                const running = Boolean(
                  runState && runState.running !== false,
                );
                const busy = Boolean(pendingIds[schedule.id]);
                const targetInfo = resolveTargetInfo(
                  schedule,
                  queues,
                  tools,
                  games,
                );
                const revisionKey = targetInfo.tool?.id ?? schedule.target_id;
                const toolIconRevision =
                  toolIconRevisions?.[revisionKey] ?? gameIconRevision;
                const dangerousPost = isDangerousPostAction(
                  schedule.post_action,
                );

                return (
                  <div
                    key={schedule.id}
                    id={`sched_box_${schedule.id}`}
                    role="listitem"
                    data-schedule-id={schedule.id}
                    data-running={running ? "true" : undefined}
                    aria-busy={busy || undefined}
                    onContextMenu={(event) =>
                      openScheduleContextMenu(event, schedule)
                    }
                    className={[
                      "gab-panel optical-prism prism-hover flex flex-wrap items-center gap-x-2.5 gap-y-2 rounded-opt-lg px-4 py-3 sm:flex-nowrap",
                      running ? "prism-active gab-running-prism" : "",
                      schedule.enabled ? "" : "opacity-80",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <OpticalToggle
                      checked={schedule.enabled}
                      ariaLabel={`${schedule.enabled ? "停用" : "启用"}定时计划 ${schedule.name}`}
                      disabled={busy}
                      className="shrink-0"
                      onChange={() => {
                        void handleToggleEnabled(schedule);
                      }}
                    />

                    <button
                      type="button"
                      onClick={() => openEditModal(schedule)}
                      className="min-w-0 flex-1 cursor-pointer rounded-opt-md text-left focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
                      aria-label={`编辑定时计划 ${schedule.name}`}
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span
                          className="gab-type-card min-w-0 truncate text-ink-primary"
                          title={schedule.name}
                        >
                          {schedule.name}
                        </span>
                        {running ? (
                          <GabBadge tone="running" size="sm" dot>
                            {runState?.phase_label || "运行中"}
                          </GabBadge>
                        ) : null}
                      </div>

                      <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="gab-type-code optical-tabular shrink-0 text-ink-secondary">
                          {formatScheduleSummary(schedule)}
                        </span>
                        <span
                          className="gab-type-meta inline-flex min-w-0 max-w-full items-center gap-1.5 text-ink-secondary"
                          title={targetInfo.displayName}
                        >
                          <span
                            className="shrink-0 text-ink-muted"
                            aria-hidden="true"
                          >
                            ·
                          </span>
                          {targetInfo.kind === "queue" ? (
                            <QueueGlyph />
                          ) : (
                            <ToolAvatar
                              tool={targetInfo.tool}
                              size={16}
                              revision={toolIconRevision}
                            />
                          )}
                          <span className="truncate">
                            {targetInfo.displayName}
                          </span>
                        </span>
                        {schedule.post_action !== "none" ? (
                          dangerousPost ? (
                            <GabBadge
                              tone="danger"
                              size="sm"
                              title={`触发条件：${getActionConditionLabel(schedule.action_condition)}`}
                            >
                              {getPostActionLabel(schedule.post_action)} ·{" "}
                              {getActionConditionLabel(schedule.action_condition)}
                            </GabBadge>
                          ) : (
                            <GabBadge
                              size="sm"
                              title={`触发条件：${getActionConditionLabel(schedule.action_condition)}`}
                            >
                              {getPostActionLabel(schedule.post_action)} ·{" "}
                              {getActionConditionLabel(schedule.action_condition)}
                            </GabBadge>
                          )
                        ) : null}
                      </div>

                      {running ? (
                        <p className="gab-type-meta mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink-muted">
                          <span>
                            ●{" "}
                            {runState?.current_tool_name
                              ? `当前执行: ${runState.current_tool_name}`
                              : runState?.phase_label || "正在执行中"}
                          </span>
                          <span className="font-mono tabular-nums">
                            (始于 {runState?.started_at || "-"})
                          </span>
                        </p>
                      ) : null}
                    </button>

                    <div className="flex shrink-0 flex-wrap items-center gap-1 sm:justify-end">
                      <GabButton
                        variant={schedule.sync_to_windows ? "tonal" : "ghost"}
                        size="sm"
                        disabled={busy}
                        aria-pressed={schedule.sync_to_windows}
                        aria-label={`${schedule.sync_to_windows ? "取消同步" : "同步"} Windows 计划任务 ${schedule.name}`}
                        title={
                          schedule.sync_to_windows
                            ? "已托管至 Windows 任务计划（点击取消）"
                            : "同步至 Windows 任务计划"
                        }
                        onClick={() => {
                          void handleToggleWindowsSync(schedule);
                        }}
                      >
                        <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
                        Win 托管
                      </GabButton>
                      <GabButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        disabled={busy}
                        onClick={() => requestRunToggle(schedule, running)}
                        aria-label={
                          running
                            ? `停止定时计划 ${schedule.name}`
                            : `立即运行定时计划 ${schedule.name}`
                        }
                        title={running ? "中止当前执行" : "立即执行"}
                      >
                        {running ? (
                          <Square className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </GabButton>
                      <GabButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        disabled={busy}
                        onClick={() => openEditModal(schedule)}
                        aria-label={`编辑定时计划 ${schedule.name}`}
                        title="编辑计划"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </GabButton>
                      <GabButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        disabled={busy}
                        onClick={() => {
                          void handleClone(schedule);
                        }}
                        aria-label={`克隆定时计划 ${schedule.name}`}
                        title="克隆计划"
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      </GabButton>
                      <GabButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        disabled={busy}
                        onClick={() => requestDelete(schedule)}
                        aria-label={`删除定时计划 ${schedule.name}`}
                        title="删除计划"
                        className="text-status-danger"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </GabButton>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center px-4 py-8 text-center">
              <span
                className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-surface-3 text-ink-muted"
                aria-hidden="true"
              >
                <Clock className="h-4 w-4" />
              </span>
              <p className="gab-type-card mt-2.5 text-ink-primary">
                尚未配置多周期定时计划
              </p>
              <p className="gab-type-meta mt-1 max-w-[340px] text-ink-muted">
                按每日、每周、间隔、每月或单次时间自动执行流水线队列与脚本，并可同步至
                Windows 任务计划程序。
              </p>
              <GabButton
                variant="primary"
                size="md"
                onClick={openCreateModal}
                className="mt-3.5"
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                创建第一个定时计划
              </GabButton>
            </div>
          )}
        </div>
      </GabCollapsible>

      <ScheduleEditorModal
        open={editorState.open}
        isNew={editorState.isNew}
        initialSchedule={editorState.schedule}
        queues={queues}
        tools={tools}
        games={games}
        adapters={adapters}
        gameIconRevision={gameIconRevision}
        toolIconRevisions={toolIconRevisions}
        saving={saving}
        onSave={handleSave}
        onAutoSave={handleAutoSave}
        onClose={() =>
          setEditorState({ open: false, isNew: false, schedule: null })
        }
        onDelete={
          editorState.schedule && !editorState.isNew
            ? () => requestDelete(editorState.schedule!)
            : undefined
        }
      />
    </>
  );
}

export default SchedulesSection;
