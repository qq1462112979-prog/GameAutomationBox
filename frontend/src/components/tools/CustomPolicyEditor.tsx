import { useId } from "react";
import type { GamePlatform, ProcessControlPolicy } from "../../api/types.js";
import {
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import {
  Field,
  InlinePairGrid,
  InlineSwitchField,
} from "../ui/FormPrimitives.js";
import { GabTabs, OpticalInput, type GabTabItem } from "../ui/index.js";
import { normalizeProcessNames } from "./toolsConstants.js";

export type CustomPolicySuccessAction =
  | "close_all"
  | "close_game_only"
  | "keep_alive";
export type CustomPolicyFailureAction = "kill_all" | "keep_alive";

export interface CustomPolicyForm {
  preStartEmulator: boolean;
  preKillStale: boolean;
  preWaitSec: number;
  preLaunchCmd: string;
  postOnSuccess: CustomPolicySuccessAction;
  postOnFailure: CustomPolicyFailureAction;
  postDelaySec: number;
  extraKillProcesses: string;
}

export const POLICY_PRESET_SUMMARY: Record<ProcessControlPolicy, string> = {
  standard: "拉起 · 成功全关",
  pipeline: "拉起 · 仅关游戏",
  keep_alive: "不拉起 · 保持运行",
  custom: "自定义规则",
};

const POLICY_PANEL_OPTIONS: readonly OpticalSelectOption<ProcessControlPolicy>[] =
  [
    { value: "standard", label: "标准日常" },
    { value: "pipeline", label: "流水线连刷" },
    { value: "keep_alive", label: "防打扰保持" },
    { value: "custom", label: "自定义规则" },
  ];

const POST_SUCCESS_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "close_all", label: "全关" },
  { id: "close_game_only", label: "仅关游戏" },
  { id: "keep_alive", label: "保持运行" },
];

const POST_FAILURE_TAB_ITEMS: readonly GabTabItem[] = [
  { id: "kill_all", label: "全杀释放" },
  { id: "keep_alive", label: "保持现场" },
];

function readNumberValue(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function parseBoundedInt(
  raw: string,
  fallback: number,
  min: number,
  max: number
): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function createDefaultCustomPolicy(
  platform: GamePlatform = "emulator"
): CustomPolicyForm {
  return {
    preStartEmulator: platform === "emulator",
    preKillStale: false,
    preWaitSec: 15,
    preLaunchCmd: "",
    postOnSuccess: "close_all",
    postOnFailure: "kill_all",
    postDelaySec: 3,
    extraKillProcesses: "",
  };
}

export function getPresetPolicyForm(
  policy: ProcessControlPolicy,
  fallbackProcessNames: readonly string[] = [],
  platform: GamePlatform = "emulator"
): CustomPolicyForm {
  const normalizedFallback = normalizeProcessNames(
    fallbackProcessNames
  ).join(", ");

  if (policy === "custom") {
    return {
      ...createDefaultCustomPolicy(platform),
      extraKillProcesses: normalizedFallback,
    };
  }

  if (policy === "keep_alive") {
    return {
      preStartEmulator: false,
      preKillStale: false,
      preWaitSec: 15,
      preLaunchCmd: "",
      postOnSuccess: "keep_alive",
      postOnFailure: "keep_alive",
      postDelaySec: 3,
      extraKillProcesses: normalizedFallback,
    };
  }

  return {
    preStartEmulator: true,
    preKillStale: false,
    preWaitSec: 15,
    preLaunchCmd: "",
    postOnSuccess: policy === "pipeline" ? "close_game_only" : "close_all",
    postOnFailure: "kill_all",
    postDelaySec: 3,
    extraKillProcesses: normalizedFallback,
  };
}

export function readCustomPolicyForm(
  config: Record<string, unknown> | null | undefined,
  fallbackProcessNames: readonly string[] = []
): CustomPolicyForm {
  const source = config ?? {};
  const preStartRaw = source.pre_start_emulator ?? source.start_game_before_run;
  const preStartEmulator =
    typeof preStartRaw === "boolean" ? preStartRaw : true;
  const preKillStale = Boolean(source.pre_kill_stale);
  const preWaitSec = readNumberValue(source.pre_wait_sec, 15);
  const preLaunchCmd =
    typeof source.pre_launch_cmd === "string" ? source.pre_launch_cmd : "";

  const successRaw =
    typeof source.post_on_success === "string"
      ? source.post_on_success
      : typeof source.post_action === "string"
        ? source.post_action
        : "";
  const postOnSuccess: CustomPolicySuccessAction =
    successRaw === "close_game_only" ||
    successRaw === "keep_alive" ||
    successRaw === "close_all"
      ? successRaw
      : source.kill_emulator_on_close === false
        ? "close_game_only"
        : "close_all";

  const failRaw =
    typeof source.post_on_failure === "string" ? source.post_on_failure : "";
  const postOnFailure: CustomPolicyFailureAction =
    failRaw === "keep_alive" || failRaw === "kill_all" ? failRaw : "kill_all";

  const postDelaySec = readNumberValue(source.post_delay_sec, 3);
  const extraRaw = source.extra_kill_processes;
  const extraList = Array.isArray(extraRaw)
    ? extraRaw.filter((item): item is string => typeof item === "string")
    : [];
  const extraNames =
    extraList.length > 0
      ? normalizeProcessNames(extraList)
      : normalizeProcessNames(fallbackProcessNames);

  return {
    preStartEmulator,
    preKillStale,
    preWaitSec,
    preLaunchCmd,
    postOnSuccess,
    postOnFailure,
    postDelaySec,
    extraKillProcesses: extraNames.join(", "),
  };
}

export function toCustomPolicyConfig(
  form: CustomPolicyForm
): Record<string, unknown> {
  return {
    pre_start_emulator: form.preStartEmulator,
    pre_kill_stale: form.preKillStale,
    pre_wait_sec: Math.min(180, Math.max(0, Math.trunc(form.preWaitSec))),
    pre_launch_cmd: form.preLaunchCmd.trim(),
    post_on_success: form.postOnSuccess,
    post_on_failure: form.postOnFailure,
    post_delay_sec: Math.min(60, Math.max(0, Math.trunc(form.postDelaySec))),
    extra_kill_processes: normalizeProcessNames(form.extraKillProcesses),
  };
}

interface PolicyFormGridProps {
  value: CustomPolicyForm;
  onChange: (next: CustomPolicyForm) => void;
  disabled?: boolean;
  platform?: GamePlatform;
  surface?: "z2" | "z3";
}

function PolicyFormGrid({
  value,
  onChange,
  disabled = false,
  platform = "emulator",
  surface = "z2",
}: PolicyFormGridProps) {
  const idPrefix = useId();
  const preWaitId = `${idPrefix}-pre-wait`;
  const preCmdId = `${idPrefix}-pre-cmd`;
  const postDelayId = `${idPrefix}-post-delay`;
  const extraProcsId = `${idPrefix}-extra-procs`;

  const patch = (partial: Partial<CustomPolicyForm>) => {
    onChange({ ...value, ...partial });
  };

  return (
    <InlinePairGrid density="default">
      <InlineSwitchField
        label={platform === "pc" ? "拉起游戏" : "拉起模拟器与游戏"}
        checked={value.preStartEmulator}
        disabled={disabled}
        onChange={(checked) => patch({ preStartEmulator: checked })}
      />
      <InlineSwitchField
        label="启动前清理旧残留进程"
        checked={value.preKillStale}
        disabled={disabled}
        onChange={(checked) => patch({ preKillStale: checked })}
      />

      <Field
        label="就绪缓冲"
        htmlFor={preWaitId}
        layout="inline"
        labelClassName="sm:w-24 whitespace-nowrap"
      >
        <OpticalInput
          id={preWaitId}
          type="number"
          surface={surface}
          min={0}
          max={180}
          step={1}
          inputMode="numeric"
          value={value.preWaitSec}
          disabled={disabled}
          onChange={(event) =>
            patch({
              preWaitSec: parseBoundedInt(event.target.value, 0, 0, 180),
            })
          }
          aria-label="就绪缓冲秒数"
          className="optical-tabular font-mono text-xs"
          suffix={<span className="gab-unit">秒</span>}
        />
      </Field>
      <Field
        label="前置命令"
        htmlFor={preCmdId}
        layout="inline"
        labelClassName="sm:w-24 whitespace-nowrap"
      >
        <OpticalInput
          id={preCmdId}
          type="text"
          surface={surface}
          value={value.preLaunchCmd}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder="可选初始化命令"
          onChange={(event) => patch({ preLaunchCmd: event.target.value })}
          aria-label="前置命令"
          className="font-mono text-xs"
        />
      </Field>

      <Field
        label="最终成功"
        layout="inline"
        labelClassName="sm:w-24 whitespace-nowrap"
      >
        <GabTabs
          items={POST_SUCCESS_TAB_ITEMS}
          value={value.postOnSuccess}
          onChange={(id) => {
            if (!disabled) {
              patch({ postOnSuccess: id as CustomPolicySuccessAction });
            }
          }}
          variant="segmented"
          size="sm"
          ariaLabel="最终成功"
        />
      </Field>
      <Field
        label="最终失败"
        layout="inline"
        labelClassName="sm:w-24 whitespace-nowrap"
      >
        <GabTabs
          items={POST_FAILURE_TAB_ITEMS}
          value={value.postOnFailure}
          onChange={(id) => {
            if (!disabled) {
              patch({ postOnFailure: id as CustomPolicyFailureAction });
            }
          }}
          variant="segmented"
          size="sm"
          ariaLabel="最终失败"
        />
      </Field>

      <Field
        label="关前等待"
        htmlFor={postDelayId}
        layout="inline"
        labelClassName="sm:w-24 whitespace-nowrap"
      >
        <OpticalInput
          id={postDelayId}
          type="number"
          surface={surface}
          min={0}
          max={60}
          step={1}
          inputMode="numeric"
          value={value.postDelaySec}
          disabled={disabled}
          onChange={(event) =>
            patch({
              postDelaySec: parseBoundedInt(event.target.value, 0, 0, 60),
            })
          }
          aria-label="关前等待秒数"
          className="optical-tabular font-mono text-xs"
          suffix={<span className="gab-unit">秒</span>}
        />
      </Field>
      <Field
        label="受控进程"
        htmlFor={extraProcsId}
        layout="inline"
        labelClassName="sm:w-24 whitespace-nowrap"
      >
        <OpticalInput
          id={extraProcsId}
          type="text"
          surface={surface}
          value={value.extraKillProcesses}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder="逗号分隔，如 dnplayer.exe, Game.exe"
          onChange={(event) =>
            patch({ extraKillProcesses: event.target.value })
          }
          aria-label="受控进程列表"
          className="font-mono text-xs"
        />
      </Field>
    </InlinePairGrid>
  );
}

export interface CustomPolicyEditorProps {
  value: CustomPolicyForm;
  onChange: (next: CustomPolicyForm) => void;
  disabled?: boolean;
  className?: string;
}

/**
 * Shared custom process lifecycle policy editor reused across `GameModal`
 * (game-level default) and `ProcessDetailView` (process-level override).
 */
export function CustomPolicyEditor({
  value,
  onChange,
  disabled = false,
  className = "",
}: CustomPolicyEditorProps) {
  return (
    <div className={`min-w-0 ${className}`.trim()}>
      <PolicyFormGrid
        value={value}
        onChange={onChange}
        disabled={disabled}
        surface="z3"
      />
    </div>
  );
}

export interface ProcessPolicyPanelProps {
  policy: ProcessControlPolicy;
  customConfig: Record<string, unknown> | null | undefined;
  fallbackProcessNames?: readonly string[];
  platform?: GamePlatform;
  /** `"none"` blends directly on Z0 canvas without an outer grey slab; `"z2"` / `"z3"` wraps for modals. */
  surface?: "none" | "z2" | "z3";
  onChange: (
    nextPolicy: ProcessControlPolicy,
    nextCustomConfig: Record<string, unknown>
  ) => void;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function ProcessPolicyPanel({
  policy,
  customConfig,
  fallbackProcessNames = [],
  platform = "emulator",
  surface = "z2",
  onChange,
  disabled = false,
  ariaLabel = "启停策略",
  className = "",
}: ProcessPolicyPanelProps) {
  const displayedForm =
    policy === "custom"
      ? readCustomPolicyForm(customConfig, fallbackProcessNames)
      : getPresetPolicyForm(policy, fallbackProcessNames, platform);

  const handlePolicySelect = (next: ProcessControlPolicy) => {
    if (disabled) return;
    if (next === "custom") {
      onChange("custom", toCustomPolicyConfig(displayedForm));
      return;
    }
    onChange(
      next,
      toCustomPolicyConfig(
        getPresetPolicyForm(next, fallbackProcessNames, platform)
      )
    );
  };

  const controlSurface: "z2" | "z3" = surface === "z3" ? "z3" : "z2";
  const wrapperClass =
    surface === "none"
      ? "min-w-0 space-y-4"
      : surface === "z3"
        ? "min-w-0 space-y-4 rounded-opt-lg bg-surface-2 p-4"
        : "min-w-0 space-y-4 rounded-opt-lg bg-surface-1 p-4";

  return (
    <div className={`${wrapperClass} ${className}`.trim()}>
      <InlinePairGrid density="default">
        <Field
          label="策略预设"
          layout="inline"
          labelClassName="sm:w-24 whitespace-nowrap"
        >
          <OpticalSelect<ProcessControlPolicy>
            options={POLICY_PANEL_OPTIONS}
            value={policy}
            onChange={handlePolicySelect}
            surface={controlSurface}
            ariaLabel={ariaLabel}
            disabled={disabled}
            size="md"
            className="w-full"
            triggerClassName="w-full"
          />
        </Field>
        <div className="flex h-8 min-w-0 items-center">
          <span className="gab-type-meta truncate text-ink-muted">
            {POLICY_PRESET_SUMMARY[policy]}
          </span>
        </div>
      </InlinePairGrid>

      <PolicyFormGrid
        value={displayedForm}
        onChange={(updated) => {
          if (disabled) return;
          onChange("custom", toCustomPolicyConfig(updated));
        }}
        disabled={disabled}
        platform={platform}
        surface={controlSurface}
      />
    </div>
  );
}

export default CustomPolicyEditor;
