import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";

const DEFAULT_TIME = "08:00";
const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 3;
const MIN_POPOVER_WIDTH = 136;
const MAX_POPOVER_HEIGHT = 240;
const FALLBACK_VIEWPORT_WIDTH = 1024;
const FALLBACK_VIEWPORT_HEIGHT = 768;

const HOURS: readonly string[] = Array.from({ length: 24 }, (_, hour) =>
  pad2(hour),
);
const MINUTES: readonly string[] = Array.from({ length: 60 }, (_, minute) =>
  pad2(minute),
);

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Normalize common time inputs to "HH:MM".
 * Accepts "05:40", "5:4", "0540", full-width colons, etc.
 * Returns `fallback` (default "08:00") when the input is empty or out of range.
 */
export function normalizeTimeStr(raw: string, fallback = DEFAULT_TIME): string {
  const fallbackValue = fallback ?? DEFAULT_TIME;
  const s = (typeof raw === "string" ? raw : "").trim();
  if (!s) return fallbackValue;

  let hh = -1;
  let mm = -1;

  const colonMatch = /^(\d{1,2})\s*[:：]\s*(\d{1,2})$/.exec(s);
  if (colonMatch) {
    hh = Number.parseInt(colonMatch[1], 10);
    mm = Number.parseInt(colonMatch[2], 10);
  } else if (/^\d{4}$/.test(s)) {
    hh = Number.parseInt(s.slice(0, 2), 10);
    mm = Number.parseInt(s.slice(2, 4), 10);
  }

  if (
    Number.isNaN(hh) ||
    Number.isNaN(mm) ||
    hh < 0 ||
    hh > 23 ||
    mm < 0 ||
    mm > 59
  ) {
    return fallbackValue;
  }

  return `${pad2(hh)}:${pad2(mm)}`;
}

export interface TimePickerProps {
  /** Current committed time in "HH:MM" format. */
  value: string;
  /** Called with the normalized "HH:MM" value when committed. */
  onChange: (next: string) => void;
  id?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  placeholder?: string;
}

interface PopoverPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: "top" | "bottom";
}

type TimePart = "h" | "m";

export function TimePicker({
  value,
  onChange,
  id,
  disabled = false,
  ariaLabel,
  className,
  placeholder = DEFAULT_TIME,
}: TimePickerProps) {
  const normalizedValue = normalizeTimeStr(value, DEFAULT_TIME);

  const [committed, setCommitted] = useState(normalizedValue);
  const [draft, setDraft] = useState(normalizedValue);
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<PopoverPosition | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const committedRef = useRef(normalizedValue);
  const draftRef = useRef(normalizedValue);

  // Keep local refs in sync with the latest render without waiting for effects.
  committedRef.current = committed;
  draftRef.current = draft;

  // Sync local state when the controlled value changes externally.
  useEffect(() => {
    committedRef.current = normalizedValue;
    draftRef.current = normalizedValue;
    setCommitted(normalizedValue);
    setDraft(normalizedValue);
  }, [normalizedValue]);

  // Close the popover if the control becomes disabled.
  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const applyCommit = useCallback(
    (next: string, force = false): void => {
      const previous = committedRef.current;
      committedRef.current = next;
      draftRef.current = next;
      setCommitted(next);
      setDraft(next);
      if (force || next !== previous) {
        onChange(next);
      }
    },
    [onChange],
  );

  const normalizeDraftToCommitted = useCallback((): void => {
    const next = normalizeTimeStr(draftRef.current, committedRef.current);
    if (next !== committedRef.current) {
      applyCommit(next);
    } else {
      draftRef.current = next;
      setDraft(next);
    }
  }, [applyCommit]);

  const openPopover = useCallback((): void => {
    if (disabled) return;
    normalizeDraftToCommitted();
    setOpen(true);
  }, [disabled, normalizeDraftToCommitted]);

  const closePopover = useCallback((): void => {
    setOpen(false);
  }, []);

  const handleToggle = useCallback((): void => {
    if (disabled) return;
    if (open) {
      closePopover();
      return;
    }
    openPopover();
  }, [closePopover, disabled, open, openPopover]);

  const handleInputClick = useCallback((): void => {
    if (disabled || open) return;
    openPopover();
  }, [disabled, open, openPopover]);

  const handleInputChange = useCallback((event: ChangeEvent<HTMLInputElement>): void => {
    const next = event.target.value;
    draftRef.current = next;
    setDraft(next);
  }, []);

  const handleBlur = useCallback((): void => {
    const next = normalizeTimeStr(draftRef.current, committedRef.current);
    if (next !== committedRef.current) {
      applyCommit(next);
    } else {
      draftRef.current = next;
      setDraft(next);
    }
  }, [applyCommit]);

  const handleInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>): void => {
      if (event.key === "Enter") {
        event.preventDefault();
        const next = normalizeTimeStr(draftRef.current, committedRef.current);
        if (next !== committedRef.current) {
          applyCommit(next);
        } else {
          draftRef.current = next;
          setDraft(next);
        }
        setOpen(false);
        inputRef.current?.blur();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        draftRef.current = committedRef.current;
        setDraft(committedRef.current);
        setOpen(false);
      }
    },
    [applyCommit],
  );

  const handleSelectOption = useCallback(
    (part: TimePart, optionValue: string): void => {
      const [currentHour, currentMinute] = committedRef.current.split(":");
      const nextHour = part === "h" ? optionValue : currentHour;
      const nextMinute = part === "m" ? optionValue : currentMinute;
      applyCommit(`${nextHour}:${nextMinute}`, true);
    },
    [applyCommit],
  );

  const updatePosition = useCallback((): void => {
    const anchor = rootRef.current;
    if (!anchor) return;

    const rect = anchor.getBoundingClientRect();
    const vw =
      window.innerWidth ||
      document.documentElement.clientWidth ||
      FALLBACK_VIEWPORT_WIDTH;
    const vh =
      window.innerHeight ||
      document.documentElement.clientHeight ||
      FALLBACK_VIEWPORT_HEIGHT;

    const width = Math.min(
      Math.max(rect.width, MIN_POPOVER_WIDTH),
      Math.max(120, vw - VIEWPORT_MARGIN * 2),
    );
    const left = Math.min(
      Math.max(rect.left, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN),
    );

    const menu = menuRef.current;
    const measuredHeight = menu
      ? Math.max(menu.scrollHeight, menu.offsetHeight)
      : MAX_POPOVER_HEIGHT;
    const naturalHeight = Math.min(
      measuredHeight || MAX_POPOVER_HEIGHT,
      MAX_POPOVER_HEIGHT,
    );

    const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - VIEWPORT_MARGIN;
    const placement: "top" | "bottom" =
      spaceBelow < naturalHeight && rect.top > naturalHeight + 12
        ? "top"
        : "bottom";

    const available = placement === "bottom" ? spaceBelow : spaceAbove;
    const maxHeight = Math.max(
      96,
      Math.min(naturalHeight, Math.floor(available)),
    );
    const visibleHeight = Math.min(naturalHeight, maxHeight);

    let top =
      placement === "bottom"
        ? Math.min(vh - visibleHeight - VIEWPORT_MARGIN, rect.bottom + TRIGGER_GAP)
        : Math.max(VIEWPORT_MARGIN, rect.top - TRIGGER_GAP - visibleHeight);
    top = Math.min(
      Math.max(top, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, vh - visibleHeight - VIEWPORT_MARGIN),
    );

    const next: PopoverPosition = {
      top: Math.round(top),
      left: Math.round(left),
      width: Math.round(width),
      maxHeight: Math.round(maxHeight),
      placement,
    };

    setMenuPos((prev) => {
      if (
        prev &&
        prev.top === next.top &&
        prev.left === next.left &&
        prev.width === next.width &&
        prev.maxHeight === next.maxHeight &&
        prev.placement === next.placement
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  // Measure and clamp the popover to the viewport whenever it opens.
  useLayoutEffect(() => {
    if (!open || disabled) return;
    updatePosition();
  }, [disabled, open, updatePosition]);

  // Close on outside pointerdown/mousedown, outside scroll, resize, or Escape.
  useEffect(() => {
    if (!open) return;

    const isInside = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return false;
      return Boolean(
        rootRef.current?.contains(target) || menuRef.current?.contains(target),
      );
    };

    const handlePointerDown = (event: Event): void => {
      if (isInside(event.target)) return;
      setOpen(false);
    };

    const handleScroll = (event: Event): void => {
      if (isInside(event.target)) return;
      setOpen(false);
    };

    const handleResize = (): void => {
      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      draftRef.current = committedRef.current;
      setDraft(committedRef.current);
      setOpen(false);
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("mousedown", handlePointerDown, true);
    document.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleResize);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("mousedown", handlePointerDown, true);
      document.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  const isMenuVisible = open && menuPos !== null;
  const activeHour = committed.slice(0, 2);
  const activeMinute = committed.slice(3, 5);

  // Center the active hour and minute options when the popover opens.
  useEffect(() => {
    if (!isMenuVisible) return;
    const menu = menuRef.current;
    if (!menu) return;
    const activeOptions = menu.querySelectorAll<HTMLElement>(
      '[data-active="true"]',
    );
    activeOptions.forEach((optionEl) => {
      if (typeof optionEl.scrollIntoView === "function") {
        optionEl.scrollIntoView({ block: "center" });
      }
    });
  }, [isMenuVisible]);

  const menuStyle: CSSProperties = menuPos
    ? {
        top: `${menuPos.top}px`,
        left: `${menuPos.left}px`,
        width: `${menuPos.width}px`,
        maxHeight: `${menuPos.maxHeight}px`,
      }
    : {
        top: "0px",
        left: "0px",
        width: `${MIN_POPOVER_WIDTH}px`,
        maxHeight: `${MAX_POPOVER_HEIGHT}px`,
      };

  const stopMouseDown = (event: ReactMouseEvent<HTMLElement>): void => {
    event.preventDefault();
  };

  const optionClass = (active: boolean): string =>
    [
      "optical-tabular inline-flex h-7 w-full shrink-0 cursor-pointer items-center justify-center rounded-opt-md font-mono text-xs transition-colors duration-100",
      active
        ? "bg-accent-bg font-semibold text-accent-fg"
        : "text-ink-secondary hover:bg-surface-hover hover:text-ink-primary",
    ].join(" ");

  const canPortal = typeof document !== "undefined";

  return (
    <div
      ref={rootRef}
      className={[
        "relative inline-flex w-full items-center",
        className ?? null,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <input
        ref={inputRef}
        id={id}
        type="text"
        value={draft}
        maxLength={5}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        onClick={handleInputClick}
        onChange={handleInputChange}
        onBlur={handleBlur}
        onKeyDown={handleInputKeyDown}
        className="optical-tabular h-9 w-full rounded-opt-md bg-surface-3 pl-3 pr-9 font-mono text-xs text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-muted hover:bg-surface-hover focus:bg-surface-2 disabled:cursor-not-allowed disabled:text-ink-muted"
      />
      <button
        type="button"
        tabIndex={-1}
        disabled={disabled}
        aria-label="选择时间"
        title="选择时间"
        aria-haspopup="dialog"
        aria-expanded={open}
        onMouseDown={stopMouseDown}
        onClick={handleToggle}
        className="absolute right-1 inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-opt-md text-ink-muted transition-colors duration-150 hover:bg-surface-hover hover:text-ink-primary focus-visible:outline-none focus-visible:shadow-[var(--gab-focus-ring)] disabled:cursor-not-allowed disabled:text-ink-muted"
      >
        <svg
          className="h-3.5 w-3.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="10" />
          <polyline points="12 6 12 12 16 14" />
        </svg>
      </button>

      {canPortal && open
        ? createPortal(
            <div
              ref={menuRef}
              role="dialog"
              aria-label={ariaLabel ? `${ariaLabel} 时间选择` : "时间选择"}
              data-open={isMenuVisible ? "true" : "false"}
              data-placement={menuPos?.placement ?? "bottom"}
              data-timepicker-portal="true"
              onMouseDown={stopMouseDown}
              className="optical-popover flex flex-col rounded-opt-lg bg-surface-2 p-1.5 shadow-[var(--gab-shadow-modal)]"
              style={menuStyle}
            >
              <div className="flex min-h-0 flex-1 gap-1 overflow-hidden">
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <div className="shrink-0 px-2 pb-1 pt-0.5 text-center text-xs font-semibold tracking-wider text-ink-muted">
                    时
                  </div>
                  <div
                    role="group"
                    aria-label="小时"
                    className="optical-thin-scroll flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-0.5"
                  >
                    {HOURS.map((hh) => {
                      const active = hh === activeHour;
                      return (
                        <button
                          key={hh}
                          type="button"
                          data-part="h"
                          data-val={hh}
                          data-active={active ? "true" : "false"}
                          aria-pressed={active}
                          onClick={() => handleSelectOption("h", hh)}
                          className={optionClass(active)}
                        >
                          {hh}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <div className="shrink-0 px-2 pb-1 pt-0.5 text-center text-xs font-semibold tracking-wider text-ink-muted">
                    分
                  </div>
                  <div
                    role="group"
                    aria-label="分钟"
                    className="optical-thin-scroll flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-0.5"
                  >
                    {MINUTES.map((mm) => {
                      const active = mm === activeMinute;
                      return (
                        <button
                          key={mm}
                          type="button"
                          data-part="m"
                          data-val={mm}
                          data-active={active ? "true" : "false"}
                          aria-pressed={active}
                          onClick={() => handleSelectOption("m", mm)}
                          className={optionClass(active)}
                        >
                          {mm}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

export default TimePicker;
