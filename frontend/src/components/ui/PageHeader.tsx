import type { ReactNode } from "react";

export interface PageHeaderProps {
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  className?: string;
  dataToolbarAttr?: boolean;
}

/**
 * Unified single-row Optical page header shared across all 4 primary views
 * (Dashboard / Tools / WebUI / Settings) to guarantee pixel-identical vertical
 * alignment and zero jump when switching top-bar views.
 */
export function PageHeader({
  title,
  meta,
  actions,
  className = "",
  dataToolbarAttr = false,
}: PageHeaderProps) {
  return (
    <header
      className={`flex min-h-9 flex-wrap items-center justify-between gap-3 ${className}`.trim()}
      {...(dataToolbarAttr ? { "data-tools-global-toolbar": "true" } : {})}
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-2.5">
        <h1 className="gab-type-page optical-display-cjk min-w-0 truncate text-ink-primary">
          {title}
        </h1>
        {meta ? (
          <div className="gab-type-meta optical-tabular flex shrink-0 items-center gap-2 text-ink-muted">
            {meta}
          </div>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {actions}
        </div>
      ) : null}
    </header>
  );
}

export default PageHeader;
