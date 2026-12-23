import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Copy, X } from "lucide-react";
import type {
  AppConfigSummary,
  CliInspectOption,
  CliInspectPreset,
  CliInspectResult,
  SequenceStep,
  StepParamMode,
  ToolConfig,
} from "../../api/types.js";
import * as apiClient from "../../api/client.js";
import { inspectToolCliCached, resolveToolEffectiveArgs } from "../../lib/cliCache.js";
import { ToolAvatar } from "../../lib/icons.js";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import {
  OpticalSegmentedControl,
  type OpticalSegmentedOption,
} from "../../optical/react/index.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";
import { FlowPicker } from "../common/FlowPicker.js";
import { createStepForTool, generateShortId } from "./dashboardConstants.js";

export type ToolConfigSummary = NonNullable<AppConfigSummary["tools"]>[number] &
  Partial<
    Pick<
      ToolConfig,
      "config_override_enabled" | "config_override_mode" | "blackbox_profile_files"
    >
  >;
export type GameEntrySummary = NonNullable<AppConfigSummary["games"]>[number];

let clientIconHelpersPatched = false;

/**
 * Keeps `<ToolAvatar />` / `<GameIcon />` resilient when isolated tests mock
 * `api/client` with a partial object that omits icon URL helpers.
 */
export function ensureClientIconHelpers(): void {
  if (clientIconHelpersPatched) return;
  clientIconHelpersPatched = true;
  const mutable = apiClient as unknown as Record<string, unknown>;
  try {
    if (typeof mutable.getToolIconUrl !== "function") {
      mutable.getToolIconUrl = () => "";
    }
  } catch {
    try {
      mutable.getToolIconUrl = () => "";
    } catch {
      // Read-only module namespace: icon components fall back on their own.
    }
  }
  try {
    if (typeof mutable.getGameIconUrl !== "function") {
      mutable.getGameIconUrl = () => "";
    }
  } catch {
    try {
      mutable.getGameIconUrl = () => "";
    } catch {
      // Read-only module namespace: icon components fall back on their own.
    }
  }
}

ensureClientIconHelpers();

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

export function resolveToolPresetBadge(
  tool: ToolConfigSummary | null | undefined
): string {
  if (!tool) return "";
  const overrideMode = (tool.config_override_mode ?? "sequence").trim().toLowerCase();
  const blackboxFiles = tool.blackbox_profile_files ?? [];
  if (
    tool.config_override_enabled === true &&
    overrideMode === "blackbox" &&
    blackboxFiles.length > 0
  ) {
    return "黑盒";
  }
  const overrides = tool.task_overrides ?? [];
  if (
    tool.config_override_enabled === true &&
    overrideMode !== "blackbox" &&
    overrides.length > 0
  ) {
    const enabled = overrides.filter((item) => item.enabled !== false).length;
    return `卡片预设 ${enabled}/${overrides.length}`;
  }
  return "";
}

function formatExecutionMode(mode?: string): string {
  const normalized = (mode ?? "").trim().toLowerCase();
  if (normalized === "cli") return "CLI";
  if (normalized === "config_driven") return "配置驱动";
  if (normalized === "gui_observe") return "GUI 观测";
  if (normalized === "auto") return "自动识别";
  return (mode ?? "").trim() || "CLI";
}

function resolveToolExecutionMode(tool: ToolConfigSummary | null): string {
  if (!tool) return "cli";
  const override = (tool.execution_mode_override ?? "").trim();
  if (override) return override;
  const effective = (tool.effective_execution_mode ?? "").trim();
  if (effective) return effective;
  if (
    tool.use_gui_mode === true ||
    (tool.takeover_mode ?? "").trim().toLowerCase() === "gui_observe"
  ) {
    return "gui_observe";
  }
  return (tool.execution_mode ?? "").trim() || "cli";
}

function resolvePresetList(
  tool: ToolConfigSummary | null,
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

function appendArgs(previous: string, addition: string): string {
  const base = previous.trim();
  if (!base) return addition;
  return `${base} ${addition}`;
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
  const [cliInspect, setCliInspect] = useState<CliInspectResult | null>(null);
  const [cliLoading, setCliLoading] = useState(false);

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

  const selectedTool = useMemo(
    () => tools.find((tool) => tool.id === toolId) ?? null,
    [toolId, tools]
  );
  const selectedGame = useMemo(() => {
    if (!selectedTool?.game_id) return null;
    return games.find((game) => game.id === selectedTool.game_id) ?? null;
  }, [games, selectedTool]);

  useEffect(() => {
    if (!open || !selectedTool) {
      setCliInspect(null);
      setCliLoading(false);
      return;
    }
    let cancelled = false;
    setCliInspect(null);
    setCliLoading(true);
    try {
      const request = inspectToolCliCached({
        toolId: selectedTool.id,
        exec_path: (selectedTool.cli_exec_path || selectedTool.exec_path || "").trim(),
        adapter_id: (selectedTool.adapter_id || "generic").trim() || "generic",
        root_dir: (selectedTool.root_dir || "").trim(),
      });
      void request
        .then((result) => {
          if (!cancelled) setCliInspect(result);
        })
        .catch(() => {
          if (!cancelled) setCliInspect(null);
        })
        .finally(() => {
          if (!cancelled) setCliLoading(false);
        });
    } catch {
      setCliLoading(false);
    }
    return () => {
      cancelled = true;
    };
  }, [open, selectedTool]);

  const presetArgs = resolveToolEffectiveArgs(selectedTool);
  const presetBadge = resolveToolPresetBadge(selectedTool);
  const taskOverrideCount = selectedTool?.task_overrides?.length ?? 0;
  const cliPresets = useMemo(
    () => resolvePresetList(selectedTool, cliInspect),
    [cliInspect, selectedTool]
  );
  const cliOptions = useMemo(() => resolveOptionList(cliInspect), [cliInspect]);

  const gameName =
    (selectedGame?.name ?? "").trim() ||
    (selectedTool?.game_name ?? "").trim() ||
    "未指定";
  const adapterId = (selectedTool?.adapter_id ?? "").trim() || "generic";
  const hasConfiguredPath = Boolean(
    (
      selectedTool?.cli_exec_path ||
      selectedTool?.gui_exec_path ||
      selectedTool?.exec_path ||
      ""
    ).trim()
  );
  const executionModeLabel = formatExecutionMode(
    resolveToolExecutionMode(selectedTool)
  );

  if (!open) return null;
  if (typeof document === "undefined") return null;

  const handleToolChange = (nextToolId: string) => {
    if (!nextToolId || nextToolId === toolId) return;
    const previousTool = tools.find((tool) => tool.id === toolId) ?? null;
    const nextTool = tools.find((tool) => tool.id === nextToolId) ?? null;
    const previousPresetArgs = resolveToolEffectiveArgs(previousTool);
    const nextPresetArgs = resolveToolEffectiveArgs(nextTool);
    const matchesPrevious =
      overrideArgs === previousPresetArgs ||
      overrideArgs.trim() === previousPresetArgs.trim();
    setToolId(nextToolId);
    setError(null);
    if (
      paramMode === "custom" &&
      (!overrideArgs.trim() || matchesPrevious)
    ) {
      setOverrideArgs(nextPresetArgs);
    }
  };

  const applyPresetArgs = (args: string) => {
    setParamMode("custom");
    setOverrideArgs(args);
    setError(null);
  };

  const applyOptionArgs = (flag: string) => {
    setParamMode("custom");
    setOverrideArgs((previous) =>
      appendArgs(paramMode === "custom" ? previous : "", flag)
    );
    setError(null);
  };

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
        className="optical-backdrop optical-backdrop-frosted gab-backdrop-enter"
        data-open="true"
        aria-hidden="true"
        onClick={handleBackdropClick}
      />
      <div className="optical-dialog-layer" data-open="true">
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="optical-dialog gab-modal-enter flex max-h-[88vh] w-full max-w-[620px] flex-col overflow-hidden rounded-2xl bg-surface-2 shadow-2xl outline-none"
          data-open="true"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
        >
          <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-divider bg-surface-2 px-5 py-4">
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

            <div className="gab-scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
              <div>
                <span className="gab-eyebrow">选择脚本</span>
                <div className="mt-1.5">
                  <FlowPicker
                    games={games}
                    tools={tools}
                    value={
                      toolId
                        ? { targetType: "tool", targetId: toolId }
                        : null
                    }
                    onChange={(selection) => {
                      if (selection.targetType === "tool") {
                        handleToolChange(selection.targetId);
                      }
                    }}
                    placeholder={
                      tools.length === 0 ? "暂无可用脚本卡片" : "选择要执行的脚本"
                    }
                    ariaLabel="选择脚本"
                    disabled={tools.length === 0}
                    className="w-full"
                  />
                </div>
                {tools.length === 0 ? (
                  <p className="mt-1.5 text-[11px] text-status-warning">
                    暂无可用脚本卡片，请先在脚本库中添加脚本
                  </p>
                ) : null}
              </div>

              {selectedTool ? (
                <div className="rounded-opt-md bg-surface-3 p-3" data-testid="pipeline-step-tool-preview">
                  <div className="flex items-start gap-2.5">
                    <ToolAvatar tool={selectedTool} size={36} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-medium text-ink-primary">
                          {selectedTool.name || selectedTool.id}
                        </span>
                        <span className="inline-flex shrink-0 items-center rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-secondary">
                          {executionModeLabel}
                        </span>
                        {presetBadge ? (
                          <span className="inline-flex shrink-0 items-center rounded-full bg-accent-bg px-2 py-0.5 text-[10px] font-medium text-ink-primary">
                            {presetBadge}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[11px] leading-4 text-ink-muted">
                        游戏：{gameName} · 适配器：{adapterId} · 路径：
                        {hasConfiguredPath ? "已配置" : "未配置"}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <span className="gab-eyebrow shrink-0">卡片预设参数</span>
                        <code
                          className="min-w-0 break-all rounded-opt-sm bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary"
                          title={presetArgs || "未配置参数"}
                        >
                          {presetArgs.trim() ? presetArgs : "(未配置参数)"}
                        </code>
                        {taskOverrideCount > 0 ? (
                          <span className="text-[10px] text-ink-subtle">
                            含 {taskOverrideCount} 条任务序列覆写预设
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>
                </div>
              ) : null}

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
                        preset.name?.trim() || chipArgs.trim() || `预设 ${index + 1}`;
                      const isActive =
                        paramMode === "custom" && overrideArgs === chipArgs;
                      return (
                        <button
                          key={`${chipLabel}-${index}`}
                          type="button"
                          aria-label={chipLabel}
                          title={preset.desc || chipArgs || chipLabel}
                          onClick={() => applyPresetArgs(chipArgs)}
                          className={[
                            "inline-flex max-w-[220px] cursor-pointer items-center truncate rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors duration-150",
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

                {cliOptions.length > 0 ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="gab-eyebrow shrink-0">CLI 参数</span>
                    {cliOptions.map((option, index) => {
                      const flag = resolveOptionFlag(option);
                      const display = (option.display || flag).trim() || flag;
                      return (
                        <button
                          key={`${flag}-${index}`}
                          type="button"
                          aria-label={display}
                          title={
                            option.desc
                              ? `${display}${option.kind === "subcommand" ? " (子命令)" : ""} · ${option.desc}`
                              : display
                          }
                          onClick={() => applyOptionArgs(flag)}
                          className="inline-flex max-w-[240px] cursor-pointer items-center gap-1.5 truncate rounded-full bg-surface-3 px-2.5 py-1 text-[11px] text-ink-secondary transition-colors duration-150 hover:bg-surface-hover hover:text-ink-primary"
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

                {cliLoading ? (
                  <p className="mt-1.5 text-[11px] text-ink-subtle">
                    正在读取 CLI 参数预设…
                  </p>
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
                      留空将显式以无参方式运行，不会回退到卡片预设参数；点击上方预设或 CLI 参数即可一键填入。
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

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-divider bg-surface-2 px-5 py-3.5">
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
