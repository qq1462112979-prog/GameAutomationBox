import { useCallback, useMemo, type RefObject } from "react";
import type { CliInspectOption, ToolCliPreset } from "../../api/types.js";
import { OpticalSelect, type OpticalSelectOption } from "../../optical/react/index.js";

export interface CliArgsRecommendation {
  args: string;
  label: string;
  description?: string;
}

export interface CliArgsComboboxProps {
  id?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  value: string;
  disabled?: boolean;
  placeholder?: string;
  presets: readonly ToolCliPreset[];
  options: readonly CliInspectOption[];
  recommendedArg?: CliArgsRecommendation | null;
  isDiagnosticOption: (option: CliInspectOption) => boolean;
  resolveAliases: (option: CliInspectOption) => string[];
  hasOption: (raw: string, aliases: readonly string[]) => boolean;
  resolveDisplay: (option: CliInspectOption) => string;
  formatTooltip: (option: CliInspectOption, display: string) => string;
  computePresetPreview: (
    currentRaw: string,
    presetArgs: string
  ) => { next: string; preserved: string[] };
  onChange: (next: string) => void;
  onToggleOption: (option: CliInspectOption) => void;
  onSelectPreset: (preset: ToolCliPreset, label: string) => void;
  onSelectRecommended?: (args: string) => void;
}

/**
 * Editable CLI arguments combobox built directly on canonical upstream
 * `OpticalSelect` (`editable` mode):
 * - Shares the exact `.optical-popover.optical-prism.prism-hover` dropdown,
 *   strict trigger-width SSOT (`width === input width`), keyboard navigation,
 *   and single-column left-args / right-description option rows.
 * - Top `menuHeader`: multi-click `快捷参数开关` (stays open for rapid toggling).
 * - Bottom canonical listbox: `快捷预设` (left-aligned mono args, right-aligned
 *   description; applies preset preserving value flags and closes).
 */
export function CliArgsCombobox({
  id,
  inputRef,
  value,
  disabled = false,
  placeholder = "留空或填写脚本命令行参数",
  presets,
  options,
  recommendedArg = null,
  isDiagnosticOption,
  resolveAliases,
  hasOption,
  resolveDisplay,
  formatTooltip,
  computePresetPreview,
  onChange,
  onToggleOption,
  onSelectPreset,
  onSelectRecommended,
}: CliArgsComboboxProps) {
  const visibleOptions = useMemo(
    () =>
      options.filter((option) => {
        if (isDiagnosticOption(option)) return false;
        const aliases = resolveAliases(option);
        const flag = (option.flag || option.long || option.short || "").trim();
        return aliases.length > 0 && Boolean(flag);
      }),
    [options, isDiagnosticOption, resolveAliases]
  );

  const presetEntries = useMemo(
    () =>
      presets.map((preset, index) => {
        const presetArgs = preset.args ?? "";
        const label = preset.label || preset.name || `预设 ${index + 1}`;
        const desc = preset.desc || preset.description || presetArgs || label;
        return {
          key: `preset:${index}`,
          preset,
          presetArgs,
          label,
          desc,
        };
      }),
    [presets]
  );

  const recommendedValue = (recommendedArg?.args ?? "").trim();

  const selectOptions = useMemo<OpticalSelectOption<string>[]>(() => {
    const items: OpticalSelectOption<string>[] = [];
    if (recommendedValue) {
      items.push({
        value: "__recommended__",
        label: recommendedValue,
        description: recommendedArg?.label || "当前实例推荐参数",
        title:
          recommendedArg?.description ||
          `应用当前运行实例推荐参数：${recommendedValue}`,
      });
    }
    presetEntries.forEach((entry) => {
      items.push({
        value: entry.key,
        label: entry.presetArgs || "（无参数）",
        description: entry.label,
        title: `${entry.label} — ${entry.desc}`,
      });
    });
    return items;
  }, [presetEntries, recommendedArg, recommendedValue]);

  const isPresetSelected = useCallback(
    (option: OpticalSelectOption<string>, currentValue: string) => {
      if (option.value === "__recommended__") {
        return (
          Boolean(recommendedValue) &&
          currentValue.trim() === recommendedValue
        );
      }
      const entry = presetEntries.find((item) => item.key === option.value);
      if (!entry) return false;
      const { next: mergedPresetArgs } = computePresetPreview(
        currentValue,
        entry.presetArgs
      );
      const currentTrimmed = currentValue.trim();
      return (
        currentTrimmed === entry.presetArgs.trim() ||
        (Boolean(mergedPresetArgs) && currentTrimmed === mergedPresetArgs)
      );
    },
    [computePresetPreview, presetEntries, recommendedValue]
  );

  const handleSelectOption = useCallback(
    (optionValue: string) => {
      if (optionValue === "__recommended__") {
        if (!recommendedValue) return;
        if (onSelectRecommended) {
          onSelectRecommended(recommendedValue);
        } else {
          onChange(recommendedValue);
        }
        return;
      }
      const entry = presetEntries.find((item) => item.key === optionValue);
      if (!entry) return;
      onSelectPreset(entry.preset, entry.label);
    },
    [
      onChange,
      onSelectPreset,
      onSelectRecommended,
      presetEntries,
      recommendedValue,
    ]
  );

  const menuHeader =
    visibleOptions.length > 0 ? (
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <span className="gab-type-label text-ink-muted">快捷参数开关</span>
          <span className="gab-type-meta text-ink-subtle">可连续点选</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {visibleOptions.map((option, index) => {
            const aliases = resolveAliases(option);
            const flag = (
              option.flag ||
              option.long ||
              option.short ||
              ""
            ).trim();
            const active = hasOption(value, aliases);
            const display = resolveDisplay(option) || flag;
            const optionLabel = (option.label || option.desc || "").trim();
            const tooltip = formatTooltip(option, display);
            return (
              <button
                key={`${flag}-${index}`}
                type="button"
                title={tooltip}
                aria-pressed={active}
                disabled={disabled}
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
                onClick={() => onToggleOption(option)}
                className={`inline-flex h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors duration-150 focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)] disabled:cursor-not-allowed disabled:opacity-50 ${
                  active
                    ? "bg-accent-bg text-ink-primary"
                    : "bg-surface-2/80 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary"
                }`}
              >
                <span className="shrink-0 font-mono">{flag}</span>
                {optionLabel ? (
                  <span
                    className={`max-w-[140px] truncate font-normal ${
                      active ? "text-ink-primary/90" : "text-ink-muted"
                    }`}
                  >
                    {optionLabel}
                  </span>
                ) : null}
                {option.kind === "subcommand" ? (
                  <span className="text-[11px] text-ink-muted">子命令</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    ) : undefined;

  const menuListLabel =
    selectOptions.length > 0 ? (
      <span className="gab-type-label text-ink-muted">快捷预设</span>
    ) : undefined;

  return (
    <OpticalSelect<string>
      editable
      mono
      size="md"
      inputId={id}
      inputRef={inputRef}
      value={value}
      disabled={disabled}
      placeholder={placeholder}
      ariaLabel="命令行参数"
      options={selectOptions}
      onChange={handleSelectOption}
      onInputChange={onChange}
      isOptionSelected={isPresetSelected}
      menuHeader={menuHeader}
      menuListLabel={menuListLabel}
      menuEmptyText="暂无可用参数开关或快捷预设，可点击右侧「刷新参数表」探测"
      maxMenuHeight={360}
      className="min-w-0 flex-1"
      triggerClassName="w-full"
    />
  );
}
