'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { OpticalPopover, type OpticalPopoverRect } from './OpticalPopover.js';

export interface OpticalContextMenuItem {
  type?: 'item' | 'separator' | 'divider' | 'label';
  id?: string;
  label?: ReactNode;
  hint?: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  onSelect?: () => void;
}

export type OpticalContextMenuEventOrPosition =
  | { readonly clientX: number; readonly clientY: number }
  | { readonly x: number; readonly y: number };

export interface OpticalContextMenuMeta {
  rect?: OpticalPopoverRect | null;
  anchorRect?: OpticalPopoverRect | null;
  ariaLabel?: string;
  minWidth?: number;
  className?: string;
  onClose?: () => void;
}

export interface OpticalContextMenuOpenOptions {
  items: readonly OpticalContextMenuItem[];
  point?: { x: number; y: number } | null;
  rect?: OpticalPopoverRect | null;
  anchorRect?: OpticalPopoverRect | null;
  x?: number;
  y?: number;
  ariaLabel?: string;
  minWidth?: number;
  className?: string;
  onClose?: () => void;
}

export interface OpticalContextMenuContextValue {
  openMenu: {
    (options: OpticalContextMenuOpenOptions): void;
    (
      eventOrPos: OpticalContextMenuEventOrPosition | OpticalPopoverRect,
      items: readonly OpticalContextMenuItem[],
      meta?: OpticalContextMenuMeta
    ): void;
  };
  closeMenu: () => void;
  isOpen: boolean;
}

interface ActiveContextMenu {
  point: { x: number; y: number } | null;
  rect: OpticalPopoverRect | null;
  items: readonly OpticalContextMenuItem[];
  ariaLabel: string;
  minWidth?: number;
  className?: string;
  onClose?: () => void;
}

function isOpenOptions(value: unknown): value is OpticalContextMenuOpenOptions {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items)
  );
}

function normalizeVirtualRect(value: unknown): OpticalPopoverRect | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Partial<OpticalPopoverRect>;
  if (
    typeof candidate.left !== 'number' ||
    typeof candidate.top !== 'number'
  ) {
    return null;
  }
  if (
    typeof candidate.width !== 'number' &&
    typeof candidate.right !== 'number'
  ) {
    return null;
  }
  if (
    typeof candidate.height !== 'number' &&
    typeof candidate.bottom !== 'number'
  ) {
    return null;
  }
  const width =
    typeof candidate.width === 'number'
      ? candidate.width
      : (candidate.right as number) - candidate.left;
  const height =
    typeof candidate.height === 'number'
      ? candidate.height
      : (candidate.bottom as number) - candidate.top;
  return {
    left: candidate.left,
    top: candidate.top,
    width,
    height,
    right:
      typeof candidate.right === 'number'
        ? candidate.right
        : candidate.left + width,
    bottom:
      typeof candidate.bottom === 'number'
        ? candidate.bottom
        : candidate.top + height,
  };
}

function CheckIcon() {
  return (
    <svg
      className="h-3.5 w-3.5 shrink-0"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 7.5 5.5 10.5 11.5 3.5" />
    </svg>
  );
}

const ContextMenuContext = createContext<OpticalContextMenuContextValue | null>(null);

/**
 * Generic floating context menu provider backed by `OpticalPopover`.
 * Supports cursor points and virtual rects, separators, labels, disabled and
 * danger items, leading icons, and full Arrow / Home / End / Enter / Escape
 * keyboard navigation.
 */
export function OpticalContextMenuProvider({ children }: { children: ReactNode }) {
  const [menu, setMenu] = useState<ActiveContextMenu | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const menuRef = useRef<ActiveContextMenu | null>(null);
  const lastMenuRef = useRef<ActiveContextMenu | null>(null);
  menuRef.current = menu;

  const closeMenu = useCallback(() => {
    const current = menuRef.current;
    if (!current) return;
    setMenu(null);
    setActiveIndex(-1);
    current.onClose?.();
  }, []);

  const openMenu = useCallback(
    (
      first:
        | OpticalContextMenuOpenOptions
        | OpticalContextMenuEventOrPosition
        | OpticalPopoverRect,
      itemsArg?: readonly OpticalContextMenuItem[],
      metaArg?: OpticalContextMenuMeta
    ) => {
      let next: ActiveContextMenu;

      if (isOpenOptions(first)) {
        const rect = first.rect ?? first.anchorRect ?? null;
        const point =
          rect !== null
            ? null
            : first.point ??
              (typeof first.x === 'number' && typeof first.y === 'number'
                ? { x: first.x, y: first.y }
                : null);
        next = {
          point,
          rect,
          items: first.items.slice(),
          ariaLabel: first.ariaLabel ?? 'Context menu',
          minWidth: first.minWidth,
          className: first.className,
          onClose: first.onClose,
        };
      } else {
        const meta = metaArg;
        const rectFromMeta = meta?.rect ?? meta?.anchorRect ?? null;
        const rectFromArg = normalizeVirtualRect(first);
        const rect = rectFromMeta ?? rectFromArg;
        let point: { x: number; y: number } | null = null;
        if (!rect) {
          const candidate = first as {
            clientX?: unknown;
            clientY?: unknown;
            x?: unknown;
            y?: unknown;
          };
          if (
            typeof candidate.clientX === 'number' &&
            typeof candidate.clientY === 'number'
          ) {
            point = { x: candidate.clientX, y: candidate.clientY };
          } else if (
            typeof candidate.x === 'number' &&
            typeof candidate.y === 'number'
          ) {
            point = { x: candidate.x, y: candidate.y };
          }
        }
        next = {
          point,
          rect,
          items: (itemsArg ?? []).slice(),
          ariaLabel: meta?.ariaLabel ?? 'Context menu',
          minWidth: meta?.minWidth,
          className: meta?.className,
          onClose: meta?.onClose,
        };
      }

      lastMenuRef.current = next;
      setActiveIndex(-1);
      setMenu(next);
    },
    []
  ) as OpticalContextMenuContextValue['openMenu'];

  const enabledItemIndices = useMemo<number[]>(() => {
    const indices: number[] = [];
    if (!menu) return indices;
    menu.items.forEach((item, index) => {
      const itemType = item.type ?? 'item';
      if (itemType === 'item' && !item.disabled) {
        indices.push(index);
      }
    });
    return indices;
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const handleBlur = () => closeMenu();

    const handleKeyDown = (event: KeyboardEvent) => {
      switch (event.key) {
        case 'Escape':
          event.preventDefault();
          event.stopPropagation();
          closeMenu();
          break;
        case 'ArrowDown':
          event.preventDefault();
          setActiveIndex((prev) => {
            if (enabledItemIndices.length === 0) return -1;
            const currentPos = enabledItemIndices.indexOf(prev);
            if (currentPos < 0) return enabledItemIndices[0] ?? -1;
            const nextPos = (currentPos + 1) % enabledItemIndices.length;
            return enabledItemIndices[nextPos] ?? -1;
          });
          break;
        case 'ArrowUp':
          event.preventDefault();
          setActiveIndex((prev) => {
            if (enabledItemIndices.length === 0) return -1;
            const currentPos = enabledItemIndices.indexOf(prev);
            if (currentPos < 0) {
              return enabledItemIndices[enabledItemIndices.length - 1] ?? -1;
            }
            const nextPos =
              (currentPos - 1 + enabledItemIndices.length) %
              enabledItemIndices.length;
            return enabledItemIndices[nextPos] ?? -1;
          });
          break;
        case 'Home':
          event.preventDefault();
          setActiveIndex(enabledItemIndices[0] ?? -1);
          break;
        case 'End':
          event.preventDefault();
          setActiveIndex(
            enabledItemIndices[enabledItemIndices.length - 1] ?? -1
          );
          break;
        case 'Enter': {
          const targetIndex =
            activeIndex >= 0 ? activeIndex : (enabledItemIndices[0] ?? -1);
          const targetItem =
            targetIndex >= 0 ? menu.items[targetIndex] : undefined;
          if (
            targetItem &&
            (targetItem.type ?? 'item') === 'item' &&
            !targetItem.disabled
          ) {
            event.preventDefault();
            closeMenu();
            targetItem.onSelect?.();
          }
          break;
        }
        case 'Tab':
          closeMenu();
          break;
        default:
          break;
      }
    };

    window.addEventListener('blur', handleBlur);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menu, activeIndex, enabledItemIndices, closeMenu]);

  const contextValue = useMemo<OpticalContextMenuContextValue>(
    () => ({
      openMenu,
      closeMenu,
      isOpen: menu !== null,
    }),
    [openMenu, closeMenu, menu]
  );

  const displayedMenu = menu ?? lastMenuRef.current;
  const popoverClassName = [
    'max-h-[min(420px,calc(100dvh-16px))] max-w-[300px]',
    displayedMenu?.className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <ContextMenuContext.Provider value={contextValue}>
      {children}
      <OpticalPopover
        open={menu !== null}
        onClose={closeMenu}
        point={displayedMenu?.point ?? null}
        anchorRect={displayedMenu?.rect ?? null}
        role="menu"
        ariaLabel={displayedMenu?.ariaLabel ?? 'Context menu'}
        minWidth={displayedMenu?.minWidth ?? 196}
        className={popoverClassName}
      >
        {menu ? (
          <div
            aria-orientation="vertical"
            data-context-menu="true"
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            {menu.items.map((item, index) => {
              const itemType = item.type ?? 'item';
              const key = item.id ?? `${itemType}-${index}`;

              if (itemType === 'separator' || itemType === 'divider') {
                return (
                  <div
                    key={key}
                    role="separator"
                    className="my-1 h-px bg-divider"
                  />
                );
              }

              if (itemType === 'label') {
                return (
                  <div
                    key={key}
                    role="presentation"
                    className="px-2.5 py-1 text-[11px] font-medium uppercase tracking-wider text-ink-muted"
                  >
                    {item.label ?? ''}
                  </div>
                );
              }

              const isDisabled = item.disabled === true;
              const isActive = menu !== null && activeIndex === index && !isDisabled;
              const stateClass = isDisabled
                ? 'cursor-not-allowed text-ink-muted opacity-60'
                : isActive
                  ? item.danger
                    ? 'cursor-pointer bg-[var(--opt-status-danger-bg)] text-[var(--opt-status-danger-fg)]'
                    : 'cursor-pointer bg-accent-bg text-ink-primary'
                  : item.danger
                    ? 'cursor-pointer text-[var(--opt-status-danger-fg)] hover:bg-[var(--opt-status-danger-bg)]'
                    : 'cursor-pointer text-ink-secondary hover:bg-surface-hover hover:text-ink-primary';

              return (
                <button
                  key={key}
                  type="button"
                  role="menuitem"
                  disabled={isDisabled}
                  aria-disabled={isDisabled ? true : undefined}
                  data-active={isActive ? 'true' : undefined}
                  data-context-menu-item={item.id ?? String(index)}
                  onMouseEnter={() => {
                    if (!isDisabled) setActiveIndex(index);
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (isDisabled) return;
                    closeMenu();
                    item.onSelect?.();
                  }}
                  className={[
                    'flex w-full items-center gap-2 rounded-opt-sm px-2.5 py-1.5 text-left text-xs transition-colors duration-100 select-none focus-visible:outline-none',
                    stateClass,
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  {item.icon ? (
                    <span
                      className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center"
                      aria-hidden="true"
                    >
                      {item.icon}
                    </span>
                  ) : item.checked ? (
                    <CheckIcon />
                  ) : (
                    <span
                      className="inline-block h-3.5 w-3.5 shrink-0"
                      aria-hidden="true"
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate">
                    {item.label ?? ''}
                  </span>
                  {item.hint ? (
                    <span className="ml-auto shrink-0 font-mono text-[11px] text-ink-muted">
                      {item.hint}
                    </span>
                  ) : null}
                  {item.checked && item.icon ? (
                    <span className="shrink-0 text-accent-fg">
                      <CheckIcon />
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </OpticalPopover>
    </ContextMenuContext.Provider>
  );
}

/** Imperative context-menu controller backed by `<OpticalContextMenuProvider>`. */
export function useOpticalContextMenu(): OpticalContextMenuContextValue {
  const context = useContext(ContextMenuContext);
  if (!context) {
    throw new Error(
      'useOpticalContextMenu must be used within an OpticalContextMenuProvider'
    );
  }
  return context;
}

export default OpticalContextMenuProvider;
