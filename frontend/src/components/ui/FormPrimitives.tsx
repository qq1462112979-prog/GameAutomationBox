import { useId, type ReactNode } from "react";
import { Check } from "lucide-react";
import { ApiError, openExternalUrl as apiOpenExternalUrl } from "../../api/client.js";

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
                ? "cursor-not-allowed text-xs font-medium text-ink-primary"
                : "cursor-pointer text-xs font-medium text-ink-primary"
            }
          >
            {label}
          </label>
          {badge}
        </div>
        {description ? (
          <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
            {description}
          </p>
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

export interface FieldProps {
  label?: ReactNode;
  htmlFor?: string;
  required?: boolean;
  action?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * Consistent stacked form field with label, control slot, hint, and accessible error message.
 */
export function Field({
  label,
  htmlFor,
  required = false,
  action,
  hint,
  error,
  children,
  className = "",
}: FieldProps) {
  return (
    <div className={`space-y-1.5 ${className}`.trim()}>
      {label || action ? (
        <div className="flex items-center justify-between gap-2">
          {label ? (
            <label
              htmlFor={htmlFor}
              className="text-xs font-medium text-ink-secondary"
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
        <p className="text-[11px] leading-4 text-ink-muted">{hint}</p>
      ) : null}
    </div>
  );
}

/* ============================================================================
 * SectionGroup — Borderless Optical Lens tonal hierarchy section
 * ============================================================================ */

export type SectionSurface = "none" | "surface-1" | "surface-2";

export interface SectionGroupProps {
  /** Optional two-digit section index (e.g. "01") rendering upstream Optical `01 // Title` monospace heading. */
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
 * without nested boxed borders. When `index` is supplied (e.g. `"01"`), renders
 * the canonical upstream `01 // TITLE` monospace section eyebrow directly on canvas.
 */
export function SectionGroup({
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
  const hasHeader = Boolean(index || eyebrow || title || description || actions);

  return (
    <section
      className={[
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
            {index ? (
              <h3 className="font-mono text-xs uppercase tracking-wider text-ink-subtle">
                <span className="optical-tabular" aria-hidden="true">
                  {index}
                </span>
                {title ? (
                  <>
                    <span className="mx-1.5 opacity-60" aria-hidden="true">
                      //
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
                    className={`${eyebrow ? "mt-0.5 " : ""}text-xs font-semibold text-ink-primary`}
                  >
                    {title}
                  </h3>
                ) : null}
              </>
            )}
            {description ? (
              <p className="mt-1 text-xs leading-relaxed text-ink-muted">
                {description}
              </p>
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

interface TauriOpenerHost {
  __TAURI__?: {
    opener?: {
      openUrl?: (url: string) => Promise<void>;
    };
  };
}

/**
 * Opens an external URL using:
 * 1. Tauri native opener (`window.__TAURI__.opener.openUrl`) when available,
 * 2. GAB local backend `/api/system/open-url` endpoint when reachable,
 * 3. Browser `window.open(url, "_blank", "noopener,noreferrer")` fallback.
 */
export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed || typeof window === "undefined") return;

  const tauriOpener = (window as unknown as TauriOpenerHost).__TAURI__?.opener?.openUrl;
  if (typeof tauriOpener === "function") {
    try {
      await tauriOpener(trimmed);
      return;
    } catch {
      // Fall through to backend/browser opener.
    }
  }

  try {
    const res = await apiOpenExternalUrl(trimmed);
    if (res && res.success !== false) {
      return;
    }
  } catch {
    // Fall through to window.open.
  }

  window.open(trimmed, "_blank", "noopener,noreferrer");
}
