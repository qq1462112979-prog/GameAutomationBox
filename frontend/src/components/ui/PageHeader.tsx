import type { ReactNode } from "react";
import { OpticalPageHeader } from "../../optical/react/index.js";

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
 * Thin GAB adapter over upstream `OpticalPageHeader`.
 */
export function PageHeader({
  title,
  meta,
  actions,
  className = "",
  dataToolbarAttr = false,
}: PageHeaderProps) {
  const header = (
    <OpticalPageHeader
      title={title}
      meta={meta}
      actions={actions}
      className={className}
    />
  );

  return dataToolbarAttr ? (
    <div data-tools-global-toolbar="true">{header}</div>
  ) : (
    header
  );
}

export default PageHeader;
