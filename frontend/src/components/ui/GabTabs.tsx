import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  OpticalFileTabs,
  type OpticalFileTabItem,
} from "../../optical/react/index.js";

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

interface BrowserTabsProps {
  items: readonly GabTabItem[];
  value: string;
  onChange: (id: string) => void;
  size: GabTabsSize;
  trailing?: ReactNode;
  className?: string;
  ariaLabel?: string;
}

function BrowserTabs({
  items,
  value,
  onChange,
  size,
  trailing,
  className = "",
  ariaLabel,
}: BrowserTabsProps) {
  const opticalItems = items.map<OpticalFileTabItem>((item) => ({
    id: item.id,
    label: (
      <span className="inline-flex min-w-0 items-center gap-1.5">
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
      </span>
    ),
    icon: item.icon,
    disabled: item.disabled,
    onClose: item.onClose,
    closeAriaLabel: item.onClose
      ? (item.closeAriaLabel ?? "关闭标签页")
      : item.closeAriaLabel,
  }));

  return (
    <OpticalFileTabs
      items={opticalItems}
      value={value}
      onChange={onChange}
      trailing={trailing}
      size={size}
      ariaLabel={ariaLabel ?? "标签页"}
      className={[
        "gab-browser-tab max-w-none rounded-none",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    />
  );
}

interface InlineTabsProps {
  items: readonly GabTabItem[];
  value: string;
  onChange: (id: string) => void;
  variant: "underline" | "segmented";
  size: GabTabsSize;
  className?: string;
  ariaLabel?: string;
}

function InlineTabs({
  items,
  value,
  onChange,
  variant,
  size,
  className = "",
  ariaLabel,
}: InlineTabsProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [indicator, setIndicator] = useState<IndicatorRect>({
    left: 0,
    width: 0,
    top: 0,
    height: 0,
  });
  const [measured, setMeasured] = useState(false);

  const activeIndex = items.findIndex((item) => item.id === value);

  const measure = useCallback(() => {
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
  }, [activeIndex]);

  useLayoutEffect(() => {
    measure();
  }, [measure, items.length, variant, size]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(container);
    const activeButton =
      activeIndex >= 0 ? buttonRefs.current[activeIndex] : null;
    if (activeButton) ro.observe(activeButton);
    return () => ro.disconnect();
  }, [measure, activeIndex]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleResize = () => measure();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [measure]);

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

  const tablistNode = (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      data-variant={variant}
      data-ready={measured ? "true" : "false"}
      className={containerClasses}
    >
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

/**
 * GabTabs — SSOT Optical Lens tabs adapter.
 * - `browser`: delegates to upstream `OpticalFileTabs` while composing GAB's
 *   count/badge-dot metadata, Chinese close labels, and `trailing` slot.
 * - `segmented`: exact Optical track + gliding pill with GAB role="tab" semantics.
 * - `underline`: borderless `.optical-file-tab` fallback.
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
  if (variant === "browser") {
    return (
      <BrowserTabs
        items={items}
        value={value}
        onChange={onChange}
        size={size}
        trailing={trailing}
        className={className}
        ariaLabel={ariaLabel}
      />
    );
  }

  return (
    <InlineTabs
      items={items}
      value={value}
      onChange={onChange}
      variant={variant}
      size={size}
      className={className}
      ariaLabel={ariaLabel}
    />
  );
}

export default GabTabs;
