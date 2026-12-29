import {
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { GabLogo } from "../ui/GabLogo.js";

export interface MobileHeaderMergeRegistry {
  registerElement: (id: string, element: HTMLElement | null) => void;
  unregisterElement: (id: string) => void;
  activeMergedId: string | null;
  portalTarget: HTMLElement | null;
  onBackToTop: () => void;
}

export const MobileHeaderMergeContext =
  createContext<MobileHeaderMergeRegistry | null>(null);

export interface MobileSectionHeaderProps {
  /** Section title, e.g. `01 / 自动化流水线`. */
  title: ReactNode;
  /** Optional secondary metadata row rendered beneath the title. */
  subtitle?: ReactNode;
  /** Optional right-aligned actions/badges. */
  actions?: ReactNode;
  className?: string;
}

/**
 * Shared mobile section header (SSOT across all five mobile tabs).
 * Renders transparently in normal page flow (zero glass seam) and portals
 * directly into the single overlaid `.optical-flat-nav` mobile top bar once
 * scrolled past it (iOS large-title merge pattern).
 */
export function MobileSectionHeader({
  title,
  subtitle,
  actions,
  className = "",
}: MobileSectionHeaderProps) {
  const registry = useContext(MobileHeaderMergeContext);
  const id = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);

  const registerElement = registry?.registerElement;
  const unregisterElement = registry?.unregisterElement;

  useLayoutEffect(() => {
    if (!registerElement || !unregisterElement) return;
    registerElement(id, rootRef.current);
    return () => {
      unregisterElement(id);
    };
  }, [registerElement, unregisterElement, id]);

  const isMerged = Boolean(registry && registry.activeMergedId === id);

  return (
    <>
      <div
        ref={rootRef}
        className={[
          "flex items-center justify-between gap-2 pt-2.5 pb-1 transition-opacity duration-150",
          isMerged ? "pointer-events-none opacity-0" : "opacity-100",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
        data-mobile-sticky-header="true"
        data-merged={isMerged ? "true" : "false"}
        aria-hidden={isMerged ? "true" : undefined}
      >
        <div className="min-w-0 flex-1">
          <h2 className="gab-type-section">{title}</h2>
          {subtitle ? (
            <div className="mt-1 flex flex-wrap items-center gap-2">{subtitle}</div>
          ) : null}
        </div>
        {actions ? (
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            {actions}
          </div>
        ) : null}
      </div>

      {isMerged && registry?.portalTarget
        ? createPortal(
            <div
              data-testid="mobile-header-merged"
              className="gab-mobile-header-swap flex min-w-0 flex-1 items-center gap-2"
            >
              <button
                type="button"
                onClick={registry.onBackToTop}
                data-testid="mobile-header-back-to-top"
                aria-label="返回顶部"
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-opt-sm px-1 py-1 text-left transition-colors hover:bg-surface-2 focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
              >
                <GabLogo className="h-5 w-5 shrink-0 text-ink-primary" />
                <span
                  className="min-w-0 truncate text-sm font-semibold tracking-tight text-ink-primary"
                  data-testid="mobile-header-merged-title"
                >
                  {title}
                </span>
              </button>
              {actions ? (
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  {actions}
                </div>
              ) : null}
            </div>,
            registry.portalTarget,
          )
        : null}
    </>
  );
}
