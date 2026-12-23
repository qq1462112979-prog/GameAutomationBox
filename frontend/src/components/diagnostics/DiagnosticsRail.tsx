import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchGameProcesses } from "../../api/client.js";
import type { RunHistoryRecord } from "../../api/types.js";
import { STORAGE_RIGHT_TAB } from "../../lib/uiMemory.js";
import {
  OpticalSegmentedControl,
  type OpticalSegmentedOption,
} from "../../optical/react/index.js";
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

  const railOptions = useMemo<readonly OpticalSegmentedOption<RailTab>[]>(
    () =>
      RAIL_TABS.map((item) => {
        const count =
          item.value === "processes"
            ? activeProcessCount
            : item.value === "diagnostics" && anomalyCount > 0
              ? anomalyCount
              : null;
        if (count === null) return { value: item.value, label: item.label };
        const text = count > 99 ? "99+" : String(count);
        return { value: item.value, label: `${item.label} ${text}` };
      }),
    [activeProcessCount, anomalyCount]
  );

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
          className="flex h-full min-h-0 w-11 shrink-0 flex-col overflow-hidden bg-surface-1"
          aria-label="实时诊断边栏"
          data-collapsed="true"
        >
          <button
            type="button"
            onClick={handleExpand}
            className="gab-tab-fade-enter group flex h-full w-full cursor-pointer flex-col items-center gap-3 py-3 transition-colors duration-150 hover:bg-surface-2 focus-visible:outline-none focus-visible:shadow-[var(--gab-focus-ring)]"
            aria-label="展开诊断侧栏"
            title="展开诊断侧栏"
          >
            <span className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-opt-md bg-surface-2 text-ink-secondary transition-colors duration-150 group-hover:bg-surface-3 group-hover:text-ink-primary">
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </span>

            {anomalyCount > 0 ? (
              <span className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-opt-md bg-surface-2 text-status-danger">
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                <span
                  className="optical-tabular gab-badge gab-badge-red absolute -right-1 -top-1 min-w-4 justify-center px-1 py-0.5 font-mono text-xs font-semibold leading-none tabular-nums"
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

            <span className="select-none text-xs font-medium tracking-[0.2em] text-ink-secondary [writing-mode:vertical-rl]">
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
        className="flex h-full min-h-0 w-full min-w-0 shrink-0 flex-col overflow-hidden bg-surface-1"
        aria-label="右侧诊断与监控"
        data-collapsed="false"
        data-wide={effectiveWide ? "true" : "false"}
      >
        <header className="flex h-12 shrink-0 items-center justify-between gap-2 bg-surface-1 px-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <Terminal className="h-4 w-4 shrink-0 text-status-success" aria-hidden="true" />
            <span className="truncate text-sm font-semibold text-ink-primary">
              实时监控与诊断
            </span>
            {runningToolCount > 0 ? (
              <span className="gab-badge gab-badge-blue gab-badge-sm optical-tabular shrink-0 font-mono tabular-nums">
                <span className="h-1.5 w-1.5 rounded-full bg-status-info" aria-hidden="true" />
                {runningToolCount} 运行
              </span>
            ) : null}
            {anomalyCount > 0 ? (
              <span className="gab-badge gab-badge-red gab-badge-sm optical-tabular shrink-0 font-mono tabular-nums">
                {anomalyCount} 异常
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={handleToggleWide}
              className="optical-btn-ghost inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-opt-md px-2 text-xs font-medium"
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
              className="optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-opt-md"
              aria-label="收起诊断侧栏"
              title="收起诊断侧栏"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="shrink-0 bg-surface-1 px-3 pb-2">
          <OpticalSegmentedControl
            options={railOptions}
            value={effectiveTab}
            onChange={handleTabChange}
            ariaLabel="右侧监控面板筛选"
            className="w-full"
            tabClassName="min-w-0 flex-1"
          />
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
