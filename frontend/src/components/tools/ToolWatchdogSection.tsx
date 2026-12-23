import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import type {
  WatchdogBlockActionMode,
  WatchdogConfig,
  WatchdogRetryGameAction,
  WatchdogStuckPolicy,
} from "../../api/types.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import {
  OpticalCollapse,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import {
  WATCHDOG_BLOCK_MODE_OPTIONS,
  WATCHDOG_RETRY_GAME_OPTIONS,
  WATCHDOG_STUCK_POLICY_OPTIONS,
  formatWatchdogSummary,
} from "./toolsConstants.js";

export interface ToolWatchdogSectionProps {
  toolId?: string;
  value: WatchdogConfig;
  externalLogPath?: string;
  disabled?: boolean;
  onChange: (next: WatchdogConfig) => void;
}

const STUCK_POLICY_OPTIONS: readonly OpticalSelectOption<WatchdogStuckPolicy>[] =
  WATCHDOG_STUCK_POLICY_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));

const RETRY_GAME_OPTIONS: readonly OpticalSelectOption<WatchdogRetryGameAction>[] =
  WATCHDOG_RETRY_GAME_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));

const BLOCK_MODE_OPTIONS: readonly OpticalSelectOption<WatchdogBlockActionMode>[] =
  WATCHDOG_BLOCK_MODE_OPTIONS.map((option) => ({
    value: option.value,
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

interface StageHeaderProps {
  index: string;
  title: string;
  subtitle: string;
}

function StageHeader({ index, title, subtitle }: StageHeaderProps) {
  return (
    <div className="mb-2 flex items-baseline gap-2">
      <span className="optical-tabular font-mono text-[10px] font-semibold tracking-wider text-ink-muted">
        {index}
      </span>
      <h4 className="text-xs font-semibold text-ink-primary">
        {title}
        <span className="ml-1.5 text-[10px] font-medium uppercase tracking-wider text-ink-muted">
          {subtitle}
        </span>
      </h4>
    </div>
  );
}

interface WatchdogSwitchRowProps {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}

function WatchdogSwitchRow({
  label,
  description,
  checked,
  disabled = false,
  onChange,
}: WatchdogSwitchRowProps) {
  const labelId = useId();
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <p id={labelId} className="text-xs font-medium text-ink-primary">
          {label}
        </p>
        {description ? (
          <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">{description}</p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="optical-switch mt-0.5 shrink-0 disabled:cursor-not-allowed disabled:opacity-50"
      />
    </div>
  );
}

interface NumberFieldProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  onChange: (next: number) => void;
}

function NumberField({
  label,
  value,
  min = 0,
  max,
  step = 1,
  disabled = false,
  onChange,
}: NumberFieldProps) {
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
    if (draft.trim() === "") {
      const next = String(value);
      draftRef.current = next;
      setDraft(next);
      return;
    }
    const parsed = Number(draft);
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
    <div className="min-w-0">
      <label
        htmlFor={inputId}
        className="block text-[11px] font-medium text-ink-muted"
      >
        {label}
      </label>
      <div
        className={`optical-prism prism-focus-within mt-1.5 rounded-lg bg-surface-3 transition-colors duration-150 focus-within:ring-2 focus-within:ring-accent-fg/40 ${
          disabled ? "opacity-60" : ""
        }`.trim()}
      >
        <input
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
          className="optical-tabular w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none disabled:cursor-not-allowed"
        />
      </div>
    </div>
  );
}

interface CommaListFieldProps<T extends string | number> {
  label: string;
  placeholder?: string;
  items: readonly T[];
  disabled?: boolean;
  parse: (raw: string) => T[];
  format: (items: readonly T[]) => string;
  onChange: (next: T[]) => void;
}

function CommaListField<T extends string | number>({
  label,
  placeholder,
  items,
  disabled = false,
  parse,
  format,
  onChange,
}: CommaListFieldProps<T>) {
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

  const handleChange = (raw: string) => {
    setDraft(raw);
    draftRef.current = raw;
    onChange(parse(raw));
  };

  return (
    <div className="min-w-0">
      <label
        htmlFor={inputId}
        className="block text-[11px] font-medium text-ink-muted"
      >
        {label}
      </label>
      <div
        className={`optical-prism prism-focus-within mt-1.5 rounded-lg bg-surface-3 transition-colors duration-150 focus-within:ring-2 focus-within:ring-accent-fg/40 ${
          disabled ? "opacity-60" : ""
        }`.trim()}
      >
        <input
          id={inputId}
          type="text"
          value={draft}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(event) => handleChange(event.target.value)}
          className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:text-ink-muted disabled:cursor-not-allowed"
        />
      </div>
    </div>
  );
}

/**
 * 3-stage white-box watchdog editor (`01 监控采集 -> 02 判定规则 -> 03 响应动作`).
 * Rendered as a borderless Z2 section: header bar + measured-height `OpticalCollapse`
 * body separated by hairlines only (no nested card frames).
 */
export function ToolWatchdogSection({
  toolId,
  value,
  externalLogPath,
  disabled = false,
  onChange,
}: ToolWatchdogSectionProps) {
  const [expanded, setExpanded] = useCollapseMemory(
    `tool_watchdog_inner_${(toolId ?? "").trim() || "default"}`,
    true
  );

  const summary = formatWatchdogSummary(value);
  const controlsDisabled = disabled || !value.enabled;
  const hasExternalLog = Boolean(externalLogPath && externalLogPath.trim().length > 0);

  const update = (patch: Partial<WatchdogConfig>) => {
    onChange({ ...value, ...patch });
  };

  return (
    <section className="min-w-0">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        aria-label={expanded ? "收起看门狗设置" : "展开看门狗设置"}
        onClick={() => setExpanded((prev) => !prev)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          setExpanded((prev) => !prev);
        }}
        className="flex cursor-pointer items-center justify-between gap-3 rounded-xl bg-surface-2 px-3.5 py-2.5 transition-colors duration-150 hover:bg-surface-3/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/40"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-xs font-semibold text-ink-primary">
              看门狗监控 (Watchdog)
            </span>
            <span
              className="optical-tabular truncate font-mono text-[10px] text-ink-muted"
              title={summary}
            >
              {summary}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={value.enabled}
            aria-label="启用看门狗监控"
            disabled={disabled}
            onClick={(event) => {
              event.stopPropagation();
              update({ enabled: !value.enabled });
            }}
            onKeyDown={(event) => event.stopPropagation()}
            className="optical-switch shrink-0 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
              expanded ? "" : "-rotate-90"
            }`.trim()}
            aria-hidden="true"
          />
        </div>
      </div>

      <OpticalCollapse open={expanded} allowOverflowWhenSettled>
        <div
          className={`pt-3 ${
            controlsDisabled ? "opacity-50" : ""
          } ${!value.enabled ? "pointer-events-none" : ""}`.trim()}
        >
          {/* Stage 01 · Monitor */}
          <div className="pb-3">
            <StageHeader index="01" title="监控采集" subtitle="Monitor" />
            <div className="space-y-1">
              <WatchdogSwitchRow
                label="监控游戏/模拟器存活状态"
                checked={value.monitor_game_process}
                disabled={controlsDisabled}
                onChange={(next) => update({ monitor_game_process: next })}
              />
              <WatchdogSwitchRow
                label="解析 stdout 与外部日志事件"
                checked={value.enable_log_events}
                disabled={controlsDisabled}
                onChange={(next) => update({ enable_log_events: next })}
              />
              <WatchdogSwitchRow
                label="常驻观察模式（不按单轮超时强杀）"
                checked={value.resident_mode}
                disabled={controlsDisabled}
                onChange={(next) => update({ resident_mode: next })}
              />
            </div>
            <p
              className="mt-1.5 text-[11px] leading-4 text-ink-muted"
              title={hasExternalLog ? externalLogPath : undefined}
            >
              {hasExternalLog
                ? "已启用外部日志增强"
                : "纯 stdout 闭环监控（外部日志留空即可完整运行）"}
            </p>
          </div>

          {/* Stage 02 · Judge */}
          <div className="border-t border-divider/60 pb-3 pt-3">
            <StageHeader index="02" title="判定规则" subtitle="Judge" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                onChange={(next) => update({ game_crash_confirm_seconds: next })}
              />
              <NumberField
                label="游戏重启宽限期 (秒)"
                value={value.game_restart_grace_seconds}
                min={0}
                disabled={controlsDisabled || !value.monitor_game_process}
                onChange={(next) => update({ game_restart_grace_seconds: next })}
              />
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-ink-muted">
                  日志阻塞判定模式
                </p>
                <OpticalSelect
                  options={BLOCK_MODE_OPTIONS}
                  value={value.block_action_mode}
                  onChange={(next) => update({ block_action_mode: next })}
                  ariaLabel="日志阻塞判定模式"
                  disabled={controlsDisabled || !value.enable_log_events}
                  className="mt-1.5 w-full"
                  triggerClassName="w-full"
                />
              </div>

              <div className="flex flex-wrap items-end gap-3 sm:col-span-2">
                <div className="min-w-[180px] flex-1">
                  <WatchdogSwitchRow
                    label="游戏退出即视为任务完成"
                    checked={value.treat_game_exit_as_done}
                    disabled={controlsDisabled}
                    onChange={(next) => update({ treat_game_exit_as_done: next })}
                  />
                </div>
                <div className="w-[180px] shrink-0">
                  <NumberField
                    label="完成宽限窗口 (秒)"
                    value={value.done_grace_seconds}
                    min={0}
                    disabled={controlsDisabled}
                    onChange={(next) => update({ done_grace_seconds: next })}
                  />
                </div>
              </div>

              <div className="sm:col-span-2">
                <CommaListField
                  label="成功退出码（逗号分隔）"
                  placeholder="例如：0"
                  items={value.success_exit_codes}
                  disabled={controlsDisabled}
                  parse={parseExitCodes}
                  format={formatExitCodes}
                  onChange={(next) => update({ success_exit_codes: next })}
                />
              </div>
              <div className="sm:col-span-2">
                <CommaListField
                  label="日志完成关键词（逗号分隔）"
                  placeholder="例如：任务完成, All done"
                  items={value.log_complete_keywords}
                  disabled={controlsDisabled}
                  parse={parseKeywords}
                  format={formatKeywords}
                  onChange={(next) => update({ log_complete_keywords: next })}
                />
              </div>
              <div className="sm:col-span-2">
                <CommaListField
                  label="日志阻塞关键词（逗号分隔）"
                  placeholder="例如：脚本异常, 需要验证码"
                  items={value.log_blocked_keywords}
                  disabled={controlsDisabled}
                  parse={parseKeywords}
                  format={formatKeywords}
                  onChange={(next) => update({ log_blocked_keywords: next })}
                />
              </div>
            </div>
          </div>

          {/* Stage 03 · Action */}
          <div className="border-t border-divider/60 pt-3">
            <StageHeader index="03" title="响应动作" subtitle="Action" />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-ink-muted">
                  卡死判定后的处理策略
                </p>
                <OpticalSelect
                  options={STUCK_POLICY_OPTIONS}
                  value={value.on_stuck_policy}
                  onChange={(next) => update({ on_stuck_policy: next })}
                  ariaLabel="卡死判定后的处理策略"
                  disabled={controlsDisabled}
                  className="mt-1.5 w-full"
                  triggerClassName="w-full"
                />
              </div>
              <NumberField
                label="最大重试次数 (0-10)"
                value={value.max_retries}
                min={0}
                max={10}
                disabled={controlsDisabled}
                onChange={(next) => update({ max_retries: next })}
              />
              <div className="min-w-0 sm:col-span-2">
                <p className="text-[11px] font-medium text-ink-muted">
                  重试时的游戏/模拟器动作
                </p>
                <OpticalSelect
                  options={RETRY_GAME_OPTIONS}
                  value={value.on_retry_game_action}
                  onChange={(next) => update({ on_retry_game_action: next })}
                  ariaLabel="重试时的游戏/模拟器动作"
                  disabled={controlsDisabled}
                  className="mt-1.5 w-full sm:w-[280px]"
                  triggerClassName="w-full"
                />
              </div>
            </div>
          </div>
        </div>
      </OpticalCollapse>
    </section>
  );
}
