import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { fetchGameProcesses } from "../../api/client.js";
import type { RunHistoryRecord } from "../../api/types.js";
import { STORAGE_RIGHT_TAB } from "../../lib/uiMemory.js";
import {
  useGabStore,
  type RightRailTab,
} from "../../store/realtimeStore.js";
import { AnomaliesPanel } from "./AnomaliesPanel.js";
import { CockpitCard } from "./CockpitCard.js";
import { HistoryLogDrawer } from "./HistoryLogDrawer.js";
import { ProcessMonitorPanel } from "./ProcessMonitorPanel.js";
import { TerminalPanel } from "./TerminalPanel.js";

export type RailTab = RightRailTab;

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmText?: string;
  isDanger?: boolean;
  onConfirm: () => void | Promise<void>;
}

export interface DiagnosticsRailProps {
  onRequestConfirm: (request: ConfirmRequest) => void;
  /** Optional controlled overrides; defaults to the realtime store values. */
  tab?: RailTab;
  collapsed?: boolean;
  wide?: boolean;
  rightRailTab?: RailTab;
  rightRailCollapsed?: boolean;
  rightRailWide?: boolean;
  onTabChange?: (tab: RailTab) => void;
  onCollapsedChange?: (collapsed: boolean) => void;
  onWideChange?: (wide: boolean) => void;
}

export const RIGHT_TAB_STORAGE_KEY = STORAGE_RIGHT_TAB;

const RAIL_TABS: readonly { value: RailTab; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "processes", label: "进程" },
  { value: "terminal", label: "终端" },
  { value: "diagnostics", label: "异常" },
];

function tabButtonClass(active: boolean): string {
  return [
    "relative flex h-9 min-w-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap border-b-2 px-1 text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-status-success/50",
    active
      ? "border-status-success text-ink-primary"
      : "border-transparent text-ink-muted hover:text-ink-primary",
  ].join(" ");
}

function tabBadgeClass(active: boolean, tone: "default" | "danger" = "default"): string {
  if (tone === "danger") {
    return "optical-tabular inline-flex min-w-4 shrink-0 items-center justify-center rounded-full bg-status-danger/15 px-1 py-0.5 font-mono text-[9px] font-semibold leading-none text-status-danger";
  }
  return [
    "optical-tabular inline-flex min-w-4 shrink-0 items-center justify-center rounded-full px-1 py-0.5 font-mono text-[9px] font-medium leading-none",
    active ? "bg-accent-bg text-accent-fg" : "bg-surface-3 text-ink-secondary",
  ].join(" ");
}

export function DiagnosticsRail({
  onRequestConfirm,
  tab,
  collapsed,
  wide,
  rightRailTab,
  rightRailCollapsed,
  rightRailWide,
  onTabChange,
  onCollapsedChange,
  onWideChange,
}: DiagnosticsRailProps) {
  const {
    state,
    processRefreshSeq,
    rightRailTab: storeTab,
    rightRailCollapsed: storeCollapsed,
    rightRailWide: storeWide,
    setRightRailTab,
    setRightRailCollapsed,
    setRightRailWide,
  } = useGabStore();

  const effectiveTab = tab ?? rightRailTab ?? storeTab;
  const effectiveCollapsed = collapsed ?? rightRailCollapsed ?? storeCollapsed;
  const effectiveWide = wide ?? rightRailWide ?? storeWide;

  const [historyRecord, setHistoryRecord] = useState<RunHistoryRecord | null>(null);
  const [fadeKey, setFadeKey] = useState(0);
  const [activeProcessCount, setActiveProcessCount] = useState(0);

  const anomalies = state.anomalies ?? [];
  const anomalyCount = anomalies.length;
  const runningToolCount = Object.keys(state.running_tools ?? {}).length;
  const activeScheduleCount = Object.values(state.schedule_states ?? {}).filter(
    (schedule) => schedule.running !== false
  ).length;
  const hasRunning =
    runningToolCount > 0 ||
    Boolean(state.queue_state?.running) ||
    activeScheduleCount > 0;

  // Legacy parity: poll the process summary so the tab badge stays live.
  useEffect(() => {
    if (effectiveCollapsed) return;
    let cancelled = false;

    const loadProcessCount = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await fetchGameProcesses();
        if (!cancelled) {
          const total = Number(res.summary?.total_running ?? 0);
          setActiveProcessCount(Number.isFinite(total) ? Math.max(0, Math.trunc(total)) : 0);
        }
      } catch {
        // Keep the last known process count on transient probe failures.
      }
    };

    void loadProcessCount();
    const timer = window.setInterval(() => {
      void loadProcessCount();
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [effectiveCollapsed, processRefreshSeq]);

  const handleTabChange = useCallback(
    (next: RailTab) => {
      setRightRailTab(next);
      onTabChange?.(next);
      setFadeKey((prev) => prev + 1);
    },
    [onTabChange, setRightRailTab]
  );

  const handleCollapse = useCallback(() => {
    setRightRailCollapsed(true);
    onCollapsedChange?.(true);
  }, [onCollapsedChange, setRightRailCollapsed]);

  const handleExpand = useCallback(() => {
    setRightRailCollapsed(false);
    onCollapsedChange?.(false);
  }, [onCollapsedChange, setRightRailCollapsed]);

  const handleToggleWide = useCallback(() => {
    const next = !effectiveWide;
    setRightRailWide(next);
    onWideChange?.(next);
  }, [effectiveWide, onWideChange, setRightRailWide]);

  const handleOpenHistoryLog = useCallback((record: RunHistoryRecord) => {
    setHistoryRecord(record);
  }, []);

  const handleCloseHistoryLog = useCallback(() => {
    setHistoryRecord(null);
  }, []);

  const drawer = (
    <HistoryLogDrawer record={historyRecord} onClose={handleCloseHistoryLog} />
  );

  if (effectiveCollapsed) {
    const anomalyBadgeText = anomalyCount > 9 ? "9+" : String(anomalyCount);
    return (
      <>
        <aside
          className="flex h-full min-h-0 w-11 shrink-0 flex-col overflow-hidden border-l border-divider/40 bg-surface-1"
          aria-label="实时诊断边栏"
          data-collapsed="true"
        >
          <button
            type="button"
            onClick={handleExpand}
            className="gab-tab-fade-enter group flex h-full w-full cursor-pointer flex-col items-center gap-3 py-3 transition-colors duration-150 hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-status-success/50"
            aria-label="展开诊断侧栏"
            title="展开诊断侧栏"
          >
            <span className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-ink-secondary transition-colors duration-150 group-hover:bg-surface-3 group-hover:text-ink-primary">
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </span>

            {anomalyCount > 0 ? (
              <span className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-status-danger/15 text-status-danger">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                <span
                  className="optical-tabular absolute -right-1 -top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-status-danger px-1 py-0.5 font-mono text-[9px] font-semibold leading-none text-canvas"
                  aria-hidden="true"
                >
                  {anomalyBadgeText}
                </span>
              </span>
            ) : null}

            {hasRunning ? (
              <span
                className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-status-info"
                title="运行中"
                aria-label="运行中"
              />
            ) : null}

            <span className="select-none text-[11px] font-medium tracking-[0.2em] text-ink-secondary [writing-mode:vertical-rl]">
              监控诊断
            </span>
          </button>
        </aside>
        {drawer}
      </>
    );
  }

  const showCockpit =
    effectiveTab === "all" || effectiveTab === "processes" || effectiveTab === "terminal";
  const showProcesses = effectiveTab === "all" || effectiveTab === "processes";
  const showTerminal = effectiveTab === "all" || effectiveTab === "terminal";
  const showDiagnostics = effectiveTab === "all" || effectiveTab === "diagnostics";

  return (
    <>
      <aside
        className="flex h-full min-h-0 w-full min-w-0 shrink-0 flex-col overflow-hidden border-l border-divider/40 bg-surface-1"
        aria-label="右侧诊断与监控"
        data-collapsed="false"
        data-wide={effectiveWide ? "true" : "false"}
      >
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-divider/40 bg-surface-1 px-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <Terminal className="h-4 w-4 shrink-0 text-status-success" aria-hidden="true" />
            <span className="truncate text-sm font-semibold text-ink-primary">
              实时监控与诊断
            </span>
            {runningToolCount > 0 ? (
              <span className="optical-tabular inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-status-info">
                <span className="h-1.5 w-1.5 rounded-full bg-status-info" aria-hidden="true" />
                {runningToolCount} 运行
              </span>
            ) : null}
            {anomalyCount > 0 ? (
              <span className="optical-tabular inline-flex shrink-0 items-center rounded-full bg-status-danger/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-status-danger">
                {anomalyCount} 异常
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={handleToggleWide}
              className="optical-btn-ghost inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-[11px] font-medium"
              aria-label={effectiveWide ? "切换为标准宽度" : "切换为宽栏"}
              title={`切换边栏宽度 (标准 / 宽栏) · 当前${effectiveWide ? "宽栏" : "标准"}`}
            >
              {effectiveWide ? (
                <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{effectiveWide ? "标准" : "宽栏"}</span>
            </button>
            <button
              type="button"
              onClick={handleCollapse}
              className="optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg"
              aria-label="收起诊断侧栏"
              title="收起诊断侧栏"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div
          className="grid shrink-0 grid-cols-4 items-stretch border-b border-divider/40 bg-surface-1 px-2"
          role="tablist"
          aria-label="右侧监控面板筛选"
        >
          {RAIL_TABS.map((item) => {
            const active = effectiveTab === item.value;
            const badge =
              item.value === "processes"
                ? activeProcessCount
                : item.value === "diagnostics"
                  ? anomalyCount
                  : null;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleTabChange(item.value)}
                className={tabButtonClass(active)}
              >
                <span className="truncate">{item.label}</span>
                {badge !== null ? (
                  <span
                    className={tabBadgeClass(
                      active,
                      item.value === "diagnostics" && badge > 0 ? "danger" : "default"
                    )}
                  >
                    {badge > 99 ? "99+" : badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        <div
          key={fadeKey}
          className="gab-scroll-thin gab-tab-fade-enter min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-3 [scrollbar-gutter:stable]"
        >
          <div className="flex min-w-0 flex-col gap-2.5">
            {showCockpit ? (
              <div className="min-w-0 shrink-0">
                <CockpitCard onRequestConfirm={onRequestConfirm} />
              </div>
            ) : null}
            {showProcesses ? (
              <div className="min-w-0 shrink-0">
                <ProcessMonitorPanel onRequestConfirm={onRequestConfirm} />
              </div>
            ) : null}
            {showTerminal ? (
              <div className="min-w-0 shrink-0">
                <TerminalPanel
                  onRequestConfirm={onRequestConfirm}
                  standalone={effectiveTab === "terminal"}
                />
              </div>
            ) : null}
            {showDiagnostics ? (
              <div className="min-w-0 shrink-0">
                <AnomaliesPanel onOpenHistoryLog={handleOpenHistoryLog} />
              </div>
            ) : null}
          </div>
        </div>
      </aside>

      {drawer}
    </>
  );
}
