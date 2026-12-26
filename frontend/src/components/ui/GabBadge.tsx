import type { ReactNode } from "react";

export type GabBadgeTone =
  | "running"
  | "success"
  | "warning"
  | "danger"
  | "neutral";

export type GabBadgeSize = "sm" | "md";

export interface GabBadgeProps {
  tone?: GabBadgeTone;
  size?: GabBadgeSize;
  dot?: boolean;
  mono?: boolean;
  className?: string;
  title?: string;
  children?: ReactNode;
}

const TONE_CLASSES: Record<GabBadgeTone, string> = {
  running: "gab-badge-tone-running",
  success: "gab-badge-tone-success",
  warning: "gab-badge-tone-warning",
  danger: "gab-badge-tone-danger",
  neutral: "gab-badge-tone-neutral",
};

/**
 * Restrained low-saturation status badge (4-theme parity via derived GAB tokens).
 */
export function GabBadge({
  tone = "neutral",
  size = "md",
  dot = false,
  mono = false,
  className = "",
  title,
  children,
}: GabBadgeProps) {
  const classes = [
    "gab-badge pt-px leading-[1.15]",
    size === "sm" ? "gab-badge-sm" : "",
    TONE_CLASSES[tone],
    mono ? "optical-tabular font-mono tabular-nums" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span className={classes} title={title}>
      {dot ? (
        <span
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-80"
          aria-hidden="true"
        />
      ) : null}
      {children}
    </span>
  );
}

export default GabBadge;
