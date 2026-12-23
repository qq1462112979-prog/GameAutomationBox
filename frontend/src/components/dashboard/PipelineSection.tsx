import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  GripVertical,
  ListChecks,
  Pencil,
  Play,
  Plus,
  Save,
  SlidersHorizontal,
  Square,
  Trash2,
  TriangleAlert,
  Zap,
} from "lucide-react";
import {
  ApiError,
  saveQueue,
  startQueue,
  stopActiveQueue,
} from "../../api/client.js";
import type {
  ActionCondition,
  CliInspectOption,
  CliInspectPreset,
  CliInspectResult,
  PostAction,
  SequenceStep,
  StepParamMode,
  TaskQueueConfig,
} from "../../api/types.js";
import { inspectToolCliCached, resolveToolEffectiveArgs } from "../../lib/cliCache.js";
import { ToolAvatar } from "../../lib/icons.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import {
  OpticalCollapse,
  OpticalSegmentedControl,
  OpticalSelect,
  type OpticalSegmentedOption,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import {
  useContextMenu,
  type ContextMenuContextValue,
  type ContextMenuItem,
} from "../common/ContextMenu.js";
import {
  FlowPicker,
  type FlowPickerSelection,
} from "../common/FlowPicker.js";
import {
  SortableList,
  type SortableListItemControls,
} from "../common/SortableList.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";
import {
  ACTION_CONDITION_OPTIONS,
  POST_ACTION_OPTIONS,
  createDefaultQueue,
  generateShortId,
} from "./dashboardConstants.js";
import {
  PipelineStepModal,
  resolveToolPresetBadge,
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

interface DeleteTarget {
  step: SequenceStep;
  index: number;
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

const DRAWER_MODE_OPTIONS: readonly OpticalSegmentedOption<StepParamMode>[] = [
  { value: "preset", label: "跟随卡片预设" },
  { value: "custom", label: "自定义覆盖参数" },
];

function useOptionalContextMenu(): ContextMenuContextValue | null {
  try {
    return useContextMenu();
  } catch {
    // ContextMenuProvider is optional for isolated renders of the section.
    return null;
  }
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
): StepStatusMeta {
  if (typeof status === "string" && status.length > 0) {
    return (
      STEP_STATUS_META[status] ?? {
        label: status,
        dot: "bg-ink-subtle",
        text: "text-ink-muted",
      }
    );
  }
  if (isActive) return STEP_STATUS_META.running ?? {
    label: "运行中",
    dot: "bg-status-info",
    text: "text-status-info",
  };
  return STEP_STATUS_META.pending ?? {
    label: "待执行",
    dot: "bg-ink-subtle",
    text: "text-ink-muted",
  };
}

function parseWaitSeconds(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.trunc(parsed));
}

function resolveOptionFlag(option: CliInspectOption): string {
  return (option.long || option.flag || option.short || "").trim();
}

function resolveOptionList(
  inspect: CliInspectResult | null
): readonly CliInspectOption[] {
  if (!inspect) return [];
  const merged: CliInspectOption[] = [];
  const seen = new Set<string>();
  const items = [...(inspect.options ?? []), ...(inspect.subcommands ?? [])];
  for (const item of items) {
    const flag = resolveOptionFlag(item);
    if (!flag || seen.has(flag)) continue;
    seen.add(flag);
    merged.push(item);
  }
  return merged;
}

function resolveDrawerPresets(
  tool: ToolConfigSummary | null | undefined,
  inspect: CliInspectResult | null
): readonly CliInspectPreset[] {
  const loaded = inspect?.presets ?? [];
  if (loaded.length > 0) return loaded;
  const raw = tool?.cli_presets ?? [];
  return raw.map((preset, index) => ({
    name:
      (preset.name ?? "").trim() ||
      (preset.label ?? "").trim() ||
      (preset.args ?? "").trim() ||
      `预设 ${index + 1}`,
    args: preset.args ?? "",
    desc: (preset.desc ?? "").trim() || (preset.description ?? "").trim(),
  }));
}

function appendArgs(previous: string, addition: string): string {
  const base = previous.trim();
  if (!base) return addition;
  return `${base} ${addition}`;
}

interface PipelineStepCardProps {
  step: SequenceStep;
  index: number;
  controls: SortableListItemControls;
  tool: ToolConfigSummary | undefined;
  game: GameEntrySummary | undefined;
  tools: readonly ToolConfigSummary[];
  games: readonly GameEntrySummary[];
  statusMeta: StepStatusMeta;
  isActiveStep: boolean;
  queueRunning: boolean;
  onToggle: (stepId: string) => void;
  onToolChange: (stepId: string, toolId: string) => void;
  onParamModeChange: (stepId: string, mode: StepParamMode) => void;
  onOverrideArgsChange: (stepId: string, args: string) => void;
  onApplyOverrideArgs: (stepId: string, args: string) => void;
  onFillPresetArgs: (stepId: string) => void;
  onWaitChange: (stepId: string, seconds: number) => void;
  onEdit: (step: SequenceStep) => void;
  onRequestRemove: (step: SequenceStep, index: number) => void;
}

function PipelineStepCard({
  step,
  index,
  controls,
  tool,
  game,
  tools,
  games,
  statusMeta,
  isActiveStep,
  queueRunning,
  onToggle,
  onToolChange,
  onParamModeChange,
  onOverrideArgsChange,
  onApplyOverrideArgs,
  onFillPresetArgs,
  onWaitChange,
  onEdit,
  onRequestRemove,
}: PipelineStepCardProps) {
  const [expanded, setExpanded] = useCollapseMemory(`pipe_step_${step.step_id}`, false);
  const [cliInspect, setCliInspect] = useState<CliInspectResult | null>(null);
  const waitInputId = useId();
  const argsInputId = useId();
  const menu = useOptionalContextMenu();

  const isCustom = step.param_mode === "custom";
  const toolLabel = tool ? tool.name || tool.id : `未知脚本 (${step.tool_id})`;
  const gameLabel = game ? game.name || game.id : "";
  const presetBadge = resolveToolPresetBadge(tool);
  const presetArgs = resolveToolEffectiveArgs(tool);
  const overridePreview = step.override_args.trim() || "<显式空参>";
  const modeLabel = isCustom ? "独立覆写" : presetBadge || "卡片预设";

  useEffect(() => {
    if (!expanded || !tool) {
      setCliInspect(null);
      return;
    }
    let cancelled = false;
    setCliInspect(null);
    try {
      const request = inspectToolCliCached({
        toolId: tool.id,
        exec_path: (tool.cli_exec_path || tool.exec_path || "").trim(),
        adapter_id: (tool.adapter_id || "generic").trim() || "generic",
        root_dir: (tool.root_dir || "").trim(),
      });
      void request
        .then((result) => {
          if (!cancelled) setCliInspect(result);
        })
        .catch(() => {
          if (!cancelled) setCliInspect(null);
        });
    } catch {
      // Ignore CLI inspection failures; manual args remain available.
    }
    return () => {
      cancelled = true;
    };
  }, [expanded, tool]);

  const presetList = useMemo(
    () => resolveDrawerPresets(tool, cliInspect),
    [cliInspect, tool]
  );
  const optionList = useMemo(() => resolveOptionList(cliInspect), [cliInspect]);

  const handleHeaderClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest(
        "input, textarea, select, button, a, label, [role='switch'], [role='combobox'], [data-no-drag='true']"
      )
    ) {
      return;
    }
    setExpanded((prev) => !prev);
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!menu) return;
    event.preventDefault();
    event.stopPropagation();
    const items: ContextMenuItem[] = [
      {
        id: "pipeline-step-toggle",
        label: step.enabled ? "跳过该步骤" : "启用该步骤",
        icon: <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
        disabled: queueRunning,
        onSelect: () => onToggle(step.step_id),
      },
      {
        id: "pipeline-step-mode",
        label: isCustom ? "切换为库预设参数" : "切换为自定义覆盖参数",
        icon: (
          <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        ),
        disabled: queueRunning,
        onSelect: () =>
          onParamModeChange(step.step_id, isCustom ? "preset" : "custom"),
      },
    ];
    if (isCustom) {
      items.push({
        id: "pipeline-step-fill",
        label: "填入当前脚本库参数",
        icon: <Copy className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
        disabled: queueRunning,
        onSelect: () => onFillPresetArgs(step.step_id),
      });
    }
    items.push(
      { id: "pipeline-step-divider-1", type: "divider" },
      {
        id: "pipeline-step-up",
        label: "上移一位",
        icon: <ArrowUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
        disabled: queueRunning || index === 0,
        onSelect: () => controls.moveUp(),
      },
      {
        id: "pipeline-step-down",
        label: "下移一位",
        icon: <ArrowDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
        disabled: queueRunning || index >= controls.count - 1,
        onSelect: () => controls.moveDown(),
      },
      { id: "pipeline-step-divider-2", type: "divider" },
      {
        id: "pipeline-step-remove",
        label: "移除该步骤",
        danger: true,
        icon: <Trash2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />,
        disabled: queueRunning,
        onSelect: () => onRequestRemove(step, index),
      }
    );
    menu.openMenu(
      { clientX: event.clientX, clientY: event.clientY },
      items,
      {
        key: "pipeline_step",
        targetId: String(index),
        title: `步骤 #${index + 1} · ${toolLabel}`,
        subtitle: `${step.enabled ? "已启用" : "已跳过"} · ${
          isCustom ? "自定义覆盖参数" : "库预设参数"
        }`,
        icon: <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />,
      }
    );
  };

  const handleDrawerToolChange = (selection: FlowPickerSelection) => {
    if (selection.targetType === "tool") {
      onToolChange(step.step_id, selection.targetId);
    }
  };

  const handleWaitInput = (event: ChangeEvent<HTMLInputElement>) => {
    onWaitChange(step.step_id, parseWaitSeconds(event.target.value));
  };

  return (
    <div
      data-step-id={step.step_id}
      onContextMenu={handleContextMenu}
      className={[
        "rounded-xl transition-colors duration-150",
        isActiveStep ? "bg-accent-bg" : "bg-surface-2 hover:bg-surface-hover",
        step.enabled ? "" : "opacity-60",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div
        onClick={handleHeaderClick}
        className="flex cursor-pointer flex-wrap items-start gap-2.5 px-3.5 py-3"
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
        </div>

        <ToolAvatar tool={tool} size={28} />

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {!tool ? (
              <TriangleAlert
                className="h-3.5 w-3.5 shrink-0 text-status-warning"
                aria-hidden="true"
              />
            ) : null}
            {gameLabel ? (
              <span className="shrink-0 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] text-ink-muted">
                {gameLabel}
              </span>
            ) : null}
            <span
              title={gameLabel ? `${gameLabel} · ${toolLabel}` : toolLabel}
              className={`truncate text-xs font-medium ${
                tool ? "text-ink-primary" : "text-status-warning"
              }`}
            >
              {toolLabel}
            </span>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
            <span
              title={`参数预览：${
                isCustom
                  ? overridePreview
                  : presetArgs.trim() || "(未配置参数)"
              }`}
              className={`inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${
                isCustom
                  ? "bg-accent-bg text-ink-primary"
                  : "bg-surface-3 text-ink-secondary"
              }`}
            >
              {modeLabel}
            </span>
            {isCustom && presetBadge ? (
              <span className="inline-flex shrink-0 items-center rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium text-ink-secondary">
                {presetBadge}
              </span>
            ) : null}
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
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium ${statusMeta.text}`}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusMeta.dot}`}
                aria-hidden="true"
              />
              {statusMeta.label}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            role="switch"
            aria-checked={step.enabled}
            aria-label={`启用步骤 ${index + 1}`}
            title={step.enabled ? "点击禁用该步骤" : "点击启用该步骤"}
            disabled={queueRunning}
            onClick={() => onToggle(step.step_id)}
            className="optical-switch disabled:cursor-not-allowed disabled:opacity-40"
          />
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            aria-label={expanded ? `收起步骤 ${index + 1}` : `展开步骤 ${index + 1}`}
            title={expanded ? "收起参数抽屉" : "展开参数抽屉"}
            className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full"
          >
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform duration-200 ${
                expanded ? "" : "-rotate-90"
              }`}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            onClick={() => onEdit(step)}
            disabled={queueRunning}
            aria-label={`编辑步骤 ${index + 1}`}
            title="编辑步骤"
            className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => onRequestRemove(step, index)}
            disabled={queueRunning}
            aria-label={`移除步骤 ${index + 1}`}
            title="移除步骤"
            className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full hover:text-status-danger disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <OpticalCollapse open={expanded}>
        <div className="border-t border-divider px-3.5 pb-3.5 pt-3">
          <div className="flex flex-wrap items-end gap-2.5">
            <div className="min-w-[200px] flex-1">
              <span className="gab-eyebrow">切换脚本</span>
              <div className="mt-1.5">
                <FlowPicker
                  games={games}
                  tools={tools}
                  value={
                    step.tool_id
                      ? { targetType: "tool", targetId: step.tool_id }
                      : null
                  }
                  onChange={handleDrawerToolChange}
                  placeholder="选择要执行的脚本"
                  ariaLabel={`步骤 ${index + 1} 切换脚本`}
                  compact
                  disabled={queueRunning}
                  className="w-full"
                />
              </div>
            </div>

            <div>
              <span className="gab-eyebrow">参数调度</span>
              <div className="mt-1.5">
                <OpticalSegmentedControl<StepParamMode>
                  options={DRAWER_MODE_OPTIONS}
                  value={isCustom ? "custom" : "preset"}
                  onChange={(mode) => {
                    if (!queueRunning) onParamModeChange(step.step_id, mode);
                  }}
                  ariaLabel={`步骤 ${index + 1} 参数模式`}
                />
              </div>
            </div>

            <div className="shrink-0">
              <label htmlFor={waitInputId} className="gab-eyebrow">
                步间等待
              </label>
              <div className="mt-1.5 flex items-center gap-1.5">
                <div className="optical-prism prism-focus-within w-[92px] rounded-opt-md bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover">
                  <input
                    id={waitInputId}
                    type="number"
                    min={0}
                    max={3600}
                    step={1}
                    value={step.wait_after_seconds}
                    onChange={handleWaitInput}
                    onBlur={(event) =>
                      onWaitChange(
                        step.step_id,
                        parseWaitSeconds(event.target.value)
                      )
                    }
                    disabled={queueRunning}
                    aria-label={`步骤 ${index + 1} 步间等待秒数`}
                    className="optical-tabular w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </div>
                <span className="text-xs text-ink-muted">秒</span>
              </div>
            </div>
          </div>

          <div className="mt-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <label htmlFor={argsInputId} className="gab-eyebrow shrink-0">
                {isCustom ? "自定义启动参数" : "卡片预设参数"}
              </label>
              <button
                type="button"
                disabled={queueRunning}
                onClick={() => onFillPresetArgs(step.step_id)}
                className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Copy className="h-3 w-3" aria-hidden="true" />
                填入库预设参数
              </button>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {isCustom ? (
                <div className="optical-prism prism-focus-within min-w-[180px] flex-1 rounded-opt-md bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover">
                  <input
                    id={argsInputId}
                    type="text"
                    value={step.override_args}
                    onChange={(event) =>
                      onOverrideArgsChange(step.step_id, event.target.value)
                    }
                    disabled={queueRunning}
                    placeholder="输入自定义命令行参数，如 -o -c"
                    aria-label={`步骤 ${index + 1} 自定义启动参数`}
                    className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </div>
              ) : (
                <div className="min-w-[180px] flex-1 rounded-opt-md bg-surface-3">
                  <input
                    id={argsInputId}
                    type="text"
                    readOnly
                    value={presetArgs.trim() ? presetArgs : "(未配置参数)"}
                    title="当前跟随脚本库默认启动参数；切换为自定义覆盖后可单步修改"
                    aria-label={`步骤 ${index + 1} 卡片预设参数`}
                    className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-secondary outline-none"
                  />
                </div>
              )}
            </div>

            {presetList.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="gab-eyebrow shrink-0">参数预设</span>
                {presetList.map((preset, presetIndex) => {
                  const chipArgs = preset.args ?? "";
                  const chipLabel =
                    preset.name?.trim() || chipArgs.trim() || `预设 ${presetIndex + 1}`;
                  const isActive = isCustom && step.override_args === chipArgs;
                  return (
                    <button
                      key={`${chipLabel}-${presetIndex}`}
                      type="button"
                      aria-label={chipLabel}
                      title={preset.desc || chipArgs || chipLabel}
                      disabled={queueRunning}
                      onClick={() => onApplyOverrideArgs(step.step_id, chipArgs)}
                      className={[
                        "inline-flex max-w-[220px] cursor-pointer items-center truncate rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-40",
                        isActive
                          ? "bg-accent-bg text-ink-primary"
                          : "bg-surface-3 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary",
                      ].join(" ")}
                    >
                      <span className="truncate">+ {chipLabel}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}

            {optionList.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span className="gab-eyebrow shrink-0">CLI 参数</span>
                {optionList.map((option, optionIndex) => {
                  const flag = resolveOptionFlag(option);
                  const display = (option.display || flag).trim() || flag;
                  return (
                    <button
                      key={`${flag}-${optionIndex}`}
                      type="button"
                      aria-label={display}
                      title={option.desc ? `${display} · ${option.desc}` : display}
                      disabled={queueRunning}
                      onClick={() =>
                        onApplyOverrideArgs(
                          step.step_id,
                          appendArgs(isCustom ? step.override_args : "", flag)
                        )
                      }
                      className="inline-flex max-w-[240px] cursor-pointer items-center gap-1.5 truncate rounded-full bg-surface-3 px-2.5 py-1 text-[11px] text-ink-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <code className="shrink-0 font-mono text-[10px] text-ink-primary">
                        {display}
                      </code>
                      {option.kind === "subcommand" ? (
                        <span className="shrink-0 rounded-full bg-accent-bg px-1.5 text-[9px] text-ink-primary">
                          子命令
                        </span>
                      ) : null}
                      {option.desc ? (
                        <span className="truncate text-[10px] text-ink-muted">
                          {option.desc}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </div>
      </OpticalCollapse>
    </div>
  );
}

/**
 * Pipeline queue section (Z1 borderless surface) with shared `SortableList`
 * whole-card drag/keyboard reordering (`.optical-luma-list`), inline step
 * drawers, legacy context menu, optimistic auto-save with rollback, and a
 * borderless Z2 post-action footer strip.
 */
export function PipelineSection() {
  const { state, refreshState } = useGabStore();
  const toast = useGabToast();
  const queueNameId = useId();
  const queueBodyId = useId();
  const [sectionOpen, setSectionOpen] = useCollapseMemory("dashboard_pipeline", true);

  const handleSectionHeaderClick = (event: ReactMouseEvent<HTMLElement>) => {
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest(
        "input, textarea, select, button, a, label, [role='switch'], [role='combobox'], [role='radio'], [data-no-toggle='true']"
      )
    ) {
      return;
    }
    setSectionOpen((prev) => !prev);
  };

  const handleSectionHeaderKeyDown = (
    event: ReactKeyboardEvent<HTMLElement>
  ) => {
    if (event.target !== event.currentTarget) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    setSectionOpen((prev) => !prev);
  };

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
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);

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
  const confirmBeforeDelete = state.config?.settings?.confirm_before_delete !== false;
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

  const handleToggleStep = useCallback(
    (stepId: string) => {
      if (isQueueRunning) return;
      setDraft((prev) => ({
        ...prev,
        steps: prev.steps.map((step) =>
          step.step_id === stepId ? { ...step, enabled: !step.enabled } : step
        ),
      }));
      setIsDirty(true);
    },
    [isQueueRunning]
  );

  const handleRemoveStepById = useCallback(
    (stepId: string) => {
      if (isQueueRunning) return;
      setDraft((prev) => ({
        ...prev,
        steps: prev.steps.filter((step) => step.step_id !== stepId),
      }));
      setIsDirty(true);
    },
    [isQueueRunning]
  );

  const handleRequestRemove = useCallback(
    (step: SequenceStep, index: number) => {
      if (isQueueRunning) return;
      if (confirmBeforeDelete) {
        setDeleteTarget({ step, index });
        return;
      }
      handleRemoveStepById(step.step_id);
    },
    [confirmBeforeDelete, handleRemoveStepById, isQueueRunning]
  );

  const handleStepToolChange = useCallback(
    (stepId: string, nextToolId: string) => {
      if (isQueueRunning) return;
      setDraft((prev) => {
        let changed = false;
        const nextSteps = prev.steps.map((step) => {
          if (step.step_id !== stepId) return step;
          const previousTool = toolMap.get(step.tool_id);
          const nextTool = toolMap.get(nextToolId);
          const previousPreset = resolveToolEffectiveArgs(previousTool);
          const nextPreset = resolveToolEffectiveArgs(nextTool);
          let overrideArgs = step.override_args;
          if (
            step.param_mode === "custom" &&
            (!overrideArgs.trim() ||
              overrideArgs === previousPreset ||
              overrideArgs.trim() === previousPreset.trim())
          ) {
            overrideArgs = nextPreset;
          }
          changed = true;
          return {
            ...step,
            tool_id: nextToolId,
            override_args: overrideArgs,
          };
        });
        return changed ? { ...prev, steps: nextSteps } : prev;
      });
      setIsDirty(true);
    },
    [isQueueRunning, toolMap]
  );

  const handleStepParamModeChange = useCallback(
    (stepId: string, mode: StepParamMode) => {
      if (isQueueRunning) return;
      setDraft((prev) => ({
        ...prev,
        steps: prev.steps.map((step) => {
          if (step.step_id !== stepId) return step;
          let overrideArgs = step.override_args;
          if (mode === "custom" && !overrideArgs.trim()) {
            overrideArgs = resolveToolEffectiveArgs(toolMap.get(step.tool_id));
          }
          return { ...step, param_mode: mode, override_args: overrideArgs };
        }),
      }));
      setIsDirty(true);
    },
    [isQueueRunning, toolMap]
  );

  const handleStepOverrideArgsChange = useCallback(
    (stepId: string, args: string) => {
      if (isQueueRunning) return;
      setDraft((prev) => ({
        ...prev,
        steps: prev.steps.map((step) =>
          step.step_id === stepId ? { ...step, override_args: args } : step
        ),
      }));
      setIsDirty(true);
    },
    [isQueueRunning]
  );

  const handleStepApplyOverrideArgs = useCallback(
    (stepId: string, args: string) => {
      if (isQueueRunning) return;
      setDraft((prev) => ({
        ...prev,
        steps: prev.steps.map((step) =>
          step.step_id === stepId
            ? { ...step, param_mode: "custom", override_args: args }
            : step
        ),
      }));
      setIsDirty(true);
    },
    [isQueueRunning]
  );

  const handleStepFillPresetArgs = useCallback(
    (stepId: string) => {
      if (isQueueRunning) return;
      setDraft((prev) => ({
        ...prev,
        steps: prev.steps.map((step) => {
          if (step.step_id !== stepId) return step;
          return {
            ...step,
            param_mode: "custom",
            override_args: resolveToolEffectiveArgs(toolMap.get(step.tool_id)),
          };
        }),
      }));
      setIsDirty(true);
      toast({
        type: "success",
        title: "已填入当前脚本库参数",
      });
    },
    [isQueueRunning, toast, toolMap]
  );

  const handleStepWaitChange = useCallback(
    (stepId: string, seconds: number) => {
      if (isQueueRunning) return;
      setDraft((prev) => ({
        ...prev,
        steps: prev.steps.map((step) =>
          step.step_id === stepId
            ? { ...step, wait_after_seconds: Math.max(0, Math.trunc(seconds)) }
            : step
        ),
      }));
      setIsDirty(true);
    },
    [isQueueRunning]
  );

  const openAddModal = useCallback(() => {
    if (isQueueRunning) return;
    setModalState({ open: true, mode: "add", step: null });
  }, [isQueueRunning]);

  const openEditModal = useCallback(
    (step: SequenceStep) => {
      if (isQueueRunning) return;
      setModalState({ open: true, mode: "edit", step });
    },
    [isQueueRunning]
  );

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
    if (isQueueRunning) return false;
    const queueToSave: TaskQueueConfig = {
      ...draft,
      name: draft.name.trim() || "未命名队列",
    };
    return persistQueue(queueToSave);
  }, [draft, isQueueRunning, persistQueue]);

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
    const liveStatus = resolveLiveStepStatus(queueState.step_results, step.step_id, index);
    const activeByTool =
      isQueueRunning &&
      typeof queueState.current_tool_id === "string" &&
      queueState.current_tool_id === step.tool_id;
    const activeByIndex =
      isQueueRunning && queueState.current_step_index === index;
    const isActiveStep = activeByTool || activeByIndex || liveStatus === "running";
    const statusMeta = resolveStepStatus(liveStatus, activeByTool || activeByIndex);

    return (
      <PipelineStepCard
        step={step}
        index={index}
        controls={controls}
        tool={tool}
        game={game}
        tools={tools}
        games={games}
        statusMeta={statusMeta}
        isActiveStep={isActiveStep}
        queueRunning={isQueueRunning}
        onToggle={handleToggleStep}
        onToolChange={handleStepToolChange}
        onParamModeChange={handleStepParamModeChange}
        onOverrideArgsChange={handleStepOverrideArgsChange}
        onApplyOverrideArgs={handleStepApplyOverrideArgs}
        onFillPresetArgs={handleStepFillPresetArgs}
        onWaitChange={handleStepWaitChange}
        onEdit={openEditModal}
        onRequestRemove={handleRequestRemove}
      />
    );
  };

  const deleteStepTool = deleteTarget
    ? toolMap.get(deleteTarget.step.tool_id)
    : undefined;
  const deleteStepLabel = deleteTarget
    ? deleteStepTool
      ? deleteStepTool.name || deleteStepTool.id
      : deleteTarget.step.tool_id
    : "";

  return (
    <section
      className="rounded-2xl bg-surface-1 p-4 sm:p-5"
      data-testid="pipeline-section"
      aria-label="自动化流水线"
    >
      <header
        role="button"
        tabIndex={0}
        aria-expanded={sectionOpen}
        aria-controls={queueBodyId}
        aria-label={sectionOpen ? "收起自动化流水线" : "展开自动化流水线"}
        title={sectionOpen ? "收起自动化流水线" : "展开自动化流水线"}
        onClick={handleSectionHeaderClick}
        onKeyDown={handleSectionHeaderKeyDown}
        className="flex flex-wrap items-start justify-between gap-3 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/40"
      >
        <div className="min-w-0 flex-1">
          <p className="gab-eyebrow">PIPELINE QUEUE</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <span
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center"
              aria-hidden="true"
            >
              <ChevronDown
                className={`h-4 w-4 text-ink-muted transition-transform duration-200 ${
                  sectionOpen ? "" : "-rotate-90"
                }`}
              />
            </span>
            <h2 className="text-base font-medium text-ink-primary">自动化流水线</h2>
            {normalizedQueues.length > 1 ? (
              <OpticalSelect
                options={queueOptions}
                value={draft.id}
                onChange={handleSelectQueue}
                ariaLabel="切换队列"
                placeholder="选择队列"
                size="xs"
                triggerClassName="max-w-[200px]"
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

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label htmlFor={queueNameId} className="gab-eyebrow shrink-0">
              队列名称
            </label>
            <div className="min-w-[220px] flex-1 rounded-opt-md bg-surface-2 px-2.5 transition-colors duration-150 focus-within:bg-surface-3 sm:max-w-[460px]">
              <input
                id={queueNameId}
                type="text"
                value={draft.name}
                onChange={handleQueueNameChange}
                aria-label="队列名称"
                placeholder="未命名队列"
                className="w-full bg-transparent py-1 text-sm font-medium text-ink-primary outline-none placeholder:text-ink-subtle"
              />
            </div>
          </div>

          {isQueueRunning ? (
            <p className="optical-tabular mt-2 inline-flex max-w-full flex-wrap items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[11px] text-ink-secondary">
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
                <span>
                  等待 {queueState.wait_remaining_seconds}s
                  {typeof queueState.wait_total_seconds === "number" &&
                  queueState.wait_total_seconds > 0
                    ? `/${queueState.wait_total_seconds}s`
                    : ""}
                </span>
              ) : null}
              {queueState.next_tool_name ? (
                <span className="truncate">下一步 {queueState.next_tool_name}</span>
              ) : null}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              openAddModal();
            }}
            disabled={isQueueRunning}
            className="optical-btn-tonal inline-flex h-8 min-w-[88px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            添加步骤
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              void handleSave();
            }}
            disabled={saving || isQueueRunning}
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
              onClick={(event) => {
                event.stopPropagation();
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
              onClick={(event) => {
                event.stopPropagation();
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

      <OpticalCollapse open={sectionOpen}>
        <div id={queueBodyId} className="pt-3">
          <div>
            <SortableList
              items={draft.steps}
              getKey={(step) => step.step_id}
              onReorder={(nextSteps) => handleReorder(nextSteps)}
              renderItem={renderStep}
              disabled={isQueueRunning}
              allowCardDrag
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
            <button
              type="button"
              onClick={openAddModal}
              disabled={isQueueRunning}
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border border-dashed border-divider bg-transparent px-3 py-2 text-xs font-medium text-ink-muted transition-colors duration-150 hover:bg-surface-2 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              添加执行步骤
            </button>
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
        </div>
      </OpticalCollapse>

      <PipelineStepModal
        open={modalState.open}
        mode={modalState.mode}
        initialStep={modalState.step}
        tools={tools}
        games={games}
        onSubmit={handleStepSubmit}
        onClose={closeModal}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title="移除步骤"
        description={`确定要从任务序列中移除步骤 #${
          deleteTarget ? deleteTarget.index + 1 : 0
        }${deleteStepLabel ? `（${deleteStepLabel}）` : ""}吗？`}
        confirmLabel="移除步骤"
        tone="danger"
        onConfirm={() => {
          if (!deleteTarget) return;
          handleRemoveStepById(deleteTarget.step.step_id);
          setDeleteTarget(null);
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </section>
  );
}

export default PipelineSection;
