import {
  useCallback,
  useState,
  type HTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react';

export type OpticalCollapsibleSurface = 'surface-1' | 'surface-2' | 'plain';

export interface OpticalCollapsibleCardProps
  extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** Card heading rendered next to the left disclosure chevron. */
  title: ReactNode;
  /** Optional leading icon rendered between the chevron and title. */
  icon?: ReactNode;
  /** Optional secondary metadata rendered after the title. */
  meta?: ReactNode;
  /** Optional right-aligned interactive controls; clicks never toggle disclosure. */
  actions?: ReactNode;
  /** Controlled open state (omit for uncontrolled mode with `defaultOpen`). */
  open?: boolean;
  /** Initial open state in uncontrolled mode (defaults to `true`). */
  defaultOpen?: boolean;
  /** Callback fired when the user toggles the disclosure header. */
  onOpenChange?: (open: boolean) => void;
  /** Applies `.prism-active` persistent rim around the full outer card frame. */
  active?: boolean;
  /** Solid surface elevation (`surface-1` Z1 default, `surface-2` Z2, or `plain`). */
  surface?: OpticalCollapsibleSurface;
  /** Ref forwarded to the outer `<section>` element. */
  sectionRef?: Ref<HTMLElement>;
  /** Optional custom chevron element (defaults to an inline 14px downward chevron). */
  chevron?: ReactNode;
  /** Extra classes for the disclosure header bar. */
  headerClassName?: string;
  /** Extra classes for the title `<h2>` element. */
  titleClassName?: string;
  /** Extra classes for the meta slot wrapper. */
  metaClassName?: string;
  /** Extra classes for the collapsible body inner container. */
  bodyClassName?: string;
  children?: ReactNode;
}

/**
 * Standardized Optical Lens Borderless Collapsible Card.
 *
 * - Places `.optical-prism.prism-hover` directly on the **outer `<section>`** so the
 *   1px flush cursor spotlight (and optional `.prism-active` rim) wraps the entire
 *   outer card frame both when collapsed and when expanded.
 * - Relies on upstream nested-prism mutual exclusion (`:not(:has(.optical-prism.prism-hover:hover))`)
 *   so hovering any inner `.optical-prism.prism-hover` control cancels the outer card spotlight.
 * - Renders a single left-aligned disclosure chevron and animates height smoothly via
 *   `.optical-collapsible-grid` (`grid-template-rows: 0fr -> 1fr`) with zero layout jitter.
 */
export function OpticalCollapsibleCard({
  title,
  icon,
  meta,
  actions,
  open,
  defaultOpen = true,
  onOpenChange,
  active = false,
  surface = 'surface-1',
  sectionRef,
  chevron,
  className = '',
  headerClassName = '',
  titleClassName = '',
  metaClassName = '',
  bodyClassName = '',
  children,
  ...rest
}: OpticalCollapsibleCardProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : internalOpen;

  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange]
  );

  const toggle = useCallback(() => setOpen(!isOpen), [isOpen, setOpen]);

  const handleHeaderKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggle();
      }
    },
    [toggle]
  );

  const stopActionEvent = useCallback((event: { stopPropagation: () => void }) => {
    event.stopPropagation();
  }, []);

  const isPlain = surface === 'plain';
  const sectionClassName = [
    'optical-collapsible-card min-w-0',
    !isPlain ? 'optical-prism prism-hover' : '',
    !isPlain && active ? 'prism-active' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section
      ref={sectionRef}
      data-surface={surface}
      data-open={isOpen ? 'true' : 'false'}
      className={sectionClassName}
      {...rest}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isOpen}
        onClick={toggle}
        onKeyDown={handleHeaderKeyDown}
        className={`optical-collapsible-header ${headerClassName}`.trim()}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="optical-collapsible-chevron-btn" aria-hidden="true">
            {chevron ?? (
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                data-open={isOpen ? 'true' : 'false'}
                className="optical-collapsible-chevron"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            )}
          </span>
          {icon ? (
            <span
              className="inline-flex h-[15px] w-[15px] shrink-0 items-center justify-center text-ink-secondary"
              aria-hidden="true"
            >
              {icon}
            </span>
          ) : null}
          <h2
            className={`truncate text-sm font-medium text-ink-primary ${titleClassName}`.trim()}
          >
            {title}
          </h2>
          {meta ? (
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 text-xs text-ink-muted ${metaClassName}`.trim()}
            >
              {meta}
            </span>
          ) : null}
        </div>

        {actions ? (
          <div
            className="flex shrink-0 items-center gap-1.5"
            onClick={stopActionEvent}
            onKeyDown={stopActionEvent}
          >
            {actions}
          </div>
        ) : null}
      </div>

      <div
        className="optical-collapsible-grid"
        data-open={isOpen ? 'true' : 'false'}
        aria-hidden={!isOpen}
        {...(!isOpen ? { inert: true } : {})}
      >
        <div className="optical-collapsible-inner">
          <div className={`optical-collapsible-body ${bodyClassName}`.trim()}>
            {children}
          </div>
        </div>
      </div>
    </section>
  );
}

export default OpticalCollapsibleCard;
