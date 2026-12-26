import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Clock } from "lucide-react";
import { PopoverShell } from "../overlay/PopoverShell.js";

const DEFAULT_TIME = "08:00";
const TRIGGER_GAP = 4;
const MIN_POPOVER_WIDTH = 136;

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

  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const committedRef = useRef(normalizedValue);
  const draftRef = useRef(normalizedValue);

  committedRef.current = committed;
  draftRef.current = draft;

  useEffect(() => {
    committedRef.current = normalizedValue;
    draftRef.current = normalizedValue;
    setCommitted(normalizedValue);
    setDraft(normalizedValue);
  }, [normalizedValue]);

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
    draftRef.current = committedRef.current;
    setDraft(committedRef.current);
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

  const handleInputChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>): void => {
      const next = event.target.value;
      draftRef.current = next;
      setDraft(next);
    },
    [],
  );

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
        closePopover();
      }
    },
    [applyCommit, closePopover],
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

  const activeHour = committed.slice(0, 2);
  const activeMinute = committed.slice(3, 5);

  useEffect(() => {
    if (!open || disabled) return;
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
  }, [open, disabled]);

  const stopMouseDown = (event: ReactMouseEvent<HTMLElement>): void => {
    event.preventDefault();
  };

  const optionClass = (active: boolean): string =>
    [
      "optical-tabular inline-flex h-7 w-full shrink-0 cursor-pointer items-center justify-center rounded-opt-sm font-mono text-xs transition-colors duration-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ink-subtle",
      active
        ? "bg-accent-bg font-semibold text-accent-fg"
        : "text-ink-secondary hover:bg-surface-hover hover:text-ink-primary",
    ].join(" ");

  return (
    <div
      ref={rootRef}
      className={["relative inline-flex w-full items-center", className ?? null]
        .filter(Boolean)
        .join(" ")}
    >
      <div
        className={`optical-prism prism-hover prism-focus-within relative flex h-8 w-full items-center rounded-opt-md bg-surface-2 ${
          open ? "prism-active" : ""
        }`}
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
          className="optical-tabular h-full w-full bg-transparent pl-3 pr-9 font-mono text-xs text-ink-primary placeholder:text-ink-subtle focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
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
          className="gab-focus-text absolute right-1 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <PopoverShell
        open={open && !disabled}
        onClose={closePopover}
        anchorRef={rootRef}
        align="left"
        placement="auto"
        offset={TRIGGER_GAP}
        minWidth={MIN_POPOVER_WIDTH}
        matchAnchorWidth
        role="dialog"
        ariaLabel={ariaLabel ? `${ariaLabel} 时间选择` : "时间选择"}
        className="flex h-[240px] max-h-[min(240px,calc(100dvh-16px))] flex-col overflow-hidden p-1.5"
      >
        <div
          ref={menuRef}
          data-timepicker-portal="true"
          onMouseDown={stopMouseDown}
          className="flex min-h-0 flex-1 gap-1 overflow-hidden"
        >
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="shrink-0 px-2 pb-1 pt-0.5 text-center text-xs font-semibold tracking-wider text-ink-muted">
              时
            </div>
            <div
              role="group"
              aria-label="小时"
              className="gab-scroll-thin flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain p-0.5"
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
              className="gab-scroll-thin flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain p-0.5"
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
      </PopoverShell>
    </div>
  );
}

export default TimePicker;
