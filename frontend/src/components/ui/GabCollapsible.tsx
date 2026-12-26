import { type ReactNode, type Ref } from "react";
import {
  OpticalCollapsibleCard,
  type OpticalCollapsibleSurface,
} from "../../optical/react/index.js";

export type GabCollapsibleSurface = "panel" | "card" | "plain";

export interface GabCollapsibleProps {
  title: ReactNode;
  icon?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  /** Controlled open state (omit for uncontrolled usage with `defaultOpen`). */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  running?: boolean;
  surface?: GabCollapsibleSurface;
  sectionRef?: Ref<HTMLElement>;
  dataRailSection?: string;
  ariaLabel?: string;
  className?: string;
  headerClassName?: string;
  bodyClassName?: string;
  children: ReactNode;
}

const SURFACE_MAP: Record<GabCollapsibleSurface, OpticalCollapsibleSurface> = {
  panel: "surface-1",
  card: "surface-2",
  plain: "plain",
};

/**
 * GAB thin wrapper around upstream `OpticalCollapsibleCard`.
 * - Outer `<section>` owns `.optical-prism.prism-hover` so expanded cards receive
 *   full outer-frame hover spotlight, while inner hovered controls suppress it automatically.
 * - Running state adds `.prism-active.gab-running-prism` on the outer shell.
 * - Preserves GAB's rail section hooks (`data-rail-section`, `data-pulse`) and typography scale.
 */
export function GabCollapsible({
  title,
  icon,
  meta,
  actions,
  open,
  defaultOpen = true,
  onOpenChange,
  running = false,
  surface = "panel",
  sectionRef,
  dataRailSection,
  ariaLabel,
  className = "",
  headerClassName = "",
  bodyClassName = "",
  children,
}: GabCollapsibleProps) {
  const extraClassName = [
    "gab-collapsible",
    running && surface !== "plain" ? "gab-running-prism" : "",
    dataRailSection ? "gab-rail-section" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <OpticalCollapsibleCard
      title={title}
      icon={icon}
      meta={meta}
      actions={actions}
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={onOpenChange}
      active={running}
      surface={SURFACE_MAP[surface]}
      sectionRef={sectionRef}
      aria-label={ariaLabel}
      data-rail-section={dataRailSection}
      className={extraClassName}
      headerClassName={headerClassName}
      titleClassName="gab-type-card"
      metaClassName="gab-type-meta"
      bodyClassName={bodyClassName}
    >
      {children}
    </OpticalCollapsibleCard>
  );
}

export default GabCollapsible;
