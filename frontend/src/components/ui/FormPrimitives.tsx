import {
  Children,
  Fragment,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check } from "lucide-react";
import { ApiError, openExternalUrl as apiOpenExternalUrl } from "../../api/client.js";
import { isTauriShell } from "../../lib/tauri.js";

/** Shared borderless solid tonal input classes (for raw inputs inside Optical prism shells). */
export const GAB_INPUT_CLASS =
  "optical-input h-8 w-full px-3 text-[13px]";
export const GAB_TEXTAREA_CLASS =
  "optical-input min-h-[72px] w-full px-3 py-2 text-[13px]";

/* ============================================================================
 * OpticalToggle & SwitchRow — Faithful wrappers over upstream `.optical-switch`
 * ============================================================================ */

export interface OpticalCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
}

/**
 * Custom Optical Lens checkbox backed by an accessible visually-hidden native
 * `<input type="checkbox">` so keyboard, label click, and testing queries work natively.
 */
export function OpticalCheckbox({
  checked,
  onChange,
  disabled = false,
  id,
  ariaLabel,
  className = "",
}: OpticalCheckboxProps) {
  return (
    <span
      className={`relative inline-flex shrink-0 items-center justify-center ${
        disabled ? "cursor-not-allowed" : "cursor-pointer"
      } ${className}`.trim()}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(event) => {
          if (!disabled) onChange(event.target.checked);
        }}
        className="gab-checkbox-input sr-only"
      />
      <span className="gab-checkbox-box" aria-hidden="true">
        <Check className="h-3 w-3 stroke-[2.75]" />
      </span>
    </span>
  );
}

export interface OpticalToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  className?: string;
}

/**
 * Upstream-faithful toggle switch wrapping `.optical-switch` (`role="switch"`).
 */
export function OpticalToggle({
  checked,
  onChange,
  disabled = false,
  id,
  ariaLabel,
  ariaLabelledBy,
  className = "",
}: OpticalToggleProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      className={[
        "optical-switch disabled:cursor-not-allowed disabled:opacity-50",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    />
  );
}

export interface SwitchRowProps {
  label: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/**
 * Borderless setting toggle row pairing a clickable label/description with `<OpticalToggle>`.
 */
export function SwitchRow({
  label,
  description,
  badge,
  checked,
  onChange,
  disabled = false,
  id,
  className = "",
}: SwitchRowProps) {
  const autoId = useId();
  const controlId = id ?? `switch-row-${autoId}`;
  const labelId = `${controlId}-label`;

  return (
    <div
      className={[
        "flex items-center justify-between gap-4 py-2",
        disabled ? "opacity-60" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <label
            id={labelId}
            htmlFor={controlId}
            className={
              disabled
                ? "cursor-not-allowed gab-type-row-title"
                : "cursor-pointer gab-type-row-title"
            }
          >
            {label}
          </label>
          {badge}
        </div>
        {description ? (
          <p className="mt-0.5 gab-type-desc">{description}</p>
        ) : null}
      </div>
      <OpticalToggle
        id={controlId}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        ariaLabelledBy={labelId}
      />
    </div>
  );
}

/* ============================================================================
 * Field — Label + optional action + control slot + hint/error
 * ============================================================================ */

export type FieldLayout = "stacked" | "inline";

export interface FieldProps {
  label?: ReactNode;
  htmlFor?: string;
  required?: boolean;
  action?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  /** "stacked" (default): label above control; "inline": canvas-blended label beside equal-height control. */
  layout?: FieldLayout;
  /** Optional width/alignment class applied to the label in inline layout (e.g. "sm:w-24"). */
  labelClassName?: string;
  children: ReactNode;
  className?: string;
}

/**
 * Consistent form field with label, control slot, hint, and accessible error message.
 * Supports vertical `"stacked"` (default) and canvas-blended horizontal `"inline"` layout.
 */
export function Field({
  label,
  htmlFor,
  required = false,
  action,
  hint,
  error,
  layout = "stacked",
  labelClassName = "",
  children,
  className = "",
}: FieldProps) {
  if (layout === "inline") {
    return (
      <div className={`space-y-1.5 ${className}`.trim()}>
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
          {label ? (
            <label
              htmlFor={htmlFor}
              className={[
                "gab-type-field-label shrink-0 select-none",
                labelClassName,
              ]
                .filter(Boolean)
                .join(" ")}
            >
              {label}
              {required ? (
                <span className="ml-0.5 text-status-danger" aria-hidden="true">
                  *
                </span>
              ) : null}
            </label>
          ) : null}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="min-w-0 flex-1">{children}</div>
            {action ? <div className="shrink-0">{action}</div> : null}
          </div>
        </div>

        {error ? (
          <p className="optical-field-error" role="alert">
            {error}
          </p>
        ) : hint ? (
          <p className="gab-type-desc">{hint}</p>
        ) : null}
      </div>
    );
  }

  return (
    <div className={`space-y-1.5 ${className}`.trim()}>
      {label || action ? (
        <div className="flex items-center justify-between gap-2">
          {label ? (
            <label
              htmlFor={htmlFor}
              className={["gab-type-label", labelClassName]
                .filter(Boolean)
                .join(" ")}
            >
              {label}
              {required ? (
                <span className="ml-0.5 text-status-danger" aria-hidden="true">
                  *
                </span>
              ) : null}
            </label>
          ) : (
            <span />
          )}
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      ) : null}

      <div>{children}</div>

      {error ? (
        <p className="optical-field-error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="gab-type-desc">{hint}</p>
      ) : null}
    </div>
  );
}

/* ============================================================================
 * SectionGroup — Borderless Optical Lens tonal hierarchy section
 * ============================================================================ */

export type SectionSurface = "none" | "surface-1" | "surface-2";

export interface SectionScopeProps {
  children: ReactNode;
  className?: string;
}

/**
 * Establishes an upstream `.optical-section-scope` CSS counter boundary so nested
 * `SectionGroup indexed` headers auto-number (`01 /`, `02 /`, …) and subheads
 * auto-number (`a.`, `b.`, `c.`) without hand-typed strings.
 */
export function SectionScope({ children, className = "" }: SectionScopeProps) {
  return (
    <div className={`optical-section-scope ${className}`.trim()}>
      {children}
    </div>
  );
}

export interface SectionGroupProps {
  /** Auto-increment and render `01 / Title` via CSS counter (`optical-section`) inside `.optical-section-scope`. */
  indexed?: boolean;
  /** Optional explicit two-digit override (prefer `indexed` for automatic CSS counter numbering). */
  index?: string;
  title?: ReactNode;
  eyebrow?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  surface?: SectionSurface;
  divider?: boolean;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}

const SURFACE_CLASSES: Record<SectionSurface, string> = {
  none: "",
  "surface-1": "rounded-opt-lg bg-surface-1 p-4",
  "surface-2": "rounded-opt-lg bg-surface-2 p-4",
};

/**
 * Borderless tonal section container that enforces Optical Lens visual hierarchy
 * without nested boxed borders. Prefer `indexed` inside `.optical-section-scope`
 * so `01 / TITLE` and nested `a. / b. / c.` subheads auto-number via CSS counters.
 */
export function SectionGroup({
  indexed = false,
  index,
  title,
  eyebrow,
  description,
  actions,
  surface = "none",
  divider = false,
  children,
  className = "",
  bodyClassName = "",
}: SectionGroupProps) {
  const autoIndexed = indexed && !index;
  const hasHeader = Boolean(autoIndexed || index || eyebrow || title || description || actions);

  return (
    <section
      className={[
        autoIndexed ? "optical-section" : "optical-subhead-scope",
        SURFACE_CLASSES[surface],
        divider ? "border-t border-divider pt-5" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {hasHeader ? (
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {autoIndexed ? (
              <h3 className="gab-type-eyebrow optical-section-eyebrow uppercase">
                {title ? <span>{title}</span> : null}
              </h3>
            ) : index ? (
              <h3 className="gab-type-eyebrow flex items-center gap-1.5 uppercase">
                <span className="gab-type-eyebrow-index" aria-hidden="true">
                  {index}
                </span>
                {title ? (
                  <>
                    <span className="opacity-50" aria-hidden="true">
                      /
                    </span>
                    <span>{title}</span>
                  </>
                ) : null}
              </h3>
            ) : (
              <>
                {eyebrow ? <div className="gab-eyebrow">{eyebrow}</div> : null}
                {title ? (
                  <h3
                    className={`${eyebrow ? "mt-0.5 " : ""}gab-type-section`}
                  >
                    {title}
                  </h3>
                ) : null}
              </>
            )}
            {description ? (
              <p className="mt-1 gab-type-desc">{description}</p>
            ) : null}
          </div>
          {actions ? (
            <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
          ) : null}
        </div>
      ) : null}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

export interface InlineSwitchFieldProps {
  label: string;
  description?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
  className?: string;
}

/**
 * Canvas-blended horizontal switch item aligned to the exact 32px control tier
 * of inline forms (transparent Z0 label + optional subtle description + right-aligned `OpticalToggle`).
 */
export function InlineSwitchField({
  label,
  description,
  checked,
  disabled = false,
  onChange,
  className = "",
}: InlineSwitchFieldProps) {
  const switchId = useId();
  return (
    <div
      className={[
        "flex min-w-0 items-center justify-between gap-4",
        description ? "min-h-8 py-0.5" : "h-8",
        disabled ? "opacity-55" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="min-w-0 flex-1">
        <label
          htmlFor={switchId}
          className={`gab-type-field-label block truncate select-none ${
            disabled ? "cursor-not-allowed" : "cursor-pointer"
          }`}
        >
          {label}
        </label>
        {description ? (
          <p className="mt-0.5 gab-type-desc">{description}</p>
        ) : null}
      </div>
      <OpticalToggle
        id={switchId}
        checked={checked}
        disabled={disabled}
        ariaLabel={label}
        onChange={onChange}
      />
    </div>
  );
}

export interface InlineSettingRowProps {
  label: string;
  description?: ReactNode;
  htmlFor?: string;
  control: ReactNode;
  disabled?: boolean;
  className?: string;
}

/**
 * Canvas-blended horizontal setting row (transparent Z0 label + optional subtle
 * description on the left, control on the right; zero dark slab or internal divider).
 */
export function InlineSettingRow({
  label,
  description,
  htmlFor,
  control,
  disabled = false,
  className = "",
}: InlineSettingRowProps) {
  return (
    <div
      className={[
        "flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4",
        disabled ? "opacity-55" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="min-w-0 flex-1">
        {htmlFor ? (
          <label
            htmlFor={htmlFor}
            className={`gab-type-field-label block truncate select-none ${
              disabled ? "cursor-not-allowed" : "cursor-pointer"
            }`}
          >
            {label}
          </label>
        ) : (
          <span className="gab-type-field-label block truncate">{label}</span>
        )}
        {description ? (
          <p className="mt-0.5 gab-type-desc">{description}</p>
        ) : null}
      </div>
      <div className="flex min-w-0 shrink-0 items-center gap-2 sm:justify-end">
        {control}
      </div>
    </div>
  );
}

/* ============================================================================
 * InlinePairGrid & InlinePairRow
 * SSOT 2-column horizontal inline option layout:
 * - Groups consecutive non-full-span children into 2-column pairs (`>=md`) and
 *   renders a short centered vertical hairline divider between left & right.
 * - Full-span children (`data-pair-full` or `col-span-2` in className) render
 *   as full-width rows without flipping parity or drawing stray dividers.
 * - Odd orphan items stay aligned to the left column half-width on `>=md`
 *   with zero trailing divider.
 * ============================================================================ */

function flattenPairChildren(nodes: ReactNode): ReactNode[] {
  const out: ReactNode[] = [];
  Children.toArray(nodes).forEach((child) => {
    if (isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment) {
      out.push(...flattenPairChildren(child.props.children));
    } else {
      out.push(child);
    }
  });
  return out;
}

function isFullSpanPairChild(node: ReactNode): boolean {
  if (!isValidElement<Record<string, unknown>>(node)) return false;
  const fullFlag = node.props["data-pair-full"];
  if (fullFlag === true || fullFlag === "true" || fullFlag === "") return true;
  const cls = node.props.className;
  return typeof cls === "string" && /\b(?:md:|sm:)?col-span-2\b/.test(cls);
}

export interface InlinePairRowProps {
  left: ReactNode;
  right?: ReactNode;
  className?: string;
}

/**
 * Explicit single horizontal pair row (`>=md` two-column with centered short
 * vertical divider when both `left` and `right` are present).
 */
export function InlinePairRow({
  left,
  right,
  className = "",
}: InlinePairRowProps) {
  const hasRight = right !== null && right !== undefined && right !== false;
  return (
    <div
      data-pair={hasRight ? "true" : "false"}
      className={["gab-pair-row", className].filter(Boolean).join(" ")}
    >
      <div className="min-w-0">{left}</div>
      {hasRight ? <div className="min-w-0">{right}</div> : null}
    </div>
  );
}

export interface InlinePairGridProps {
  children: ReactNode;
  density?: "tight" | "default" | "relaxed";
  className?: string;
}

type PairChunk =
  | { kind: "pair"; left: ReactNode; right: ReactNode; key: string }
  | { kind: "single"; left: ReactNode; key: string }
  | { kind: "full"; node: ReactNode; key: string };

/**
 * SSOT container for horizontal inline option/field pairs. Automatically pairs
 * visible non-full-span children into `.gab-pair-row[data-pair="true"]` rows
 * with a centered short vertical hairline divider (`>=md`), while isolating
 * full-span (`col-span-2` / `data-pair-full`) and trailing odd items cleanly.
 */
export function InlinePairGrid({
  children,
  density = "default",
  className = "",
}: InlinePairGridProps) {
  const flat = flattenPairChildren(children);
  const chunks: PairChunk[] = [];
  let pending: ReactNode | null = null;
  let pendingIdx = -1;

  flat.forEach((child, idx) => {
    if (isFullSpanPairChild(child)) {
      if (pending !== null) {
        chunks.push({ kind: "single", left: pending, key: `single-${pendingIdx}` });
        pending = null;
        pendingIdx = -1;
      }
      chunks.push({ kind: "full", node: child, key: `full-${idx}` });
      return;
    }
    if (pending !== null) {
      chunks.push({
        kind: "pair",
        left: pending,
        right: child,
        key: `pair-${pendingIdx}-${idx}`,
      });
      pending = null;
      pendingIdx = -1;
    } else {
      pending = child;
      pendingIdx = idx;
    }
  });

  if (pending !== null) {
    chunks.push({ kind: "single", left: pending, key: `single-${pendingIdx}` });
  }

  return (
    <div
      data-density={density}
      className={["gab-pair-grid", className].filter(Boolean).join(" ")}
    >
      {chunks.map((chunk) => {
        if (chunk.kind === "full") {
          return (
            <div key={chunk.key} className="min-w-0">
              {chunk.node}
            </div>
          );
        }
        if (chunk.kind === "single") {
          return (
            <div key={chunk.key} data-pair="false" className="gab-pair-row">
              <div className="min-w-0">{chunk.left}</div>
            </div>
          );
        }
        return (
          <div key={chunk.key} data-pair="true" className="gab-pair-row">
            <div className="min-w-0">{chunk.left}</div>
            <div className="min-w-0">{chunk.right}</div>
          </div>
        );
      })}
    </div>
  );
}

/* ============================================================================
 * SettingListCard / SettingRow / SettingSubRow / SettingSwitchRow
 * Structured grouped settings layout:
 * - Outer indexed eyebrow (`02 / 托盘与开机自启`) sits on canvas above the card.
 * - Unified rounded `surface-1` container with subtle `divide-y` between logical rows.
 * - Closely coupled parent + sub-rows live inside one SettingRow (`subRows`) with no divider.
 * ============================================================================ */

export interface SettingListCardProps {
  index?: string;
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  cardClassName?: string;
}

export function SettingListCard({
  index,
  title,
  description,
  actions,
  children,
  className = "",
  cardClassName = "",
}: SettingListCardProps) {
  const hasHeader = Boolean(index || title || description || actions);
  return (
    <section className={className}>
      {hasHeader ? (
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="min-w-0 flex-1">
            {index ? (
              <h3 className="gab-type-eyebrow flex items-center gap-1.5 uppercase">
                <span className="gab-type-eyebrow-index" aria-hidden="true">
                  {index}
                </span>
                {title ? (
                  <>
                    <span className="opacity-50" aria-hidden="true">
                      /
                    </span>
                    <span>{title}</span>
                  </>
                ) : null}
              </h3>
            ) : title ? (
              <h3 className="gab-type-eyebrow">{title}</h3>
            ) : null}
            {description ? (
              <p className="mt-1 gab-type-desc">{description}</p>
            ) : null}
          </div>
          {actions ? (
            <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
          ) : null}
        </div>
      ) : null}
      <div
        className={[
          "gab-setting-list flex flex-col gap-[2px] overflow-hidden rounded-opt-lg",
          cardClassName,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {children}
      </div>
    </section>
  );
}

export interface SettingRowGridProps {
  columns?: 2;
  children: ReactNode;
  className?: string;
}

/**
 * Side-by-side Split-Slab grid inside `SettingListCard`, preserving the exact
 * 2px canvas straight-cut separation both horizontally and vertically.
 */
export function SettingRowGrid({
  columns = 2,
  children,
  className = "",
}: SettingRowGridProps) {
  const colsClass = columns === 2 ? "md:grid-cols-2" : "md:grid-cols-2";
  return (
    <div
      className={["grid grid-cols-1 gap-[2px]", colsClass, className]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </div>
  );
}

export interface SettingRowProps {
  title: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  control?: ReactNode;
  subRows?: ReactNode;
  htmlFor?: string;
  labelId?: string;
  disabled?: boolean;
  className?: string;
  controlClassName?: string;
}

export function SettingRow({
  title,
  description,
  badge,
  control,
  subRows,
  htmlFor,
  labelId,
  disabled = false,
  className = "",
  controlClassName = "",
}: SettingRowProps) {
  return (
    <div
      className={[
        "gab-setting-slab flex flex-col justify-center px-4 py-3.5",
        subRows ? "space-y-3" : "",
        disabled ? "opacity-60" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 sm:flex-nowrap">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {htmlFor ? (
              <label
                id={labelId}
                htmlFor={htmlFor}
                className={`gab-type-row-title ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
              >
                {title}
              </label>
            ) : (
              <div id={labelId} className="gab-type-row-title">
                {title}
              </div>
            )}
            {badge}
          </div>
          {description ? (
            <p className="mt-0.5 gab-type-desc">{description}</p>
          ) : null}
        </div>
        {control ? (
          <div
            className={[
              "flex shrink-0 items-center justify-end gap-2",
              controlClassName,
            ]
              .filter(Boolean)
              .join(" ")}
          >
            {control}
          </div>
        ) : null}
      </div>
      {subRows ? <div className="space-y-2.5">{subRows}</div> : null}
    </div>
  );
}

export interface SettingSubRowProps {
  label: ReactNode;
  description?: ReactNode;
  control: ReactNode;
  htmlFor?: string;
  disabled?: boolean;
  className?: string;
}

export function SettingSubRow({
  label,
  description,
  control,
  htmlFor,
  disabled = false,
  className = "",
}: SettingSubRowProps) {
  return (
    <div
      className={[
        "flex flex-wrap items-center justify-between gap-x-6 gap-y-2 sm:flex-nowrap",
        disabled ? "opacity-60" : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <div className="min-w-0 flex-1">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="gab-type-label block">
            {label}
          </label>
        ) : (
          <div className="gab-type-label">{label}</div>
        )}
        {description ? (
          <p className="mt-0.5 gab-type-meta">{description}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">{control}</div>
    </div>
  );
}

export interface SettingSwitchRowProps {
  title: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  subRows?: ReactNode;
  className?: string;
}

export function SettingSwitchRow({
  title,
  description,
  badge,
  checked,
  onChange,
  disabled = false,
  id,
  subRows,
  className = "",
}: SettingSwitchRowProps) {
  const autoId = useId();
  const controlId = id ?? `setting-switch-${autoId}`;
  const labelId = `${controlId}-label`;

  return (
    <SettingRow
      title={title}
      description={description}
      badge={badge}
      htmlFor={controlId}
      labelId={labelId}
      disabled={disabled}
      subRows={subRows}
      className={className}
      control={
        <OpticalToggle
          id={controlId}
          checked={checked}
          onChange={onChange}
          disabled={disabled}
          ariaLabelledBy={labelId}
        />
      }
    />
  );
}

export interface SettingPresetOption {
  value: number;
  label: string;
}

export interface SettingPresetNumberControlProps {
  value: number;
  presets?: readonly SettingPresetOption[];
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  ariaLabel?: string;
  inputId?: string;
  inputWidthClassName?: string;
  onChange: (next: number) => void;
}

/**
 * Inline optional quick-preset chips + compact numeric pill input + optional unit suffix
 * (SSOT horizontal numeric control for Split-Slab settings rows).
 */
export function SettingPresetNumberControl({
  value,
  presets = [],
  unit,
  min,
  max,
  step = 1,
  disabled = false,
  ariaLabel,
  inputId,
  inputWidthClassName = "w-20",
  onChange,
}: SettingPresetNumberControlProps) {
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
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {presets.length > 0 ? (
        <div className="flex items-center gap-1">
          {presets.map((preset) => {
            const active = value === preset.value;
            return (
              <button
                key={preset.value}
                type="button"
                disabled={disabled}
                data-active={active ? "true" : "false"}
                onClick={() => {
                  setDraft(String(preset.value));
                  onChange(preset.value);
                }}
                className="gab-setting-preset-chip h-7 rounded-full px-2.5 gab-type-code cursor-pointer disabled:cursor-not-allowed"
              >
                {preset.label}
              </button>
            );
          })}
        </div>
      ) : null}
      <div className="flex items-center gap-1.5">
        <input
          id={inputId}
          type="number"
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          aria-label={ariaLabel}
          value={draft}
          onChange={(e) => {
            const raw = e.target.value;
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
          className={`optical-input h-8 ${inputWidthClassName} px-2.5 text-right gab-type-code text-ink-primary`}
        />
        {unit ? (
          <span className="gab-type-meta w-4 shrink-0 text-left">{unit}</span>
        ) : null}
      </div>
    </div>
  );
}

/* ============================================================================
 * Shared Helpers: describeError & openExternalUrl
 * ============================================================================ */

/**
 * Extracts a concise, human-readable message from an unknown thrown value.
 * Supports `ApiError`, standard `Error`, strings, and structured error records.
 */
export function describeError(err: unknown, fallback?: string): string {
  const defaultFallback = fallback ?? "操作失败";

  if (err instanceof ApiError) {
    const detail = err.message.trim();
    if (fallback) {
      return err.status > 0
        ? `${fallback} (${err.status}): ${detail || "请求异常"}`
        : `${fallback}: ${detail || "网络请求失败"}`;
    }
    if (detail) {
      return err.status > 0 ? `${detail} (${err.status})` : detail;
    }
    return err.status > 0 ? `请求失败 (${err.status})` : defaultFallback;
  }

  if (err instanceof Error) {
    const detail = err.message.trim();
    if (!detail) return defaultFallback;
    return fallback ? `${fallback}: ${detail}` : detail;
  }

  if (typeof err === "string") {
    const detail = err.trim();
    if (!detail) return defaultFallback;
    return fallback ? `${fallback}: ${detail}` : detail;
  }

  if (err && typeof err === "object") {
    const record = err as Record<string, unknown>;
    const candidate = record.detail ?? record.error ?? record.message;
    if (typeof candidate === "string" && candidate.trim()) {
      const detail = candidate.trim();
      return fallback ? `${fallback}: ${detail}` : detail;
    }
  }

  return defaultFallback;
}

/**
 * Opens an external URL reliably across both Tauri desktop shell and browsers:
 * 1. In Tauri desktop shell, dispatches to local backend `/api/system/open-url`
 *    (WebView2 `window.open` has no OS browser handler and `withGlobalTauri` is false).
 * 2. In standard browsers, calls `window.open(..., "_blank", "noopener,noreferrer")`
 *    and falls back to `/api/system/open-url` if popup-blocked.
 */
export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed || typeof window === "undefined") return;

  if (isTauriShell()) {
    try {
      const res = await apiOpenExternalUrl(trimmed);
      if (res && res.success !== false) {
        return;
      }
    } catch {
      // Fall through to window.open fallback.
    }
    window.open(trimmed, "_blank", "noopener,noreferrer");
    return;
  }

  const opened = window.open(trimmed, "_blank", "noopener,noreferrer");
  if (opened) return;

  try {
    await apiOpenExternalUrl(trimmed);
  } catch {
    // Nothing left to try when both popup and backend opener fail.
  }
}
