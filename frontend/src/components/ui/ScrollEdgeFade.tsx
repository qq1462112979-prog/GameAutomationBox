import { useEffect, useState, type RefObject } from "react";

export interface ScrollEdgeFadeProps {
  targetRef: RefObject<HTMLElement | null>;
  top?: boolean;
  bottom?: boolean;
  topHeight?: number;
  bottomHeight?: number;
  topOffset?: number;
  className?: string;
}

/**
 * Progressive scroll-edge blur overlays reusing upstream Optical `.optical-pb-*`
 * backdrop layers. Renders as absolutely-positioned pointer-events-none siblings
 * inside a `relative` scroll container wrapper and toggles via scroll position.
 */
export function ScrollEdgeFade({
  targetRef,
  top = true,
  bottom = true,
  topHeight = 44,
  bottomHeight = 40,
  topOffset = 0,
  className = "",
}: ScrollEdgeFadeProps) {
  const [showTop, setShowTop] = useState(false);
  const [showBottom, setShowBottom] = useState(false);

  useEffect(() => {
    const el = targetRef.current;
    if (!el) return;

    const update = () => {
      const scrollTop = el.scrollTop;
      const clientHeight = el.clientHeight;
      const scrollHeight = el.scrollHeight;
      setShowTop(top && scrollTop > 4);
      setShowBottom(
        bottom && scrollTop + clientHeight < scrollHeight - 4,
      );
    };

    update();
    el.addEventListener("scroll", update, { passive: true });

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(update);
      ro.observe(el);
    }

    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
    };
  }, [targetRef, top, bottom]);

  const extra = className.trim();

  return (
    <>
      {top ? (
        <div
          className={`gab-scroll-pb gab-scroll-pb-top${extra ? ` ${extra}` : ""}`}
          data-visible={showTop ? "true" : "false"}
          style={{ top: topOffset, height: topHeight }}
          aria-hidden="true"
        >
          <div className="optical-pb-layer optical-pb-t1" />
          <div className="optical-pb-layer optical-pb-t2" />
          <div className="optical-pb-layer optical-pb-t3" />
          <div className="optical-pb-layer optical-pb-top-scrim" />
        </div>
      ) : null}
      {bottom ? (
        <div
          className={`gab-scroll-pb gab-scroll-pb-bottom${extra ? ` ${extra}` : ""}`}
          data-visible={showBottom ? "true" : "false"}
          style={{ height: bottomHeight }}
          aria-hidden="true"
        >
          <div className="optical-pb-layer optical-pb-b1" />
          <div className="optical-pb-layer optical-pb-bot-scrim" />
        </div>
      ) : null}
    </>
  );
}

export default ScrollEdgeFade;
