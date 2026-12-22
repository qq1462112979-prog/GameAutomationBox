import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Copy, X } from "lucide-react";
import type { AppConfigSummary, SequenceStep, StepParamMode } from "../../api/types.js";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import {
  OpticalSegmentedControl,
  OpticalSelect,
  type OpticalSegmentedOption,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";
import { createStepForTool, generateShortId } from "./dashboardConstants.js";

export type ToolConfigSummary = NonNullable<AppConfigSummary["tools"]>[number];
export type GameEntrySummary = NonNullable<AppConfigSummary["games"]>[number];

export interface PipelineStepModalProps {
  open: boolean;
  mode: "add" | "edit";
  initialStep: SequenceStep | null;
  tools: readonly ToolConfigSummary[];
  games: readonly GameEntrySummary[];
  onSubmit: (step: SequenceStep) => void;
  onClose: () => void;
}

const PARAM_MODE_OPTIONS: readonly OpticalSegmentedOption<StepParamMode>[] = [
  { value: "preset", label: "跟随卡片预设" },
  { value: "custom", label: "步骤独立覆写" },
];

function formatExecutionMode(mode?: string): string {
  const normalized = (mode ?? "").trim().toLowerCase();
  if (normalized === "cli") return "CLI";
  if (normalized === "config_driven") return "配置驱动";
  if (normalized === "gui_observe") return "GUI 观测";
  return mode?.trim() ?? "";
}

function parseWaitSeconds(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.trunc(parsed));
}

/**
 * Borderless Z2 step editor rendered as a body portal sibling pair:
 * `.optical-backdrop.optical-backdrop-frosted` (Z3.5) + `.optical-dialog-layer`
 * with a solid `bg-surface-2` surface (hairlines only on header/footer).
 */
export function PipelineStepModal({
  open,
  mode,
  initialStep,
  tools,
  games,
  onSubmit,
  onClose,
}: PipelineStepModalProps) {
  const titleId = useId();
  const argsId = useId();
  const waitId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;

  const [toolId, setToolId] = useState("");
  const [paramMode, setParamMode] = useState<StepParamMode>("preset");
  const [overrideArgs, setOverrideArgs] = useState("");
  const [waitAfter, setWaitAfter] = useState("10");
  const [enabled, setEnabled] = useState(true);
  const [useGuiMode, setUseGuiMode] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const firstToolId = tools[0]?.id ?? "";

  useEffect(() => {
    if (!open) return;
    if (mode === "edit" && initialStep) {
      setToolId(initialStep.tool_id);
      setParamMode(initialStep.param_mode === "custom" ? "custom" : "preset");
      setOverrideArgs(initialStep.override_args ?? "");
      const rawWait = Number(initialStep.wait_after_seconds);
      setWaitAfter(
        Number.isFinite(rawWait) ? String(Math.max(0, Math.trunc(rawWait))) : "10"
      );
      setEnabled(initialStep.enabled !== false);
      setUseGuiMode(initialStep.use_gui_mode === true);
    } else {
      setToolId(firstToolId);
      setParamMode("preset");
      setOverrideArgs("");
      setWaitAfter("10");
      setEnabled(true);
      setUseGuiMode(false);
    }
    setError(null);
  }, [open, mode, initialStep, firstToolId]);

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
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  const gameNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const game of games) {
      map.set(game.id, game.name || game.id);
    }
    return map;
  }, [games]);

  const toolOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = tools.map((tool) => {
      const gameName = tool.game_id ? gameNameById.get(tool.game_id) ?? "" : "";
      const modeLabel = formatExecutionMode(
        tool.effective_execution_mode || tool.execution_mode
      );
      const nameText = [gameName, tool.name || tool.id].filter(Boolean).join(" · ");
      return {
        value: tool.id,
        label: modeLabel ? `${nameText} · ${modeLabel}` : nameText,
      };
    });
    if (toolId && !options.some((option) => option.value === toolId)) {
      options.unshift({ value: toolId, label: `未知脚本 (${toolId})` });
    }
    return options;
  }, [gameNameById, toolId, tools]);

  const selectedTool = useMemo(
    () => tools.find((tool) => tool.id === toolId) ?? null,
    [toolId, tools]
  );
  const presetArgs = selectedTool?.args ?? "";
  const taskOverrideCount = selectedTool?.task_overrides?.length ?? 0;
  const cliPresets = selectedTool?.cli_presets ?? [];

  if (!open) return null;
  if (typeof document === "undefined") return null;

  const handleBackdropClick = () => {
    onClose();
  };

  const clampWaitInput = () => {
    setWaitAfter(String(parseWaitSeconds(waitAfter)));
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedToolId = toolId.trim();
    if (!trimmedToolId) {
      setError("请选择要执行的脚本");
      return;
    }
    const baseStep =
      mode === "edit" && initialStep
        ? initialStep
        : createStepForTool(trimmedToolId);
    const nextStep: SequenceStep = {
      ...baseStep,
      step_id: baseStep.step_id || generateShortId("step"),
      tool_id: trimmedToolId,
      enabled,
      param_mode: paramMode,
      override_args: paramMode === "custom" ? overrideArgs : "",
      use_gui_mode: useGuiMode,
      wait_after_seconds: parseWaitSeconds(waitAfter),
    };
    onSubmit(nextStep);
  };

  return createPortal(
    <>
      <div
        className="optical-backdrop optical-backdrop-frosted"
        data-open="true"
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <div className="optical-dialog-layer" data-open="true">
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="optical-dialog max-h-[calc(86vh-1rem)] w-full max-w-[560px] overflow-y-auto rounded-2xl bg-surface-2 shadow-2xl outline-none"
          data-open="true"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
        >
          <form onSubmit={handleSubmit} noValidate>
            <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-divider bg-surface-2 px-5 py-4">
              <div className="min-w-0">
                <p className="gab-eyebrow">
                  {mode === "add" ? "ADD PIPELINE STEP" : "EDIT PIPELINE STEP"}
                </p>
                <h2
                  id={titleId}
                  className="mt-1 text-base font-medium text-ink-primary"
                >
                  {mode === "add" ? "添加流水线步骤" : "编辑流水线步骤"}
                </h2>
                <p className="mt-1 text-xs leading-5 text-ink-muted">
                  配置脚本、参数来源、执行后等待与执行模式覆盖。
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭弹窗"
                title="关闭"
                className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="space-y-4 px-5 py-4">
              <div>
                <span className="gab-eyebrow">选择脚本</span>
                <OpticalSelect
                  options={toolOptions}
                  value={toolId}
                  onChange={(nextToolId) => {
                    setToolId(nextToolId);
                    setError(null);
                  }}
                  ariaLabel="选择脚本"
                  placeholder={
                    tools.length === 0 ? "暂无可用脚本卡片" : "选择要执行的脚本"
                  }
                  disabled={tools.length === 0}
                  size="md"
                  className="mt-1.5 w-full"
                  triggerClassName="w-full"
                />
                {tools.length === 0 ? (
                  <p className="mt-1.5 text-[11px] text-status-warning">
                    暂无可用脚本卡片，请先在脚本库中添加脚本
                  </p>
                ) : null}
              </div>

              <div>
                <span className="gab-eyebrow">参数调度模式</span>
                <div className="mt-1.5">
                  <OpticalSegmentedControl<StepParamMode>
                    options={PARAM_MODE_OPTIONS}
                    value={paramMode}
                    onChange={setParamMode}
                    ariaLabel="参数调度模式"
                  />
                </div>

                {cliPresets.length > 0 ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="gab-eyebrow shrink-0">参数预设</span>
                    {cliPresets.map((preset, index) => {
                      const chipArgs = preset.args ?? "";
                      const chipLabel =
                        preset.label?.trim() || chipArgs.trim() || `预设 ${index + 1}`;
                      const isActive =
                        paramMode === "custom" && overrideArgs === chipArgs;
                      return (
                        <button
                          key={`${chipLabel}-${index}`}
                          type="button"
                          title={preset.description || chipArgs || chipLabel}
                          onClick={() => {
                            setOverrideArgs(chipArgs);
                            setParamMode("custom");
                          }}
                          className={[
                            "inline-flex max-w-[220px] items-center truncate rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors duration-150 cursor-pointer",
                            isActive
                              ? "bg-accent-bg text-ink-primary"
                              : "bg-surface-3 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary",
                          ].join(" ")}
                        >
                          <span className="truncate">{chipLabel}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {paramMode === "preset" ? (
                  <div className="mt-2.5 rounded-opt-md bg-surface-3 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="gab-eyebrow">卡片预设参数</span>
                      <span className="text-[10px] text-ink-subtle">
                        运行时动态跟随脚本卡片配置
                      </span>
                    </div>
                    <code className="mt-1.5 block break-all font-mono text-xs text-ink-primary">
                      {presetArgs.trim() ? presetArgs : "(未配置参数)"}
                    </code>
                    {taskOverrideCount > 0 ? (
                      <p className="mt-1.5 text-[11px] text-ink-muted">
                        含 {taskOverrideCount} 条任务序列覆写预设
                      </p>
                    ) : null}
                  </div>
                ) : (
                  <div className="mt-2.5">
                    <label htmlFor={argsId} className="gab-eyebrow">
                      自定义启动参数
                    </label>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <div className="optical-prism prism-focus-within min-w-0 flex-1 rounded-opt-md bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover">
                        <input
                          id={argsId}
                          type="text"
                          value={overrideArgs}
                          onChange={(event) => setOverrideArgs(event.target.value)}
                          placeholder="输入自定义命令行参数，如 -o -c"
                          className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:text-ink-subtle"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => setOverrideArgs(presetArgs)}
                        className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-3 text-xs font-medium"
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                        复制卡片预设参数
                      </button>
                    </div>
                    <p className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                      留空将显式以无参方式运行，不会回退到卡片预设参数
                    </p>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor={waitId} className="gab-eyebrow">
                    执行后等待
                  </label>
                  <div className="mt-1.5 flex items-center gap-2">
                    <div className="optical-prism prism-focus-within w-[112px] rounded-opt-md bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover">
                      <input
                        id={waitId}
                        type="number"
                        min={0}
                        max={3600}
                        step={1}
                        value={waitAfter}
                        onChange={(event) => setWaitAfter(event.target.value)}
                        onBlur={clampWaitInput}
                        aria-label="执行后等待秒数"
                        className="optical-tabular w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none"
                      />
                    </div>
                    <span className="text-xs text-ink-muted">秒</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-opt-md bg-surface-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-ink-primary">启用此步骤</p>
                    <p className="mt-0.5 text-[11px] text-ink-muted">
                      关闭后执行时跳过该步骤
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={enabled}
                    aria-label="启用此步骤"
                    onClick={() => setEnabled((value) => !value)}
                    className="optical-switch"
                  />
                </div>
              </div>

              <div className="flex items-start justify-between gap-3 rounded-opt-md bg-surface-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-ink-primary">
                    强制使用 GUI 模式运行（覆盖默认执行方式）
                  </p>
                  <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                    开启后该步骤将始终以 GUI 模式启动，覆盖卡片与适配器的默认执行方式。
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={useGuiMode}
                  aria-label="强制使用 GUI 模式运行（覆盖默认执行方式）"
                  onClick={() => setUseGuiMode((value) => !value)}
                  className="optical-switch mt-0.5"
                />
              </div>
            </div>

            <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 border-t border-divider bg-surface-2 px-5 py-3.5">
              <span
                className="min-h-[16px] min-w-0 flex-1 text-[11px] leading-4 text-status-danger"
                role={error ? "alert" : undefined}
              >
                {error ?? ""}
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="optical-btn-tonal inline-flex h-8 min-w-[72px] items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium"
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="optical-btn-primary inline-flex h-8 min-w-[88px] items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium"
                >
                  {mode === "add" ? "确认添加" : "保存修改"}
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

export default PipelineStepModal;
