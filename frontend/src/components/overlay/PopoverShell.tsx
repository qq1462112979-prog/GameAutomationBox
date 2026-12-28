import type { ReactNode, RefObject } from "react";
import {
  OpticalPopover,
  type OpticalPopoverAlign,
  type OpticalPopoverPlacement,
  type OpticalPopoverRect,
  type OpticalPopoverSplit,
} from "../../optical/react/index.js";

export interface PopoverPoint {
  x: number;
  y: number;
}

export type PopoverAnchorRect = OpticalPopoverRect;
export type PopoverAlign = OpticalPopoverAlign;
export type PopoverPlacement = OpticalPopoverPlacement;
export type PopoverSplit = OpticalPopoverSplit;

export interface PopoverShellProps {
  open: boolean;
  onClose: () => void;
  /** Anchor element reference (for dropdowns/popovers attached to a trigger button). */
  anchorRef?: RefObject<HTMLElement | null>;
  /** Static anchor rect alternative when no ref is available. */
  anchorRect?: PopoverAnchorRect | null;
  /** Pointer coordinate alternative (e.g. context menus). */
  point?: PopoverPoint | null;
  align?: PopoverAlign;
  placement?: PopoverPlacement;
  /** Gap in px between anchor edge and popover (default 6 for anchors, 0 for point). */
  offset?: number;
  minWidth?: number;
  matchAnchorWidth?: boolean;
  /** Formalized split layout mode (`x` left/right split, `y` top/bottom split, `none` default). */
  split?: PopoverSplit;
  role?: "dialog" | "menu" | "listbox";
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
  testId?: string;
}

/**
 * Thin GAB adapter over upstream `OpticalPopover` (`.optical-popover.optical-prism.prism-hover`
 * borderless frosted glass material, smooth 0.18s enter/exit transitions, strict trigger-width
 * SSOT, and formalized top/bottom + left/right split support).
 */
export function PopoverShell({
  matchAnchorWidth = false,
  ...rest
}: PopoverShellProps) {
  return (
    <OpticalPopover
      {...rest}
      matchTriggerWidth={matchAnchorWidth}
    />
  );
}

export default PopoverShell;
