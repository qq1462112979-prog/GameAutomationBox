import {
  ChevronLeft,
  ChevronRight,
  Cpu,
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
  { value: "all", label: "全部显示" },
  { value: "processes", label: "进程监控" },
  { value: "terminal", label: "终端日志" },
  { value: "diagnostics", label: "异常诊断" },
];

function renderTabIcon(tab: RailTab) {
  if (tab === "processes") {
    return <Cpu className="h-3 w-3 shrink-0" aria-hidden="true" />;
  }
  if (tab === "terminal") {
    return <Terminal className="h-3 w-3 shrink-0" aria-hidden="true" />;
  }
  if (tab === "diagnostics") {
    return <ShieldAlert className="h-3 w-3 shrink-0" aria-hidden="true" />;
  }
  return null;
}

function tabButtonClass(active: boolean): string {
  return [
    "relative inline-flex h-9 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 whitespace-nowrap px-1.5 text-[11px] font-medium transition-colors duration-150",
    active
      ? "bg-surface-1 text-status-success"
      : "bg-surface-2 text-ink-muted hover:bg-surface-hover hover:text-ink-primary",
  ].join(" ");
}

function tabBadgeClass(active: boolean, tone: "default" | "danger" = "default"): string {
  if (tone === "danger") {
    return "optical-tabular inline-flex min-w-4 shrink-0 items-center justify-center rounded-full bg-surface-3 px-1 py-0.5 font-mono text-[9px] font-semibold text-status-danger";
  }
  return [
    "optical-tabular inline-flex min-w-4 shrink-0 items-center justify-center rounded-full px-1 py-0.5 font-mono text-[9px] font-medium",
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
          className="flex w-11 shrink-0 flex-col items-center gap-3 rounded-2xl bg-surface-1 py-3"
          aria-label="实时诊断边栏"
          data-collapsed="true"
        >
          <button
            type="button"
            onClick={handleExpand}
            className="optical-btn-tonal inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
            aria-label="展开诊断边栏"
            title="展开边栏"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </button>

          {anomalyCount > 0 ? (
            <>
              <button
                type="button"
                onClick={() => {
                  handleTabChange("diagnostics");
                  handleExpand();
                }}
                className="relative inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-status-danger/15 text-status-danger transition-colors duration-150 hover:bg-status-danger/25"
                aria-label={`查看异常诊断：${anomalyCount} 条异常`}
                title={`${anomalyCount} 条异常 · 点击查看异常诊断`}
              >
                <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                <span
                  className="optical-tabular absolute -right-1 -top-1 inline-flex min-w-4 items-center justify-center rounded-full bg-status-danger px-1 py-0.5 font-mono text-[9px] font-semibold leading-none text-canvas"
                  aria-hidden="true"
                >
                  {anomalyBadgeText}
                </span>
              </button>
              <span
                className="optical-tabular inline-flex min-w-5 animate-pulse items-center justify-center rounded-full bg-status-danger px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-canvas"
                title={`${anomalyCount} 条异常`}
                aria-label={`${anomalyCount} 条异常`}
              >
                {anomalyBadgeText}
              </span>
            </>
          ) : null}

          {hasRunning ? (
            <span
              className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-status-info"
              title="运行中"
              aria-label="运行中"
            />
          ) : null}

          <div className="select-none text-[11px] font-medium tracking-[0.2em] text-ink-secondary [writing-mode:vertical-rl]">
            实时诊断
          </div>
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
        className={[
          "flex w-full shrink-0 flex-col gap-0 rounded-2xl bg-surface-1",
          effectiveWide ? "xl:w-[660px]" : "xl:w-[480px]",
        ].join(" ")}
        aria-label="右侧诊断与监控"
        data-collapsed="false"
        data-wide={effectiveWide ? "true" : "false"}
      >
        <div className="sticky top-0 z-10 rounded-t-2xl bg-surface-1">
          <header className="flex min-h-11 items-center justify-between gap-2 px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <Terminal className="h-4 w-4 shrink-0 text-status-success" aria-hidden="true" />
              <span className="truncate text-sm font-medium text-ink-primary">
                实时监控与诊断
              </span>
              {runningToolCount > 0 ? (
                <span className="optical-tabular inline-flex shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-status-info">
                  <span className="h-1.5 w-1.5 rounded-full bg-status-info" aria-hidden="true" />
                  {runningToolCount} 运行
                </span>
              ) : null}
              {anomalyCount > 0 ? (
                <span className="optical-tabular inline-flex shrink-0 items-center rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] font-semibold text-status-danger">
                  {anomalyCount} 异常
                </span>
              ) : null}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={handleToggleWide}
                className="optical-btn-ghost inline-flex h-7 items-center justify-center gap-1 rounded-full px-2 text-[10px] font-medium text-ink-secondary"
                aria-label={effectiveWide ? "切换为窄栏" : "切换为宽栏"}
                title={`切换边栏宽度 (480px / 660px) · ${effectiveWide ? "窄栏" : "宽栏"}`}
              >
                {effectiveWide ? (
                  <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{effectiveWide ? "窄栏" : "宽栏"}</span>
              </button>
              <button
                type="button"
                onClick={handleCollapse}
                className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full"
                aria-label="收起边栏"
                title="收起边栏"
              >
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </header>

          <div
            className="flex h-9 items-stretch overflow-x-auto border-b border-divider bg-surface-2"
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
                  {renderTabIcon(item.value)}
                  <span>{item.label}</span>
                  {badge !== null ? (
                    <span
                      className={tabBadgeClass(
                        active,
                        item.value === "diagnostics" && badge > 0 ? "danger" : "default"
                      )}
                    >
                      {badge}
                    </span>
                  ) : null}
                  {active ? (
                    <span
                      className="absolute inset-x-0 bottom-0 h-0.5 bg-status-success"
                      aria-hidden="true"
                    />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>

        <div
          key={fadeKey}
          className="gab-tab-fade-enter flex flex-col gap-3 p-2.5"
        >
          {showCockpit ? <CockpitCard onRequestConfirm={onRequestConfirm} /> : null}
          {showProcesses ? <ProcessMonitorPanel onRequestConfirm={onRequestConfirm} /> : null}
          {showTerminal ? <TerminalPanel onRequestConfirm={onRequestConfirm} /> : null}
          {showDiagnostics ? <AnomaliesPanel onOpenHistoryLog={handleOpenHistoryLog} /> : null}
        </div>
      </aside>

      {drawer}
    </>
  );
}
