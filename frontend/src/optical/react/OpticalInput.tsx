'use client';

import {
  forwardRef,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type TextareaHTMLAttributes,
} from 'react';

export type OpticalFieldSurface = 'z2' | 'z3';
export type OpticalFieldSize = 'sm' | 'md' | 'lg';

export interface OpticalFieldShellProps
  extends Omit<HTMLAttributes<HTMLDivElement>, 'prefix'> {
  /** Height tier matching `OpticalSelect`: `sm` 28px / `md` 32px / `lg` 36px. */
  size?: OpticalFieldSize;
  /** `z2` (default) sits on Z0/Z1 surfaces; `z3` sits on Z2 subpanels/drawers. */
  surface?: OpticalFieldSurface;
  prefix?: ReactNode;
  suffix?: ReactNode;
  mono?: boolean;
  invalid?: boolean;
  disabled?: boolean;
}

/**
 * Borderless tonal input shell backed by `.optical-input-shell` +
 * `.optical-prism.prism-hover.prism-focus-within`.
 *
 * The shell owns the solid surface elevation, size tier, prefix/suffix slots and
 * hairline prism focus/validation rim while the nested `<input>` / `<textarea>`
 * stays transparent and inherits typography.
 */
export const OpticalFieldShell = forwardRef<
  HTMLDivElement,
  OpticalFieldShellProps
>(function OpticalFieldShell(
  {
    size = 'md',
    surface = 'z2',
    prefix,
    suffix,
    mono = false,
    invalid = false,
    disabled = false,
    className = '',
    children,
    ...rest
  },
  ref
) {
  const hasPrefix = prefix !== null && prefix !== undefined && prefix !== false;
  const hasSuffix = suffix !== null && suffix !== undefined && suffix !== false;

  return (
    <div
      ref={ref}
      data-size={size}
      data-surface={surface}
      data-invalid={invalid ? 'true' : 'false'}
      data-disabled={disabled ? 'true' : undefined}
      className={[
        'optical-input-shell optical-prism prism-hover prism-focus-within',
        mono ? 'font-mono optical-tabular' : '',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {hasPrefix ? (
        <span className="optical-input-shell-prefix">{prefix}</span>
      ) : null}
      {children}
      {hasSuffix ? (
        <span className="optical-input-shell-suffix">{suffix}</span>
      ) : null}
    </div>
  );
});

export interface OpticalInputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'prefix' | 'size'> {
  invalid?: boolean;
  /** `z2` (default) sits on Z0 canvas / Z1 surface-1 panels; `z3` sits on Z2 subpanels. */
  surface?: OpticalFieldSurface;
  /** Height tier: `sm` 28px / `md` 32px (default) / `lg` 36px. */
  size?: OpticalFieldSize;
  prefix?: ReactNode;
  suffix?: ReactNode;
  mono?: boolean;
  wrapperClassName?: string;
}

/**
 * Authentic Optical Lens borderless text input. Uses `.optical-input-shell` for
 * the tonal/prefix/suffix frame and `.optical-input` for the native control, with
 * persistent prism focus flow and semantic danger rim on `invalid`.
 */
export const OpticalInput = forwardRef<HTMLInputElement, OpticalInputProps>(
  function OpticalInput(
    {
      invalid = false,
      surface = 'z2',
      size = 'md',
      prefix,
      suffix,
      mono = false,
      wrapperClassName = '',
      className = '',
      disabled,
      'aria-invalid': ariaInvalid,
      ...rest
    },
    ref
  ) {
    const mergedInvalid =
      invalid || ariaInvalid === true || ariaInvalid === 'true';

    return (
      <OpticalFieldShell
        size={size}
        surface={surface}
        prefix={prefix}
        suffix={suffix}
        mono={mono}
        invalid={mergedInvalid}
        disabled={disabled}
        className={wrapperClassName}
      >
        <input
          ref={ref}
          disabled={disabled}
          aria-invalid={mergedInvalid ? true : undefined}
          className={[
            'optical-input-control h-full min-h-0 px-0 disabled:opacity-100',
            mono ? 'font-mono optical-tabular' : '',
            className,
          ]
            .filter(Boolean)
            .join(' ')}
          {...rest}
        />
      </OpticalFieldShell>
    );
  }
);

export interface OpticalTextareaProps
  extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'prefix'> {
  invalid?: boolean;
  surface?: OpticalFieldSurface;
  size?: OpticalFieldSize;
  prefix?: ReactNode;
  suffix?: ReactNode;
  mono?: boolean;
  wrapperClassName?: string;
}

/**
 * Authentic Optical Lens borderless textarea backed by `.optical-input-shell`
 * and `.optical-textarea`, sharing the exact focus prism and invalid rim of
 * `OpticalInput`.
 */
export const OpticalTextarea = forwardRef<
  HTMLTextAreaElement,
  OpticalTextareaProps
>(function OpticalTextarea(
  {
    invalid = false,
    surface = 'z2',
    size = 'md',
    prefix,
    suffix,
    mono = false,
    wrapperClassName = '',
    className = '',
    disabled,
    'aria-invalid': ariaInvalid,
    ...rest
  },
  ref
) {
  const mergedInvalid =
    invalid || ariaInvalid === true || ariaInvalid === 'true';

  return (
    <OpticalFieldShell
      size={size}
      surface={surface}
      prefix={prefix}
      suffix={suffix}
      mono={mono}
      invalid={mergedInvalid}
      disabled={disabled}
      className={['items-start py-2', wrapperClassName].filter(Boolean).join(' ')}
    >
      <textarea
        ref={ref}
        disabled={disabled}
        aria-invalid={mergedInvalid ? true : undefined}
        className={[
          'optical-textarea-control min-h-[68px] px-0 py-0 leading-relaxed disabled:opacity-100',
          mono ? 'font-mono optical-tabular' : '',
          className,
        ]
          .filter(Boolean)
          .join(' ')}
        {...rest}
      />
    </OpticalFieldShell>
  );
});

export default OpticalInput;
