import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import { ChevronDown } from "lucide-react";

export interface SectionHeaderProps {
  icon?: ReactNode;
  title: string;
  badge?: ReactNode;
  actions?: ReactNode;
  collapsible?: boolean;
  open?: boolean;
  onToggle?: () => void;
  ariaLabel?: string;
  density?: "default" | "compact";
  className?: string;
}

const DENSITY_CLASS: Record<NonNullable<SectionHeaderProps["density"]>, string> = {
  default: "px-4 py-3 text-[14px]",
  compact: "px-3.5 py-2.5 text-[13px]",
};

export function SectionHeader({
  icon,
  title,
  badge,
  actions,
  collapsible = false,
  open = true,
  onToggle,
  ariaLabel,
  density = "default",
  className = "",
}: SectionHeaderProps) {
  const stop = (event: ReactMouseEvent | ReactKeyboardEvent) => {
    event.stopPropagation();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onToggle?.();
    }
  };

  const interactiveProps = collapsible
    ? {
        role: "button" as const,
        tabIndex: 0,
        "aria-expanded": open,
        "aria-label": ariaLabel ?? title,
        onClick: () => onToggle?.(),
        onKeyDown: handleKeyDown,
      }
    : {};

  const interactiveClass = collapsible
    ? "cursor-pointer select-none transition-colors duration-150 hover:bg-surface-hover focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
    : "";

  const mergedClassName = [
    "relative flex items-center justify-between gap-3 rounded-opt-md",
    DENSITY_CLASS[density],
    interactiveClass,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div {...interactiveProps} className={mergedClassName}>
      <div className="flex min-w-0 items-center gap-2">
        {collapsible ? (
          <ChevronDown
            size={16}
            aria-hidden="true"
            data-collapsed={open ? "false" : "true"}
            className="gab-chevron h-4 w-4 shrink-0 text-ink-muted"
          />
        ) : null}
        {icon ? (
          <span
            className="inline-flex shrink-0 items-center text-ink-muted"
            aria-hidden="true"
          >
            {icon}
          </span>
        ) : null}
        <h2 className="truncate font-semibold tracking-tight text-ink-primary optical-display-cjk">
          {title}
        </h2>
        {badge ? (
          <span className="inline-flex shrink-0 items-center">{badge}</span>
        ) : null}
      </div>
      {actions ? (
        <div
          className="flex shrink-0 items-center gap-1.5"
          onClick={collapsible ? stop : undefined}
          onKeyDown={collapsible ? stop : undefined}
        >
          {actions}
        </div>
      ) : null}
    </div>
  );
}
