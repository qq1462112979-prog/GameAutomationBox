import { useEffect, useId, useRef, useState } from "react";
import type { WatchdogConfig } from "../../api/types.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { Field, OpticalToggle, SectionGroup, SwitchRow } from "../ui/FormPrimitives.js";
import { GabBadge, GabTabs, OpticalInput, type GabTabItem } from "../ui/index.js";
import {
  WATCHDOG_BLOCK_MODE_OPTIONS,
  WATCHDOG_RETRY_GAME_OPTIONS,
  WATCHDOG_STUCK_POLICY_OPTIONS,
} from "./toolsConstants.js";

export interface ToolWatchdogSectionProps {
  toolId?: string;
  value: WatchdogConfig;
  externalLogPath?: string;
  disabled?: boolean;
  onChange: (next: WatchdogConfig) => void;
}

const STUCK_POLICY_TAB_ITEMS: readonly GabTabItem[] =
  WATCHDOG_STUCK_POLICY_OPTIONS.map((option) => ({
    id: option.value,
    label: option.label,
  }));

const RETRY_GAME_TAB_ITEMS: readonly GabTabItem[] =
  WATCHDOG_RETRY_GAME_OPTIONS.map((option) => ({
    id: option.value,
    label: option.label,
  }));

const BLOCK_MODE_TAB_ITEMS: readonly GabTabItem[] =
  WATCHDOG_BLOCK_MODE_OPTIONS.map((option) => ({
    id: option.value,
    label: option.label,
  }));

function splitCommaTokens(raw: string): string[] {
  return raw
    .split(/[,，]/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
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

function NumberField({
  label,
  value,
  min = 0,
  max,
  step = 1,
  disabled = false,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onChange: (next: number) => void;
}) {
  const inputId = useId();
  const [draft, setDraft] = useState(() => String(value));
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const clamp = (raw: number): number => {
    let next = Math.max(min, raw);
    if (max !== undefined) next = Math.min(max, next);
    return next;
  };

  useEffect(() => {
    const raw = draftRef.current;
    const parsed = raw.trim() !== "" ? Number(raw) : Number.NaN;
    const normalized = Number.isFinite(parsed) ? clamp(parsed) : null;
    if (normalized !== value) {
      const next = String(value);
      draftRef.current = next;
      setDraft(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const handleChange = (raw: string) => {
    setDraft(raw);
    draftRef.current = raw;
    if (raw.trim() === "") return;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = clamp(parsed);
    onChange(clamped);
    if (clamped !== parsed) {
      const nextText = String(clamped);
      draftRef.current = nextText;
      setDraft(nextText);
    }
  };

  const handleBlur = () => {
    const parsed = draft.trim() !== "" ? Number(draft) : Number.NaN;
    if (!Number.isFinite(parsed)) {
      const next = String(value);
      draftRef.current = next;
      setDraft(next);
      return;
    }
    const clamped = clamp(parsed);
    const next = String(clamped);
    draftRef.current = next;
    setDraft(next);
    if (clamped !== value) onChange(clamped);
  };

  return (
    <Field label={label} htmlFor={inputId}>
      <OpticalInput
        id={inputId}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={step}
        value={draft}
        disabled={disabled}
        onChange={(event) => handleChange(event.target.value)}
        onBlur={handleBlur}
        className="optical-tabular font-mono"
      />
    </Field>
  );
}

function CommaListField<T extends string | number>({
  label,
  placeholder,
  items,
  disabled = false,
  parse,
  format,
  onChange,
}: {
  label: string;
  placeholder?: string;
  items: readonly T[];
  disabled?: boolean;
  parse: (raw: string) => T[];
  format: (items: readonly T[]) => string;
  onChange: (next: T[]) => void;
}) {
  const inputId = useId();
  const [draft, setDraft] = useState(() => format(items));
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    const incoming = format(items);
    const draftNormalized = format(parse(draftRef.current));
    if (incoming !== draftNormalized) {
      draftRef.current = incoming;
      setDraft(incoming);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  return (
    <Field label={label} htmlFor={inputId}>
      <OpticalInput
        id={inputId}
        type="text"
        value={draft}
        disabled={disabled}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => {
          const raw = event.target.value;
          setDraft(raw);
          draftRef.current = raw;
          onChange(parse(raw));
        }}
        className="font-mono"
      />
    </Field>
  );
}

/**
 * 3-stage white-box watchdog editor (`01 监控采集 -> 02 判定规则 -> 03 响应动作`).
 * Borderless Optical Lens tonal hierarchy with unified `.optical-input` and `FormPrimitives`.
 */
export function ToolWatchdogSection({
  value,
  externalLogPath,
  disabled = false,
  onChange,
}: ToolWatchdogSectionProps) {
  const controlsDisabled = disabled || !value.enabled;
  const hasExternalLog = Boolean(
    externalLogPath && externalLogPath.trim().length > 0
  );

  const update = (patch: Partial<WatchdogConfig>) => {
    onChange({ ...value, ...patch });
  };

  const logControlsDisabled = controlsDisabled || !value.enable_log_events;

  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-3 border-b border-divider pb-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="text-xs font-semibold text-ink-primary">
            看门狗监控
          </h3>
          {value.enabled ? (
            <GabBadge
              tone="neutral"
              size="sm"
              mono
              className="max-w-full truncate"
              title={hasExternalLog ? externalLogPath : undefined}
            >
              <span className="truncate">
                超时 {value.max_duration_minutes}m · 静默{" "}
                {value.log_idle_minutes}m · 重试 {value.max_retries} 次
              </span>
            </GabBadge>
          ) : (
            <GabBadge tone="neutral" size="sm">
              已停用
            </GabBadge>
          )}
        </div>
        <OpticalToggle
          checked={value.enabled}
          ariaLabel="启用看门狗监控"
          disabled={disabled}
          onChange={(checked) => update({ enabled: checked })}
        />
      </div>

      <OpticalCollapse
        open={value.enabled}
        allowOverflowWhenSettled
        className="min-w-0"
      >
        <div className="space-y-6 pt-4">
          {/* Stage 01 · Monitor */}
          <SectionGroup
            index="01"
            title="监控采集"
            bodyClassName="divide-y divide-divider"
          >
            <SwitchRow
              label="监控游戏/模拟器存活状态"
              checked={value.monitor_game_process}
              disabled={controlsDisabled}
              onChange={(next) => update({ monitor_game_process: next })}
            />
            <SwitchRow
              label="解析 stdout 与外部日志事件"
              checked={value.enable_log_events}
              disabled={controlsDisabled}
              onChange={(next) => update({ enable_log_events: next })}
            />
            <SwitchRow
              label="常驻观察模式"
              checked={value.resident_mode}
              disabled={controlsDisabled}
              onChange={(next) => update({ resident_mode: next })}
            />
          </SectionGroup>

          {/* Stage 02 · Judge */}
          <SectionGroup
            index="02"
            title="超时与判定规则"
            divider
            bodyClassName="space-y-4"
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <NumberField
                label="单轮最大耗时 (分)"
                value={value.max_duration_minutes}
                min={0}
                disabled={controlsDisabled || value.resident_mode}
                onChange={(next) => update({ max_duration_minutes: next })}
              />
              <NumberField
                label="日志静默卡死阈值 (分)"
                value={value.log_idle_minutes}
                min={0}
                disabled={
                  controlsDisabled ||
                  value.resident_mode ||
                  !value.enable_log_events
                }
                onChange={(next) => update({ log_idle_minutes: next })}
              />
              <NumberField
                label="最小有效运行时间 (秒)"
                value={value.min_runtime_seconds}
                min={0}
                disabled={controlsDisabled}
                onChange={(next) => update({ min_runtime_seconds: next })}
              />
              <NumberField
                label="游戏闪退确认窗口 (秒)"
                value={value.game_crash_confirm_seconds}
                min={0}
                disabled={controlsDisabled || !value.monitor_game_process}
                onChange={(next) =>
                  update({ game_crash_confirm_seconds: next })
                }
              />
              <NumberField
                label="游戏重启宽限期 (秒)"
                value={value.game_restart_grace_seconds}
                min={0}
                disabled={controlsDisabled || !value.monitor_game_process}
                onChange={(next) =>
                  update({ game_restart_grace_seconds: next })
                }
              />
              <NumberField
                label="完成宽限窗口 (秒)"
                value={value.done_grace_seconds}
                min={0}
                disabled={controlsDisabled}
                onChange={(next) => update({ done_grace_seconds: next })}
              />
            </div>

            <div className="grid grid-cols-1 items-end gap-3 border-t border-divider pt-4 md:grid-cols-2">
              <CommaListField
                label="成功退出码 (逗号分隔)"
                placeholder="例如：0"
                items={value.success_exit_codes}
                disabled={controlsDisabled}
                parse={parseExitCodes}
                format={formatExitCodes}
                onChange={(next) => update({ success_exit_codes: next })}
              />
              <div className="min-w-0">
                <SwitchRow
                  label="游戏退出即视为任务完成"
                  checked={value.treat_game_exit_as_done}
                  disabled={controlsDisabled}
                  onChange={(next) =>
                    update({ treat_game_exit_as_done: next })
                  }
                />
              </div>
            </div>

            <div
              className={`space-y-3 border-t border-divider pt-4 ${
                !value.enable_log_events
                  ? "pointer-events-none opacity-50"
                  : ""
              }`.trim()}
            >
              <Field label="日志阻塞判定模式">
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
              </Field>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <CommaListField
                  label="日志完成关键词 (逗号分隔)"
                  placeholder="例如：任务完成, All done"
                  items={value.log_complete_keywords}
                  disabled={logControlsDisabled}
                  parse={parseKeywords}
                  format={formatKeywords}
                  onChange={(next) => update({ log_complete_keywords: next })}
                />
                <CommaListField
                  label="日志阻塞关键词 (逗号分隔)"
                  placeholder="例如：脚本异常, 需要验证码"
                  items={value.log_blocked_keywords}
                  disabled={logControlsDisabled}
                  parse={parseKeywords}
                  format={formatKeywords}
                  onChange={(next) => update({ log_blocked_keywords: next })}
                />
              </div>
            </div>
          </SectionGroup>

          {/* Stage 03 · Action */}
          <SectionGroup
            index="03"
            title="异常响应动作"
            divider
            bodyClassName="space-y-3"
          >
            <div className="grid grid-cols-1 items-start gap-3 md:grid-cols-[1fr_180px]">
              <Field label="卡死判定后的处理策略">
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
              </Field>
              <NumberField
                label="最大重试次数 (0-10)"
                value={value.max_retries}
                min={0}
                max={10}
                disabled={controlsDisabled}
                onChange={(next) => update({ max_retries: next })}
              />
            </div>
            <Field label="重试时的游戏/模拟器动作">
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
            </Field>
          </SectionGroup>
        </div>
      </OpticalCollapse>
    </div>
  );
}

export default ToolWatchdogSection;
