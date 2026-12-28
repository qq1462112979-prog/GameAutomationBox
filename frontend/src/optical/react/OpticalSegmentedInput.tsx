'use client';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { OpticalPopover } from './OpticalPopover.js';
import type { OpticalFieldSize, OpticalFieldSurface } from './OpticalInput.js';

export interface OpticalSegmentedInputSegment {
  /** Stable key used for React keys and preset value lookup. */
  key: string;
  /** Optional visible inline prefix label (e.g. "W" / "宽"). */
  label?: ReactNode;
  /** Accessible label for the segment input. */
  ariaLabel: string;
  /** Current numeric value (0 is treated as unset when `zeroPlaceholder !== false`). */
  value: number;
  onChange: (value: number) => void;
  /** Optional trailing unit label (e.g. "px" / "dpi" / "%"). */
  unit?: string;
  placeholder?: string;
  /**
   * Placeholder used when the value is 0 / unset. Pass a custom string to display
   * that text while empty, `false` to render literal `0`, or omit/true to fall back
   * to `placeholder`.
   */
  zeroPlaceholder?: boolean | string;
  min?: number;
  max?: number;
  step?: number;
  /** Flex grow factor within the segmented bar (default 1). */
  flex?: number;
  inputId?: string;
  name?: string;
  disabled?: boolean;
  /** Native input type (default `"number"`). Use `"text"` together with `parse` for custom formats. */
  type?: 'number' | 'text';
  inputMode?: 'numeric' | 'decimal' | 'text' | 'tel';
  /** Custom parser from raw input text to numeric value. */
  parse?: (raw: string) => number;
  /** Custom formatter from numeric value to display string. */
  format?: (value: number) => string;
}

export interface OpticalSegmentedInputPreset {
  /** Unique preset key. */
  value: string;
  /** Primary left-aligned monospace label. */
  label: string;
  /** Optional right-aligned muted description. */
  description?: string;
  /** Numeric segment values keyed by `OpticalSegmentedInputSegment.key`. */
  values: Record<string, number>;
}

export interface OpticalSegmentedInputProps {
  /** Ordered segment descriptors rendered inside one hairline-divided bar. */
  segments: readonly OpticalSegmentedInputSegment[];
  /** Optional presets rendered in an anchored, trigger-width-locked glass popover. */
  presets?: readonly OpticalSegmentedInputPreset[];
  /**
   * Optional custom preset apply handler. When omitted, each segment whose `key`
   * exists in `preset.values` receives `onChange(value)`.
   */
  onSelectPreset?: (preset: OpticalSegmentedInputPreset) => void;
  /** `z2` (default) on Z0/Z1 surfaces; `z3` on Z2 subpanels. */
  surface?: OpticalFieldSurface;
  /** Height tier: `sm` 28px / `md` 32px (default) / `lg` 36px. */
  size?: OpticalFieldSize;
  disabled?: boolean;
  invalid?: boolean;
  className?: string;
  ariaLabel?: string;
  presetsAriaLabel?: string;
  /** Optional custom equality for active-preset detection. */
  isPresetEqual?: (currentValue: number, presetValue: number) => boolean;
}

function clampSegmentValue(
  value: number,
  segment: OpticalSegmentedInputSegment
): number {
  let next = value;
  if (typeof segment.min === 'number') next = Math.max(segment.min, next);
  if (typeof segment.max === 'number') next = Math.min(segment.max, next);
  const step = segment.step ?? 1;
  if (Number.isInteger(step)) next = Math.trunc(next);
  return next;
}

function parseSegmentNumber(
  raw: string,
  segment: OpticalSegmentedInputSegment
): number {
  if (segment.parse) {
    const custom = segment.parse(raw);
    if (!Number.isFinite(custom)) return 0;
    return clampSegmentValue(custom, segment);
  }
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const parsed = Number.parseFloat(trimmed);
  if (!Number.isFinite(parsed)) return 0;
  return clampSegmentValue(parsed, segment);
}

function formatSegmentDisplay(segment: OpticalSegmentedInputSegment): string {
  const zeroUnset = segment.value === 0 && segment.zeroPlaceholder !== false;
  if (zeroUnset) return '';
  if (segment.format) return segment.format(segment.value);
  return String(segment.value);
}

function resolveSegmentPlaceholder(
  segment: OpticalSegmentedInputSegment
): string {
  if (segment.value === 0 && segment.zeroPlaceholder !== false) {
    if (typeof segment.zeroPlaceholder === 'string') {
      return segment.zeroPlaceholder;
    }
    return segment.placeholder ?? '';
  }
  return segment.placeholder ?? '';
}

const INPUT_TEXT_SIZE: Record<OpticalFieldSize, string> = {
  sm: 'text-[11px]',
  md: 'text-xs',
  lg: 'text-[13px]',
};

const CONTAINER_SIZE_CLASS: Record<OpticalFieldSize, string> = {
  sm: 'optical-segmented-input-sm',
  md: '',
  lg: 'optical-segmented-input-lg',
};

/**
 * Generalized Optical Lens single-bar hairline-divided segment input.
 *
 * Supports arbitrary numeric/text segments (e.g. 2-segment W×H, 3-segment W×H+DPI,
 * or custom formatted fields) with per-segment `unit`, `placeholder`, `min`, `max`,
 * and `zeroPlaceholder`, plus an optional integrated preset dropdown rendered in the
 * SSOT frosted-glass `OpticalPopover` with strict trigger-width parity and full
 * Arrow/Home/End/Enter/Escape keyboard navigation.
 */
export function OpticalSegmentedInput({
  segments,
  presets,
  onSelectPreset,
  surface = 'z2',
  size = 'md',
  disabled = false,
  invalid = false,
  className = '',
  ariaLabel,
  presetsAriaLabel = 'Choose preset',
  isPresetEqual,
}: OpticalSegmentedInputProps) {
  const presetList = useMemo(() => presets ?? [], [presets]);
  const hasPresets = presetList.length > 0;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLDivElement | null>>([]);
  const listboxId = useId();

  const [menuOpen, setMenuOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const selectedPresetIndex = useMemo(() => {
    if (presetList.length === 0) return -1;
    return presetList.findIndex((preset) => {
      let matched = false;
      for (const segment of segments) {
        const expected = preset.values[segment.key];
        if (expected === undefined) continue;
        matched = true;
        const equal = isPresetEqual
          ? isPresetEqual(segment.value, expected)
          : segment.value === expected;
        if (!equal) return false;
      }
      return matched;
    });
  }, [presetList, segments, isPresetEqual]);

  useEffect(() => {
    if (disabled && menuOpen) {
      setMenuOpen(false);
    }
  }, [disabled, menuOpen]);

  useEffect(() => {
    if (!menuOpen) {
      setActiveIndex(-1);
      return;
    }
    setActiveIndex(
      selectedPresetIndex >= 0
        ? selectedPresetIndex
        : presetList.length > 0
          ? 0
          : -1
    );
  }, [menuOpen, selectedPresetIndex, presetList.length]);

  useEffect(() => {
    if (!menuOpen || activeIndex < 0) return;
    const node = optionRefs.current[activeIndex];
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [menuOpen, activeIndex]);

  const applyPreset = useCallback(
    (preset: OpticalSegmentedInputPreset) => {
      if (disabled) return;
      if (onSelectPreset) {
        onSelectPreset(preset);
      } else {
        for (const segment of segments) {
          const next = preset.values[segment.key];
          if (next === undefined) continue;
          if (segment.disabled) continue;
          segment.onChange(next);
        }
      }
      setMenuOpen(false);
      triggerRef.current?.focus();
    },
    [disabled, onSelectPreset, segments]
  );

  const handleTriggerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (disabled || !hasPresets) return;
      const count = presetList.length;
      if (count === 0) return;

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (!menuOpen) {
          setMenuOpen(true);
        } else {
          setActiveIndex((prev) => (prev + 1) % count);
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (!menuOpen) {
          setMenuOpen(true);
        } else {
          setActiveIndex((prev) => (prev <= 0 ? count - 1 : prev - 1));
        }
        return;
      }
      if (event.key === 'Home' && menuOpen) {
        event.preventDefault();
        setActiveIndex(0);
        return;
      }
      if (event.key === 'End' && menuOpen) {
        event.preventDefault();
        setActiveIndex(count - 1);
        return;
      }
      if ((event.key === 'Enter' || event.key === ' ') && menuOpen) {
        event.preventDefault();
        const target = presetList[activeIndex];
        if (target) applyPreset(target);
        return;
      }
      if (event.key === 'Escape' && menuOpen) {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
      }
    },
    [disabled, hasPresets, presetList, menuOpen, activeIndex, applyPreset]
  );

  const containerClasses = [
    'optical-segmented-input optical-prism prism-hover prism-focus-within',
    CONTAINER_SIZE_CLASS[size],
    surface === 'z3' ? 'bg-surface-3' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={containerRef}
      role={ariaLabel ? 'group' : undefined}
      aria-label={ariaLabel}
      data-size={size}
      data-surface={surface}
      data-invalid={invalid ? 'true' : 'false'}
      data-open={menuOpen ? 'true' : 'false'}
      className={containerClasses}
    >
      {segments.map((segment) => {
        const isDisabled = disabled || segment.disabled === true;
        const inputType = segment.type ?? 'number';
        return (
          <div
            key={segment.key}
            className="optical-segmented-input-segment flex min-w-0 items-center gap-1.5"
            style={{ flex: `${segment.flex ?? 1} 1 0%` }}
          >
            {segment.label !== null &&
            segment.label !== undefined &&
            segment.label !== false ? (
              <span
                aria-hidden="true"
                className="shrink-0 select-none text-[11px] text-ink-subtle"
              >
                {segment.label}
              </span>
            ) : null}
            <input
              id={segment.inputId}
              name={segment.name}
              type={inputType}
              {...(inputType === 'number'
                ? {
                    min: segment.min,
                    max: segment.max,
                    step: segment.step ?? 1,
                  }
                : {})}
              inputMode={
                segment.inputMode ??
                (inputType === 'text' ? 'text' : 'numeric')
              }
              value={formatSegmentDisplay(segment)}
              placeholder={resolveSegmentPlaceholder(segment)}
              disabled={isDisabled}
              aria-label={segment.ariaLabel}
              aria-invalid={invalid || undefined}
              onChange={(event) => {
                const next = parseSegmentNumber(event.target.value, segment);
                segment.onChange(next);
              }}
              className={[
                'h-full min-w-0 flex-1 border-0 bg-transparent p-0 font-mono optical-tabular text-ink-primary outline-none placeholder:font-sans placeholder:text-ink-subtle focus:outline-none disabled:cursor-not-allowed disabled:opacity-45',
                INPUT_TEXT_SIZE[size],
              ].join(' ')}
            />
            {segment.unit ? (
              <span
                aria-hidden="true"
                className="shrink-0 select-none font-sans text-[11px] text-ink-muted"
              >
                {segment.unit}
              </span>
            ) : null}
          </div>
        );
      })}

      {hasPresets ? (
        <>
          <button
            ref={triggerRef}
            type="button"
            disabled={disabled}
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? listboxId : undefined}
            aria-label={presetsAriaLabel}
            title={presetsAriaLabel}
            onClick={() => {
              if (!disabled) setMenuOpen((prev) => !prev);
            }}
            onKeyDown={handleTriggerKeyDown}
            className="optical-segmented-input-trigger justify-center"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className={`h-3.5 w-3.5 transition-transform duration-150 ${
                menuOpen ? 'rotate-180 text-ink-primary' : ''
              }`}
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>

          <OpticalPopover
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            anchorRef={containerRef}
            matchTriggerWidth
            role="listbox"
            ariaLabel={presetsAriaLabel}
            className="p-1.5"
          >
            <div id={listboxId} className="space-y-0.5">
              {presetList.map((preset, index) => {
                const selected = index === selectedPresetIndex;
                const active = index === activeIndex;
                return (
                  <div
                    key={preset.value}
                    ref={(node) => {
                      optionRefs.current[index] = node;
                    }}
                    role="option"
                    aria-selected={selected}
                    title={preset.description ?? preset.label}
                    onMouseEnter={() => setActiveIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => applyPreset(preset)}
                    className={[
                      'flex w-full cursor-pointer select-none items-center justify-between gap-3 rounded-opt-sm px-2.5 py-1.5 text-left text-xs transition-colors duration-100',
                      active || selected
                        ? 'bg-accent-bg text-ink-primary'
                        : 'text-ink-secondary hover:bg-surface-3 hover:text-ink-primary',
                      selected ? 'font-medium' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-accent-fg"
                      >
                        {selected ? (
                          <svg
                            width="12"
                            height="12"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.75"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            className="h-3 w-3"
                          >
                            <path d="m5 12 4.5 4.5L19 7" />
                          </svg>
                        ) : null}
                      </span>
                      <span className="min-w-0 truncate font-mono optical-tabular">
                        {preset.label}
                      </span>
                    </span>
                    {preset.description ? (
                      <span className="max-w-[52%] shrink-0 truncate text-right font-sans text-[11.5px] font-normal text-ink-muted">
                        {preset.description}
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </OpticalPopover>
        </>
      ) : null}

    </div>
  );
}

export default OpticalSegmentedInput;
