import {
  OpticalAnchorNav,
  type OpticalAnchorNavItem,
  type OpticalAnchorNavProps,
} from "../../optical/react/index.js";

export type VerticalAnchorNavItem = OpticalAnchorNavItem;
export type VerticalAnchorNavProps = OpticalAnchorNavProps;

/**
 * Thin GAB wrapper delegating to canonical upstream `OpticalAnchorNav`
 * (sticky vertical anchor rail with gliding active pill, left accent rail bar,
 * automatic zero-padded `01..0N` numbering, and <768px horizontal chip fallback).
 */
export function VerticalAnchorNav({
  ariaLabel = "分区导航",
  ...props
}: VerticalAnchorNavProps) {
  return <OpticalAnchorNav ariaLabel={ariaLabel} {...props} />;
}

export default VerticalAnchorNav;
