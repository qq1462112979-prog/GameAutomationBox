'use client';

import type { HTMLAttributes, ReactNode } from 'react';

export type OpticalBadgeTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';
export type OpticalBadgeSize = 'sm' | 'md';

export interface OpticalBadgeProps
  extends Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'title'> {
  tone?: OpticalBadgeTone;
  size?: OpticalBadgeSize;
  dot?: boolean;
  mono?: boolean;
  title?: string;
  children?: ReactNode;
}

/**
 * Restrained low-saturation status badge backed by `.optical-badge`.
 * Uses solid tonal status tokens across all four themes with an optional leading dot.
 */
export function OpticalBadge({
  tone = 'neutral',
  size = 'md',
  dot = false,
  mono = false,
  className = '',
  children,
  ...rest
}: OpticalBadgeProps) {
  const classes = [
    'optical-badge pt-px leading-[1.15]',
    size === 'sm' ? 'optical-badge-sm' : '',
    mono ? 'optical-tabular font-mono tabular-nums' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <span {...rest} data-tone={tone} data-size={size} className={classes}>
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

export default OpticalBadge;
