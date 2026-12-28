'use client';

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';

const HANDLE_DRAG_THRESHOLD_PX = 3;
const CARD_DRAG_THRESHOLD_PX = 5;
const EDGE_SCROLL_ZONE_PX = 48;
const EDGE_SCROLL_MAX_STEP_PX = 14;
const CLICK_SUPPRESS_MS = 150;

const INTERACTIVE_DRAG_IGNORE_SELECTOR = [
  'input',
  'textarea',
  'select',
  'button',
  'a',
  'label',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[data-no-drag="true"]',
  '[role="switch"]',
  '[role="combobox"]',
  '[role="button"]',
].join(', ');

type DropPosition = 'before' | 'after';

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return true;
  }
  if (document.documentElement.getAttribute('data-optical-reduced') === 'true') {
    return true;
  }
  if (typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Immutably moves the item at `fromIndex` to `toIndex`. Returns a shallow copy
 * even when indices are equal or out of bounds so callers never mutate input.
 */
export function reorderArray<T>(
  items: readonly T[],
  fromIndex: number,
  toIndex: number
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
  const moved = next.splice(fromIndex, 1)[0] as T;
  next.splice(toIndex, 0, moved);
  return next;
}

export interface OpticalSortableDragHandleProps {
  role: 'button';
  tabIndex: number;
  'aria-label': string;
  'aria-roledescription': string;
  'data-drag-handle': 'true';
  onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void;
}

export interface OpticalSortableListItemControls {
  index: number;
  count: number;
  isDragging: boolean;
  isDropTargetBefore: boolean;
  isDropTargetAfter: boolean;
  disabled: boolean;
  moveUp: () => void;
  moveDown: () => void;
  dragHandleProps: OpticalSortableDragHandleProps;
}

export interface OpticalSortableListProps<T> {
  items: readonly T[];
  getKey: (item: T) => string;
  onReorder: (
    nextItems: T[],
    meta: { fromIndex: number; toIndex: number }
  ) => void;
  renderItem: (item: T, controls: OpticalSortableListItemControls) => ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
  lumaFocus?: boolean;
  className?: string;
  itemClassName?: string;
  itemLabel?: string;
  emptyState?: ReactNode;
  allowCardDrag?: boolean;
}

export interface OpticalSortableDragHandleComponentProps {
  handleProps: OpticalSortableDragHandleProps;
  className?: string;
}

/**
 * Pure inline-SVG grip handle bound to a sortable item's `dragHandleProps`.
 * Renders a 6-dot grip with grab/grabbing feedback and no external icon dependency.
 */
export function OpticalSortableDragHandle({
  handleProps,
  className = '',
}: OpticalSortableDragHandleComponentProps) {
  return (
    <span
      {...handleProps}
      className={[
        'inline-flex h-7 w-6 shrink-0 touch-none select-none items-center justify-center rounded-opt-sm text-ink-muted transition-colors duration-100 hover:bg-surface-hover hover:text-ink-primary active:cursor-grabbing',
        handleProps.tabIndex < 0 ? 'cursor-default opacity-40' : 'cursor-grab',
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="currentColor"
        aria-hidden="true"
        className="h-3.5 w-3.5"
      >
        <circle cx="9" cy="6" r="1.5" />
        <circle cx="15" cy="6" r="1.5" />
        <circle cx="9" cy="12" r="1.5" />
        <circle cx="15" cy="12" r="1.5" />
        <circle cx="9" cy="18" r="1.5" />
        <circle cx="15" cy="18" r="1.5" />
      </svg>
    </span>
  );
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
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function findScrollableAncestor(node: HTMLElement | null): HTMLElement | null {
  if (typeof window === 'undefined') return null;
  let current: HTMLElement | null = node?.parentElement ?? null;
  while (current) {
    if (current === document.body || current === document.documentElement) {
      break;
    }
    const style = window.getComputedStyle(current);
    const overflowY = style.overflowY || style.overflow;
    if (/(auto|scroll|overlay)/.test(overflowY)) {
      return current;
    }
    current = current.parentElement;
  }
  const scrolling = document.scrollingElement;
  if (scrolling instanceof HTMLElement) {
    return scrolling;
  }
  return null;
}

function stripGhostAttributes(root: HTMLElement): void {
  root.removeAttribute('id');
  root.removeAttribute('data-sortable-key');
  root.removeAttribute('data-dragging');
  root.removeAttribute('data-drop-target');
  root.removeAttribute('data-selected');
  root.removeAttribute('data-drag-handle');
  root.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
  root
    .querySelectorAll('[data-drag-handle]')
    .forEach((node) => node.removeAttribute('data-drag-handle'));
}

/**
 * Accessible pointer + keyboard sortable list with ghost drag preview, edge
 * auto-scroll, ArrowUp/ArrowDown/Home/End reorder and reduced-motion fallback.
 */
export function OpticalSortableList<T>({
  items,
  getKey,
  onReorder,
  renderItem,
  disabled = false,
  ariaLabel,
  lumaFocus = true,
  className = '',
  itemClassName = '',
  itemLabel,
  emptyState,
  allowCardDrag = true,
}: OpticalSortableListProps<T>) {
  const isDisabled = disabled === true;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const activeDragRef = useRef<ActiveDragState | null>(null);
  const sessionCleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const clickSuppressTimerRef = useRef<number | null>(null);
  const [activeDrag, setActiveDrag] = useState<ActiveDragState | null>(null);

  useEffect(() => {
    return () => {
      const cleanup = sessionCleanupRef.current;
      sessionCleanupRef.current = null;
      cleanup?.();
      if (clickSuppressTimerRef.current !== null) {
        window.clearTimeout(clickSuppressTimerRef.current);
        clickSuppressTimerRef.current = null;
      }
      suppressClickRef.current = false;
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
    restoreFocus: boolean
  ): void => {
    if (isDisabled || items.length <= 1) return;
    if (fromIndex === toIndex) return;
    if (fromIndex < 0 || fromIndex >= items.length) return;
    if (toIndex < 0 || toIndex >= items.length) return;

    const movedKey = getKey(items[fromIndex] as T);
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
    index: number
  ): void => {
    if (isDisabled || items.length <= 1) return;
    switch (e.key) {
      case 'ArrowUp':
        e.preventDefault();
        commitReorder(index, index - 1, true);
        break;
      case 'ArrowDown':
        e.preventDefault();
        commitReorder(index, index + 1, true);
        break;
      case 'Home':
        e.preventDefault();
        commitReorder(index, 0, true);
        break;
      case 'End':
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
    fromHandle: boolean
  ): void => {
    if (isDisabled || items.length <= 1) return;
    if (activeDragRef.current || sessionCleanupRef.current) return;
    if (fromIndex < 0 || fromIndex >= items.length) return;
    const button = typeof e.button === 'number' ? e.button : 0;
    const pointerType =
      typeof e.pointerType === 'string' ? e.pointerType : 'mouse';
    const isNonMousePointer = pointerType === 'touch' || pointerType === 'pen';
    if (!isNonMousePointer && button !== 0) return;

    const sourceNode = itemRefs.current.get(getKey(items[fromIndex] as T));
    if (!sourceNode) return;

    const dragNode: HTMLDivElement = sourceNode;

    e.preventDefault();
    e.stopPropagation();

    const rect = dragNode.getBoundingClientRect();
    const normalizeCoord = (value: number): number =>
      typeof value === 'number' && Number.isFinite(value) ? value : 0;
    const startX = normalizeCoord(e.clientX);
    const startY = normalizeCoord(e.clientY);
    const offsetX = startX - rect.left;
    const offsetY = startY - rect.top;
    const dragWidth = rect.width;
    const dragHeight = rect.height;
    const threshold = fromHandle
      ? HANDLE_DRAG_THRESHOLD_PX
      : CARD_DRAG_THRESHOLD_PX;
    const scrollAncestor = findScrollableAncestor(sourceNode);
    const reducedMotion = prefersReducedMotion();

    let activated = false;
    let ghostEl: HTMLElement | null = null;
    let lastClientY = startY;
    let previousBodyCursor: string | null = null;
    let previousBodyUserSelect: string | null = null;
    let autoScrollActive = false;
    let autoScrollFrame: number | null = null;

    function computeDrop(clientY: number): ActiveDragState | null {
      const entries: ItemRectEntry[] = [];
      items.forEach((item, index) => {
        const node = itemRefs.current.get(getKey(item));
        if (!node) return;
        const nodeRect = node.getBoundingClientRect();
        entries.push({ index, top: nodeRect.top, bottom: nodeRect.bottom });
      });
      if (entries.length === 0) return null;

      let hovered: ItemRectEntry | undefined;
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
        clientY <= hoveredMidpoint ? 'before' : 'after';
      const hoveredIndex = hovered.index;
      let targetIndex: number;
      if (indicatorPosition === 'before') {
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

    function applyBodyDragLock(): void {
      if (previousBodyCursor === null) {
        previousBodyCursor = document.body.style.cursor;
      }
      if (previousBodyUserSelect === null) {
        previousBodyUserSelect = document.body.style.userSelect;
      }
      document.body.style.cursor = 'grabbing';
      document.body.style.userSelect = 'none';
    }

    function restoreBodyDragLock(): void {
      if (previousBodyCursor !== null) {
        document.body.style.cursor = previousBodyCursor;
        previousBodyCursor = null;
      }
      if (previousBodyUserSelect !== null) {
        document.body.style.userSelect = previousBodyUserSelect;
        previousBodyUserSelect = null;
      }
    }

    function createGhost(clientX: number, clientY: number): HTMLElement {
      const ghost = dragNode.cloneNode(true) as HTMLElement;
      stripGhostAttributes(ghost);
      ghost.setAttribute('aria-hidden', 'true');
      ghost.setAttribute('data-sortable-ghost', 'true');
      ghost.classList.add(
        'pointer-events-none',
        'select-none',
        'rounded-opt-lg',
        'overflow-hidden',
        'shadow-[var(--opt-toast-shadow)]'
      );
      ghost.style.position = 'fixed';
      ghost.style.left = `${clientX - offsetX}px`;
      ghost.style.top = `${clientY - offsetY}px`;
      ghost.style.width = `${dragWidth}px`;
      if (dragHeight > 0) {
        ghost.style.height = `${dragHeight}px`;
      }
      ghost.style.margin = '0';
      ghost.style.boxSizing = 'border-box';
      ghost.style.pointerEvents = 'none';
      ghost.style.zIndex = '9999';
      ghost.style.opacity = reducedMotion ? '1' : '0.92';
      ghost.style.transform = reducedMotion ? 'none' : 'scale(1.01)';
      ghost.style.transformOrigin = 'center';
      ghost.style.willChange = reducedMotion ? 'auto' : 'left, top';
      ghost.style.transition = reducedMotion
        ? 'none'
        : 'box-shadow 120ms ease, opacity 120ms ease';
      document.body.appendChild(ghost);
      return ghost;
    }

    function edgeScrollBy(clientY: number): boolean {
      if (!scrollAncestor) return false;
      const isDocumentScroller =
        scrollAncestor === document.scrollingElement ||
        scrollAncestor === document.documentElement ||
        scrollAncestor === document.body;
      const ancestorRect = scrollAncestor.getBoundingClientRect();
      const viewTop = isDocumentScroller ? 0 : ancestorRect.top;
      const viewBottom = isDocumentScroller
        ? window.innerHeight
        : ancestorRect.bottom;
      if (viewBottom <= viewTop) return false;

      let delta = 0;
      if (
        clientY < viewTop + EDGE_SCROLL_ZONE_PX &&
        clientY >= viewTop - EDGE_SCROLL_ZONE_PX
      ) {
        const ratio = Math.min(
          1,
          Math.max(
            0,
            (viewTop + EDGE_SCROLL_ZONE_PX - clientY) / EDGE_SCROLL_ZONE_PX
          )
        );
        delta = -Math.max(2, Math.round(ratio * EDGE_SCROLL_MAX_STEP_PX));
      } else if (
        clientY > viewBottom - EDGE_SCROLL_ZONE_PX &&
        clientY <= viewBottom + EDGE_SCROLL_ZONE_PX
      ) {
        const ratio = Math.min(
          1,
          Math.max(
            0,
            (clientY - (viewBottom - EDGE_SCROLL_ZONE_PX)) /
              EDGE_SCROLL_ZONE_PX
          )
        );
        delta = Math.max(2, Math.round(ratio * EDGE_SCROLL_MAX_STEP_PX));
      }
      if (delta === 0) return false;

      const before = scrollAncestor.scrollTop;
      const maxScroll = Math.max(
        0,
        scrollAncestor.scrollHeight - scrollAncestor.clientHeight
      );
      const next = Math.min(maxScroll, Math.max(0, before + delta));
      if (next === before) return false;
      scrollAncestor.scrollTop = next;
      return true;
    }

    function autoScrollTick(): void {
      if (!autoScrollActive) return;
      if (activated && edgeScrollBy(lastClientY)) {
        updateDrop(lastClientY);
      }
      autoScrollFrame = window.requestAnimationFrame(autoScrollTick);
    }

    function startAutoScroll(): void {
      if (autoScrollActive) return;
      if (typeof window.requestAnimationFrame !== 'function') return;
      autoScrollActive = true;
      autoScrollFrame = window.requestAnimationFrame(autoScrollTick);
    }

    function stopAutoScroll(): void {
      autoScrollActive = false;
      if (autoScrollFrame !== null) {
        window.cancelAnimationFrame(autoScrollFrame);
        autoScrollFrame = null;
      }
    }

    function cleanup(): void {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('keydown', onWindowKeyDown);
      window.removeEventListener('blur', onWindowBlur);
      stopAutoScroll();
      if (ghostEl) {
        ghostEl.remove();
        ghostEl = null;
      }
      restoreBodyDragLock();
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
      const pointerX =
        typeof ev.clientX === 'number' && Number.isFinite(ev.clientX)
          ? ev.clientX
          : 0;
      const pointerY =
        typeof ev.clientY === 'number' && Number.isFinite(ev.clientY)
          ? ev.clientY
          : 0;
      lastClientY = pointerY;
      if (!activated) {
        const distance = Math.hypot(pointerX - startX, pointerY - startY);
        if (distance < threshold) return;
        activated = true;
        window.getSelection()?.removeAllRanges();
        applyBodyDragLock();
        ghostEl = createGhost(pointerX, pointerY);
        startAutoScroll();
      }
      ev.preventDefault();
      if (ghostEl) {
        ghostEl.style.left = `${pointerX - offsetX}px`;
        ghostEl.style.top = `${pointerY - offsetY}px`;
      }
      updateDrop(pointerY);
      if (
        typeof window.requestAnimationFrame !== 'function' &&
        edgeScrollBy(pointerY)
      ) {
        updateDrop(pointerY);
      }
    }

    function onPointerUp(): void {
      const current = activeDragRef.current;
      const didActivate = activated;
      finish();
      if (!didActivate || !current) return;

      suppressClickRef.current = true;
      if (clickSuppressTimerRef.current !== null) {
        window.clearTimeout(clickSuppressTimerRef.current);
      }
      clickSuppressTimerRef.current = window.setTimeout(() => {
        suppressClickRef.current = false;
        clickSuppressTimerRef.current = null;
      }, CLICK_SUPPRESS_MS);

      if (current.targetIndex !== current.fromIndex) {
        onReorder(
          reorderArray(items, current.fromIndex, current.targetIndex),
          {
            fromIndex: current.fromIndex,
            toIndex: current.targetIndex,
          }
        );
      }
    }

    function onPointerCancel(): void {
      finish();
    }

    function onWindowBlur(): void {
      finish();
    }

    function onWindowKeyDown(ev: KeyboardEvent): void {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        finish();
      }
    }

    window.addEventListener('pointermove', onPointerMove, {
      passive: false,
    });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('keydown', onWindowKeyDown);
    window.addEventListener('blur', onWindowBlur);
    sessionCleanupRef.current = cleanup;
  };

  const handleItemPointerDown = (
    e: ReactPointerEvent<HTMLDivElement>,
    index: number
  ): void => {
    if (!allowCardDrag) return;
    if (isDisabled || items.length <= 1) return;
    if (activeDragRef.current || sessionCleanupRef.current) return;
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    if (target.closest('[data-drag-handle="true"]')) return;
    if (target.closest(INTERACTIVE_DRAG_IGNORE_SELECTOR)) return;
    beginDrag(e, index, false);
  };

  const buildControls = (index: number): OpticalSortableListItemControls => ({
    index,
    count: items.length,
    isDragging: activeDrag?.fromIndex === index,
    isDropTargetBefore:
      activeDrag !== null &&
      activeDrag.indicatorIndex === index &&
      activeDrag.indicatorPosition === 'before',
    isDropTargetAfter:
      activeDrag !== null &&
      activeDrag.indicatorIndex === index &&
      activeDrag.indicatorPosition === 'after',
    disabled: isDisabled,
    moveUp: () => {
      commitReorder(index, index - 1, false);
    },
    moveDown: () => {
      commitReorder(index, index + 1, false);
    },
    dragHandleProps: {
      role: 'button',
      tabIndex: isDisabled ? -1 : 0,
      'aria-label': itemLabel
        ? `Reorder ${itemLabel} ${index + 1} of ${items.length}`
        : `Reorder item ${index + 1} of ${items.length}`,
      'aria-roledescription': 'sortable list item',
      'data-drag-handle': 'true',
      onPointerDown: (event) => {
        beginDrag(event, index, true);
      },
      onKeyDown: (event) => {
        handleKeyDown(event, index);
      },
    },
  });

  const containerClassName = [
    'flex flex-col gap-1.5',
    lumaFocus ? 'optical-luma-list' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const renderIndicator = (position: DropPosition) => (
    <span
      aria-hidden="true"
      data-drop-indicator={position}
      className={[
        'pointer-events-none absolute inset-x-2 z-20 h-0.5 rounded-opt-md bg-accent-fg',
        position === 'before' ? '-top-0.5' : '-bottom-0.5',
      ].join(' ')}
    />
  );

  return (
    <div
      ref={containerRef}
      role="list"
      aria-label={ariaLabel}
      aria-disabled={isDisabled ? true : undefined}
      data-sortable-list="true"
      className={containerClassName}
    >
      {items.length === 0
        ? emptyState
        : items.map((item, index) => {
            const key = getKey(item);
            const controls = buildControls(index);
            const isDragging = activeDrag?.fromIndex === index;
            const isDropTarget =
              activeDrag !== null &&
              activeDrag.indicatorIndex === index &&
              activeDrag.fromIndex !== index;
            const indicatorPosition = isDropTarget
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
                data-dragging={isDragging ? 'true' : undefined}
                data-drop-target={isDropTarget ? 'true' : undefined}
                data-selected={
                  lumaFocus && (isDragging || isDropTarget)
                    ? 'true'
                    : undefined
                }
                onPointerDown={(event) => {
                  handleItemPointerDown(event, index);
                }}
                onClickCapture={(event) => {
                  if (!suppressClickRef.current) return;
                  suppressClickRef.current = false;
                  event.preventDefault();
                  event.stopPropagation();
                }}
                className={[
                  'relative rounded-opt-lg',
                  lumaFocus ? 'optical-luma-item' : '',
                  isDragging ? 'z-10 rounded-opt-lg bg-surface-3' : '',
                  isDropTarget ? 'z-10 rounded-opt-lg bg-surface-hover' : '',
                  itemClassName,
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {indicatorPosition
                  ? renderIndicator(indicatorPosition)
                  : null}
                {renderItem(item, controls)}
              </div>
            );
          })}
    </div>
  );
}

export default OpticalSortableList;
