import { useCallback, useState } from "react";
import type { RunHistoryRecord } from "../../api/types.js";
import {
  OpticalSegmentedControl,
  type OpticalSegmentedOption,
} from "../../optical/react/index.js";
import { AnomaliesPanel } from "./AnomaliesPanel.js";
import { CockpitCard } from "./CockpitCard.js";
import { HistoryLogDrawer } from "./HistoryLogDrawer.js";
import { ProcessMonitorPanel } from "./ProcessMonitorPanel.js";
import { TerminalPanel } from "./TerminalPanel.js";

export type RailTab = "all" | "procs" | "monitor" | "diagnostics";

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmText?: string;
  isDanger?: boolean;
  onConfirm: () => void | Promise<void>;
}

export interface DiagnosticsRailProps {
  onRequestConfirm: (request: ConfirmRequest) => void;
}

export const RIGHT_TAB_STORAGE_KEY = "gab_next_right_tab";

const RAIL_TAB_OPTIONS: readonly OpticalSegmentedOption<RailTab>[] = [
  { value: "all", label: "全部" },
  { value: "procs", label: "进程" },
  { value: "monitor", label: "监视" },
  { value: "diagnostics", label: "诊断" },
];

function isRailTab(value: string | null): value is RailTab {
  return value === "all" || value === "procs" || value === "monitor" || value === "diagnostics";
}

function readInitialTab(): RailTab {
  if (typeof window === "undefined") return "all";
  try {
    const saved = window.localStorage.getItem(RIGHT_TAB_STORAGE_KEY);
    return isRailTab(saved) ? saved : "all";
  } catch {
    return "all";
  }
}

export function DiagnosticsRail({ onRequestConfirm }: DiagnosticsRailProps) {
  const [tab, setTab] = useState<RailTab>(readInitialTab);
  const [historyRecord, setHistoryRecord] = useState<RunHistoryRecord | null>(null);

  const handleTabChange = useCallback((next: RailTab) => {
    setTab(next);
    try {
      window.localStorage.setItem(RIGHT_TAB_STORAGE_KEY, next);
    } catch {
      // localStorage unavailable: keep in-memory tab state only.
    }
  }, []);

  const handleOpenHistoryLog = useCallback((record: RunHistoryRecord) => {
    setHistoryRecord(record);
  }, []);

  const handleCloseHistoryLog = useCallback(() => {
    setHistoryRecord(null);
  }, []);

  const showCockpit = tab === "all" || tab === "procs" || tab === "monitor";
  const showProcesses = tab === "all" || tab === "procs";
  const showTerminal = tab === "all" || tab === "monitor";
  const showDiagnostics = tab === "all" || tab === "diagnostics";

  return (
    <>
      <aside className="flex w-full flex-col gap-3" aria-label="右侧诊断与监控">
        <div className="sticky top-0 z-10 flex justify-center rounded-2xl bg-surface-1 p-2">
          <OpticalSegmentedControl
            options={RAIL_TAB_OPTIONS}
            value={tab}
            onChange={handleTabChange}
            ariaLabel="右侧监控面板筛选"
          />
        </div>

        {showCockpit ? <CockpitCard onRequestConfirm={onRequestConfirm} /> : null}
        {showProcesses ? <ProcessMonitorPanel onRequestConfirm={onRequestConfirm} /> : null}
        {showTerminal ? <TerminalPanel onRequestConfirm={onRequestConfirm} /> : null}
        {showDiagnostics ? <AnomaliesPanel onOpenHistoryLog={handleOpenHistoryLog} /> : null}
      </aside>

      <HistoryLogDrawer record={historyRecord} onClose={handleCloseHistoryLog} />
    </>
  );
}
