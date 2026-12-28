import { useCallback, useEffect, useRef, useState } from "react";
import { getTrayStatus } from "../../api/client.js";
import type {
  BootAutostartStatus,
  TrayStatus,
  TrayStatusResponse,
} from "../../api/types.js";
import { useRuntimeSelector } from "../../store/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { ScrollEdgeFade } from "../ui/ScrollEdgeFade.js";
import {
  VerticalAnchorNav,
  type VerticalAnchorNavItem,
} from "../ui/VerticalAnchorNav.js";
import { AppearanceSection } from "./AppearanceSection.js";
import { BackendControlSection } from "./BackendControlSection.js";
import {
  PreferencesSection,
  type PreferenceSectionKey,
} from "./PreferencesSection.js";
import { SelfUpdateSection } from "./SelfUpdateSection.js";

type GeneralSettingsSectionId =
  | "appearance"
  | PreferenceSectionKey
  | "backend"
  | "update";

const GENERAL_SETTINGS_SECTIONS: readonly VerticalAnchorNavItem[] = [
  { id: "appearance", label: "外观与主题" },
  { id: "tray", label: "托盘与开机自启" },
  { id: "execution", label: "执行与日志偏好" },
  { id: "paths", label: "路径与网络代理" },
  { id: "backend", label: "后台服务控制" },
  { id: "update", label: "版本更新" },
];

/**
 * General settings orchestrator composing the 6 top-level waterfall sections
 * with a pinned left `VerticalAnchorNav` and dedicated smooth-scrolling body:
 * 01 Appearance, 02 Tray & Autostart, 03 Execution & Logs, 04 Paths & Proxy,
 * 05 Backend Control, 06 Self-Update.
 */
export function GeneralSettingsTab() {
  const runtimeTrayStatus = useRuntimeSelector((s) => s.trayStatus);
  const [trayStatus, setTrayStatus] = useState<TrayStatus | null>(null);
  const [autostartStatus, setAutostartStatus] =
    useState<BootAutostartStatus | null>(null);
  const [trayError, setTrayError] = useState<string | null>(null);

  const [activeSection, setActiveSection] =
    useState<GeneralSettingsSectionId>("appearance");
  const [arrivedSection, setArrivedSection] =
    useState<GeneralSettingsSectionId | null>(null);

  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef<
    Partial<Record<GeneralSettingsSectionId, HTMLDivElement | null>>
  >({});
  const scrollSpyLockUntilRef = useRef(0);
  const arriveTimerRef = useRef<number | null>(null);

  const registerSection = useCallback(
    (id: GeneralSettingsSectionId) => (el: HTMLDivElement | null) => {
      sectionRefs.current[id] = el;
    },
    []
  );

  const refreshTrayStatus = useCallback(async () => {
    try {
      const res: TrayStatusResponse = await getTrayStatus();
      if (res?.tray) {
        setTrayStatus(res.tray);
      } else if (res && typeof res.active === "boolean") {
        setTrayStatus({
          supported: Boolean(res.supported),
          active: res.active,
          state: res.state,
          tooltip: res.tooltip,
          is_admin: res.is_admin,
        });
      }
      if (res?.autostart) {
        setAutostartStatus(res.autostart);
      }
      setTrayError(null);
    } catch (error) {
      setTrayError(describeError(error, "无法读取托盘状态"));
    }
  }, []);

  useEffect(() => {
    void refreshTrayStatus();
  }, [refreshTrayStatus]);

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

      const useDedicatedBody =
        bodyEl !== null && bodyEl.scrollHeight > bodyEl.clientHeight + 2;
      const scrollHost = useDedicatedBody ? bodyEl : workspaceMain;
      if (!scrollHost) return;

      const nearBottom =
        scrollHost.scrollHeight > scrollHost.clientHeight + 24 &&
        scrollHost.scrollTop + scrollHost.clientHeight >=
          scrollHost.scrollHeight - 24;
      if (nearBottom) {
        setActiveSection("update");
        return;
      }

      const threshold =
        scrollHost.getBoundingClientRect().top + (useDedicatedBody ? 48 : 120);
      let current: GeneralSettingsSectionId = "appearance";
      for (const item of GENERAL_SETTINGS_SECTIONS) {
        const el = sectionRefs.current[item.id as GeneralSettingsSectionId];
        if (!el) continue;
        if (el.getBoundingClientRect().top <= threshold) {
          current = item.id as GeneralSettingsSectionId;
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
    const sectionId = id as GeneralSettingsSectionId;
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
        bodyEl.scrollTop + (targetRect.top - containerRect.top) - 8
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

  const effectiveTrayStatus = trayStatus ?? runtimeTrayStatus ?? null;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-5 md:flex-row md:gap-7"
      data-testid="general-settings-tab"
      data-settings-scroll-lock="true"
    >
      <aside className="gab-scroll-thin shrink-0 md:w-44 md:overflow-y-auto md:pb-6 xl:w-48">
        <VerticalAnchorNav
          items={GENERAL_SETTINGS_SECTIONS}
          activeId={activeSection}
          onSelect={handleSelectSection}
          ariaLabel="系统设置区块导航"
        />
      </aside>

      <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div
          ref={bodyScrollRef}
          className="optical-section-scope gab-scroll-thin gab-scroll-stable min-h-0 min-w-0 flex-1 space-y-8 pb-10 md:overflow-y-auto md:pr-2"
        >
          <div
            ref={registerSection("appearance")}
            data-waterfall-section="appearance"
            data-arrived={arrivedSection === "appearance" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <AppearanceSection />
          </div>

          <PreferencesSection
            trayStatus={effectiveTrayStatus}
            autostartStatus={autostartStatus}
            trayError={trayError}
            onRefreshTrayStatus={refreshTrayStatus}
            registerSection={registerSection}
            arrivedSection={arrivedSection}
          />

          <div
            ref={registerSection("backend")}
            data-waterfall-section="backend"
            data-arrived={arrivedSection === "backend" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <BackendControlSection
              trayStatus={effectiveTrayStatus}
              onRefreshTrayStatus={refreshTrayStatus}
            />
          </div>

          <div
            ref={registerSection("update")}
            data-waterfall-section="update"
            data-arrived={arrivedSection === "update" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <SelfUpdateSection />
          </div>
        </div>
        <ScrollEdgeFade targetRef={bodyScrollRef} topHeight={24} bottomHeight={36} />
      </div>
    </div>
  );
}

export default GeneralSettingsTab;
