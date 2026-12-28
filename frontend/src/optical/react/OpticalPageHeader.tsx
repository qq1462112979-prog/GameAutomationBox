'use client';

import type { ReactNode } from 'react';

export interface OpticalPageHeaderProps {
  title: ReactNode;
  eyebrow?: ReactNode;
  subtitle?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
}

/**
 * Uniform single-column Optical page header with optional eyebrow, subtitle,
 * inline telemetry meta, and right-aligned actions. Keeps identical vertical
 * rhythm and alignment across views.
 */
export function OpticalPageHeader({
  title,
  eyebrow,
  subtitle,
  meta,
  actions,
  className = '',
}: OpticalPageHeaderProps) {
  return (
    <header
      className={`flex min-h-9 flex-wrap items-center justify-between gap-3 ${className}`.trim()}
    >
      <div className="min-w-0 flex-1">
        {eyebrow ? (
          <div className="optical-type-eyebrow-index mb-1 text-[11px] uppercase tracking-[0.12em]">
            {eyebrow}
          </div>
        ) : null}
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-1">
          <h1 className="optical-type-page-title optical-display-cjk min-w-0 truncate text-ink-primary">
            {title}
          </h1>
          {meta ? (
            <div className="optical-type-caption optical-tabular flex shrink-0 items-center gap-2 text-ink-muted">
              {meta}
            </div>
          ) : null}
        </div>
        {subtitle ? (
          <p className="mt-1 text-xs leading-5 text-ink-secondary">{subtitle}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </header>
  );
}

export default OpticalPageHeader;
