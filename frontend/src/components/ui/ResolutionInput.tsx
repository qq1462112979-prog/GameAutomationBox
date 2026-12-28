import { ChevronDown } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { PopoverShell } from "../overlay/PopoverShell.js";
import type { OpticalFieldSize, OpticalFieldSurface } from "./OpticalField.js";

export interface ResolutionPresetOption {
  /** Unique preset value key, e.g. "1920x1080", "1280x720@240", or "0x0". */
  value: string;
  /** Primary left-aligned display label (monospace/tabular). */
  label: string;
  /** Optional right-aligned muted description. */
  description?: string;
  /** Width in px (0 = unrestricted / unchanged). */
  width: number;
  /** Height in px (0 = unrestricted / unchanged). */
  height: number;
  /** Optional DPI value (0 = unchanged; used when DPI segment is enabled). */
  dpi?: number;
}

export interface ResolutionInputProps {
  /** Current width in px (0 = unrestricted / unchanged). */
  width: number;
  /** Current height in px (0 = unrestricted / unchanged). */
  height: number;
  /** Optional DPI value. Passing both `dpi` and `onDpiChange` enables the 3rd DPI segment. */
  dpi?: number;
  onWidthChange: (width: number) => void;
  onHeightChange: (height: number) => void;
  onDpiChange?: (dpi: number) => void;
  /** Optional resolution preset list rendered in a trigger-width-locked SSOT glass dropdown. */
  presets?: readonly ResolutionPresetOption[];
  /** Custom handler invoked when a preset is selected (lets callers batch-patch extra fields). */
  onSelectPreset?: (preset: ResolutionPresetOption) => void;
  /** Surface layer matching `OpticalInput` (`z2` on Z0/Z1, `z3` on Z2). */
  surface?: OpticalFieldSurface;
  /** Height tier matching `OpticalInput` & `OpticalSelect` (`sm` 28px / `md` 32px / `lg` 36px). */
  size?: OpticalFieldSize;
  disabled?: boolean;
  invalid?: boolean;
  widthId?: string;
  heightId?: string;
  dpiId?: string;
  widthLabel?: string;
  heightLabel?: string;
  dpiLabel?: string;
  widthPlaceholder?: string;
  heightPlaceholder?: string;
  dpiPlaceholder?: string;
  presetsAriaLabel?: string;
  className?: string;
}

const SHELL_SURFACE: Record<OpticalFieldSurface, string> = {
  z2: "bg-surface-2",
  z3: "bg-surface-3",
};

const SHELL_SIZE: Record<OpticalFieldSize, string> = {
  sm: "h-7",
  md: "h-8",
  lg: "h-9",
};

const INPUT_TEXT_SIZE: Record<OpticalFieldSize, string> = {
  sm: "text-xs",
  md: "text-xs",
  lg: "text-[13px]",
};

function parseNonNegativeInt(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * Unified SSOT resolution input (`宽 px | 高 px [| dpi] [| ▾]`).
 * - Combines width, height, and optional DPI numeric fields inside a single
 *   Optical Lens borderless input shell separated by crisp vertical hairlines.
 * - Optional preset menu uses `PopoverShell` (`matchAnchorWidth`), guaranteeing
 *   frosted glass surface, smooth 0.18s transitions, and strict 1:1 width parity.
 */
export function ResolutionInput({
  width,
  height,
  dpi,
  onWidthChange,
  onHeightChange,
  onDpiChange,
  presets,
  onSelectPreset,
  surface = "z2",
  size = "md",
  disabled = false,
  invalid = false,
  widthId,
  heightId,
  dpiId,
  widthLabel = "宽度",
  heightLabel = "高度",
  dpiLabel = "DPI",
  widthPlaceholder = "不限",
  heightPlaceholder = "不限",
  dpiPlaceholder = "不限",
  presetsAriaLabel = "选择分辨率预设",
  className = "",
}: ResolutionInputProps) {
  const hasDpi = dpi !== undefined && onDpiChange !== undefined;
  const presetList = useMemo(() => presets ?? [], [presets]);
  const hasPresets = presetList.length > 0;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const optionRefs = useRef<Array<HTMLDivElement | null>>([]);
  const listboxId = useId();

  const [menuOpen, setMenuOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const selectedIndex = useMemo(
    () =>
      presetList.findIndex(
        (preset) =>
          preset.width === width &&
          preset.height === height &&
          (!hasDpi || (preset.dpi ?? 0) === (dpi ?? 0))
      ),
    [presetList, width, height, hasDpi, dpi]
  );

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
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : presetList.length > 0 ? 0 : -1);
  }, [menuOpen, selectedIndex, presetList.length]);

  useEffect(() => {
    if (!menuOpen || activeIndex < 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [menuOpen, activeIndex]);

  const applyPreset = useCallback(
    (preset: ResolutionPresetOption) => {
      if (disabled) return;
      if (onSelectPreset) {
        onSelectPreset(preset);
      } else {
        onWidthChange(preset.width);
        onHeightChange(preset.height);
        if (hasDpi && onDpiChange) {
          onDpiChange(preset.dpi ?? 0);
        }
      }
      setMenuOpen(false);
      triggerRef.current?.focus();
    },
    [disabled, onSelectPreset, onWidthChange, onHeightChange, hasDpi, onDpiChange]
  );

  const handleTriggerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (disabled || !hasPresets) return;
      const count = presetList.length;
      if (count === 0) return;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (!menuOpen) {
          setMenuOpen(true);
        } else {
          setActiveIndex((prev) => (prev + 1) % count);
        }
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (!menuOpen) {
          setMenuOpen(true);
        } else {
          setActiveIndex((prev) => (prev <= 0 ? count - 1 : prev - 1));
        }
        return;
      }
      if (event.key === "Home" && menuOpen) {
        event.preventDefault();
        setActiveIndex(0);
        return;
      }
      if (event.key === "End" && menuOpen) {
        event.preventDefault();
        setActiveIndex(count - 1);
        return;
      }
      if ((event.key === "Enter" || event.key === " ") && menuOpen) {
        event.preventDefault();
        const target = presetList[activeIndex];
        if (target) applyPreset(target);
        return;
      }
      if (event.key === "Escape" && menuOpen) {
        event.preventDefault();
        event.stopPropagation();
        setMenuOpen(false);
      }
    },
    [disabled, hasPresets, presetList, menuOpen, activeIndex, applyPreset]
  );

  const inputBaseClass = [
    "h-full min-w-0 flex-1 bg-transparent pt-px font-mono optical-tabular text-ink-primary leading-[1.25] placeholder:font-sans placeholder:text-ink-subtle focus:outline-none disabled:cursor-not-allowed",
    INPUT_TEXT_SIZE[size],
  ].join(" ");

  return (
    <div
      ref={containerRef}
      data-invalid={invalid ? "true" : "false"}
      data-open={menuOpen ? "true" : "false"}
      className={[
        "gab-resolution-input optical-prism prism-hover prism-focus-within flex w-full items-center rounded-opt-md transition-colors duration-150",
        SHELL_SIZE[size],
        SHELL_SURFACE[surface],
        disabled ? "opacity-50" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {/* Width segment */}
      <div className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-3 pr-2.5">
        <span
          aria-hidden="true"
          className="shrink-0 select-none text-[11px] text-ink-subtle"
        >
          宽
        </span>
        <input
          id={widthId}
          type="number"
          min={0}
          step={1}
          inputMode="numeric"
          value={width > 0 ? width : ""}
          placeholder={widthPlaceholder}
          disabled={disabled}
          aria-label={widthLabel}
          aria-invalid={invalid || undefined}
          onChange={(event) => onWidthChange(parseNonNegativeInt(event.target.value))}
          className={inputBaseClass}
        />
        <span aria-hidden="true" className="gab-unit shrink-0">
          px
        </span>
      </div>

      {/* Height divider + segment */}
      <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-divider" />
      <div className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2.5">
        <span
          aria-hidden="true"
          className="shrink-0 select-none text-[11px] text-ink-subtle"
        >
          高
        </span>
        <input
          id={heightId}
          type="number"
          min={0}
          step={1}
          inputMode="numeric"
          value={height > 0 ? height : ""}
          placeholder={heightPlaceholder}
          disabled={disabled}
          aria-label={heightLabel}
          aria-invalid={invalid || undefined}
          onChange={(event) => onHeightChange(parseNonNegativeInt(event.target.value))}
          className={inputBaseClass}
        />
        <span aria-hidden="true" className="gab-unit shrink-0">
          px
        </span>
      </div>

      {/* Optional DPI divider + segment */}
      {hasDpi ? (
        <>
          <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-divider" />
          <div className="flex h-full min-w-0 flex-[0.82] items-center gap-1.5 px-2.5">
            <input
              id={dpiId}
              type="number"
              min={0}
              step={1}
              inputMode="numeric"
              value={dpi > 0 ? dpi : ""}
              placeholder={dpiPlaceholder}
              disabled={disabled}
              aria-label={dpiLabel}
              aria-invalid={invalid || undefined}
              onChange={(event) => onDpiChange(parseNonNegativeInt(event.target.value))}
              className={inputBaseClass}
            />
            <span aria-hidden="true" className="gab-unit shrink-0">
              dpi
            </span>
          </div>
        </>
      ) : null}

      {/* Optional Preset Dropdown Trigger */}
      {hasPresets ? (
        <>
          <span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-divider" />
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
            className="inline-flex h-full w-8 shrink-0 cursor-pointer items-center justify-center rounded-r-opt-md text-ink-muted transition-colors duration-150 hover:bg-surface-hover hover:text-ink-primary focus-visible:outline-none disabled:cursor-not-allowed"
          >
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform duration-150 ${
                menuOpen ? "rotate-180 text-ink-primary" : ""
              }`}
              aria-hidden="true"
            />
          </button>

          <PopoverShell
            open={menuOpen}
            onClose={() => setMenuOpen(false)}
            anchorRef={containerRef}
            matchAnchorWidth
            role="listbox"
            ariaLabel={presetsAriaLabel}
            className="p-1.5"
          >
            <div id={listboxId} className="space-y-0.5">
              {presetList.map((preset, index) => {
                const selected = index === selectedIndex;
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
                      "flex w-full cursor-pointer select-none items-center justify-between gap-3 rounded-opt-sm px-2.5 py-1.5 text-left text-xs transition-colors duration-100",
                      active || selected
                        ? "bg-accent-bg text-ink-primary"
                        : "text-ink-secondary hover:bg-surface-3 hover:text-ink-primary",
                      selected ? "font-medium" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <span className="min-w-0 truncate font-mono optical-tabular">
                      {preset.label}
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
          </PopoverShell>
        </>
      ) : null}
    </div>
  );
}

export default ResolutionInput;
