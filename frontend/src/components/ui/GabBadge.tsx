import type { ReactNode } from "react";
import {
  OpticalBadge,
  type OpticalBadgeTone,
} from "../../optical/react/index.js";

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

const TONE_MAP: Record<GabBadgeTone, OpticalBadgeTone> = {
  running: "info",
  success: "success",
  warning: "warning",
  danger: "danger",
  neutral: "neutral",
};

/**
 * Restrained low-saturation status badge (4-theme parity via derived GAB tokens).
 * Thin GAB adapter over upstream `OpticalBadge`, preserving GAB tone aliases
 * (`running` -> `info`) and `.gab-badge*` compatibility hooks.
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
  const compatClassName = [
    "gab-badge",
    size === "sm" ? "gab-badge-sm" : "",
    `gab-badge-tone-${tone}`,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <OpticalBadge
      tone={TONE_MAP[tone]}
      size={size}
      dot={dot}
      mono={mono}
      title={title}
      className={compatClassName}
    >
      {children}
    </OpticalBadge>
  );
}

export default GabBadge;
