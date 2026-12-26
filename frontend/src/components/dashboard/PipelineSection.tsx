import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type Ref,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  Check,
  GripVertical,
  ListChecks,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  Workflow,
  X,
} from "lucide-react";
import {
  deleteQueue,
  saveQueue,
  startQueue,
  stopActiveQueue,
} from "../../api/client.js";
import type {
  ActionCondition,
  PostAction,
  SequenceStep,
  TaskQueueConfig,
} from "../../api/types.js";
import { useAutoSave } from "../../hooks/useAutoSave.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import { OpticalSelect } from "../../optical/react/index.js";
import {
  removeQueue,
  runtimeStore,
  upsertQueue,
  useConfigSelector,
  useGames,
  useQueues,
  useQueueState,
  useTools,
} from "../../store/index.js";
import { FlowPicker } from "../common/FlowPicker.js";
import {
  useContextMenu,
  type ContextMenuContextValue,
  type ContextMenuItem,
} from "../common/ContextMenu.js";
import {
  SortableList,
  type SortableListItemControls,
} from "../common/SortableList.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabButton, GabCollapsible, OpticalInput } from "../ui/index.js";
import {
  ACTION_CONDITION_OPTIONS,
  POST_ACTION_OPTIONS,
  createDefaultQueue,
  createStepForTool,
  generateShortId,
} from "./dashboardConstants.js";

type RawQueue = Partial<TaskQueueConfig> & Pick<TaskQueueConfig, "id" | "name">;

export interface PipelineSectionProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  sectionRef?: Ref<HTMLElement>;
}

interface StepStatusMeta {
  label: string;
  dot: string;
  text: string;
}

const STEP_STATUS_META: Record<string, StepStatusMeta> = {
  running: { label: "运行中", dot: "bg-status-info", text: "text-status-info" },
  completed: {
    label: "已完成",
    dot: "bg-status-success",
    text: "text-status-success",
  },
  success: {
    label: "已完成",
    dot: "bg-status-success",
    text: "text-status-success",
  },
  stuck: {
    label: "卡死拦截",
    dot: "bg-status-danger",
    text: "text-status-danger",
  },
  failed: { label: "失败", dot: "bg-status-danger", text: "text-status-danger" },
  error: { label: "失败", dot: "bg-status-danger", text: "text-status-danger" },
  terminated: {
    label: "已中止",
    dot: "bg-status-warning",
    text: "text-status-warning",
  },
  skipped: { label: "已跳过", dot: "bg-ink-subtle", text: "text-ink-muted" },
  pending: { label: "待执行", dot: "bg-ink-muted", text: "text-ink-muted" },
};

function useOptionalContextMenu(): ContextMenuContextValue | null {
  try {
    return useContextMenu();
  } catch {
    return null;
  }
}

function normalizeStep(step: Partial<SequenceStep>): SequenceStep {
  const rawWait = Number(step.wait_after_seconds);
  const waitSeconds = Number.isFinite(rawWait)
    ? Math.max(0, Math.trunc(rawWait))
    : 0;
  return {
    step_id:
      typeof step.step_id === "string" && step.step_id.length > 0
        ? step.step_id
        : generateShortId("step"),
    tool_id: typeof step.tool_id === "string" ? step.tool_id : "",
    wait_after_seconds: waitSeconds,
  };
}

function normalizeQueue(raw: RawQueue): TaskQueueConfig {
  return {
    id: raw.id,
    name:
      typeof raw.name === "string" && raw.name.trim() ? raw.name : "未命名队列",
    steps: Array.isArray(raw.steps)
      ? raw.steps.map((step) => normalizeStep(step))
      : [],
    post_action: raw.post_action ?? "none",
    action_condition: raw.action_condition ?? "on_success",
  };
}

function prepareQueue(queue: TaskQueueConfig): TaskQueueConfig {
  return {
    ...queue,
    name: queue.name.trim() || "未命名队列",
    steps: queue.steps.map((step) => normalizeStep(step)),
  };
}

function resolveStepStatusMeta(
  statusByStepId: string | undefined,
): StepStatusMeta {
  if (statusByStepId && statusByStepId.length > 0) {
    return (
      STEP_STATUS_META[statusByStepId] ?? {
        label: statusByStepId,
        dot: "bg-ink-muted",
        text: "text-ink-muted",
      }
    );
  }
  return STEP_STATUS_META.pending!;
}

function clampWaitSeconds(raw: string): number {
  if (raw.trim() === "") return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.min(86400, Math.trunc(parsed)));
}

/**
 * Process-SSOT pipeline orchestrator:
 * inline FlowPicker + wait auto-save rows (L2 subpanel + focus edge),
 * `.optical-prism.prism-active.gab-running-prism` active step state, `GabTabs` queue switcher,
 * `GabButton` action groups, and `useAutoSave` (450ms debounce / immediate flush).
 */
export function PipelineSection({
  open,
  onOpenChange,
  sectionRef,
}: PipelineSectionProps = {}) {
  const toast = useToast();
  const confirm = useConfirm();
  const contextMenu = useOptionalContextMenu();

  const serverQueues = useQueues();
  const tools = useTools();
  const games = useGames();
  const queueState = useQueueState();
  const confirmBeforeDelete = useConfigSelector(
    (s) => s.settings?.confirm_before_delete !== false,
  );

  const [internalOpen, setInternalOpen] = useCollapseMemory(
    "dashboard_pipeline",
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

  const toolMap = useMemo(() => {
    const map = new Map(tools.map((tool) => [tool.id, tool]));
    return map;
  }, [tools]);

  const normalizedQueues = useMemo<TaskQueueConfig[]>(() => {
    if (serverQueues.length > 0) {
      return serverQueues.map((q) => normalizeQueue(q));
    }
    return [createDefaultQueue()];
  }, [serverQueues]);

  const [selectedQueueId, setSelectedQueueId] = useState("");
  const [draft, setDraft] = useState<TaskQueueConfig>(
    () => normalizedQueues[0] ?? createDefaultQueue(),
  );
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [creatingQueue, setCreatingQueue] = useState(false);
  const [deletingQueue, setDeletingQueue] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const lastSavedRef = useRef<TaskQueueConfig>(
    normalizedQueues[0] ?? createDefaultQueue(),
  );
  const serverSigRef = useRef<string>("");
  const queueIdRef = useRef<string | null>(null);
  const selfSaveSigRef = useRef<string>("");

  const activeServerQueue = useMemo<TaskQueueConfig>(() => {
    const matched = selectedQueueId
      ? normalizedQueues.find((q) => q.id === selectedQueueId)
      : undefined;
    return matched ?? normalizedQueues[0] ?? createDefaultQueue();
  }, [normalizedQueues, selectedQueueId]);

  const activeServerSig = useMemo(
    () => JSON.stringify(activeServerQueue),
    [activeServerQueue],
  );

  const rollbackToLastSaved = useCallback(() => {
    const rolledBack = lastSavedRef.current;
    draftRef.current = rolledBack;
    setDraft(rolledBack);
  }, []);

  const persistQueue = useCallback(async (queue: TaskQueueConfig) => {
    const res = await saveQueue(queue);
    if (res.success === false) {
      throw new Error(res.error || res.message || "保存编排失败");
    }
    const saved = res.queue ? normalizeQueue(res.queue) : queue;
    lastSavedRef.current = saved;
    selfSaveSigRef.current = JSON.stringify(saved);
    upsertQueue(saved);
  }, []);

  const autoSave = useAutoSave<TaskQueueConfig>({
    save: persistQueue,
    debounceMs: 450,
    onRollback: rollbackToLastSaved,
    onError: (error) => {
      toast.push({
        tone: "error",
        title: "保存编排失败",
        description: describeError(error, "操作未完成"),
      });
    },
  });
  const { schedule: scheduleAutoSave, flush: flushAutoSave } = autoSave;
  const autoSaveStatus = autoSave.status;
  const clearAutoSaveStatus = autoSave.clearStatus;

  // Adopt server snapshots on queue switch or genuine external updates.
  useEffect(() => {
    const queueChanged =
      queueIdRef.current === null ||
      queueIdRef.current !== activeServerQueue.id ||
      draftRef.current.id !== activeServerQueue.id;
    if (queueChanged) {
      queueIdRef.current = activeServerQueue.id;
      serverSigRef.current = activeServerSig;
      lastSavedRef.current = activeServerQueue;
      draftRef.current = activeServerQueue;
      setDraft(activeServerQueue);
      clearAutoSaveStatus();
      return;
    }
    if (activeServerSig === serverSigRef.current) return;
    const previousServerSig = serverSigRef.current;
    serverSigRef.current = activeServerSig;
    if (activeServerSig === selfSaveSigRef.current) {
      lastSavedRef.current = activeServerQueue;
      return;
    }
    const localSig = JSON.stringify(normalizeQueue(draftRef.current));
    lastSavedRef.current = activeServerQueue;
    if (localSig === previousServerSig || localSig === activeServerSig) {
      draftRef.current = activeServerQueue;
      setDraft(activeServerQueue);
    }
  }, [activeServerQueue, activeServerSig, clearAutoSaveStatus]);

  // Keep the quiet "已同步" indicator minimal.
  useEffect(() => {
    if (autoSaveStatus !== "saved") return;
    const timer = window.setTimeout(() => {
      clearAutoSaveStatus();
    }, 1600);
    return () => window.clearTimeout(timer);
  }, [autoSaveStatus, clearAutoSaveStatus]);

  const isQueueRunning = Boolean(queueState.running);
  const isCurrentQueueRunning =
    isQueueRunning &&
    (!queueState.queue_id || queueState.queue_id === draft.id);
  const totalSteps = queueState.total_steps ?? draft.steps.length;
  const currentStepNumber = (queueState.current_step_index ?? 0) + 1;

  const applyDraft = useCallback(
    (
      updater: (prev: TaskQueueConfig) => TaskQueueConfig,
      mode: "schedule" | "flush" | "none" = "schedule",
    ): TaskQueueConfig | null => {
      if (isQueueRunning) return null;
      const next = updater(draftRef.current);
      draftRef.current = next;
      setDraft(next);
      if (mode === "none") return next;
      const payload = prepareQueue(next);
      if (mode === "flush") void flushAutoSave(payload);
      else scheduleAutoSave(payload);
      return next;
    },
    [flushAutoSave, isQueueRunning, scheduleAutoSave],
  );

  const handleSelectQueue = useCallback(
    (nextQueueId: string) => {
      if (nextQueueId === draftRef.current.id) return;
      const target = normalizedQueues.find((q) => q.id === nextQueueId);
      if (!target) return;
      setRenaming(false);
      setSelectedQueueId(nextQueueId);
    },
    [normalizedQueues],
  );

  const queueSelectOptions = useMemo(
    () =>
      normalizedQueues.map((queue) => ({
        value: queue.id,
        label: queue.name || queue.id,
      })),
    [normalizedQueues],
  );

  const handleCreateQueue = useCallback(async () => {
    if (isQueueRunning || creatingQueue) return;
    setCreatingQueue(true);
    try {
      const existingNames = new Set(
        normalizedQueues.map((q) => q.name.trim()),
      );
      let index = normalizedQueues.length + 1;
      let nextName = `流水线预设 ${index}`;
      while (existingNames.has(nextName)) {
        index += 1;
        nextName = `流水线预设 ${index}`;
      }
      const newQueue: TaskQueueConfig = {
        id: generateShortId("queue"),
        name: nextName,
        steps: [],
        post_action: "none",
        action_condition: "on_success",
      };
      const res = await saveQueue(newQueue);
      if (res.success === false) {
        throw new Error(res.error || res.message || "新增流水线预设失败");
      }
      const saved = res.queue ? normalizeQueue(res.queue) : newQueue;
      upsertQueue(saved);
      setRenaming(false);
      setSelectedQueueId(saved.id);
      toast.push({
        tone: "success",
        title: "已新增流水线预设",
        description: saved.name,
      });
    } catch (error) {
      toast.push({
        tone: "error",
        title: "新增流水线预设失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setCreatingQueue(false);
    }
  }, [creatingQueue, isQueueRunning, normalizedQueues, toast]);

  const handleStartRename = useCallback(() => {
    if (isQueueRunning) return;
    setRenameValue(draftRef.current.name);
    setRenaming(true);
  }, [isQueueRunning]);

  const handleCancelRename = useCallback(() => {
    setRenaming(false);
  }, []);

  const handleCommitRename = useCallback(() => {
    const trimmed = renameValue.trim();
    setRenaming(false);
    if (!trimmed || trimmed === draftRef.current.name) return;
    applyDraft((prev) => ({ ...prev, name: trimmed }), "flush");
  }, [applyDraft, renameValue]);

  const performDeleteQueue = useCallback(
    async (target: TaskQueueConfig) => {
      if (deletingQueue || isQueueRunning) return;
      setDeletingQueue(true);
      try {
        const res = await deleteQueue(target.id);
        if (res.success === false) {
          throw new Error(res.error || res.message || "删除流水线预设失败");
        }
        const fallback = normalizedQueues.find((q) => q.id !== target.id);
        removeQueue(target.id);
        setRenaming(false);
        if (fallback) {
          setSelectedQueueId(fallback.id);
        }
        toast.push({
          tone: "success",
          title: "已删除流水线预设",
          description: target.name,
        });
      } catch (error) {
        toast.push({
          tone: "error",
          title: "删除流水线预设失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setDeletingQueue(false);
      }
    },
    [deletingQueue, isQueueRunning, normalizedQueues, toast],
  );

  const handleRequestDeleteQueue = useCallback(() => {
    if (isQueueRunning || normalizedQueues.length <= 1) return;
    const target = draftRef.current;
    if (!confirmBeforeDelete) {
      void performDeleteQueue(target);
      return;
    }
    void confirm({
      title: "删除流水线预设",
      description: `确定要删除预设「${target.name || target.id}」吗？`,
      confirmLabel: "删除预设",
      tone: "danger",
      onConfirm: async () => {
        await performDeleteQueue(target);
      },
    });
  }, [
    confirm,
    confirmBeforeDelete,
    isQueueRunning,
    normalizedQueues.length,
    performDeleteQueue,
  ]);

  const removeStepById = useCallback(
    (stepId: string) => {
      applyDraft(
        (prev) => ({
          ...prev,
          steps: prev.steps.filter((s) => s.step_id !== stepId),
        }),
        "flush",
      );
    },
    [applyDraft],
  );

  const handleRequestRemove = useCallback(
    (step: SequenceStep, index: number) => {
      if (isQueueRunning) return;
      if (!confirmBeforeDelete) {
        removeStepById(step.step_id);
        return;
      }
      const tool = toolMap.get(step.tool_id);
      const label = tool ? tool.name || tool.id : step.tool_id;
      void confirm({
        title: "移除流水线步骤",
        description: `确定要移除步骤 #${index + 1}${label ? `（${label}）` : ""}吗？`,
        confirmLabel: "移除步骤",
        tone: "danger",
        onConfirm: () => {
          removeStepById(step.step_id);
        },
      });
    },
    [confirm, confirmBeforeDelete, isQueueRunning, removeStepById, toolMap],
  );

  const handleAddStep = useCallback(() => {
    if (isQueueRunning) return;
    const firstTool = tools[0];
    if (!firstTool) {
      toast.push({
        tone: "warning",
        title: "暂无可用脚本",
        description: "请先在脚本库中添加脚本",
      });
      return;
    }
    applyDraft(
      (prev) => ({
        ...prev,
        steps: [...prev.steps, createStepForTool(firstTool.id)],
      }),
      "flush",
    );
  }, [applyDraft, isQueueRunning, toast, tools]);

  const handleToolChange = useCallback(
    (stepId: string, toolId: string) => {
      if (!toolId) return;
      applyDraft(
        (prev) => ({
          ...prev,
          steps: prev.steps.map((step) =>
            step.step_id === stepId ? { ...step, tool_id: toolId } : step,
          ),
        }),
        "flush",
      );
    },
    [applyDraft],
  );

  const handleWaitChange = useCallback(
    (stepId: string, rawValue: string) => {
      const waitSeconds = clampWaitSeconds(rawValue);
      applyDraft(
        (prev) => ({
          ...prev,
          steps: prev.steps.map((step) =>
            step.step_id === stepId
              ? { ...step, wait_after_seconds: waitSeconds }
              : step,
          ),
        }),
        "schedule",
      );
    },
    [applyDraft],
  );

  const handlePostActionChange = useCallback(
    (value: PostAction) => {
      applyDraft((prev) => ({ ...prev, post_action: value }), "flush");
    },
    [applyDraft],
  );

  const handleActionConditionChange = useCallback(
    (value: ActionCondition) => {
      applyDraft((prev) => ({ ...prev, action_condition: value }), "flush");
    },
    [applyDraft],
  );

  const handleReorder = useCallback(
    (nextSteps: SequenceStep[]) => {
      applyDraft((prev) => ({ ...prev, steps: nextSteps }), "flush");
    },
    [applyDraft],
  );

  const handleStartQueue = useCallback(async () => {
    if (starting || isQueueRunning) return;
    setStarting(true);
    try {
      const current = prepareQueue(draftRef.current);
      const currentSig = JSON.stringify(normalizeQueue(current));
      const lastSig = JSON.stringify(normalizeQueue(lastSavedRef.current));
      if (currentSig !== lastSig) {
        await flushAutoSave(current);
        if (
          JSON.stringify(normalizeQueue(lastSavedRef.current)) !== currentSig
        ) {
          return;
        }
      }
      const res = await startQueue(current.id);
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "启动队列失败",
          description: res.error || res.message || "操作未完成",
        });
        return;
      }
      toast.push({
        tone: "success",
        title: "已启动自动化流水线",
        description: res.message || current.name,
      });
      await runtimeStore.refreshRuntime();
    } catch (error) {
      toast.push({
        tone: "error",
        title: "启动队列失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setStarting(false);
    }
  }, [flushAutoSave, isQueueRunning, starting, toast]);

  const handleStopQueue = useCallback(async () => {
    if (stopping) return;
    setStopping(true);
    try {
      const res = await stopActiveQueue();
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "停止队列失败",
          description: res.error || res.message || "操作未完成",
        });
        return;
      }
      toast.push({
        tone: "success",
        title: "已请求停止队列",
        description: res.message || "正在中止当前任务序列",
      });
      await runtimeStore.refreshRuntime();
    } catch (error) {
      toast.push({
        tone: "error",
        title: "停止队列失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setStopping(false);
    }
  }, [stopping, toast]);

  const openStepContextMenu = useCallback(
    (
      event: ReactMouseEvent<HTMLDivElement>,
      step: SequenceStep,
      index: number,
      controls: SortableListItemControls,
      toolLabel: string,
    ) => {
      if (!contextMenu) return;
      event.preventDefault();
      event.stopPropagation();
      const items: ContextMenuItem[] = [
        {
          id: "pipeline-step-up",
          label: "上移一位",
          icon: <ArrowUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
          disabled: isQueueRunning || index === 0,
          onSelect: () => controls.moveUp(),
        },
        {
          id: "pipeline-step-down",
          label: "下移一位",
          icon: (
            <ArrowDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          ),
          disabled: isQueueRunning || index >= controls.count - 1,
          onSelect: () => controls.moveDown(),
        },
        { id: "pipeline-step-div", type: "divider" },
        {
          id: "pipeline-step-remove",
          label: "移除该步骤",
          danger: true,
          icon: <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
          disabled: isQueueRunning,
          onSelect: () => handleRequestRemove(step, index),
        },
      ];
      contextMenu.openMenu(
        { clientX: event.clientX, clientY: event.clientY },
        items,
        {
          key: "pipeline_step",
          targetId: step.step_id,
          title: `步骤 #${index + 1} · ${toolLabel}`,
          subtitle: `等待 ${step.wait_after_seconds}s`,
          icon: <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />,
        },
      );
    },
    [contextMenu, handleRequestRemove, isQueueRunning],
  );

  const renderStep = (
    step: SequenceStep,
    controls: SortableListItemControls,
  ) => {
    const index = controls.index;
    const tool = toolMap.get(step.tool_id);
    const toolLabel = tool
      ? tool.name || tool.id
      : `未知脚本 (${step.tool_id})`;

    // STRICT step_id status mapping (NEVER raw array index).
    const liveStatus = isCurrentQueueRunning
      ? queueState.stepResultsById[step.step_id]
      : undefined;
    const isActiveStep = liveStatus === "running";
    const statusMeta = resolveStepStatusMeta(liveStatus);

    return (
      <div
        data-step-id={step.step_id}
        data-running={isActiveStep ? "true" : undefined}
        onContextMenu={(event) =>
          openStepContextMenu(event, step, index, controls, toolLabel)
        }
        className={[
          "gab-panel optical-prism prism-hover flex flex-wrap items-center gap-2 rounded-opt-lg px-3 py-2 sm:flex-nowrap",
          isActiveStep ? "prism-active gab-running-prism" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <GabButton
            variant="ghost"
            size="sm"
            iconOnly
            {...controls.dragHandleProps}
            disabled={isQueueRunning || controls.disabled}
            title="拖拽排序"
            aria-label={`拖拽排序 步骤 ${index + 1}`}
            className="cursor-grab touch-none text-ink-muted active:cursor-grabbing"
          >
            <GripVertical className="h-4 w-4" aria-hidden="true" />
          </GabButton>
          <span className="gab-type-code optical-tabular w-5 shrink-0 text-center text-ink-muted">
            {String(index + 1).padStart(2, "0")}
          </span>
        </div>

        <FlowPicker
          games={games}
          tools={tools}
          value={
            step.tool_id
              ? { targetType: "tool", targetId: step.tool_id }
              : null
          }
          onChange={(selection) => {
            if (selection.targetType === "tool") {
              handleToolChange(step.step_id, selection.targetId);
            }
          }}
          compact
          surface="flush"
          disabled={isQueueRunning}
          placeholder="选择执行流程"
          ariaLabel={`步骤 ${index + 1} 执行流程`}
          className="min-w-[170px] flex-1"
        />

        <label className="gab-type-meta flex shrink-0 items-center gap-1.5 whitespace-nowrap text-ink-muted">
          <span>等待</span>
          <OpticalInput
            type="number"
            min={0}
            step={1}
            surface="z2"
            value={step.wait_after_seconds}
            disabled={isQueueRunning}
            onChange={(event) =>
              handleWaitChange(step.step_id, event.target.value)
            }
            aria-label={`步骤 ${index + 1} 完成后等待秒数`}
            wrapperClassName="w-16 shrink-0 px-2"
            className="optical-tabular text-center font-mono text-xs"
          />
          <span>s</span>
        </label>

        {liveStatus ? (
          <span
            className={`gab-type-meta inline-flex shrink-0 items-center gap-1 ${statusMeta.text}`}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusMeta.dot}`}
              aria-hidden="true"
            />
            {statusMeta.label}
          </span>
        ) : null}

        <GabButton
          variant="ghost"
          size="sm"
          iconOnly
          disabled={isQueueRunning}
          onClick={() => handleRequestRemove(step, index)}
          aria-label={`移除步骤 ${index + 1}`}
          title="移除步骤"
          className="text-status-danger"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        </GabButton>
      </div>
    );
  };

  const syncStatusLabel =
    autoSaveStatus === "saving"
      ? "保存中…"
      : autoSaveStatus === "error"
        ? "保存失败"
        : "";
  const syncStatusClass =
    autoSaveStatus === "error" ? "text-status-danger" : "text-ink-muted";

  return (
    <GabCollapsible
      title="自动化流水线"
      icon={<Workflow className="h-4 w-4" />}
      ariaLabel="自动化流水线"
      meta={
        <>
          <span className="optical-tabular font-mono">
            {draft.steps.length} 步
          </span>
          <span
            role="status"
            aria-live="polite"
            data-testid="pipeline-autosave-status"
            className={syncStatusClass}
          >
            {syncStatusLabel}
          </span>
        </>
      }
      actions={
        <>
          <GabButton
            variant="tonal"
            size="md"
            onClick={handleAddStep}
            disabled={isQueueRunning}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            添加步骤
          </GabButton>
          {isQueueRunning ? (
            <GabButton
              variant="danger"
              size="md"
              onClick={() => {
                void handleStopQueue();
              }}
              disabled={stopping}
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              {stopping ? "停止中…" : "停止队列"}
            </GabButton>
          ) : (
            <GabButton
              variant="primary"
              size="md"
              onClick={() => {
                void handleStartQueue();
              }}
              disabled={starting}
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              {starting ? "启动中…" : "立即执行"}
            </GabButton>
          )}
        </>
      }
      open={sectionOpen}
      onOpenChange={setSectionOpen}
      running={isCurrentQueueRunning}
      surface="plain"
      sectionRef={sectionRef}
      bodyClassName="pt-2.5"
    >
      <div className="space-y-3 pb-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="gab-type-meta shrink-0 font-medium text-ink-muted">
            预设
          </span>
          {renaming ? (
            <div className="flex min-w-0 items-center gap-1">
              <OpticalInput
                type="text"
                value={renameValue}
                autoFocus
                disabled={isQueueRunning}
                onChange={(event) => setRenameValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    handleCommitRename();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    handleCancelRename();
                  }
                }}
                onBlur={handleCommitRename}
                aria-label="重命名流水线预设"
                placeholder="输入预设名称"
                wrapperClassName="w-52 shrink-0 sm:w-64"
                className="font-medium"
              />
              <GabButton
                variant="ghost"
                size="sm"
                iconOnly
                onMouseDown={(event) => event.preventDefault()}
                onClick={handleCommitRename}
                aria-label="确认重命名"
                title="确认重命名"
              >
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
              </GabButton>
              <GabButton
                variant="ghost"
                size="sm"
                iconOnly
                onMouseDown={(event) => event.preventDefault()}
                onClick={handleCancelRename}
                aria-label="取消重命名"
                title="取消重命名"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </GabButton>
            </div>
          ) : (
            <>
              <OpticalSelect<string>
                options={queueSelectOptions}
                value={draft.id}
                onChange={handleSelectQueue}
                ariaLabel="选择流水线预设"
                size="md"
                disabled={isQueueRunning}
                triggerClassName="min-w-[200px] max-w-[320px] font-medium"
                minMenuWidth={220}
              />
              <GabButton
                variant="ghost"
                size="sm"
                iconOnly
                disabled={isQueueRunning || creatingQueue}
                onClick={() => {
                  void handleCreateQueue();
                }}
                aria-label="新增流水线预设"
                title="新增流水线预设"
              >
                <span
                  aria-hidden="true"
                  className="text-base font-normal leading-none"
                >
                  +
                </span>
              </GabButton>
              <GabButton
                variant="ghost"
                size="sm"
                iconOnly
                disabled={isQueueRunning}
                onClick={handleStartRename}
                aria-label="重命名当前预设"
                title="重命名当前预设"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              </GabButton>
              {normalizedQueues.length > 1 ? (
                <GabButton
                  variant="ghost"
                  size="sm"
                  iconOnly
                  disabled={isQueueRunning || deletingQueue}
                  onClick={handleRequestDeleteQueue}
                  aria-label="删除当前预设"
                  title="删除当前预设"
                  className="text-status-danger"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </GabButton>
              ) : null}
            </>
          )}
        </div>

        {isQueueRunning ? (
          <p className="optical-tabular gab-type-meta flex max-w-full flex-wrap items-center gap-1.5 text-ink-secondary">
            <span
              className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-status-info"
              aria-hidden="true"
            />
            <span>队列运行中</span>
            <span className="text-ink-primary">
              {currentStepNumber}/{totalSteps}
            </span>
            {queueState.current_tool_name ? (
              <span className="truncate text-ink-primary">
                {queueState.current_tool_name}
              </span>
            ) : null}
            {typeof queueState.wait_remaining_seconds === "number" &&
            queueState.wait_remaining_seconds > 0 ? (
              <span>
                等待 {queueState.wait_remaining_seconds}s
                {typeof queueState.wait_total_seconds === "number" &&
                queueState.wait_total_seconds > 0
                  ? `/${queueState.wait_total_seconds}s`
                  : ""}
              </span>
            ) : null}
            {queueState.next_tool_name ? (
              <span className="truncate">
                下一步 {queueState.next_tool_name}
              </span>
            ) : null}
          </p>
        ) : null}

        <SortableList
          items={draft.steps}
          getKey={(step) => step.step_id}
          onReorder={handleReorder}
          renderItem={renderStep}
          disabled={isQueueRunning}
          allowCardDrag
          ariaLabel={`${draft.name || "队列"} 步骤序列`}
          lumaFocus={false}
          className="flex flex-col gap-2"
          itemClassName="rounded-opt-md"
          emptyState={
            <div className="gab-panel flex flex-wrap items-center gap-2.5 rounded-opt-lg px-3.5 py-3 text-left">
              <span className="gab-type-meta text-ink-muted">
                暂无步骤，点击「添加步骤」开始编排自动化流水线
              </span>
              <GabButton
                variant="tonal"
                size="sm"
                onClick={handleAddStep}
                disabled={isQueueRunning}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                添加第一个步骤
              </GabButton>
            </div>
          }
        />

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1">
          <div className="flex min-w-0 items-center gap-2">
            <span className="gab-type-meta shrink-0 font-medium text-ink-secondary">
              完成后动作
            </span>
            <OpticalSelect<PostAction>
              options={POST_ACTION_OPTIONS}
              value={draft.post_action}
              onChange={handlePostActionChange}
              ariaLabel="队列完成后动作"
              size="md"
              disabled={isQueueRunning}
              triggerClassName="min-w-[136px]"
            />
          </div>
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`gab-type-meta shrink-0 font-medium ${
                draft.post_action === "none"
                  ? "text-ink-muted"
                  : "text-ink-secondary"
              }`}
            >
              触发条件
            </span>
            <OpticalSelect<ActionCondition>
              options={ACTION_CONDITION_OPTIONS}
              value={draft.action_condition}
              onChange={handleActionConditionChange}
              ariaLabel="终局动作触发条件"
              size="md"
              disabled={isQueueRunning || draft.post_action === "none"}
              triggerClassName="min-w-[152px]"
            />
          </div>
          <span className="gab-type-meta ml-auto min-w-0 truncate text-ink-muted">
            {draft.post_action === "none"
              ? "队列完成后保持当前环境"
              : "队列完成后按条件执行终局动作"}
          </span>
        </div>
      </div>
    </GabCollapsible>
  );
}

export default PipelineSection;
