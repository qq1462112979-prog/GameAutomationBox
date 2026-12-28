import type { HTMLAttributes, ReactNode } from "react";

export type GabSurfacePadding = "none" | "sm" | "md" | "row";

export interface GabSurfaceCardProps extends HTMLAttributes<HTMLDivElement> {
  /** Enable Optical Lens interactive pointer edge prism highlight (matches KPI / theme / schedule cards). */
  interactive?: boolean;
  /** Persistent active prism state (e.g. highlighted / selected card). */
  active?: boolean;
  padding?: GabSurfacePadding;
  children?: ReactNode;
}

const PADDING_CLASS: Record<GabSurfacePadding, string> = {
  none: "",
  sm: "p-3",
  md: "p-3.5",
  row: "px-4 py-3",
};

/**
 * Canonical Optical Lens v3.0 tonal surface card (`gab-card optical-prism`).
 * Converges readout tiles, list rows, and status cards across settings & dashboard
 * onto one SSOT component instead of ad-hoc `rounded-opt-lg bg-surface-1` slabs.
 */
export function GabSurfaceCard({
  interactive = true,
  active = false,
  padding = "row",
  className = "",
  children,
  ...rest
}: GabSurfaceCardProps) {
  return (
    <div
      className={[
        "gab-card optical-prism rounded-opt-lg",
        interactive ? "prism-hover" : "",
        active ? "prism-active" : "",
        PADDING_CLASS[padding],
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...rest}
    >
      {children}
    </div>
  );
}

export interface GabReadoutCardProps {
  label: ReactNode;
  value?: ReactNode;
  subtext?: ReactNode;
  valueTitle?: string;
  compact?: boolean;
  interactive?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * Compact runtime telemetry / metadata tile built on `GabSurfaceCard`.
 */
export function GabReadoutCard({
  label,
  value,
  subtext,
  valueTitle,
  compact = false,
  interactive = true,
  className = "",
  children,
}: GabReadoutCardProps) {
  return (
    <GabSurfaceCard
      interactive={interactive}
      padding={compact ? "sm" : "md"}
      className={["min-w-0", className].filter(Boolean).join(" ")}
    >
      <p className="gab-type-meta text-ink-muted">{label}</p>
      {children ? (
        <div className={compact ? "mt-1" : "mt-1.5"}>{children}</div>
      ) : (
        <p
          className={[
            "optical-tabular truncate font-mono text-ink-primary",
            compact ? "mt-1 text-xs" : "mt-1.5 text-sm",
          ].join(" ")}
          title={valueTitle ?? (typeof value === "string" ? value : undefined)}
        >
          {value}
        </p>
      )}
      {subtext ? (
        <p className="optical-tabular mt-1 truncate font-mono text-[11px] text-ink-muted">
          {subtext}
        </p>
      ) : null}
    </GabSurfaceCard>
  );
}

export type GabStatusTone = "success" | "warning" | "danger" | "info" | "neutral";

const STATUS_DOT_CLASS: Record<GabStatusTone, string> = {
  success: "bg-[var(--opt-status-success)]",
  warning: "bg-[var(--opt-status-warning)]",
  danger: "bg-[var(--opt-status-danger)]",
  info: "bg-[var(--opt-accent-fg)]",
  neutral: "bg-ink-muted/60",
};

const STATUS_TEXT_CLASS: Record<GabStatusTone, string> = {
  success: "text-status-success",
  warning: "text-status-warning",
  danger: "text-status-danger",
  info: "text-accent-fg",
  neutral: "text-ink-secondary",
};

export interface GabStatusTextProps {
  tone?: GabStatusTone;
  dot?: boolean;
  className?: string;
  title?: string;
  children: ReactNode;
}

/**
 * Clean borderless status indicator (dot + crisp semantic typography, zero pill capsule).
 */
export function GabStatusText({
  tone = "neutral",
  dot = true,
  className = "",
  title,
  children,
}: GabStatusTextProps) {
  return (
    <span
      title={title}
      className={[
        "inline-flex items-center gap-1.5 whitespace-nowrap text-[12px] font-medium leading-none tracking-[0.01em]",
        STATUS_TEXT_CLASS[tone],
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {dot ? (
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${STATUS_DOT_CLASS[tone]}`}
          aria-hidden="true"
        />
      ) : null}
      <span>{children}</span>
    </span>
  );
}

const INLINE_TAG_CLASS: Record<GabStatusTone, string> = {
  success: "text-status-success",
  warning: "text-status-warning",
  danger: "text-status-danger",
  info: "text-accent-fg",
  neutral: "text-ink-muted",
};

export interface GabInlineTagProps {
  tone?: GabStatusTone;
  className?: string;
  title?: string;
  children: ReactNode;
}

/**
 * Borderless typographic metadata / kind tag (zero pill shell).
 */
export function GabInlineTag({
  tone = "neutral",
  className = "",
  title,
  children,
}: GabInlineTagProps) {
  return (
    <span
      title={title}
      className={[
        "inline-flex shrink-0 items-center whitespace-nowrap text-[11.5px] font-medium leading-none tracking-[0.02em]",
        INLINE_TAG_CLASS[tone],
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </span>
  );
}
