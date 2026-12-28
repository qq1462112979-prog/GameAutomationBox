import { useCallback, useEffect, useRef, useState } from "react";
import type { VerticalAnchorNavItem } from "../components/ui/VerticalAnchorNav.js";

/**
 * Shared scroll-spy + smooth-jump controller for two-column settings tabs
 * using `VerticalAnchorNav` + `data-settings-scroll-lock="true"`.
 * Mirrors the canonical `GeneralSettingsTab` waterfall navigation behavior.
 */
export function useWaterfallAnchorNav<T extends string>(
  sections: readonly VerticalAnchorNavItem[],
  initialId: T,
) {
  const [activeSection, setActiveSection] = useState<T>(initialId);
  const [arrivedSection, setArrivedSection] = useState<T | null>(null);

  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef<Partial<Record<T, HTMLDivElement | null>>>({});
  const scrollSpyLockUntilRef = useRef<number>(0);
  const arriveTimerRef = useRef<number | null>(null);
  const sectionsRef = useRef(sections);
  sectionsRef.current = sections;

  const registerSection = useCallback(
    (id: T) => (el: HTMLDivElement | null) => {
      sectionRefs.current[id] = el;
    },
    [],
  );

  // Keep activeSection valid whenever conditional sections appear/disappear.
  useEffect(() => {
    if (sections.length === 0) return;
    setActiveSection((prev) =>
      sections.some((item) => item.id === prev) ? prev : (sections[0]!.id as T),
    );
  }, [sections]);

  useEffect(() => {
    return () => {
      if (arriveTimerRef.current !== null) {
        window.clearTimeout(arriveTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const bodyEl = bodyScrollRef.current;
    const workspaceMain = bodyEl?.closest(".gab-workspace-main") ?? null;
    if (!bodyEl && !workspaceMain) return;

    let rafId: number | null = null;

    const evaluateActive = () => {
      rafId = null;
      if (performance.now() < scrollSpyLockUntilRef.current) return;

      const list = sectionsRef.current;
      if (list.length === 0) return;

      const useDedicatedBody =
        bodyEl !== null && bodyEl.scrollHeight > bodyEl.clientHeight + 2;
      const scrollHost = useDedicatedBody ? bodyEl : workspaceMain;
      if (!scrollHost) return;

      const nearBottom =
        scrollHost.scrollHeight > scrollHost.clientHeight + 24 &&
        scrollHost.scrollTop + scrollHost.clientHeight >=
          scrollHost.scrollHeight - 24;
      if (nearBottom) {
        const lastId = list[list.length - 1]!.id as T;
        setActiveSection((prev) => (prev === lastId ? prev : lastId));
        return;
      }

      const threshold =
        scrollHost.getBoundingClientRect().top + (useDedicatedBody ? 48 : 120);
      let current = list[0]!.id as T;
      for (const item of list) {
        const el = sectionRefs.current[item.id as T];
        if (!el) continue;
        if (el.getBoundingClientRect().top <= threshold) {
          current = item.id as T;
        }
      }
      setActiveSection((prev) => (prev === current ? prev : current));
    };

    const handleScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(evaluateActive);
    };

    bodyEl?.addEventListener("scroll", handleScroll, { passive: true });
    workspaceMain?.addEventListener("scroll", handleScroll, { passive: true });
    return () => {
      bodyEl?.removeEventListener("scroll", handleScroll);
      workspaceMain?.removeEventListener("scroll", handleScroll);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, []);

  const handleSelectSection = useCallback((id: string) => {
    const sectionId = id as T;
    setActiveSection(sectionId);
    setArrivedSection(sectionId);
    if (arriveTimerRef.current !== null) {
      window.clearTimeout(arriveTimerRef.current);
    }
    arriveTimerRef.current = window.setTimeout(() => {
      setArrivedSection(null);
    }, 680);

    const target = sectionRefs.current[sectionId];
    if (!target) return;

    const reduced =
      typeof window !== "undefined" &&
      (document.documentElement.getAttribute("data-optical-reduced") === "true" ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

    scrollSpyLockUntilRef.current = performance.now() + (reduced ? 120 : 580);

    const bodyEl = bodyScrollRef.current;
    if (
      bodyEl &&
      bodyEl.scrollHeight > bodyEl.clientHeight + 2 &&
      typeof bodyEl.scrollTo === "function"
    ) {
      const containerRect = bodyEl.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextTop = Math.max(
        0,
        bodyEl.scrollTop + (targetRect.top - containerRect.top) - 8,
      );
      bodyEl.scrollTo({
        top: nextTop,
        behavior: reduced ? "auto" : "smooth",
      });
    } else if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({
        behavior: reduced ? "auto" : "smooth",
        block: "start",
      });
    }
  }, []);

  return {
    bodyScrollRef,
    activeSection,
    arrivedSection,
    registerSection,
    handleSelectSection,
  };
}
