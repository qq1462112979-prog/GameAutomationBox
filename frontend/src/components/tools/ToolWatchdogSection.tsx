import { ChevronDown } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { WatchdogConfig } from "../../api/types.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import {
  Field,
  InlinePairGrid,
  InlineSwitchField,
} from "../ui/FormPrimitives.js";
import {
  GabButton,
  GabTabs,
  OpticalInput,
  type GabTabItem,
} from "../ui/index.js";
import {
  createDefaultWatchdog,
  WATCHDOG_BLOCK_MODE_OPTIONS,
  WATCHDOG_STUCK_POLICY_OPTIONS,
  WATCHDOG_RETRY_GAME_OPTIONS,
  type ToolOption,
} from "./toolsConstants.js";

function toTabItems<T extends string>(
  options: readonly ToolOption<T>[]
): readonly GabTabItem[] {
  return options.map((option) => ({ id: option.value, label: option.label }));
}

const BLOCK_MODE_TAB_ITEMS = toTabItems(WATCHDOG_BLOCK_MODE_OPTIONS);
const STUCK_POLICY_TAB_ITEMS = toTabItems(WATCHDOG_STUCK_POLICY_OPTIONS);
const RETRY_GAME_TAB_ITEMS = toTabItems(WATCHDOG_RETRY_GAME_OPTIONS);

export interface ToolWatchdogSectionProps {
  toolId?: string;
  value: WatchdogConfig;
  externalLogPath?: string;
  disabled?: boolean;
  onChange: (next: WatchdogConfig) => void;
}

function splitCommaTokens(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseExitCodes(raw: string): number[] {
  const seen = new Set<number>();
  const result: number[] = [];
  for (const token of splitCommaTokens(raw)) {
    const parsed = Number(token);
    if (!Number.isFinite(parsed)) continue;
    const normalized = Math.trunc(parsed);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function formatExitCodes(items: readonly number[]): string {
  return items.join(", ");
}

function parseKeywords(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const token of splitCommaTokens(raw)) {
    const key = token.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(token);
  }
  return result;
}

function formatKeywords(items: readonly string[]): string {
  return items.join(", ");
}

function InlineNumberField({
  label,
  unit,
  value,
  min = 0,
  max,
  step = 1,
  disabled = false,
  labelClassName = "sm:w-32 whitespace-nowrap",
  onChange,
}: {
  label: string;
  unit?: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  labelClassName?: string;
  onChange: (next: number) => void;
}) {
  const inputId = useId();
  const [draft, setDraft] = useState(() => String(value));
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const clamp = (raw: number): number => {
    let next = raw;
    if (typeof min === "number") next = Math.max(min, next);
    if (typeof max === "number") next = Math.min(max, next);
    return Number.isInteger(step) ? Math.trunc(next) : next;
  };

  useEffect(() => {
    const parsed = Number(draftRef.current);
    if (
      draftRef.current.trim() === "" ||
      !Number.isFinite(parsed) ||
      clamp(parsed) !== value
    ) {
      setDraft(String(value));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, min, max, step]);

  return (
    <Field
      label={label}
      htmlFor={inputId}
      layout="inline"
      labelClassName={`${labelClassName} ${disabled ? "opacity-55" : ""}`.trim()}
    >
      <OpticalInput
        id={inputId}
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft}
        disabled={disabled}
        aria-label={label}
        className="gab-num font-mono"
        suffix={unit ? <span className="gab-unit">{unit}</span> : undefined}
        onChange={(event) => {
          const raw = event.target.value;
          setDraft(raw);
          if (raw.trim() === "") return;
          const parsed = Number(raw);
          if (!Number.isFinite(parsed)) return;
          onChange(clamp(parsed));
        }}
        onBlur={() => {
          const raw = draft.trim();
          if (raw === "") {
            const fallback = typeof min === "number" ? min : 0;
            setDraft(String(fallback));
            onChange(fallback);
            return;
          }
          const parsed = Number(raw);
          if (!Number.isFinite(parsed)) {
            setDraft(String(value));
            return;
          }
          const next = clamp(parsed);
          setDraft(String(next));
          if (next !== value) onChange(next);
        }}
      />
    </Field>
  );
}

function InlineCommaListField<T>({
  label,
  placeholder,
  items,
  disabled = false,
  labelClassName = "sm:w-32 whitespace-nowrap",
  className = "",
  parse,
  format,
  onChange,
}: {
  label: string;
  placeholder?: string;
  items: readonly T[];
  disabled?: boolean;
  labelClassName?: string;
  className?: string;
  parse: (raw: string) => T[];
  format: (items: readonly T[]) => string;
  onChange: (next: T[]) => void;
}) {
  const inputId = useId();
  const formatted = format(items);
  const [draft, setDraft] = useState(formatted);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    if (format(parse(draftRef.current)) !== formatted) {
      setDraft(formatted);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formatted]);

  return (
    <Field
      label={label}
      htmlFor={inputId}
      layout="inline"
      labelClassName={`${labelClassName} ${disabled ? "opacity-55" : ""}`.trim()}
      className={className}
    >
      <OpticalInput
        id={inputId}
        type="text"
        value={draft}
        disabled={disabled}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        className="font-mono"
        onChange={(event) => {
          const raw = event.target.value;
          setDraft(raw);
          onChange(parse(raw));
        }}
        onBlur={() => {
          const parsed = parse(draft);
          const normalized = format(parsed);
          setDraft(normalized);
          onChange(parsed);
        }}
      />
    </Field>
  );
}

/**
 * Full Watchdog 3-stage closed-loop editor (`Monitor -> Judge -> Action`).
 * Styled in the exact canvas-blended inline horizontal layout of
 * `01 / 启动与运行参数`: transparent Z0 labels + equal-height Z2 controls,
 * `.gab-type-subhead` sub-group headings, zero slab wrappers and zero internal dividers.
 */
function sameNumberList(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Counts how many folded advanced judge fields deviate from generic Watchdog defaults. */
export function countCustomizedWatchdogJudgeRules(value: WatchdogConfig): number {
  const defaults = createDefaultWatchdog();
  let count = 0;
  if (value.min_runtime_seconds !== defaults.min_runtime_seconds) count += 1;
  if (value.game_crash_confirm_seconds !== defaults.game_crash_confirm_seconds) count += 1;
  if (value.game_restart_grace_seconds !== defaults.game_restart_grace_seconds) count += 1;
  if (value.done_grace_seconds !== defaults.done_grace_seconds) count += 1;
  if (!sameNumberList(value.success_exit_codes, defaults.success_exit_codes)) count += 1;
  if (value.block_action_mode !== defaults.block_action_mode) count += 1;
  if (!sameStringList(value.log_complete_keywords, defaults.log_complete_keywords)) count += 1;
  if (!sameStringList(value.log_blocked_keywords, defaults.log_blocked_keywords)) count += 1;
  return count;
}

/** Returns true when all Watchdog parameters (excluding master `enabled`) match generic defaults. */
export function isWatchdogDefaultConfig(value: WatchdogConfig): boolean {
  const defaults = createDefaultWatchdog();
  return (
    value.max_duration_minutes === defaults.max_duration_minutes &&
    value.log_idle_minutes === defaults.log_idle_minutes &&
    value.on_stuck_policy === defaults.on_stuck_policy &&
    value.max_retries === defaults.max_retries &&
    value.on_retry_game_action === defaults.on_retry_game_action &&
    value.monitor_game_process === defaults.monitor_game_process &&
    value.enable_log_events === defaults.enable_log_events &&
    value.resident_mode === defaults.resident_mode &&
    value.treat_game_exit_as_done === defaults.treat_game_exit_as_done &&
    countCustomizedWatchdogJudgeRules(value) === 0
  );
}

export function ToolWatchdogSection({
  toolId,
  value,
  disabled = false,
  onChange,
}: ToolWatchdogSectionProps) {
  const controlsDisabled = disabled || !value.enabled;
  const [advancedJudgeOpen, setAdvancedJudgeOpen] = useState(false);

  useEffect(() => {
    setAdvancedJudgeOpen(false);
  }, [toolId]);

  const customizedAdvancedCount = useMemo(
    () => countCustomizedWatchdogJudgeRules(value),
    [value]
  );

  const update = (patch: Partial<WatchdogConfig>) => {
    onChange({ ...value, ...patch });
  };

  const logControlsDisabled = controlsDisabled || !value.enable_log_events;

  return (
    <div className="min-w-0">
      <OpticalCollapse
        open={value.enabled}
        allowOverflowWhenSettled
        className="min-w-0"
      >
        <div className="space-y-6">
          {/* Stage 1 · Monitor */}
          <div className="space-y-3">
            <h4 className="gab-type-subhead">监控采集</h4>
            <InlinePairGrid density="tight">
              <InlineSwitchField
                label="监控游戏/模拟器存活状态"
                checked={value.monitor_game_process}
                disabled={controlsDisabled}
                onChange={(next) => update({ monitor_game_process: next })}
              />
              <InlineSwitchField
                label="解析 stdout 与外部日志事件"
                checked={value.enable_log_events}
                disabled={controlsDisabled}
                onChange={(next) => update({ enable_log_events: next })}
              />
              <InlineSwitchField
                label="常驻观察模式"
                checked={value.resident_mode}
                disabled={controlsDisabled}
                onChange={(next) => update({ resident_mode: next })}
              />
              <InlineSwitchField
                label="游戏退出即视为任务完成"
                checked={value.treat_game_exit_as_done}
                disabled={controlsDisabled}
                onChange={(next) => update({ treat_game_exit_as_done: next })}
              />
            </InlinePairGrid>
          </div>

          {/* Stage 2 · Judge */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="gab-type-subhead">超时与判定规则</h4>
              <GabButton
                type="button"
                variant="ghost"
                size="sm"
                aria-expanded={advancedJudgeOpen}
                onClick={() => setAdvancedJudgeOpen((prev) => !prev)}
              >
                <span>
                  {advancedJudgeOpen ? "收起进阶规则" : "展开进阶规则"}
                  {!advancedJudgeOpen && customizedAdvancedCount > 0
                    ? ` · ${customizedAdvancedCount} 项已改`
                    : ""}
                </span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform duration-200 ${
                    advancedJudgeOpen ? "rotate-180" : ""
                  }`}
                  aria-hidden="true"
                />
              </GabButton>
            </div>
            <InlinePairGrid density="tight">
              <InlineNumberField
                label="单轮最大耗时"
                unit="分"
                value={value.max_duration_minutes}
                min={0}
                disabled={controlsDisabled || value.resident_mode}
                onChange={(next) => update({ max_duration_minutes: next })}
              />
              <InlineNumberField
                label="日志静默卡死阈值"
                unit="分"
                value={value.log_idle_minutes}
                min={0}
                disabled={
                  controlsDisabled ||
                  value.resident_mode ||
                  !value.enable_log_events
                }
                onChange={(next) => update({ log_idle_minutes: next })}
              />
            </InlinePairGrid>

            <OpticalCollapse
              open={advancedJudgeOpen}
              allowOverflowWhenSettled
              className="min-w-0"
            >
              <InlinePairGrid density="default" className="pt-1">
                <InlineNumberField
                  label="最小有效运行时间"
                  unit="秒"
                  value={value.min_runtime_seconds}
                  min={0}
                  disabled={controlsDisabled}
                  onChange={(next) => update({ min_runtime_seconds: next })}
                />
                <InlineNumberField
                  label="游戏闪退确认窗口"
                  unit="秒"
                  value={value.game_crash_confirm_seconds}
                  min={0}
                  disabled={controlsDisabled || !value.monitor_game_process}
                  onChange={(next) =>
                    update({ game_crash_confirm_seconds: next })
                  }
                />
                <InlineNumberField
                  label="游戏重启宽限期"
                  unit="秒"
                  value={value.game_restart_grace_seconds}
                  min={0}
                  disabled={controlsDisabled || !value.monitor_game_process}
                  onChange={(next) =>
                    update({ game_restart_grace_seconds: next })
                  }
                />
                <InlineNumberField
                  label="完成宽限窗口"
                  unit="秒"
                  value={value.done_grace_seconds}
                  min={0}
                  disabled={controlsDisabled}
                  onChange={(next) => update({ done_grace_seconds: next })}
                />
                <InlineCommaListField
                  label="成功退出码"
                  placeholder="多个用逗号分隔，如：0"
                  items={value.success_exit_codes}
                  disabled={controlsDisabled}
                  parse={parseExitCodes}
                  format={formatExitCodes}
                  onChange={(next) => update({ success_exit_codes: next })}
                />
                <Field
                  label="日志阻塞判定模式"
                  layout="inline"
                  labelClassName={`sm:w-32 whitespace-nowrap ${
                    logControlsDisabled ? "opacity-55" : ""
                  }`.trim()}
                >
                  <div
                    className={
                      logControlsDisabled
                        ? "pointer-events-none opacity-55"
                        : ""
                    }
                  >
                    <GabTabs
                      items={BLOCK_MODE_TAB_ITEMS}
                      value={value.block_action_mode}
                      onChange={(id) => {
                        if (!logControlsDisabled) {
                          update({
                            block_action_mode:
                              id as WatchdogConfig["block_action_mode"],
                          });
                        }
                      }}
                      variant="segmented"
                      size="sm"
                      ariaLabel="日志阻塞判定模式"
                    />
                  </div>
                </Field>
                <InlineCommaListField
                  label="日志完成关键词"
                  placeholder="多个关键词用逗号分隔，如：任务完成, All done"
                  items={value.log_complete_keywords}
                  disabled={logControlsDisabled}
                  className="md:col-span-2"
                  parse={parseKeywords}
                  format={formatKeywords}
                  onChange={(next) => update({ log_complete_keywords: next })}
                />
                <InlineCommaListField
                  label="日志阻塞关键词"
                  placeholder="多个关键词用逗号分隔，如：脚本异常, 需要验证码"
                  items={value.log_blocked_keywords}
                  disabled={logControlsDisabled}
                  className="md:col-span-2"
                  parse={parseKeywords}
                  format={formatKeywords}
                  onChange={(next) => update({ log_blocked_keywords: next })}
                />
              </InlinePairGrid>
            </OpticalCollapse>
          </div>

          {/* Stage 3 · Action */}
          <div className="space-y-3">
            <h4 className="gab-type-subhead">异常响应动作</h4>
            <InlinePairGrid density="default">
              <Field
                label="卡死后处理策略"
                layout="inline"
                labelClassName={`sm:w-32 whitespace-nowrap ${
                  controlsDisabled ? "opacity-55" : ""
                }`.trim()}
                className="md:col-span-2"
              >
                <div
                  className={
                    controlsDisabled ? "pointer-events-none opacity-55" : ""
                  }
                >
                  <GabTabs
                    items={STUCK_POLICY_TAB_ITEMS}
                    value={value.on_stuck_policy}
                    onChange={(id) => {
                      if (!controlsDisabled) {
                        update({
                          on_stuck_policy:
                            id as WatchdogConfig["on_stuck_policy"],
                        });
                      }
                    }}
                    variant="segmented"
                    size="sm"
                    ariaLabel="卡死判定后的处理策略"
                  />
                </div>
              </Field>
              <InlineNumberField
                label="最大重试次数"
                unit="次"
                value={value.max_retries}
                min={0}
                max={10}
                disabled={controlsDisabled}
                onChange={(next) => update({ max_retries: next })}
              />
              <Field
                label="重试时游戏动作"
                layout="inline"
                labelClassName={`sm:w-32 whitespace-nowrap ${
                  controlsDisabled ? "opacity-55" : ""
                }`.trim()}
              >
                <div
                  className={
                    controlsDisabled ? "pointer-events-none opacity-55" : ""
                  }
                >
                  <GabTabs
                    items={RETRY_GAME_TAB_ITEMS}
                    value={value.on_retry_game_action}
                    onChange={(id) => {
                      if (!controlsDisabled) {
                        update({
                          on_retry_game_action:
                            id as WatchdogConfig["on_retry_game_action"],
                        });
                      }
                    }}
                    variant="segmented"
                    size="sm"
                    ariaLabel="重试时的游戏/模拟器动作"
                  />
                </div>
              </Field>
            </InlinePairGrid>
          </div>
        </div>
      </OpticalCollapse>
    </div>
  );
}

export default ToolWatchdogSection;
