import type { ButtonHTMLAttributes, ReactNode } from "react";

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

const SIZE_CLASSES: Record<GabButtonSize, string> = {
  sm: "h-7 px-3 text-[12px]",
  md: "h-8 px-3.5 text-[13px]",
  lg: "h-9 px-4 text-[13px]",
};

const ICON_SIZE_CLASSES: Record<GabButtonSize, string> = {
  sm: "h-7 w-7 p-0",
  md: "h-8 w-8 p-0",
  lg: "h-9 w-9 p-0",
};

const VARIANT_CLASSES: Record<GabButtonVariant, string> = {
  primary: "gab-btn-variant-primary",
  secondary: "gab-btn-variant-secondary",
  tonal: "gab-btn-variant-tonal",
  ghost: "gab-btn-variant-ghost",
  danger: "gab-btn-variant-danger",
};

/**
 * Unified 3-tier borderless Optical pill button (`rounded-full`).
 * Locked heights: sm 28px / md 32px / lg 36px (border-box).
 */
export function GabButton({
  variant = "secondary",
  size = "md",
  iconOnly = false,
  type = "button",
  className = "",
  children,
  ...rest
}: GabButtonProps) {
  const classes = [
    "inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-medium leading-[1.15] transition-[background-color,color,transform] duration-150 active:scale-[0.98] focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)] disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100",
    iconOnly ? ICON_SIZE_CLASSES[size] : `${SIZE_CLASSES[size]} pt-px`,
    VARIANT_CLASSES[variant],
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  );
}

export default GabButton;
