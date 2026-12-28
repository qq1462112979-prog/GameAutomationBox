'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

export interface OpticalAnchorNavItem {
  id: string;
  /** Optional explicit index; defaults automatically to zero-padded ordinal (`01`, `02`, ...). */
  index?: string;
  label: string;
}

export interface OpticalAnchorNavProps {
  items: readonly OpticalAnchorNavItem[];
  activeId: string;
  onSelect: (id: string) => void;
  ariaLabel?: string;
  /** Render a compact horizontal chip bar below 768px (default `true`). */
  mobileFallback?: boolean;
  className?: string;
}

/**
 * Sticky vertical anchor sidebar with Optical Lens gliding active pill & left
 * accent rail bar (plus optional compact horizontal fallback on < 768px viewports).
 * Automatically numbers items `01`, `02`, ... when `item.index` is omitted.
 */
export function OpticalAnchorNav({
  items,
  activeId,
  onSelect,
  ariaLabel = 'Section navigation',
  mobileFallback = true,
  className = '',
}: OpticalAnchorNavProps) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [indicator, setIndicator] = useState<{
    top: number;
    height: number;
    ready: boolean;
  }>({ top: 0, height: 0, ready: false });

  const syncIndicator = useCallback(() => {
    const activeBtn = buttonRefs.current[activeId];
    if (!activeBtn) {
      setIndicator((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const top = activeBtn.offsetTop;
    const height = activeBtn.offsetHeight;
    if (height <= 0) return;
    setIndicator((prev) => {
      if (prev.ready && prev.top === top && prev.height === height) return prev;
      return { top, height, ready: true };
    });
  }, [activeId]);

  useLayoutEffect(() => {
    syncIndicator();
  }, [syncIndicator, items]);

  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      syncIndicator();
    });
    observer.observe(list);
    return () => observer.disconnect();
  }, [syncIndicator]);

  return (
    <nav
      aria-label={ariaLabel}
      className={['optical-anchor-nav', className].filter(Boolean).join(' ')}
      data-mobile-fallback={mobileFallback ? 'true' : 'false'}
    >
      {mobileFallback ? (
        <div className="optical-anchor-mobile">
          {items.map((item, idx) => {
            const active = item.id === activeId;
            const displayIndex = item.index ?? String(idx + 1).padStart(2, '0');
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'location' : undefined}
                data-active={active ? 'true' : 'false'}
                onClick={() => onSelect(item.id)}
                className="optical-anchor-chip"
              >
                <span className="optical-anchor-index" aria-hidden="true">
                  {displayIndex}
                </span>
                <span className="optical-anchor-label">{item.label}</span>
              </button>
            );
          })}
        </div>
      ) : null}

      <div className="optical-anchor-desktop">
        <div ref={listRef} className="optical-anchor-rail">
          <span
            aria-hidden="true"
            className="optical-anchor-pill"
            style={{
              opacity: indicator.ready ? 1 : 0,
              height: indicator.height,
              transform: `translate3d(0, ${indicator.top}px, 0)`,
            }}
          />
          <span
            aria-hidden="true"
            className="optical-anchor-bar"
            style={{
              opacity: indicator.ready ? 1 : 0,
              height: Math.max(12, indicator.height - 14),
              transform: `translate3d(0, ${indicator.top + 7}px, 0)`,
            }}
          />
          {items.map((item, idx) => {
            const active = item.id === activeId;
            const displayIndex = item.index ?? String(idx + 1).padStart(2, '0');
            return (
              <button
                key={item.id}
                ref={(node) => {
                  buttonRefs.current[item.id] = node;
                }}
                type="button"
                aria-current={active ? 'location' : undefined}
                data-active={active ? 'true' : 'false'}
                onClick={() => onSelect(item.id)}
                className="optical-anchor-item"
              >
                <span className="optical-anchor-index" aria-hidden="true">
                  {displayIndex}
                </span>
                <span className="optical-anchor-label">{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}

export default OpticalAnchorNav;
