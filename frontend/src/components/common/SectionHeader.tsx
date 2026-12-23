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

  const interactive = collapsible
    ? {
        role: "button" as const,
        tabIndex: 0,
        "aria-expanded": open,
        "aria-label": ariaLabel ?? title,
        onClick: () => onToggle?.(),
        onKeyDown: handleKeyDown,
        className:
          "cursor-pointer transition-colors hover:bg-surface-2/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/60",
      }
    : {};

  return (
    <div
      {...interactive}
      className={`flex items-center justify-between gap-3 ${DENSITY_CLASS[density]} ${className}`}
    >
      <div className="flex min-w-0 items-center gap-2">
        {collapsible ? (
          <ChevronDown
            size={16}
            aria-hidden="true"
            className={`shrink-0 text-ink-muted transition-transform duration-150 ${
              open ? "rotate-0" : "-rotate-90"
            }`}
          />
        ) : null}
        {icon ? (
          <span className="inline-flex shrink-0 items-center text-ink-muted" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <h2 className="truncate font-semibold tracking-tight text-ink-primary">{title}</h2>
        {badge ? <span className="inline-flex shrink-0 items-center">{badge}</span> : null}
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
