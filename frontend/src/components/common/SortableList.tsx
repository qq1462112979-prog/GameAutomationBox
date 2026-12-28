import {
  OpticalSortableList,
  reorderArray,
  type OpticalSortableListItemControls,
  type OpticalSortableListProps,
} from "../../optical/react/index.js";

export { reorderArray };

export type SortableListItemControls = OpticalSortableListItemControls;
export type SortableListProps<T> = OpticalSortableListProps<T>;

/**
 * Thin GAB wrapper over upstream `OpticalSortableList` (pointer ghost preview,
 * edge auto-scroll, ArrowUp/ArrowDown/Home/End reorder, and reduced-motion fallback).
 */
export function SortableList<T>(props: SortableListProps<T>) {
  return <OpticalSortableList<T> {...props} />;
}
