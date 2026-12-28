import { forwardRef } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import {
  OpticalButton,
  type OpticalButtonVariant,
} from "../../optical/react/index.js";

export type GabButtonVariant =
  | "primary"
  | "secondary"
  | "tonal"
  | "ghost"
  | "danger";

export type GabButtonSize = "sm" | "md" | "lg";

export interface GabButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: GabButtonVariant;
  size?: GabButtonSize;
  iconOnly?: boolean;
  children?: ReactNode;
  [dataAttr: `data-${string}`]: unknown;
}

const VARIANT_MAP: Record<GabButtonVariant, OpticalButtonVariant> = {
  primary: "primary",
  secondary: "secondary",
  tonal: "secondary",
  ghost: "ghost",
  danger: "danger",
};

const TONAL_CLASSES = "gab-btn-variant-tonal bg-accent-bg text-accent-fg hover:bg-accent-fg/20";

/**
 * Unified 3-tier borderless Optical pill button (`rounded-full`).
 * Thin GAB adapter over upstream `OpticalButton`; keeps GAB's `tonal`
 * variant, legacy `.gab-btn*` styling hooks, and Chinese usage intact.
 */
export const GabButton = forwardRef<HTMLButtonElement, GabButtonProps>(
  function GabButton(
    {
      variant = "secondary",
      size = "md",
      iconOnly = false,
      type = "button",
      className = "",
      children,
      ...rest
    },
    ref
  ) {
    const compatClasses = [
      "gab-btn",
      size === "sm" ? "gab-btn-sm" : size === "lg" ? "gab-btn-lg" : "",
      iconOnly ? "gab-btn-icon-only" : "",
      variant === "tonal" ? TONAL_CLASSES : `gab-btn-variant-${variant}`,
      className,
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <OpticalButton
        ref={ref}
        variant={VARIANT_MAP[variant]}
        size={size}
        iconOnly={iconOnly}
        type={type}
        className={compatClasses}
        {...rest}
      >
        {children}
      </OpticalButton>
    );
  }
);

GabButton.displayName = "GabButton";

export default GabButton;
