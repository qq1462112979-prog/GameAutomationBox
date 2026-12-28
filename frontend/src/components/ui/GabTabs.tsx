import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { X } from "lucide-react";

export interface GabTabItem {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  count?: number | string;
  disabled?: boolean;
  badgeDot?: boolean;
  /** Optional close handler for browser-style closable tabs (renders inline × button). */
  onClose?: () => void;
  /** Accessible label for the inline close button. */
  closeAriaLabel?: string;
}

export type GabTabsVariant = "underline" | "segmented" | "browser";
export type GabTabsSize = "sm" | "md";

export interface GabTabsProps {
  items: readonly GabTabItem[];
  value: string;
  onChange: (id: string) => void;
  variant?: GabTabsVariant;
  size?: GabTabsSize;
  /** Optional trailing controls aligned at the end of a `browser` tab bar above the full-width hairline. */
  trailing?: ReactNode;
  className?: string;
  ariaLabel?: string;
}

interface IndicatorRect {
  left: number;
  width: number;
  top: number;
  height: number;
}

/**
 * GabTabs — SSOT Optical Lens tabs component.
 * - `segmented`: Exact Optical `.optical-seg-group` track (`--opt-seg-track`,
 *   rounded-full, 0px border) with gliding pill (`--opt-seg-bg` + `--opt-seg-shadow`).
 * - `browser`: Chrome/Edge-style folder tabs with rounded top corners, concave
 *   bottom corner fillets, optional inline close button, and a full-width
 *   lightweight bottom hairline divider (`--opt-divider`).
 * - `underline`: Borderless Optical `.optical-file-tab` fallback.
 * Full keyboard navigation: ArrowLeft / ArrowRight / Home / End.
 */
export function GabTabs({
  items,
  value,
  onChange,
  variant = "underline",
  size = "md",
  trailing,
  className = "",
  ariaLabel,
}: GabTabsProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [indicator, setIndicator] = useState<IndicatorRect>({
    left: 0,
    width: 0,
    top: 0,
    height: 0,
  });
  const [measured, setMeasured] = useState(false);

  const isBrowser = variant === "browser";
  const activeIndex = items.findIndex((item) => item.id === value);

  const measure = useCallback(() => {
    if (isBrowser) {
      setMeasured(true);
      return;
    }
    const container = containerRef.current;
    const activeButton =
      activeIndex >= 0 ? buttonRefs.current[activeIndex] : null;
    if (!container || !activeButton) {
      setMeasured(false);
      return;
    }
    const left = activeButton.offsetLeft;
    const width = activeButton.offsetWidth;
    const top = activeButton.offsetTop;
    const height = activeButton.offsetHeight;
    setIndicator((prev) =>
      prev.left === left &&
      prev.width === width &&
      prev.top === top &&
      prev.height === height
        ? prev
        : { left, width, top, height },
    );
    setMeasured(width > 0);
  }, [activeIndex, isBrowser]);

  useLayoutEffect(() => {
    measure();
  }, [measure, items.length, variant, size]);

  useEffect(() => {
    if (isBrowser) return;
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(container);
    const activeButton =
      activeIndex >= 0 ? buttonRefs.current[activeIndex] : null;
    if (activeButton) ro.observe(activeButton);
    return () => ro.disconnect();
  }, [measure, activeIndex, isBrowser]);

  useEffect(() => {
    if (isBrowser || typeof window === "undefined") return;
    const handleResize = () => measure();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [measure, isBrowser]);

  const focusTab = (index: number) => {
    const total = items.length;
    if (total === 0) return;
    let next = ((index % total) + total) % total;
    for (let attempts = 0; attempts < total; attempts += 1) {
      const item = items[next];
      if (item && !item.disabled) {
        buttonRefs.current[next]?.focus();
        if (item.id !== value) onChange(item.id);
        return;
      }
      next = (next + 1) % total;
    }
  };

  const handleKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      focusTab(index + 1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      focusTab(index - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusTab(0);
    } else if (event.key === "End") {
      event.preventDefault();
      focusTab(items.length - 1);
    }
  };

  if (isBrowser) {
    const tabHeightClass = size === "sm" ? "h-8 text-xs" : "h-9 text-[13px]";
    return (
      <div
        className={`gab-browser-tabs-bar ${className}`.trim()}
        data-size={size}
      >
        <div
          ref={containerRef}
          role="tablist"
          aria-label={ariaLabel}
          data-variant="browser"
          className="gab-browser-tabs-list gab-scroll-thin flex min-w-0 flex-1 items-end overflow-x-auto pl-2.5 pr-2 pt-0.5"
        >
          {items.map((item, index) => {
            const selected = item.id === value;
            const hasClose = Boolean(item.onClose);
            return (
              <div
                key={item.id}
                data-active={selected ? "true" : "false"}
                className={`gab-browser-tab ${tabHeightClass}`}
              >
                <button
                  ref={(node) => {
                    buttonRefs.current[index] = node;
                  }}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-current={selected ? "page" : undefined}
                  data-active={selected ? "true" : undefined}
                  disabled={item.disabled}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => {
                    if (!item.disabled && item.id !== value) onChange(item.id);
                  }}
                  onKeyDown={(event) => handleKeyDown(event, index)}
                  className={`gab-browser-tab-btn inline-flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 whitespace-nowrap font-medium focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45 ${
                    hasClose ? "pl-3 pr-1.5" : "px-3.5"
                  }`}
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
                  {item.badgeDot ? (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-info"
                      aria-hidden="true"
                    />
                  ) : null}
                  {item.count !== undefined && item.count !== null ? (
                    <span className="optical-tabular shrink-0 font-mono text-[11px] tabular-nums opacity-65">
                      {item.count}
                    </span>
                  ) : null}
                </button>
                {hasClose ? (
                  <button
                    type="button"
                    aria-label={item.closeAriaLabel ?? "关闭标签页"}
                    title={item.closeAriaLabel ?? "关闭标签页"}
                    onClick={(event) => {
                      event.stopPropagation();
                      item.onClose?.();
                    }}
                    className="gab-browser-tab-close mr-1.5 inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-[var(--opt-surface-hover)] hover:text-ink-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--opt-focus-outline)]"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
        {trailing ? (
          <div className="flex shrink-0 items-center gap-1 pb-1 pr-1">
            {trailing}
          </div>
        ) : null}
      </div>
    );
  }

  const isSegmented = variant === "segmented";
  const tabSizeClass =
    size === "sm"
      ? isSegmented
        ? "h-6 px-2.5 text-[11px]"
        : "h-7 px-2.5 text-xs"
      : isSegmented
        ? "h-7 px-3 text-xs"
        : "h-8 px-3 text-[13px]";

  const containerClasses = [
    "gab-tabs-container relative inline-flex items-center isolate",
    isSegmented
      ? "gab-tabs-segmented w-max gap-0.5 rounded-full p-[3px]"
      : "max-w-full gap-1",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const indicatorNode = (
    <span
      aria-hidden="true"
      className="gab-tabs-indicator absolute left-0 top-0 z-0"
      style={{
        width: `${indicator.width}px`,
        height: `${indicator.height}px`,
        transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`,
        borderRadius: isSegmented ? "9999px" : "var(--opt-radius-sm)",
      }}
    />
  );

  const tablistNode = (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      data-variant={variant}
      data-ready={measured ? "true" : "false"}
      className={containerClasses}
    >
      {indicatorNode}
      {items.map((item, index) => {
        const selected = item.id === value;
        const tabClasses = [
          "gab-focus-text relative z-10 inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap font-medium focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45",
          isSegmented ? "rounded-full" : "rounded-opt-sm",
          tabSizeClass,
        ].join(" ");
        return (
          <button
            key={item.id}
            ref={(node) => {
              buttonRefs.current[index] = node;
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-current={selected ? "page" : undefined}
            data-active={selected ? "true" : undefined}
            disabled={item.disabled}
            tabIndex={selected ? 0 : -1}
            onClick={() => {
              if (!item.disabled && item.id !== value) onChange(item.id);
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={tabClasses}
          >
            {item.icon ? (
              <span
                className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center"
                aria-hidden="true"
              >
                {item.icon}
              </span>
            ) : null}
            <span className="min-w-0 truncate">{item.label}</span>
            {item.badgeDot ? (
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-info"
                aria-hidden="true"
              />
            ) : null}
            {item.count !== undefined && item.count !== null ? (
              <span className="optical-tabular shrink-0 font-mono text-[11px] tabular-nums opacity-65">
                {item.count}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );

  if (isSegmented) {
    return <div className="optical-seg-scroll">{tablistNode}</div>;
  }

  return tablistNode;
}

export default GabTabs;
