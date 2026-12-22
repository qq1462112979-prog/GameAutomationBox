import { useEffect, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";

const DRAG_ACTIVATION_PX = 4;

type DropPosition = "before" | "after";

export function reorderArray<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number,
): T[] {
  const next = items.slice();
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    fromIndex >= items.length ||
    toIndex < 0 ||
    toIndex >= items.length
  ) {
    return next;
  }
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

export interface SortableListItemControls {
  index: number;
  count: number;
  isDragging: boolean;
  isDropTargetBefore: boolean;
  isDropTargetAfter: boolean;
  disabled: boolean;
  moveUp: () => void;
  moveDown: () => void;
  dragHandleProps: {
    role: "button";
    tabIndex: number;
    "aria-label": string;
    "aria-roledescription": string;
    "data-drag-handle": "true";
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void;
  };
}

export interface SortableListProps<T> {
  items: readonly T[];
  getKey: (item: T) => string;
  onReorder: (
    nextItems: T[],
    meta: { fromIndex: number; toIndex: number },
  ) => void;
  renderItem: (item: T, controls: SortableListItemControls) => ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
  lumaFocus?: boolean;
  className?: string;
  itemClassName?: string;
  emptyState?: ReactNode;
}

interface ActiveDragState {
  fromIndex: number;
  targetIndex: number;
  indicatorIndex: number;
  indicatorPosition: DropPosition;
}

interface ItemRectEntry {
  index: number;
  top: number;
  bottom: number;
}

function escapeSelectorValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function SortableList<T>({
  items,
  getKey,
  onReorder,
  renderItem,
  disabled = false,
  ariaLabel,
  lumaFocus = true,
  className,
  itemClassName,
  emptyState,
}: SortableListProps<T>) {
  const isDisabled = disabled === true;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const activeDragRef = useRef<ActiveDragState | null>(null);
  const sessionCleanupRef = useRef<(() => void) | null>(null);
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null);

  useEffect(() => {
    return () => {
      const cleanup = sessionCleanupRef.current;
      sessionCleanupRef.current = null;
      cleanup?.();
    };
  }, []);

  const focusMovedHandle = (key: string): void => {
    requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;
      const selector = `[data-sortable-key="${escapeSelectorValue(key)}"] [data-drag-handle="true"]`;
      const handle = container.querySelector<HTMLElement>(selector);
      handle?.focus();
    });
  };

  const commitReorder = (
    fromIndex: number,
    toIndex: number,
    restoreFocus: boolean,
  ): void => {
    if (isDisabled || items.length <= 1) return;
    if (fromIndex === toIndex) return;
    if (fromIndex < 0 || fromIndex >= items.length) return;
    if (toIndex < 0 || toIndex >= items.length) return;

    const movedKey = getKey(items[fromIndex]);
    onReorder(reorderArray(items, fromIndex, toIndex), {
      fromIndex,
      toIndex,
    });
    if (restoreFocus) {
      focusMovedHandle(movedKey);
    }
  };

  const handleKeyDown = (
    e: ReactKeyboardEvent<HTMLElement>,
    index: number,
  ): void => {
    if (isDisabled || items.length <= 1) return;
    switch (e.key) {
      case "ArrowUp":
        e.preventDefault();
        commitReorder(index, index - 1, true);
        break;
      case "ArrowDown":
        e.preventDefault();
        commitReorder(index, index + 1, true);
        break;
      case "Home":
        e.preventDefault();
        commitReorder(index, 0, true);
        break;
      case "End":
        e.preventDefault();
        commitReorder(index, items.length - 1, true);
        break;
      default:
        break;
    }
  };

  const beginDrag = (
    e: ReactPointerEvent<HTMLElement>,
    fromIndex: number,
  ): void => {
    if (isDisabled || items.length <= 1) return;
    if (activeDragRef.current || sessionCleanupRef.current) return;
    const isNonMousePointer =
      e.pointerType === "touch" || e.pointerType === "pen";
    if (!isNonMousePointer && e.button !== 0) return;

    const startY = e.clientY;
    let activated = false;

    function computeDrop(clientY: number): ActiveDragState | null {
      const entries: ItemRectEntry[] = [];
      items.forEach((item, index) => {
        const node = itemRefs.current.get(getKey(item));
        if (!node) return;
        const rect = node.getBoundingClientRect();
        entries.push({ index, top: rect.top, bottom: rect.bottom });
      });
      if (entries.length === 0) return null;

      let hovered = entries[0];
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const entry of entries) {
        const midpoint = (entry.top + entry.bottom) / 2;
        const distance = Math.abs(clientY - midpoint);
        if (distance < bestDistance) {
          bestDistance = distance;
          hovered = entry;
        }
      }
      if (!hovered) return null;

      const hoveredMidpoint = (hovered.top + hovered.bottom) / 2;
      const indicatorPosition: DropPosition =
        clientY <= hoveredMidpoint ? "before" : "after";
      const hoveredIndex = hovered.index;
      let targetIndex: number;
      if (indicatorPosition === "before") {
        targetIndex =
          hoveredIndex > fromIndex ? hoveredIndex - 1 : hoveredIndex;
      } else {
        targetIndex =
          hoveredIndex >= fromIndex ? hoveredIndex : hoveredIndex + 1;
      }
      targetIndex = Math.max(0, Math.min(items.length - 1, targetIndex));
      return {
        fromIndex,
        targetIndex,
        indicatorIndex: hoveredIndex,
        indicatorPosition,
      };
    }

    function cleanup(): void {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onWindowKeyDown);
      if (sessionCleanupRef.current === cleanup) {
        sessionCleanupRef.current = null;
      }
    }

    function finish(): void {
      cleanup();
      activeDragRef.current = null;
      setActiveDrag(null);
    }

    function updateDrop(clientY: number): void {
      const next = computeDrop(clientY);
      if (!next) return;
      const previous = activeDragRef.current;
      if (
        previous &&
        previous.fromIndex === next.fromIndex &&
        previous.targetIndex === next.targetIndex &&
        previous.indicatorIndex === next.indicatorIndex &&
        previous.indicatorPosition === next.indicatorPosition
      ) {
        return;
      }
      activeDragRef.current = next;
      setActiveDrag(next);
    }

    function onPointerMove(ev: PointerEvent): void {
      if (!activated) {
        if (Math.abs(ev.clientY - startY) < DRAG_ACTIVATION_PX) return;
        activated = true;
      }
      ev.preventDefault();
      updateDrop(ev.clientY);
    }

    function onPointerUp(): void {
      const current = activeDragRef.current;
      finish();
      if (!activated || !current) return;
      if (current.targetIndex !== current.fromIndex) {
        onReorder(
          reorderArray(items, current.fromIndex, current.targetIndex),
          {
            fromIndex: current.fromIndex,
            toIndex: current.targetIndex,
          },
        );
      }
    }

    function onPointerCancel(): void {
      finish();
    }

    function onWindowKeyDown(ev: KeyboardEvent): void {
      if (ev.key === "Escape") {
        ev.preventDefault();
        finish();
      }
    }

    window.addEventListener("pointermove", onPointerMove, {
      passive: false,
    });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("keydown", onWindowKeyDown);
    sessionCleanupRef.current = cleanup;
  };

  const buildControls = (index: number): SortableListItemControls => ({
    index,
    count: items.length,
    isDragging: activeDrag?.fromIndex === index,
    isDropTargetBefore:
      activeDrag !== null &&
      activeDrag.indicatorIndex === index &&
      activeDrag.indicatorPosition === "before",
    isDropTargetAfter:
      activeDrag !== null &&
      activeDrag.indicatorIndex === index &&
      activeDrag.indicatorPosition === "after",
    disabled: isDisabled,
    moveUp: () => {
      commitReorder(index, index - 1, false);
    },
    moveDown: () => {
      commitReorder(index, index + 1, false);
    },
    dragHandleProps: {
      role: "button",
      tabIndex: isDisabled ? -1 : 0,
      "aria-label": `Reorder item ${index + 1} of ${items.length}`,
      "aria-roledescription": "sortable list item",
      "data-drag-handle": "true",
      onPointerDown: (event) => {
        beginDrag(event, index);
      },
      onKeyDown: (event) => {
        handleKeyDown(event, index);
      },
    },
  });

  const containerClassName = [
    lumaFocus ? "optical-luma-list" : null,
    className ?? null,
  ]
    .filter(Boolean)
    .join(" ");

  const renderIndicator = (position: DropPosition) => (
    <span
      aria-hidden="true"
      data-drop-indicator={position}
      className={[
        "pointer-events-none absolute inset-x-2 z-10 h-0.5 rounded-full bg-accent-fg bg-accent",
        position === "before" ? "-top-0.5" : "-bottom-0.5",
      ].join(" ")}
    />
  );

  return (
    <div
      ref={containerRef}
      role="list"
      aria-label={ariaLabel}
      aria-disabled={isDisabled ? true : undefined}
      data-sortable-list="true"
      className={containerClassName || undefined}
    >
      {items.length === 0
        ? emptyState
        : items.map((item, index) => {
            const key = getKey(item);
            const controls = buildControls(index);
            const isDragging = activeDrag?.fromIndex === index;
            const indicatorPosition =
              activeDrag && activeDrag.indicatorIndex === index
                ? activeDrag.indicatorPosition
                : null;

            return (
              <div
                key={key}
                ref={(node) => {
                  if (node) {
                    itemRefs.current.set(key, node);
                  } else {
                    itemRefs.current.delete(key);
                  }
                }}
                role="listitem"
                data-sortable-key={key}
                data-dragging={isDragging ? "true" : undefined}
                className={[
                  "relative",
                  lumaFocus ? "optical-luma-item" : null,
                  isDragging ? "opacity-45" : null,
                  itemClassName ?? null,
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                {indicatorPosition ? renderIndicator(indicatorPosition) : null}
                {renderItem(item, controls)}
              </div>
            );
          })}
    </div>
  );
}
