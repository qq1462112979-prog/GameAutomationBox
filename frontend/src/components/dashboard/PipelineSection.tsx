import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  ChevronDown,
  ChevronUp,
  GripVertical,
  Pencil,
  Play,
  Plus,
  Save,
  Square,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  ApiError,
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
import { OpticalSelect, type OpticalSelectOption } from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import {
  SortableList,
  type SortableListItemControls,
} from "../common/SortableList.js";
import {
  ACTION_CONDITION_OPTIONS,
  POST_ACTION_OPTIONS,
  createDefaultQueue,
  generateShortId,
} from "./dashboardConstants.js";
import {
  PipelineStepModal,
  type GameEntrySummary,
  type ToolConfigSummary,
} from "./PipelineStepModal.js";

type RawQueue = Partial<TaskQueueConfig> & Pick<TaskQueueConfig, "id" | "name">;

interface StepStatusMeta {
  label: string;
  dot: string;
  text: string;
}

interface StepModalState {
  open: boolean;
  mode: "add" | "edit";
  step: SequenceStep | null;
}

const STEP_STATUS_META: Record<string, StepStatusMeta> = {
  running: { label: "运行中", dot: "bg-status-info", text: "text-status-info" },
  completed: { label: "已完成", dot: "bg-status-success", text: "text-status-success" },
  success: { label: "已完成", dot: "bg-status-success", text: "text-status-success" },
  stuck: { label: "卡死拦截", dot: "bg-status-danger", text: "text-status-danger" },
  failed: { label: "失败", dot: "bg-status-danger", text: "text-status-danger" },
  error: { label: "失败", dot: "bg-status-danger", text: "text-status-danger" },
  terminated: { label: "已中止", dot: "bg-status-warning", text: "text-status-warning" },
  pending: { label: "待执行", dot: "bg-ink-subtle", text: "text-ink-muted" },
};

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

function normalizeStep(step: Partial<SequenceStep>): SequenceStep {
  const rawWait = Number(step.wait_after_seconds);
  const waitSeconds = Number.isFinite(rawWait) ? Math.max(0, Math.trunc(rawWait)) : 10;
  return {
    step_id:
      typeof step.step_id === "string" && step.step_id.length > 0
        ? step.step_id
        : generateShortId("step"),
    tool_id: typeof step.tool_id === "string" ? step.tool_id : "",
    enabled: step.enabled !== false,
    param_mode: step.param_mode === "custom" ? "custom" : "preset",
    override_args: typeof step.override_args === "string" ? step.override_args : "",
    use_gui_mode: step.use_gui_mode === true,
    wait_after_seconds: waitSeconds,
  };
}

function normalizeQueue(raw: RawQueue): TaskQueueConfig {
  return {
    id: raw.id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name : "未命名队列",
    steps: Array.isArray(raw.steps) ? raw.steps.map((step) => normalizeStep(step)) : [],
    post_action: raw.post_action ?? "none",
    action_condition: raw.action_condition ?? "on_success",
  };
}

function resolveLiveStepStatus(
  rawResults: unknown,
  stepId: string,
  index: number
): string | undefined {
  if (Array.isArray(rawResults)) {
    const entry: unknown = rawResults[index];
    if (entry && typeof entry === "object" && "status" in entry) {
      const status = (entry as { status?: unknown }).status;
      if (typeof status === "string" && status.length > 0) return status;
    }
    return undefined;
  }
  if (rawResults && typeof rawResults === "object") {
    const byKey = rawResults as Record<string, unknown>;
    const direct = byKey[stepId];
    if (typeof direct === "string" && direct.length > 0) return direct;
    if (direct && typeof direct === "object" && "status" in direct) {
      const status = (direct as { status?: unknown }).status;
      if (typeof status === "string" && status.length > 0) return status;
    }
    const byIndex = byKey[String(index)];
    if (typeof byIndex === "string" && byIndex.length > 0) return byIndex;
  }
  return undefined;
}

function resolveStepStatus(
  status: string | undefined,
  isActive: boolean
): StepStatusMeta | null {
  if (typeof status === "string" && status.length > 0) {
    return (
      STEP_STATUS_META[status] ?? {
        label: status,
        dot: "bg-ink-subtle",
        text: "text-ink-muted",
      }
    );
  }
  if (isActive) return STEP_STATUS_META.running;
  return null;
}

/**
 * Pipeline queue section (Z1 borderless surface) with shared `SortableList`
 * drag/keyboard reordering (`.optical-luma-list`), optimistic auto-save with
 * rollback, and a borderless Z2 post-action footer strip.
 */
export function PipelineSection() {
  const { state, refreshState } = useGabStore();
  const toast = useGabToast();

  const tools = useMemo<readonly ToolConfigSummary[]>(
    () => state.config?.tools ?? [],
    [state.config?.tools]
  );
  const games = useMemo<readonly GameEntrySummary[]>(
    () => state.config?.games ?? [],
    [state.config?.games]
  );
  const toolMap = useMemo(() => {
    const map = new Map<string, ToolConfigSummary>();
    for (const tool of tools) map.set(tool.id, tool);
    return map;
  }, [tools]);
  const gameMap = useMemo(() => {
    const map = new Map<string, GameEntrySummary>();
    for (const game of games) map.set(game.id, game);
    return map;
  }, [games]);

  const serverQueues = state.config?.queues;
  const normalizedQueues = useMemo<TaskQueueConfig[]>(() => {
    if (serverQueues && serverQueues.length > 0) {
      return serverQueues.map((queue) => normalizeQueue(queue));
    }
    return [createDefaultQueue()];
  }, [serverQueues]);

  const [selectedQueueId, setSelectedQueueId] = useState("");
  const [draft, setDraft] = useState<TaskQueueConfig>(
    () => normalizedQueues[0] ?? createDefaultQueue()
  );
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [modalState, setModalState] = useState<StepModalState>({
    open: false,
    mode: "add",
    step: null,
  });

  const serverSnapshotRef = useRef<{ id: string; sig: string } | null>(null);
  const saveInFlightRef = useRef(false);
  const reorderSeqRef = useRef(0);

  const activeServerQueue = useMemo<TaskQueueConfig>(() => {
    const matched = selectedQueueId
      ? normalizedQueues.find((queue) => queue.id === selectedQueueId)
      : undefined;
    return matched ?? normalizedQueues[0] ?? createDefaultQueue();
  }, [normalizedQueues, selectedQueueId]);
  const activeServerSig = useMemo(
    () => JSON.stringify(activeServerQueue),
    [activeServerQueue]
  );

  useEffect(() => {
    const last = serverSnapshotRef.current;
    const queueChanged =
      last === null ||
      last.id !== activeServerQueue.id ||
      draft.id !== activeServerQueue.id;
    const serverChanged = last === null || last.sig !== activeServerSig;
    if (!queueChanged && !serverChanged) return;

    serverSnapshotRef.current = { id: activeServerQueue.id, sig: activeServerSig };

    if (queueChanged) {
      setDraft(activeServerQueue);
      setIsDirty(false);
      return;
    }
    if (!isDirty) {
      setDraft(activeServerQueue);
    }
  }, [activeServerQueue, activeServerSig, draft.id, isDirty]);

  const queueState = state.queue_state ?? { running: false };
  const isQueueRunning = Boolean(queueState.running);
  const enabledCount = draft.steps.filter((step) => step.enabled).length;
  const totalSteps = queueState.total_steps ?? draft.steps.length;
  const currentStepNumber = (queueState.current_step_index ?? 0) + 1;

  const queueOptions = useMemo<readonly OpticalSelectOption[]>(
    () =>
      normalizedQueues.map((queue) => ({
        value: queue.id,
        label: queue.name || queue.id,
      })),
    [normalizedQueues]
  );

  const handleSelectQueue = (nextQueueId: string) => {
    if (nextQueueId === draft.id) return;
    const target = normalizedQueues.find((queue) => queue.id === nextQueueId);
    if (!target) return;
    if (isDirty) {
      toast({
        type: "info",
        title: "已切换队列",
        description: "未保存的编排变更已放弃",
      });
    }
    setSelectedQueueId(nextQueueId);
    serverSnapshotRef.current = { id: target.id, sig: JSON.stringify(target) };
    setDraft(target);
    setIsDirty(false);
  };

  const handleQueueNameChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextName = event.target.value;
    setDraft((prev) => ({ ...prev, name: nextName }));
    setIsDirty(true);
  };

  const handlePostActionChange = (value: PostAction) => {
    setDraft((prev) => ({ ...prev, post_action: value }));
    setIsDirty(true);
  };

  const handleActionConditionChange = (value: ActionCondition) => {
    setDraft((prev) => ({ ...prev, action_condition: value }));
    setIsDirty(true);
  };

  const handleToggleStep = useCallback((stepId: string) => {
    setDraft((prev) => ({
      ...prev,
      steps: prev.steps.map((step) =>
        step.step_id === stepId ? { ...step, enabled: !step.enabled } : step
      ),
    }));
    setIsDirty(true);
  }, []);

  const handleRemoveStep = useCallback((stepId: string) => {
    setDraft((prev) => ({
      ...prev,
      steps: prev.steps.filter((step) => step.step_id !== stepId),
    }));
    setIsDirty(true);
  }, []);

  const openAddModal = useCallback(() => {
    setModalState({ open: true, mode: "add", step: null });
  }, []);

  const openEditModal = useCallback((step: SequenceStep) => {
    setModalState({ open: true, mode: "edit", step });
  }, []);

  const closeModal = useCallback(() => {
    setModalState((prev) => ({ ...prev, open: false }));
  }, []);

  const handleStepSubmit = useCallback((step: SequenceStep) => {
    setDraft((prev) => {
      const exists = prev.steps.some((item) => item.step_id === step.step_id);
      return {
        ...prev,
        steps: exists
          ? prev.steps.map((item) => (item.step_id === step.step_id ? step : item))
          : [...prev.steps, step],
      };
    });
    setIsDirty(true);
    setModalState({ open: false, mode: "add", step: null });
  }, []);

  const persistQueue = useCallback(
    async (queue: TaskQueueConfig): Promise<boolean> => {
      if (saveInFlightRef.current) return false;
      saveInFlightRef.current = true;
      setSaving(true);
      try {
        const res = await saveQueue(queue);
        if (res.success === false) {
          toast({
            type: "error",
            title: "保存编排失败",
            description: res.error || res.message || "操作未完成",
          });
          return false;
        }
        const saved = res.queue ? normalizeQueue(res.queue) : queue;
        setDraft(saved);
        setIsDirty(false);
        toast({
          type: "success",
          title: "编排已保存",
          description: saved.name || undefined,
        });
        await refreshState();
        return true;
      } catch (error) {
        toast({
          type: "error",
          title: "保存编排失败",
          description: describeError(error, "操作未完成"),
        });
        return false;
      } finally {
        saveInFlightRef.current = false;
        setSaving(false);
      }
    },
    [refreshState, toast]
  );

  const handleSave = useCallback(async (): Promise<boolean> => {
    const queueToSave: TaskQueueConfig = {
      ...draft,
      name: draft.name.trim() || "未命名队列",
    };
    return persistQueue(queueToSave);
  }, [draft, persistQueue]);

  const handleStartQueue = useCallback(async () => {
    if (starting) return;
    setStarting(true);
    try {
      if (isDirty) {
        const saved = await handleSave();
        if (!saved) return;
      }
      const res = await startQueue(draft.id);
      if (res.success === false) {
        toast({
          type: "error",
          title: "启动队列失败",
          description: res.error || res.message || "操作未完成",
        });
        return;
      }
      toast({
        type: "success",
        title: "已启动自动化流水线",
        description: res.message || draft.name,
      });
      await refreshState();
    } catch (error) {
      toast({
        type: "error",
        title: "启动队列失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setStarting(false);
    }
  }, [draft.id, draft.name, handleSave, isDirty, refreshState, starting, toast]);

  const handleStopQueue = useCallback(async () => {
    if (stopping) return;
    setStopping(true);
    try {
      const res = await stopActiveQueue();
      if (res.success === false) {
        toast({
          type: "error",
          title: "停止队列失败",
          description: res.error || res.message || "操作未完成",
        });
        return;
      }
      toast({
        type: "success",
        title: "已请求停止队列",
        description: res.message || "正在中止当前任务序列",
      });
      await refreshState();
    } catch (error) {
      toast({
        type: "error",
        title: "停止队列失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setStopping(false);
    }
  }, [refreshState, stopping, toast]);

  const handleReorder = useCallback(
    (nextSteps: SequenceStep[]) => {
      const previousDraft = draft;
      const wasDirty = isDirty;
      const nextDraft: TaskQueueConfig = { ...draft, steps: nextSteps };
      setDraft(nextDraft);
      setIsDirty(true);
      const seq = reorderSeqRef.current + 1;
      reorderSeqRef.current = seq;

      void (async () => {
        try {
          const res = await saveQueue(nextDraft);
          if (res.success === false) {
            throw new Error(res.error || res.message || "后端返回失败");
          }
          if (reorderSeqRef.current === seq) {
            const saved = res.queue ? normalizeQueue(res.queue) : nextDraft;
            setDraft(saved);
            setIsDirty(false);
          }
          await refreshState();
        } catch (error) {
          if (reorderSeqRef.current === seq) {
            setDraft(previousDraft);
            setIsDirty(wasDirty);
            toast({
              type: "error",
              title: "步骤排序保存失败",
              description: describeError(error, "已恢复原顺序"),
            });
          }
        }
      })();
    },
    [draft, isDirty, refreshState, toast]
  );

  const renderStep = (step: SequenceStep, controls: SortableListItemControls) => {
    const index = controls.index;
    const tool = toolMap.get(step.tool_id);
    const game = tool?.game_id ? gameMap.get(tool.game_id) : undefined;
    const toolLabel = tool ? tool.name || tool.id : `未知脚本 (${step.tool_id})`;
    const liveStatus = resolveLiveStepStatus(queueState.step_results, step.step_id, index);
    const activeByTool =
      isQueueRunning &&
      typeof queueState.current_tool_id === "string" &&
      queueState.current_tool_id === step.tool_id;
    const activeByIndex =
      isQueueRunning && queueState.current_step_index === index;
    const isActiveStep = activeByTool || activeByIndex || liveStatus === "running";
    const statusMeta = resolveStepStatus(liveStatus, activeByTool || activeByIndex);
    const isCustom = step.param_mode === "custom";
    const overridePreview = step.override_args.trim() || "<显式空参>";

    return (
      <div
        data-step-id={step.step_id}
        className={[
          "flex flex-wrap items-start gap-2.5 rounded-xl px-3.5 py-3 transition-colors duration-150",
          isActiveStep ? "bg-accent-bg" : "bg-surface-2 hover:bg-surface-hover",
          step.enabled ? "" : "opacity-60",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            {...controls.dragHandleProps}
            disabled={controls.disabled}
            title="拖拽排序"
            className="optical-btn-ghost inline-flex h-7 w-6 cursor-grab touch-none items-center justify-center rounded-full active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40"
          >
            <GripVertical className="h-4 w-4" aria-hidden="true" />
          </button>
          <span className="optical-tabular inline-flex h-7 min-w-[26px] items-center justify-center rounded-full bg-surface-3 px-1.5 font-mono text-[11px] font-medium text-ink-secondary">
            {String(index + 1).padStart(2, "0")}
          </span>
          <button
            type="button"
            onClick={controls.moveUp}
            disabled={controls.disabled || index === 0}
            aria-label={`上移步骤 ${index + 1}`}
            title="上移"
            className="optical-btn-ghost inline-flex h-7 w-6 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-30"
          >
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={controls.moveDown}
            disabled={controls.disabled || index === controls.count - 1}
            aria-label={`下移步骤 ${index + 1}`}
            title="下移"
            className="optical-btn-ghost inline-flex h-7 w-6 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-30"
          >
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {!tool ? (
              <TriangleAlert
                className="h-3.5 w-3.5 shrink-0 text-status-warning"
                aria-hidden="true"
              />
            ) : null}
            <span
              className={`truncate text-xs font-medium ${
                tool ? "text-ink-primary" : "text-status-warning"
              }`}
            >
              {toolLabel}
            </span>
            {game ? (
              <span className="shrink-0 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] text-ink-muted">
                {game.name || game.id}
              </span>
            ) : null}
            {statusMeta ? (
              <span
                className={`inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium ${statusMeta.text}`}
              >
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusMeta.dot}`}
                  aria-hidden="true"
                />
                {statusMeta.label}
              </span>
            ) : null}
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
            <span
              className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${
                isCustom
                  ? "bg-accent-bg text-ink-primary"
                  : "bg-surface-3 text-ink-secondary"
              }`}
            >
              {isCustom ? "独立覆写" : "卡片预设"}
            </span>
            {isCustom ? (
              <code
                className="min-w-0 max-w-[220px] truncate rounded-opt-sm bg-surface-3 px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary"
                title={step.override_args.trim() || "显式空参"}
              >
                {overridePreview}
              </code>
            ) : null}
            <span className="optical-tabular inline-flex shrink-0 items-center rounded-full bg-surface-3 px-2 py-0.5 font-mono text-[10px] text-ink-secondary">
              +{step.wait_after_seconds}s
            </span>
            {step.use_gui_mode ? (
              <span className="inline-flex shrink-0 items-center rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium text-ink-secondary">
                GUI
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            role="switch"
            aria-checked={step.enabled}
            aria-label={`启用步骤 ${index + 1}`}
            title={step.enabled ? "点击禁用该步骤" : "点击启用该步骤"}
            disabled={isQueueRunning}
            onClick={() => handleToggleStep(step.step_id)}
            className="optical-switch disabled:cursor-not-allowed disabled:opacity-40"
          />
          <button
            type="button"
            onClick={() => openEditModal(step)}
            disabled={isQueueRunning}
            aria-label={`编辑步骤 ${index + 1}`}
            title="编辑步骤"
            className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => handleRemoveStep(step.step_id)}
            disabled={isQueueRunning}
            aria-label={`移除步骤 ${index + 1}`}
            title="移除步骤"
            className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full hover:text-status-danger disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <section
      className="rounded-2xl bg-surface-1 p-4 sm:p-5"
      data-testid="pipeline-section"
      aria-label="自动化流水线"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="gab-eyebrow">PIPELINE QUEUE</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <h2 className="text-base font-medium text-ink-primary">自动化流水线</h2>
            <input
              type="text"
              value={draft.name}
              onChange={handleQueueNameChange}
              aria-label="队列名称"
              placeholder="未命名队列"
              className="min-w-[140px] max-w-[260px] flex-1 rounded-opt-md bg-surface-2 px-2.5 py-1 text-sm font-medium text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-subtle focus:bg-surface-3"
            />
            {normalizedQueues.length > 1 ? (
              <OpticalSelect
                options={queueOptions}
                value={draft.id}
                onChange={handleSelectQueue}
                ariaLabel="切换队列"
                placeholder="选择队列"
                size="xs"
                triggerClassName="max-w-[180px]"
              />
            ) : null}
            <span className="optical-tabular inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[11px] text-ink-secondary">
              {enabledCount}/{draft.steps.length} 步
            </span>
            {isDirty ? (
              <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-1 text-[11px] text-status-warning">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-warning"
                  aria-hidden="true"
                />
                未保存
              </span>
            ) : null}
          </div>

          {isQueueRunning ? (
            <p className="optical-tabular mt-2 inline-flex flex-wrap items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[11px] text-ink-secondary">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-info"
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
                <span>等待 {queueState.wait_remaining_seconds}s</span>
              ) : null}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={openAddModal}
            className="optical-btn-tonal inline-flex h-8 min-w-[88px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            添加步骤
          </button>
          <button
            type="button"
            onClick={() => {
              void handleSave();
            }}
            disabled={saving}
            className={[
              "inline-flex h-8 min-w-[92px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50",
              isDirty
                ? "bg-accent-bg text-ink-primary hover:bg-surface-hover"
                : "optical-btn-tonal",
            ].join(" ")}
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            {saving ? "保存中…" : "保存编排"}
          </button>
          {isQueueRunning ? (
            <button
              type="button"
              onClick={() => {
                void handleStopQueue();
              }}
              disabled={stopping}
              className="inline-flex h-8 min-w-[92px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-status-danger px-3.5 text-xs font-medium text-canvas transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              {stopping ? "停止中…" : "停止队列"}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                void handleStartQueue();
              }}
              disabled={starting}
              className="optical-btn-primary inline-flex h-8 min-w-[92px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              {starting ? "启动中…" : "立即执行"}
            </button>
          )}
        </div>
      </header>

      <div className="mt-3">
        <SortableList
          items={draft.steps}
          getKey={(step) => step.step_id}
          onReorder={(nextSteps) => handleReorder(nextSteps)}
          renderItem={renderStep}
          disabled={isQueueRunning}
          ariaLabel={`${draft.name || "队列"} 步骤序列`}
          lumaFocus
          className="mt-0 flex flex-col gap-1.5"
          itemClassName="rounded-xl"
          emptyState={
            <div className="rounded-xl bg-surface-2 px-4 py-6 text-center text-xs text-ink-muted">
              暂无步骤，点击「添加步骤」开始编排自动化流水线
            </div>
          }
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-surface-2 p-3.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="gab-eyebrow shrink-0">完成后动作</span>
          <OpticalSelect<PostAction>
            options={POST_ACTION_OPTIONS}
            value={draft.post_action}
            onChange={handlePostActionChange}
            ariaLabel="队列完成后动作"
            size="xs"
            triggerClassName="min-w-[132px]"
          />
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`gab-eyebrow shrink-0 ${
              draft.post_action === "none" ? "opacity-50" : ""
            }`}
          >
            触发条件
          </span>
          <OpticalSelect<ActionCondition>
            options={ACTION_CONDITION_OPTIONS}
            value={draft.action_condition}
            onChange={handleActionConditionChange}
            ariaLabel="终局动作触发条件"
            size="xs"
            disabled={draft.post_action === "none"}
            triggerClassName="min-w-[152px]"
          />
        </div>
        <span
          className={`ml-auto min-w-0 truncate text-[11px] ${
            isDirty ? "text-status-warning" : "text-ink-subtle"
          }`}
        >
          {isDirty
            ? "有未保存的编排变更"
            : draft.post_action === "none"
              ? "队列完成后保持当前环境"
              : "队列完成后按条件执行终局动作"}
        </span>
      </div>

      <PipelineStepModal
        open={modalState.open}
        mode={modalState.mode}
        initialStep={modalState.step}
        tools={tools}
        games={games}
        onSubmit={handleStepSubmit}
        onClose={closeModal}
      />
    </section>
  );
}

export default PipelineSection;
