'use client';

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';

export type OpticalButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type OpticalButtonSize = 'sm' | 'md' | 'lg';

export interface OpticalButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: OpticalButtonVariant;
  size?: OpticalButtonSize;
  iconOnly?: boolean;
  loading?: boolean;
  children?: ReactNode;
  [dataAttr: `data-${string}`]: unknown;
}

function SpinnerIcon() {
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0 animate-spin"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <circle
        cx="8"
        cy="8"
        r="5.5"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="1.5"
      />
      <path
        d="M13.5 8A5.5 5.5 0 0 0 8 2.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * Borderless pill button backed by the canonical `.optical-btn` 3-tier system.
 * Supports primary / secondary / ghost / danger variants, sm / md / lg heights,
 * icon-only square geometry, and an inline loading spinner.
 */
export const OpticalButton = forwardRef<HTMLButtonElement, OpticalButtonProps>(
  function OpticalButton(
    {
      variant = 'secondary',
      size = 'md',
      iconOnly = false,
      loading = false,
      type = 'button',
      disabled,
      className = '',
      children,
      ...rest
    },
    ref
  ) {
    const isDisabled = Boolean(disabled) || loading;
    const classes = [
      'optical-btn',
      `optical-btn-${variant}`,
      `optical-btn-${size}`,
      iconOnly ? 'optical-btn-icon' : '',
      'shrink-0 select-none',
      className,
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <button
        {...rest}
        ref={ref}
        type={type}
        disabled={isDisabled}
        aria-busy={loading || undefined}
        data-variant={variant}
        data-size={size}
        data-icon-only={iconOnly ? 'true' : undefined}
        className={classes}
      >
        {loading ? <SpinnerIcon /> : null}
        {!iconOnly || !loading ? children : null}
      </button>
    );
  }
);

OpticalButton.displayName = 'OpticalButton';

export default OpticalButton;
