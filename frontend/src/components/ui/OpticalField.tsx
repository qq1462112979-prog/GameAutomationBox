import {
  forwardRef,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";

export type OpticalFieldSurface = "z2" | "z3";
export type OpticalFieldSize = "sm" | "md" | "lg";

export interface OpticalInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "prefix" | "size"> {
  invalid?: boolean;
  /** `z2` (default) sits on Z0 canvas / Z1 surface-1 panels; `z3` sits on Z2 surface-2 subpanels/drawers. */
  surface?: OpticalFieldSurface;
  /** Locked height tier matching `OpticalSelect` & `GabButton`: `sm` 28px / `md` 32px (default) / `lg` 36px. */
  size?: OpticalFieldSize;
  prefix?: ReactNode;
  suffix?: ReactNode;
  wrapperClassName?: string;
}

export interface OpticalTextareaProps
  extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
  surface?: OpticalFieldSurface;
  wrapperClassName?: string;
}

const SHELL_SURFACE: Record<OpticalFieldSurface, string> = {
  z2: "bg-surface-2",
  z3: "bg-surface-3",
};

const SHELL_SIZE: Record<OpticalFieldSize, string> = {
  sm: "h-7",
  md: "h-8",
  lg: "h-9",
};

const INPUT_TEXT_SIZE: Record<OpticalFieldSize, string> = {
  sm: "text-xs",
  md: "text-[13px]",
  lg: "text-[13px]",
};

const HAS_WIDTH_CLASS = /(?:^|\s)(?:[a-z0-9-]+:)*(?:w-\S+|flex-1(?=\s|$))/;
const HAS_HEIGHT_CLASS = /(?:^|\s)(?:[a-z0-9-]+:)*(?:h|min-h)-\S+/;
const HAS_PX_CLASS = /(?:^|\s)(?:[a-z0-9-]+:)*(?:px|p)-(?:\S+)/;

/**
 * Authentic Optical Lens borderless text input.
 * Wraps `<input>` inside `.optical-prism.prism-hover.prism-focus-within` so
 * CSS `::before` (hover chromatic spotlight), `::after` (persistent focus flow),
 * and `[data-invalid="true"]` (1px semantic danger rim) render natively.
 */
export const OpticalInput = forwardRef<HTMLInputElement, OpticalInputProps>(
  function OpticalInput(
    {
      invalid = false,
      surface = "z2",
      size = "md",
      prefix,
      suffix,
      wrapperClassName = "",
      className = "",
      disabled,
      ...rest
    },
    ref,
  ) {
    const hasCustomWidth = HAS_WIDTH_CLASS.test(wrapperClassName);
    const hasCustomHeight = HAS_HEIGHT_CLASS.test(wrapperClassName);
    const hasCustomPx = HAS_PX_CLASS.test(wrapperClassName);

    return (
      <div
        data-invalid={invalid ? "true" : "false"}
        className={[
          "optical-prism prism-hover prism-focus-within flex items-center gap-2 rounded-opt-md transition-colors duration-150",
          hasCustomHeight ? "" : SHELL_SIZE[size],
          hasCustomWidth ? "" : "w-full",
          hasCustomPx ? "" : "px-3",
          SHELL_SURFACE[surface],
          disabled ? "opacity-50" : "",
          wrapperClassName,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {prefix ? (
          <span className="inline-flex shrink-0 items-center text-ink-subtle">
            {prefix}
          </span>
        ) : null}
        <input
          ref={ref}
          disabled={disabled}
          aria-invalid={invalid || rest["aria-invalid"] ? true : undefined}
          className={[
            "h-full min-w-0 flex-1 bg-transparent pt-px text-ink-primary leading-[1.25] placeholder:text-ink-subtle focus:outline-none disabled:cursor-not-allowed",
            INPUT_TEXT_SIZE[size],
            className,
          ]
            .filter(Boolean)
            .join(" ")}
          {...rest}
        />
        {suffix ? (
          <span className="inline-flex shrink-0 items-center text-ink-muted">
            {suffix}
          </span>
        ) : null}
      </div>
    );
  },
);

/**
 * Authentic Optical Lens borderless textarea wrapped in
 * `.optical-prism.prism-hover.prism-focus-within`.
 */
export const OpticalTextarea = forwardRef<
  HTMLTextAreaElement,
  OpticalTextareaProps
>(function OpticalTextarea(
  {
    invalid = false,
    surface = "z2",
    wrapperClassName = "",
    className = "",
    disabled,
    ...rest
  },
  ref,
) {
  const hasCustomWidth = HAS_WIDTH_CLASS.test(wrapperClassName);
  const hasCustomPx = HAS_PX_CLASS.test(wrapperClassName);

  return (
    <div
      data-invalid={invalid ? "true" : "false"}
      className={[
        "optical-prism prism-hover prism-focus-within rounded-opt-md py-2 transition-colors duration-150",
        hasCustomWidth ? "" : "w-full",
        hasCustomPx ? "" : "px-3",
        SHELL_SURFACE[surface],
        disabled ? "opacity-50" : "",
        wrapperClassName,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <textarea
        ref={ref}
        disabled={disabled}
        aria-invalid={invalid || rest["aria-invalid"] ? true : undefined}
        className={[
          "block min-h-[68px] w-full resize-y bg-transparent text-[13px] leading-relaxed text-ink-primary placeholder:text-ink-subtle focus:outline-none disabled:cursor-not-allowed",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        {...rest}
      />
    </div>
  );
});
