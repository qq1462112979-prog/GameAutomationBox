'use client';

import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { OpticalCollapse } from './OpticalCollapse.js';

/* ============================================================================
 * Section Scope & Auto-Indexed Section Groups (`01 /` + `a.` subheads)
 * ============================================================================ */

export interface OpticalSectionScopeProps {
  children: ReactNode;
  className?: string;
  id?: string;
}

/**
 * Establishes an `.optical-section-scope` CSS counter boundary so nested
 * `OpticalSectionGroup` headers auto-number (`01 /`, `02 /`, …) and subhead
 * groups auto-letter (`a.`, `b.`, `c.`) without hand-typed strings.
 */
export function OpticalSectionScope({
  children,
  className = '',
  id,
}: OpticalSectionScopeProps) {
  return (
    <div
      id={id}
      className={['optical-section-scope', className].filter(Boolean).join(' ')}
    >
      {children}
    </div>
  );
}

export type OpticalSectionSurface = 'none' | 'surface-1' | 'surface-2';

export interface OpticalSectionGroupProps {
  title?: ReactNode;
  eyebrow?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  id?: string;
  /** Auto-number via upstream CSS counters (`01 /` for sections, `a.` for subheads). Default `true`. */
  indexed?: boolean;
  /** Render as a lettered `a.` subhead inside the enclosing numbered section instead of a major numbered section. */
  subhead?: boolean;
  /** Optional explicit index override (e.g. `"01"`), bypassing the CSS auto counter. */
  index?: string;
  /** Enable measured-height disclosure animation via `OpticalCollapse`. */
  collapsible?: boolean;
  /** Initial open state in uncontrolled collapsible mode (default `true`). */
  defaultOpen?: boolean;
  /** Controlled open state for collapsible mode. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Render a top hairline divider above the section. */
  divider?: boolean;
  surface?: OpticalSectionSurface;
  /** Heading tag level (defaults to `2` for sections and `3` for subheads). */
  level?: 2 | 3 | 4;
  children: ReactNode;
  className?: string;
  headerClassName?: string;
  bodyClassName?: string;
}

const SECTION_SURFACE_CLASS: Record<OpticalSectionSurface, string> = {
  none: '',
  'surface-1': 'rounded-opt-lg bg-surface-1 p-4',
  'surface-2': 'rounded-opt-lg bg-surface-2 p-4',
};

export function OpticalSectionGroup({
  title,
  eyebrow,
  description,
  actions,
  id,
  indexed = true,
  subhead = false,
  index,
  collapsible = false,
  defaultOpen = true,
  open,
  onOpenChange,
  divider = false,
  surface = 'none',
  level,
  children,
  className = '',
  headerClassName = '',
  bodyClassName = '',
}: OpticalSectionGroupProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : internalOpen;
  const contentId = useId();

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange]
  );

  const toggle = useCallback(() => setOpen(!isOpen), [isOpen, setOpen]);

  const autoIndex = indexed && !index;
  const resolvedLevel = level ?? (subhead ? 3 : 2);
  const Heading =
    resolvedLevel === 2 ? 'h2' : resolvedLevel === 3 ? 'h3' : 'h4';

  const counterClass = subhead
    ? ''
    : autoIndex
      ? 'optical-section'
      : 'optical-subhead-scope';

  const hasHeadingContent =
    title !== null && title !== undefined && title !== false;
  const hasHeader = Boolean(hasHeadingContent || eyebrow || description || actions);

  let headingNode: ReactNode = null;
  if (subhead) {
    const subheadClass = autoIndex
      ? 'optical-subhead'
      : 'optical-subhead optical-subhead-plain';
    headingNode = hasHeadingContent || index ? (
      <Heading className={subheadClass}>
        {!autoIndex && index ? (
          <span className="optical-type-eyebrow-index" aria-hidden="true">
            {index}
          </span>
        ) : null}
        {title}
      </Heading>
    ) : null;
  } else if (autoIndex) {
    headingNode = hasHeadingContent ? (
      <Heading className="optical-section-eyebrow optical-type-eyebrow uppercase">
        {title}
      </Heading>
    ) : null;
  } else if (index) {
    headingNode = (
      <Heading className="optical-type-eyebrow flex items-center gap-1.5 uppercase">
        <span className="optical-type-eyebrow-index" aria-hidden="true">
          {index}
        </span>
        {hasHeadingContent ? (
          <>
            <span className="opacity-50" aria-hidden="true">
              /
            </span>
            <span>{title}</span>
          </>
        ) : null}
      </Heading>
    );
  } else if (hasHeadingContent) {
    headingNode = (
      <Heading className="optical-type-section">{title}</Heading>
    );
  }

  const bodyClasses = [
    hasHeader ? 'pt-3' : '',
    bodyClassName,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section
      id={id}
      className={[
        counterClass,
        SECTION_SURFACE_CLASS[surface],
        divider ? 'border-t border-divider pt-5' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {hasHeader ? (
        <div
          className={[
            'optical-section-header flex flex-wrap items-start justify-between gap-2',
            headerClassName,
          ]
            .filter(Boolean)
            .join(' ')}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            {collapsible ? (
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={contentId}
                aria-label={isOpen ? 'Collapse section' : 'Expand section'}
                onClick={toggle}
                className="mt-0.5 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-opt-sm text-ink-muted transition-colors duration-150 hover:bg-surface-hover hover:text-ink-primary focus-visible:outline-1.5 focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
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
                  className={`h-3.5 w-3.5 transition-transform duration-200 ${
                    isOpen ? 'rotate-180' : ''
                  }`}
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            ) : null}
            <div className="min-w-0 flex-1">
              {eyebrow ? (
                <div className="optical-type-caption mb-0.5 uppercase">
                  {eyebrow}
                </div>
              ) : null}
              {headingNode}
              {description ? (
                <p className="optical-type-caption mt-1">{description}</p>
              ) : null}
            </div>
          </div>
          {actions ? (
            <div className="flex shrink-0 items-center gap-1.5">
              {actions}
            </div>
          ) : null}
        </div>
      ) : null}

      {collapsible ? (
        <OpticalCollapse open={isOpen}>
          <div id={contentId} className={bodyClasses}>
            {children}
          </div>
        </OpticalCollapse>
      ) : (
        <div id={contentId} className={bodyClasses}>
          {children}
        </div>
      )}
    </section>
  );
}

/* ============================================================================
 * Form Field — Stacked / Inline Label + Control + Zero-CLS Hint / Error
 * ============================================================================ */

export type OpticalFormFieldLayout = 'stacked' | 'inline';

export interface OpticalFormFieldProps {
  label?: ReactNode;
  htmlFor?: string;
  required?: boolean;
  hint?: ReactNode;
  error?: ReactNode;
  layout?: OpticalFormFieldLayout;
  /** Break out of an enclosing `OpticalPairGrid` into a full-width row. */
  fullSpan?: boolean;
  actions?: ReactNode;
  labelClassName?: string;
  children: ReactNode;
  className?: string;
  id?: string;
}

export function OpticalFormField({
  label,
  htmlFor,
  required = false,
  hint,
  error,
  layout = 'stacked',
  fullSpan = false,
  actions,
  labelClassName = '',
  children,
  className = '',
  id,
}: OpticalFormFieldProps) {
  const hasLabel = label !== null && label !== undefined && label !== false;
  const labelNode = hasLabel ? (
    <label
      htmlFor={htmlFor}
      className={['optical-type-label select-none', labelClassName]
        .filter(Boolean)
        .join(' ')}
    >
      {label}
      {required ? (
        <span className="ml-0.5 text-status-danger" aria-hidden="true">
          *
        </span>
      ) : null}
    </label>
  ) : null;

  const messageNode = error ? (
    <p className="optical-field-error" role="alert">
      {error}
    </p>
  ) : hint ? (
    <p className="optical-type-caption">{hint}</p>
  ) : null;

  const rootClassName = [
    'min-w-0',
    fullSpan ? 'optical-pair-full' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      id={id}
      data-full-span={fullSpan ? 'true' : undefined}
      className={rootClassName}
    >
      {layout === 'inline' ? (
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
          {labelNode}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="min-w-0 flex-1">{children}</div>
            {actions ? <div className="shrink-0">{actions}</div> : null}
          </div>
        </div>
      ) : (
        <>
          {labelNode || actions ? (
            <div className="mb-1.5 flex items-center justify-between gap-2">
              {labelNode ?? <span />}
              {actions ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  {actions}
                </div>
              ) : null}
            </div>
          ) : null}
          <div className="min-w-0">{children}</div>
        </>
      )}

      <OpticalCollapse
        open={Boolean(messageNode)}
        contentKey={error ? 'error' : hint ? 'hint' : 'none'}
      >
        <div className="pt-1.5">{messageNode}</div>
      </OpticalCollapse>
    </div>
  );
}

/* ============================================================================
 * Inline Switch & Custom Checkbox
 * ============================================================================ */

export interface OpticalInlineSwitchProps {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
}

export function OpticalInlineSwitch({
  label,
  hint,
  checked,
  onChange,
  disabled = false,
  id,
  className = '',
}: OpticalInlineSwitchProps) {
  const autoId = useId();
  const controlId = id ?? `optical-inline-switch-${autoId}`;
  const labelId = `${controlId}-label`;

  return (
    <div
      className={[
        'optical-switch-row',
        disabled ? 'opacity-60' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="min-w-0 flex-1">
        <label
          id={labelId}
          htmlFor={controlId}
          className={`optical-switch-row-title block select-none ${
            disabled ? 'cursor-not-allowed' : 'cursor-pointer'
          }`}
        >
          {label}
        </label>
        {hint ? (
          <p className="optical-switch-row-desc mt-0.5">{hint}</p>
        ) : null}
      </div>
      <button
        id={controlId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={() => {
          if (!disabled) onChange(!checked);
        }}
        className="optical-switch border-0 p-0 disabled:cursor-not-allowed disabled:opacity-50"
      />
    </div>
  );
}

export interface OpticalCheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  disabled?: boolean;
  indeterminate?: boolean;
  id?: string;
  className?: string;
  ariaLabel?: string;
}

export function OpticalCheckbox({
  checked,
  onChange,
  label,
  disabled = false,
  indeterminate = false,
  id,
  className = '',
  ariaLabel,
}: OpticalCheckboxProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.indeterminate = Boolean(indeterminate);
    }
  }, [indeterminate]);

  const hasLabel = label !== null && label !== undefined && label !== false;

  return (
    <label
      className={[
        'optical-checkbox',
        disabled ? 'cursor-not-allowed opacity-60' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <input
        ref={inputRef}
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-checked={indeterminate ? 'mixed' : undefined}
        onChange={(event) => {
          if (!disabled) onChange(event.target.checked);
        }}
        className="optical-checkbox-input"
      />
      <span
        className={[
          'optical-checkbox-box',
          indeterminate
            ? 'bg-[var(--opt-btn-primary-bg)] text-[var(--opt-btn-primary-fg)]'
            : '',
        ]
          .filter(Boolean)
          .join(' ')}
        aria-hidden="true"
      >
        {indeterminate ? (
          <svg
            width="10"
            height="10"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            aria-hidden="true"
            className="h-2.5 w-2.5"
          >
            <path d="M2.5 6h7" />
          </svg>
        ) : (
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
        )}
      </span>
      {hasLabel ? <span className="select-none">{label}</span> : null}
    </label>
  );
}

/* ============================================================================
 * SSOT 2-Column Inline Pair Grid (Center Vertical Hairline + Full-Span Rows)
 * ============================================================================ */

function flattenPairChildren(nodes: ReactNode): ReactNode[] {
  const out: ReactNode[] = [];
  Children.toArray(nodes).forEach((child) => {
    if (
      isValidElement<{ children?: ReactNode }>(child) &&
      child.type === Fragment
    ) {
      out.push(...flattenPairChildren(child.props.children));
    } else {
      out.push(child);
    }
  });
  return out;
}

function isFullSpanPairChild(node: ReactNode): boolean {
  if (!isValidElement<Record<string, unknown>>(node)) return false;
  if (node.type === OpticalPairRow) return true;
  const fullFlag = node.props['data-full-span'];
  if (fullFlag === true || fullFlag === 'true' || fullFlag === '') return true;
  if (node.props['data-span'] === 'full') return true;
  const cls = node.props.className;
  return (
    typeof cls === 'string' &&
    /\b(?:optical-pair-full|(?:(?:md|sm):)?col-span-2)\b/.test(cls)
  );
}

export interface OpticalPairRowProps {
  left?: ReactNode;
  right?: ReactNode;
  children?: ReactNode;
  /** Render the row as a full-width breakout without a center divider. */
  fullSpan?: boolean;
  className?: string;
}

/**
 * Explicit single horizontal pair row (`>=md` two-column with centered short
 * vertical hairline divider when both `left` and `right` are present).
 */
export function OpticalPairRow({
  left,
  right,
  children,
  fullSpan = false,
  className = '',
}: OpticalPairRowProps) {
  if (children !== undefined) {
    return (
      <div
        data-pair="false"
        className={[
          'optical-pair-row',
          fullSpan ? 'optical-pair-full' : '',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
      >
        {children}
      </div>
    );
  }

  const hasRight = right !== null && right !== undefined && right !== false;

  if (fullSpan) {
    return (
      <div
        data-pair="false"
        className={['optical-pair-row optical-pair-full', className]
          .filter(Boolean)
          .join(' ')}
      >
        <div className="min-w-0">
          {left}
          {hasRight ? right : null}
        </div>
      </div>
    );
  }

  return (
    <div
      data-pair={hasRight ? 'true' : 'false'}
      className={['optical-pair-row', className].filter(Boolean).join(' ')}
    >
      <div className="min-w-0">{left}</div>
      {hasRight ? <div className="min-w-0">{right}</div> : null}
    </div>
  );
}

export interface OpticalPairGridProps {
  children: ReactNode;
  density?: 'tight' | 'default' | 'relaxed';
  className?: string;
  id?: string;
}

type PairChunk =
  | { kind: 'pair'; left: ReactNode; right: ReactNode; key: string }
  | { kind: 'single'; left: ReactNode; key: string }
  | { kind: 'full'; node: ReactNode; key: string };

/**
 * SSOT container for horizontal inline option/field pairs. Automatically pairs
 * visible non-full-span children into `.optical-pair-row[data-pair="true"]`
 * rows with a centered short vertical hairline divider (`>=md`), while
 * isolating full-span (`fullSpan` / `data-full-span` / `data-span="full"` /
 * `optical-pair-full` / `col-span-2`) children into full-width rows.
 */
export function OpticalPairGrid({
  children,
  density = 'default',
  className = '',
  id,
}: OpticalPairGridProps) {
  const flat = flattenPairChildren(children);
  const chunks: PairChunk[] = [];
  let pending: ReactNode | null = null;
  let pendingIdx = -1;

  flat.forEach((child, idx) => {
    if (isFullSpanPairChild(child)) {
      if (pending !== null) {
        chunks.push({
          kind: 'single',
          left: pending,
          key: `single-${pendingIdx}`,
        });
        pending = null;
        pendingIdx = -1;
      }
      chunks.push({ kind: 'full', node: child, key: `full-${idx}` });
      return;
    }
    if (pending !== null) {
      chunks.push({
        kind: 'pair',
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
    chunks.push({ kind: 'single', left: pending, key: `single-${pendingIdx}` });
  }

  return (
    <div
      id={id}
      data-density={density === 'default' ? undefined : density}
      className={['optical-pair-grid', className].filter(Boolean).join(' ')}
    >
      {chunks.map((chunk) => {
        if (chunk.kind === 'full') {
          return (
            <div key={chunk.key} className="optical-pair-full min-w-0">
              {chunk.node}
            </div>
          );
        }
        if (chunk.kind === 'single') {
          return (
            <div
              key={chunk.key}
              data-pair="false"
              className="optical-pair-row optical-pair-full"
            >
              <div className="min-w-0">{chunk.left}</div>
            </div>
          );
        }
        return (
          <div
            key={chunk.key}
            data-pair="true"
            className="optical-pair-row optical-pair-full"
          >
            <div className="min-w-0">{chunk.left}</div>
            <div className="min-w-0">{chunk.right}</div>
          </div>
        );
      })}
    </div>
  );
}

/* ============================================================================
 * Split-Slab Setting List & Setting Row
 * ============================================================================ */

export interface OpticalSettingListProps {
  children: ReactNode;
  className?: string;
  ariaLabel?: string;
  id?: string;
}

/** Borderless `.optical-setting-list` slab container with divider-separated rows. */
export function OpticalSettingList({
  children,
  className = '',
  ariaLabel,
  id,
}: OpticalSettingListProps) {
  return (
    <div
      id={id}
      role={ariaLabel ? 'group' : undefined}
      aria-label={ariaLabel}
      className={['optical-setting-list', className].filter(Boolean).join(' ')}
    >
      {children}
    </div>
  );
}

export interface OpticalSettingRowProps {
  title: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  control?: ReactNode;
  /** Optional extra content rendered on a wrapped full-width line below the main row. */
  children?: ReactNode;
  /** Alias for `children` for sub-settings beneath the main control line. */
  subRows?: ReactNode;
  htmlFor?: string;
  labelId?: string;
  disabled?: boolean;
  className?: string;
  controlClassName?: string;
  id?: string;
}

/** Split-Slab `.optical-setting-row` with title, description, badge and control. */
export function OpticalSettingRow({
  title,
  description,
  badge,
  control,
  children,
  subRows,
  htmlFor,
  labelId,
  disabled = false,
  className = '',
  controlClassName = '',
  id,
}: OpticalSettingRowProps) {
  const hasExtra = children !== undefined || subRows !== undefined;

  return (
    <div
      id={id}
      data-disabled={disabled ? 'true' : undefined}
      className={[
        'optical-setting-row',
        hasExtra ? 'md:flex-wrap' : '',
        disabled ? 'opacity-60' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          {htmlFor ? (
            <label
              id={labelId}
              htmlFor={htmlFor}
              className={`optical-setting-row-title ${
                disabled ? 'cursor-not-allowed' : 'cursor-pointer'
              }`}
            >
              {title}
            </label>
          ) : (
            <div id={labelId} className="optical-setting-row-title">
              {title}
            </div>
          )}
          {badge}
        </div>
        {description ? (
          <p className="optical-setting-row-desc mt-0.5">{description}</p>
        ) : null}
      </div>
      {control ? (
        <div
          className={[
            'flex shrink-0 items-center justify-end gap-2',
            controlClassName,
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {control}
        </div>
      ) : null}
      {hasExtra ? (
        <div className="w-full min-w-0 space-y-2.5">
          {subRows}
          {children}
        </div>
      ) : null}
    </div>
  );
}

export default OpticalSectionGroup;
