import {
  Activity,
  Cpu,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { STORAGE_RIGHT_TAB, setCollapseState } from "../../lib/uiMemory.js";
import {
  DEFAULT_RIGHT_RAIL_WIDTH,
  MAX_RIGHT_RAIL_WIDTH,
  MIN_RIGHT_RAIL_WIDTH,
  focusRightRail,
  setRightRailOpen,
  setRightRailWidth,
  useQueueState,
  useRightRailState,
  useRuntimeSelector,
  useToolStates,
  useUiSelector,
  useWatchdogAlerts,
  type RightRailTab,
} from "../../store/index.js";
import { usePresence } from "../overlay/overlayPresence.js";
import { GabButton } from "../ui/index.js";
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
  const { open, width: storedWidth } = useRightRailState();
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const isResizing = dragWidth !== null;
  const effectiveWidth = dragWidth ?? storedWidth;

  const clampDragWidth = useCallback((candidate: number): number => {
    const viewportCap =
      typeof window !== "undefined" && window.innerWidth > 0
        ? Math.max(MIN_RIGHT_RAIL_WIDTH, Math.floor(window.innerWidth * 0.55))
        : MAX_RIGHT_RAIL_WIDTH;
    const upper = Math.min(MAX_RIGHT_RAIL_WIDTH, viewportCap);
    return Math.min(upper, Math.max(MIN_RIGHT_RAIL_WIDTH, Math.round(candidate)));
  }, []);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!open || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();

      const startX = event.clientX;
      const startWidth = storedWidth;
      let latestWidth = startWidth;
      setDragWidth(startWidth);

      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const delta = startX - moveEvent.clientX;
        latestWidth = clampDragWidth(startWidth + delta);
        setDragWidth(latestWidth);
      };

      const finishResize = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", finishResize);
        window.removeEventListener("pointercancel", finishResize);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        setDragWidth(null);
        setRightRailWidth(latestWidth);
      };

      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", finishResize);
      window.addEventListener("pointercancel", finishResize);
    },
    [open, storedWidth, clampDragWidth],
  );

  const handleResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!open) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setRightRailWidth(clampDragWidth(storedWidth + 16));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setRightRailWidth(clampDragWidth(storedWidth - 16));
      } else if (event.key === "Home") {
        event.preventDefault();
        setRightRailWidth(DEFAULT_RIGHT_RAIL_WIDTH);
      }
    },
    [open, storedWidth, clampDragWidth],
  );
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
        container.scrollTop;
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

  const expandedPresence = usePresence(open, 340, { animateOnMount: false });
  const stripPresence = usePresence(!open, 240, { animateOnMount: false });
  const railStyle = {
    "--gab-rail-width": `${effectiveWidth}px`,
  } as CSSProperties;

  return (
    <>
      <aside
        aria-label={open ? "右侧诊断与监控" : "实时诊断边栏"}
        data-collapsed={open ? "false" : "true"}
        data-resizing={isResizing ? "true" : undefined}
        style={railStyle}
        onClick={
          !open
            ? () => {
                setRightRailOpen(true);
              }
            : undefined
        }
        title={!open ? "点击展开诊断侧栏" : undefined}
        className={`optical-rail-dock gab-rail-dock gab-rail-glass relative flex w-full min-w-0 shrink-0 flex-col border-t border-divider lg:h-full lg:max-h-[calc(100dvh-3rem)] lg:border-l lg:border-t-0 ${
          open
            ? "max-h-[45dvh] lg:w-[var(--gab-rail-width)] lg:max-w-[55vw]"
            : "cursor-pointer lg:w-11"
        }`}
      >
        {open ? (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="拖拽调整右侧诊断栏宽度"
            aria-valuemin={MIN_RIGHT_RAIL_WIDTH}
            aria-valuemax={MAX_RIGHT_RAIL_WIDTH}
            aria-valuenow={effectiveWidth}
            tabIndex={0}
            title="拖拽边界线调整宽度，双击恢复默认"
            data-resizing={isResizing ? "true" : "false"}
            onPointerDown={handleResizePointerDown}
            onDoubleClick={() => setRightRailWidth(DEFAULT_RIGHT_RAIL_WIDTH)}
            onKeyDown={handleResizeKeyDown}
            className="gab-rail-resizer hidden lg:block"
          />
        ) : null}

        {stripPresence.mounted ? (
          <div
            aria-hidden={open || undefined}
            {...(open ? { inert: true } : {})}
            className={`gab-rail-strip flex flex-row items-center gap-1 px-2 py-1.5 lg:absolute lg:inset-x-0 lg:top-0 lg:flex-col lg:px-0 lg:pb-3 lg:pt-2 ${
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
            className={`gab-rail-panel flex min-h-0 w-full flex-1 flex-col lg:w-[var(--gab-rail-width)] lg:max-w-[55vw] ${
              expandedPresence.visible
                ? "opacity-100"
                : "pointer-events-none opacity-0"
            }`}
          >
            {/* Single-stream vertical stack — borderless flat sections with sticky headers.
                Zero top padding on the scrollport (`pt-0`) so Chromium's `position: sticky; top: 0`
                pins flush against the TopBar bottom edge with zero text-bleed slit above headers. */}
            <div
              ref={scrollRef}
              className="gab-scroll-thin gab-scroll-stable relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3.5 pt-0 pb-4"
            >
              <div className="flex min-w-0 flex-col divide-y divide-divider">
                <div
                  ref={(node) => {
                    sectionRefs.current.cockpit = node;
                  }}
                  data-rail-section="cockpit"
                  className="gab-rail-section min-w-0 shrink-0 pb-2.5"
                >
                  <CockpitCard />
                </div>
                <div
                  ref={(node) => {
                    sectionRefs.current.processes = node;
                  }}
                  data-rail-section="processes"
                  className="gab-rail-section min-w-0 shrink-0 pb-2.5"
                >
                  <ProcessMonitorPanel isVisible={open} />
                </div>
                <div
                  ref={(node) => {
                    sectionRefs.current.terminal = node;
                  }}
                  data-rail-section="terminal"
                  className="gab-rail-section min-w-0 shrink-0 pb-2.5"
                >
                  <TerminalPanel />
                </div>
                <div
                  ref={(node) => {
                    sectionRefs.current.diagnostics = node;
                  }}
                  data-rail-section="diagnostics"
                  className="gab-rail-section min-w-0 shrink-0 pb-1"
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
