'use client';

import {
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';

export interface OpticalFileTabItem {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  /** Optional close handler for browser-style closable tabs. */
  onClose?: () => void;
  /** Accessible label for the inline close button. */
  closeAriaLabel?: string;
  title?: string;
}

export interface OpticalFileTabsProps {
  items: readonly OpticalFileTabItem[];
  value: string;
  onChange: (id: string) => void;
  /** Optional item-level close fallback called with the tab id. */
  onClose?: (id: string) => void;
  /** Optional trailing controls aligned with the tab bar. */
  extra?: ReactNode;
  /** Alias for `extra`. */
  trailing?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
  ariaLabel?: string;
}

function CloseIcon() {
  return (
    <svg
      className="h-3 w-3"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M3 3l6 6M9 3 3 9" />
    </svg>
  );
}

/**
 * Browser-folder file tab bar using `.optical-file-tab` with concave bottom
 * fillets on the active tab, optional inline close buttons, leading icons,
 * trailing `extra` controls, and full ArrowLeft / ArrowRight / Home / End
 * keyboard navigation.
 */
export function OpticalFileTabs({
  items,
  value,
  onChange,
  onClose,
  extra,
  trailing,
  size = 'md',
  className = '',
  ariaLabel = 'File tabs',
}: OpticalFileTabsProps) {
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const activeIndex = items.findIndex((item) => item.id === value);
  const firstEnabledIndex = items.findIndex((item) => !item.disabled);
  const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;
  const tabStopIndex =
    activeItem && !activeItem.disabled ? activeIndex : firstEnabledIndex;

  const focusTab = (startIndex: number, step: 1 | -1) => {
    const total = items.length;
    if (total === 0) return;
    let index = ((startIndex % total) + total) % total;
    for (let attempts = 0; attempts < total; attempts += 1) {
      const item = items[index];
      if (item && !item.disabled) {
        buttonRefs.current[index]?.focus();
        if (item.id !== value) onChange(item.id);
        return;
      }
      index = (((index + step) % total) + total) % total;
    }
  };

  const handleKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      focusTab(index + 1, 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      focusTab(index - 1, -1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusTab(0, 1);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusTab(items.length - 1, -1);
    }
  };

  const trailingContent = extra ?? trailing;

  return (
    <div
      className={['optical-file-tabs-bar', className].filter(Boolean).join(' ')}
    >
      <div
        role="tablist"
        aria-label={ariaLabel}
        data-variant="browser"
        className="optical-file-tabs-list optical-thin-scroll relative flex min-w-0 flex-1 items-end overflow-x-auto px-2.5 pt-1"
      >
        {items.map((item, index) => {
          const selected = item.id === value;
          const hasClose = Boolean(item.onClose || onClose);

          return (
            <div
              key={item.id}
              data-fillets="true"
              data-size={size}
              data-active={selected ? 'true' : 'false'}
              onClick={() => {
                if (!item.disabled && item.id !== value) onChange(item.id);
              }}
              className={[
                'optical-file-tab group select-none',
                item.disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer',
              ]
                .filter(Boolean)
                .join(' ')}
            >
              <button
                ref={(node) => {
                  buttonRefs.current[index] = node;
                }}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-current={selected ? 'page' : undefined}
                disabled={item.disabled}
                tabIndex={index === tabStopIndex ? 0 : -1}
                title={item.title}
                onKeyDown={(event) => handleKeyDown(event, index)}
                className={[
                  'optical-file-tab-btn inline-flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 whitespace-nowrap border-0 bg-transparent font-medium leading-none text-inherit outline-none focus-visible:outline-none disabled:cursor-not-allowed',
                  hasClose ? 'pl-3 pr-1.5' : 'px-3.5',
                ].join(' ')}
              >
                {item.icon ? (
                  <span
                    className="inline-flex h-4 w-4 shrink-0 items-center justify-center"
                    aria-hidden="true"
                  >
                    {item.icon}
                  </span>
                ) : null}
                <span className="min-w-0 truncate">{item.label}</span>
              </button>

              {hasClose ? (
                <button
                  type="button"
                  aria-label={item.closeAriaLabel ?? 'Close tab'}
                  title={item.closeAriaLabel ?? 'Close tab'}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (item.onClose) item.onClose();
                    else if (onClose) onClose(item.id);
                  }}
                  className="mr-1.5 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors duration-150 hover:bg-[var(--opt-surface-hover)] hover:text-ink-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--opt-focus-outline)]"
                >
                  <CloseIcon />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      {trailingContent ? (
        <div className="flex shrink-0 items-center gap-1 pb-1 pr-1">
          {trailingContent}
        </div>
      ) : null}
    </div>
  );
}

export default OpticalFileTabs;
