import {
  Activity,
  ChevronRight,
  Cpu,
  Maximize2,
  Minimize2,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { STORAGE_RIGHT_TAB, setCollapseState } from "../../lib/uiMemory.js";
import {
  focusRightRail,
  setRightRailOpen,
  setRightRailWide,
  useQueueState,
  useRightRailState,
  useRuntimeSelector,
  useToolStates,
  useUiSelector,
  useWatchdogAlerts,
  type RightRailTab,
} from "../../store/index.js";
import { usePresence } from "../overlay/overlayPresence.js";
import { GabBadge, GabButton } from "../ui/index.js";
import { AnomaliesPanel } from "./AnomaliesPanel.js";
import { CockpitCard } from "./CockpitCard.js";
import { HistoryLogDrawer } from "./HistoryLogDrawer.js";
import { ProcessMonitorPanel } from "./ProcessMonitorPanel.js";
import { TerminalPanel } from "./TerminalPanel.js";

export type RailTab = RightRailTab;
export const RIGHT_TAB_STORAGE_KEY = STORAGE_RIGHT_TAB;

export interface DiagnosticsRailProps {
  onOpenHistoryLog?: (runId: string) => void;
}

type RailSectionId = "cockpit" | "processes" | "terminal" | "diagnostics";

const RAIL_SECTIONS: readonly {
  value: RailSectionId;
  label: string;
  icon: ReactNode;
}[] = [
  {
    value: "cockpit",
    label: "驾驶舱",
    icon: <Activity className="h-3.5 w-3.5" aria-hidden="true" />,
  },
  {
    value: "processes",
    label: "进程",
    icon: <Cpu className="h-3.5 w-3.5" aria-hidden="true" />,
  },
  {
    value: "terminal",
    label: "终端",
    icon: <Terminal className="h-3.5 w-3.5" aria-hidden="true" />,
  },
  {
    value: "diagnostics",
    label: "异常",
    icon: <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />,
  },
];

const SECTION_COLLAPSE_IDS: Record<RailSectionId, string> = {
  cockpit: "cockpit",
  processes: "process_monitor",
  terminal: "terminal",
  diagnostics: "anomalies",
};

export function DiagnosticsRail({
  onOpenHistoryLog,
}: DiagnosticsRailProps = {}) {
  const { open, wide } = useRightRailState();
  const focusRailSeq = useUiSelector((s) => s.focusRailSeq);
  const focusRailTarget = useUiSelector((s) => s.focusRailTarget);
  const [localHistoryRunId, setLocalHistoryRunId] = useState<string | null>(
    null,
  );

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sectionRefs = useRef<Record<RailSectionId, HTMLDivElement | null>>({
    cockpit: null,
    processes: null,
    terminal: null,
    diagnostics: null,
  });

  const anomalies = useWatchdogAlerts();
  const toolStates = useToolStates();
  const queueState = useQueueState();
  const scheduleStates = useRuntimeSelector((s) => s.scheduleStates);

  const anomalyCount = anomalies.length;
  const runningTaskCount = Object.values(toolStates).filter(
    (t) => t.run_kind !== "service",
  ).length;
  const activeScheduleCount = Object.values(scheduleStates).filter(
    (s) => s.running !== false,
  ).length;
  const hasRunning =
    runningTaskCount > 0 ||
    Boolean(queueState.running) ||
    activeScheduleCount > 0;

  // Programmatic jump + expand + brief edge pulse (repeated calls always fire via focusRailSeq).
  useEffect(() => {
    if (!open || focusRailSeq === 0 || !focusRailTarget) return;
    const container = scrollRef.current;
    if (!container) return;

    if (focusRailTarget === "all") {
      if (typeof container.scrollTo === "function") {
        try {
          container.scrollTo({ top: 0, behavior: "smooth" });
        } catch {
          container.scrollTop = 0;
        }
      } else {
        container.scrollTop = 0;
      }
      return;
    }

    const sectionId: RailSectionId = focusRailTarget;
    setCollapseState(SECTION_COLLAPSE_IDS[sectionId], false);

    const raf = requestAnimationFrame(() => {
      const el = sectionRefs.current[sectionId];
      if (!el) return;
      const top =
        el.getBoundingClientRect().top -
        container.getBoundingClientRect().top +
        container.scrollTop -
        8;
      const clampedTop = Math.max(0, top);
      if (typeof container.scrollTo === "function") {
        try {
          container.scrollTo({ top: clampedTop, behavior: "smooth" });
        } catch {
          container.scrollTop = clampedTop;
        }
      } else {
        container.scrollTop = clampedTop;
      }
    });

    return () => cancelAnimationFrame(raf);
  }, [open, focusRailSeq, focusRailTarget]);

  const handleOpenHistoryLog = useCallback(
    (runId: string) => {
      if (onOpenHistoryLog) {
        onOpenHistoryLog(runId);
      } else {
        setLocalHistoryRunId(runId);
      }
    },
    [onOpenHistoryLog],
  );

  const fallbackDrawer = onOpenHistoryLog ? null : (
    <HistoryLogDrawer
      runId={localHistoryRunId}
      onClose={() => setLocalHistoryRunId(null)}
    />
  );

  const anomalyBadgeText = anomalyCount > 9 ? "9+" : String(anomalyCount);

  const signalBadge =
    anomalyCount > 0 ? (
      <GabBadge tone="danger" size="sm" mono>
        {anomalyCount} 异常
      </GabBadge>
    ) : hasRunning ? (
      <GabBadge tone="running" size="sm" dot mono>
        {runningTaskCount > 0 ? `${runningTaskCount} 运行` : "运行中"}
      </GabBadge>
    ) : null;

  const expandedPresence = usePresence(open, 340, { animateOnMount: false });
  const stripPresence = usePresence(!open, 240, { animateOnMount: false });
  const expandedWidthClass = wide
    ? "lg:w-[540px] xl:w-[600px]"
    : "lg:w-[400px] xl:w-[440px]";

  return (
    <>
      <aside
        aria-label={open ? "右侧诊断与监控" : "实时诊断边栏"}
        data-collapsed={open ? "false" : "true"}
        data-wide={open ? (wide ? "true" : "false") : undefined}
        onClick={
          !open
            ? () => {
                setRightRailOpen(true);
              }
            : undefined
        }
        title={!open ? "点击展开诊断侧栏" : undefined}
        className={`optical-rail-dock gab-rail-dock gab-rail-glass relative flex w-full min-w-0 shrink-0 flex-col border-t border-divider lg:h-full lg:border-l lg:border-t-0 ${
          open
            ? `max-h-[45dvh] lg:max-h-none lg:max-w-[48vw] ${expandedWidthClass} lg:pt-12`
            : "cursor-pointer lg:w-11 lg:pt-14"
        }`}
      >
        {stripPresence.mounted ? (
          <div
            aria-hidden={open || undefined}
            {...(open ? { inert: true } : {})}
            className={`gab-rail-strip flex flex-row items-center gap-1 px-2 py-1.5 lg:absolute lg:inset-x-0 lg:top-14 lg:flex-col lg:px-0 lg:pb-3 lg:pt-0 ${
              stripPresence.visible
                ? "opacity-100"
                : "pointer-events-none opacity-0"
            }`}
          >
            <div className="flex flex-row items-center gap-1 lg:flex-col">
              {RAIL_SECTIONS.map((item) => (
                <GabButton
                  key={item.value}
                  variant="ghost"
                  size="sm"
                  iconOnly
                  onClick={(event) => {
                    event.stopPropagation();
                    focusRightRail(item.value);
                  }}
                  aria-label={`打开${item.label}面板`}
                  title={item.label}
                  className="relative"
                >
                  {item.icon}
                  {item.value === "diagnostics" && anomalyCount > 0 ? (
                    <span
                      className="optical-tabular absolute -right-0.5 -top-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-[var(--gab-status-danger-bg)] px-1 font-mono text-[10px] font-semibold leading-4 text-[var(--gab-status-danger-fg)]"
                      aria-hidden="true"
                    >
                      {anomalyBadgeText}
                    </span>
                  ) : null}
                </GabButton>
              ))}
            </div>

            {hasRunning ? (
              <span
                className="ml-auto h-2 w-2 shrink-0 animate-pulse rounded-full bg-status-info lg:ml-0 lg:mt-2"
                title="有任务正在运行"
                aria-label="有任务正在运行"
              />
            ) : null}
          </div>
        ) : null}

        {expandedPresence.mounted ? (
          <div
            aria-hidden={!open || undefined}
            {...(!open ? { inert: true } : {})}
            className={`gab-rail-panel flex min-h-0 w-full flex-1 flex-col lg:max-w-[48vw] ${expandedWidthClass} ${
              expandedPresence.visible
                ? "opacity-100"
                : "pointer-events-none opacity-0"
            }`}
          >
            <header className="flex h-12 shrink-0 items-center justify-between gap-2 px-3.5">
              <div className="flex min-w-0 items-center gap-2">
                <Terminal
                  className="h-4 w-4 shrink-0 text-ink-secondary"
                  aria-hidden="true"
                />
                <span className="gab-type-card truncate text-ink-primary">
                  实时监控与诊断
                </span>
                {signalBadge}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <GabButton
                  variant="ghost"
                  size="sm"
                  iconOnly
                  onClick={() => setRightRailWide(!wide)}
                  aria-label={wide ? "切换为标准宽度" : "切换为宽栏"}
                  title={`切换边栏宽度 · 当前${wide ? "宽栏" : "标准"}`}
                >
                  {wide ? (
                    <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                </GabButton>
                <GabButton
                  variant="ghost"
                  size="sm"
                  iconOnly
                  onClick={() => setRightRailOpen(false)}
                  aria-label="收起诊断侧栏"
                  title="收起诊断侧栏"
                >
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </GabButton>
              </div>
            </header>

            {/* Single-stream vertical stack — no tab switcher; sections stay mounted. */}
            <div
              ref={scrollRef}
              className="gab-scroll-thin gab-scroll-stable relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain p-3"
            >
              <div className="flex min-w-0 flex-col gap-2.5">
                <div
                  ref={(node) => {
                    sectionRefs.current.cockpit = node;
                  }}
                  data-rail-section="cockpit"
                  className="gab-rail-section min-w-0 shrink-0"
                >
                  <CockpitCard />
                </div>
                <div
                  ref={(node) => {
                    sectionRefs.current.processes = node;
                  }}
                  data-rail-section="processes"
                  className="gab-rail-section min-w-0 shrink-0"
                >
                  <ProcessMonitorPanel isVisible={open} />
                </div>
                <div
                  ref={(node) => {
                    sectionRefs.current.terminal = node;
                  }}
                  data-rail-section="terminal"
                  className="gab-rail-section min-w-0 shrink-0"
                >
                  <TerminalPanel />
                </div>
                <div
                  ref={(node) => {
                    sectionRefs.current.diagnostics = node;
                  }}
                  data-rail-section="diagnostics"
                  className="gab-rail-section min-w-0 shrink-0"
                >
                  <AnomaliesPanel onOpenHistoryLog={handleOpenHistoryLog} />
                </div>
              </div>
            </div>
          </div>
        ) : null}
      </aside>

      {fallbackDrawer}
    </>
  );
}

export default DiagnosticsRail;
