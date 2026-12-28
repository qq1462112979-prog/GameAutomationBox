import { useMemo } from "react";
import {
  OpticalSegmentedInput,
  type OpticalSegmentedInputPreset,
  type OpticalSegmentedInputSegment,
} from "../../optical/react/index.js";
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
  ariaLabel?: string;
  className?: string;
}

/**
 * Unified SSOT resolution input (`宽 px | 高 px [| dpi] [| ▾]`).
 * Thin GAB adapter over upstream `OpticalSegmentedInput`: preserves GAB's
 * Chinese labels, preset contract, and `gab-resolution-input` hook while
 * delegating all segment/popover/keyboard behavior to the vendored primitive.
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
  ariaLabel,
  className = "",
}: ResolutionInputProps) {
  const hasDpi = dpi !== undefined && onDpiChange !== undefined;
  const presetList = useMemo(() => presets ?? [], [presets]);

  const segments = useMemo<OpticalSegmentedInputSegment[]>(() => {
    const list: OpticalSegmentedInputSegment[] = [
      {
        key: "width",
        label: "宽",
        ariaLabel: widthLabel,
        value: width,
        onChange: onWidthChange,
        unit: "px",
        placeholder: widthPlaceholder,
        min: 0,
        step: 1,
        inputId: widthId,
      },
      {
        key: "height",
        label: "高",
        ariaLabel: heightLabel,
        value: height,
        onChange: onHeightChange,
        unit: "px",
        placeholder: heightPlaceholder,
        min: 0,
        step: 1,
        inputId: heightId,
      },
    ];
    if (hasDpi && dpi !== undefined && onDpiChange) {
      list.push({
        key: "dpi",
        ariaLabel: dpiLabel,
        value: dpi,
        onChange: onDpiChange,
        unit: "dpi",
        placeholder: dpiPlaceholder,
        min: 0,
        step: 1,
        flex: 0.82,
        inputId: dpiId,
      });
    }
    return list;
  }, [
    width,
    height,
    dpi,
    hasDpi,
    onWidthChange,
    onHeightChange,
    onDpiChange,
    widthLabel,
    heightLabel,
    dpiLabel,
    widthPlaceholder,
    heightPlaceholder,
    dpiPlaceholder,
    widthId,
    heightId,
    dpiId,
  ]);

  const mappedPresets = useMemo<OpticalSegmentedInputPreset[]>(
    () =>
      presetList.map((preset) => {
        const values: Record<string, number> = {
          width: preset.width,
          height: preset.height,
        };
        if (hasDpi) {
          values.dpi = preset.dpi ?? 0;
        }
        return {
          value: preset.value,
          label: preset.label,
          description: preset.description,
          values,
        };
      }),
    [presetList, hasDpi]
  );

  const handleSelectPreset = onSelectPreset
    ? (mapped: OpticalSegmentedInputPreset) => {
        const original = presetList.find(
          (preset) => preset.value === mapped.value
        );
        if (original) onSelectPreset(original);
      }
    : undefined;

  const rootClassName = [
    "gab-resolution-input",
    disabled ? "opacity-50" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <OpticalSegmentedInput
      segments={segments}
      presets={mappedPresets}
      onSelectPreset={handleSelectPreset}
      surface={surface}
      size={size}
      disabled={disabled}
      invalid={invalid}
      className={rootClassName}
      ariaLabel={ariaLabel}
      presetsAriaLabel={presetsAriaLabel}
    />
  );
}

export default ResolutionInput;
