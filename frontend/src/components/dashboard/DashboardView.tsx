import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  CalendarClock,
  CalendarDays,
  ChevronRight,
  History,
  List,
  Play,
  RefreshCw,
  ShieldAlert,
  Terminal,
} from "lucide-react";
import type { NavView, RunHistoryRecord } from "../../api/types.js";
import { resolveHistoryStatusMeta } from "../../lib/calendarUtils.js";
import { ToolAvatar } from "../../lib/icons.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import {
  OpticalCollapse,
  OpticalSlideView,
} from "../../optical/react/index.js";
import {
  configStore,
  focusRightRail,
  runtimeStore,
  setActiveTab,
  useConfigSelector,
  useGames,
  useQueues,
  useQueueState,
  useRunHistory,
  useRuntimeSelector,
  useSchedules,
  useProcesses,
  useResolvedProcesses,
  useTools,
  useToolStates,
  useWatchdogAlerts,
} from "../../store/index.js";
import { HistoryLogDrawer } from "../diagnostics/HistoryLogDrawer.js";
import {
  GabBadge,
  GabButton,
  GabCollapsible,
  GabTabs,
  PageHeader,
  type GabBadgeTone,
  type GabTabItem,
} from "../ui/index.js";
import { PipelineSection } from "./PipelineSection.js";
import { RunHistoryCalendar } from "./RunHistoryCalendar.js";
import { SchedulesSection } from "./SchedulesSection.js";

export interface DashboardViewProps {
  onOpenHistoryLog?: (runId: string) => void;
  onNavigateTab?: (tab: string) => void;
}

type MetricTone = "blue" | "green" | "info" | "danger";

const METRIC_TONE_CLASS: Record<MetricTone, string> = {
  blue: "text-accent-fg",
  green: "text-status-success",
  info: "text-status-info",
  danger: "text-status-danger",
};

interface MetricTileProps {
  label: string;
  value: string;
  subtitle: string;
  hint?: string;
  icon: ReactNode;
  tone?: MetricTone;
  onClick: () => void;
  ariaLabel?: string;
  title?: string;
  valueTone?: "default" | "danger";
}

function MetricTile({
  label,
  value,
  subtitle,
  hint,
  icon,
  tone = "blue",
  onClick,
  ariaLabel,
  title,
  valueTone = "default",
}: MetricTileProps) {
  const valueClass =
    valueTone === "danger" ? "text-status-danger" : "text-ink-primary";

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel ?? label}
      title={title ?? ariaLabel ?? label}
      className="gab-card optical-prism prism-hover group flex min-w-0 w-full cursor-pointer flex-col rounded-opt-lg p-4 text-left focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="gab-type-meta text-ink-secondary">{label}</p>
          <p className={`gab-type-kpi optical-tabular mt-1 truncate ${valueClass}`}>
            {value}
          </p>
        </div>
        <span
          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-opt-md bg-surface-2 ${METRIC_TONE_CLASS[tone]}`}
          aria-hidden="true"
        >
          {icon}
        </span>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2">
        <p className="gab-type-meta min-w-0 break-words text-ink-muted">
          {subtitle}
        </p>
        {hint ? (
          <span className="gab-type-meta inline-flex shrink-0 items-center gap-0.5 text-ink-muted group-hover:text-ink-secondary">
            {hint}
            <ChevronRight className="h-3 w-3" aria-hidden="true" />
          </span>
        ) : null}
      </div>
    </button>
  );
}

interface HistoryRecordExtras extends RunHistoryRecord {
  command_line?: string;
}

function historyCommandLine(record: RunHistoryRecord): string {
  const raw = (record as HistoryRecordExtras).command_line;
  return typeof raw === "string" ? raw.trim() : "";
}

type HistoryViewMode = "list" | "calendar";

const HISTORY_VIEW_MODE_STORAGE_KEY = "gab_history_view_mode_v1";

const HISTORY_VIEW_TABS: GabTabItem[] = [
  { id: "list", label: "列表", icon: <List className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: "calendar", label: "日历", icon: <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" /> },
];

function readPersistedHistoryViewMode(): HistoryViewMode {
  try {
    const raw = window.localStorage.getItem(HISTORY_VIEW_MODE_STORAGE_KEY);
    if (raw === "calendar" || raw === "list") return raw;
  } catch {
    // ignore storage errors in restricted environments
  }
  return "list";
}

function historyStatusMeta(record: RunHistoryRecord): {
  label: string;
  tone: GabBadgeTone;
} {
  return resolveHistoryStatusMeta(record);
}

function formatHistoryDuration(seconds: number | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return "-";
  }
  return `${Math.round(seconds)}s`;
}

export function DashboardView({
  onOpenHistoryLog,
  onNavigateTab,
}: DashboardViewProps = {}) {
  const tools = useTools();
  const processes = useProcesses();
  const resolvedProcesses = useResolvedProcesses();
  const games = useGames();
  const queues = useQueues();
  const schedules = useSchedules();
  const toolStates = useToolStates();
  const queueState = useQueueState();
  const scheduleStates = useRuntimeSelector((s) => s.scheduleStates);
  const history = useRunHistory();
  const anomalies = useWatchdogAlerts();
  const toolIconRevisions = useConfigSelector((s) => s.toolIconRevisions);
  const globalToolIconRevision = useConfigSelector(
    (s) => s.globalToolIconRevision,
  );

  const [pipelineOpen, setPipelineOpen] = useCollapseMemory(
    "dashboard_pipeline",
    true,
  );
  const [schedulesOpen, setSchedulesOpen] = useCollapseMemory(
    "dashboard_schedules",
    true,
  );
  const [historyOpen, setHistoryOpen] = useCollapseMemory(
    "dashboard_history",
    true,
  );
  const [localHistoryRunId, setLocalHistoryRunId] = useState<string | null>(
    null,
  );
  const [refreshing, setRefreshing] = useState(false);
  const [historyViewMode, setHistoryViewMode] = useState<HistoryViewMode>(
    readPersistedHistoryViewMode,
  );
  const [calendarRefreshToken, setCalendarRefreshToken] = useState(0);

  const handleHistoryViewModeChange = useCallback((nextId: string) => {
    const next: HistoryViewMode = nextId === "calendar" ? "calendar" : "list";
    setHistoryViewMode(next);
    try {
      window.localStorage.setItem(HISTORY_VIEW_MODE_STORAGE_KEY, next);
    } catch {
      // ignore storage errors
    }
  }, []);

  // 实时推送产生新运行记录或状态更新时，自动防抖刷新日历统计
  const latestHistorySignature = history[0]
    ? `${history[0].run_id}:${history[0].status}:${history[0].end_time ?? ""}`
    : "";
  const latestHistorySigRef = useRef(latestHistorySignature);
  useEffect(() => {
    if (latestHistorySigRef.current === latestHistorySignature) return;
    latestHistorySigRef.current = latestHistorySignature;
    if (historyViewMode !== "calendar") return;
    const timer = window.setTimeout(() => {
      setCalendarRefreshToken((v) => v + 1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [latestHistorySignature, historyViewMode]);

  const pipelineRef = useRef<HTMLElement | null>(null);
  const schedulesRef = useRef<HTMLElement | null>(null);
  const scrollFrameRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (
        scrollFrameRef.current !== null &&
        typeof cancelAnimationFrame === "function"
      ) {
        cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }
    };
  }, []);

  const queueRunning = Boolean(queueState.running);
  const waitSeconds = Number(queueState.wait_remaining_seconds ?? 0);
  const runningTasks = Object.values(toolStates).filter(
    (item) => item?.run_kind !== "service",
  );
  const runningCount = runningTasks.length;
  const activeScheduleCount = Object.values(scheduleStates).filter(
    (item) => item?.running !== false,
  ).length;
  const queueStatusLabel = queueRunning
    ? waitSeconds > 0
      ? "队列等待"
      : "正在执行"
    : runningCount > 0
      ? "正在执行"
      : activeScheduleCount > 0
        ? "计划执行"
        : "空闲待命";
  const queueBadgeTone: GabBadgeTone = queueRunning
    ? waitSeconds > 0
      ? "warning"
      : "running"
    : runningCount > 0 || activeScheduleCount > 0
      ? "running"
      : "neutral";

  const activeQueue =
    queues.find((queue) => {
      if (queueState.queue_id && queue.id === queueState.queue_id) return true;
      return Boolean(queueState.queue_name) && queue.name === queueState.queue_name;
    }) ?? queues[0];

  const enabledSchedules = schedules.filter((s) => s.enabled !== false).length;
  const windowsSynced = schedules.filter((s) => s.sync_to_windows === true).length;
  const runningTaskSubtitle = (() => {
    if (queueRunning) {
      return activeQueue?.name || queueState.queue_name || "任务执行中";
    }
    if (runningCount > 0) {
      const first = runningTasks[0];
      const firstName = first?.tool_name || first?.tool_id || "任务执行中";
      return runningCount > 1 ? `${firstName} 等 ${runningCount} 项` : firstName;
    }
    if (activeScheduleCount > 0) {
      return "定时计划执行中";
    }
    return "当前无任务运行";
  })();
  const anomalyCount = anomalies.length;
  const visibleHistory = useMemo(() => history.slice(0, 20), [history]);

  const toolMap = useMemo(() => {
    const map = new Map<string, (typeof resolvedProcesses)[number]>();
    for (const proc of resolvedProcesses) map.set(proc.id, proc);
    return map;
  }, [resolvedProcesses]);

  const handleOpenHistory = (runId: string) => {
    if (onOpenHistoryLog) {
      onOpenHistoryLog(runId);
    } else {
      setLocalHistoryRunId(runId);
    }
  };

  const handleNavigateTools = () => {
    if (onNavigateTab) {
      onNavigateTab("tools");
    } else {
      setActiveTab("tools" as NavView);
    }
  };

  const openAndScroll = useCallback(
    (
      targetRef: RefObject<HTMLElement | null>,
      openSetter: (next: boolean) => void,
    ) => {
      openSetter(true);

      const runScroll = () => {
        const el = targetRef.current;
        if (!el) return;
        if (typeof el.scrollIntoView === "function") {
          try {
            el.scrollIntoView({ behavior: "smooth", block: "start" });
          } catch {
            el.scrollIntoView();
          }
        }
      };
      if (
        scrollFrameRef.current !== null &&
        typeof cancelAnimationFrame === "function"
      ) {
        cancelAnimationFrame(scrollFrameRef.current);
      }
      if (typeof requestAnimationFrame === "function") {
        scrollFrameRef.current = requestAnimationFrame(() => {
          scrollFrameRef.current = null;
          runScroll();
        });
      } else {
        runScroll();
      }
    },
    [],
  );

  const handleOpenPipeline = useCallback(() => {
    openAndScroll(pipelineRef, setPipelineOpen);
  }, [openAndScroll, setPipelineOpen]);

  const handleOpenSchedules = useCallback(() => {
    openAndScroll(schedulesRef, setSchedulesOpen);
  }, [openAndScroll, setSchedulesOpen]);

  const handleRunningTasksClick = () => {
    if (queueRunning) {
      handleOpenPipeline();
    }
    focusRightRail("cockpit");
  };

  const handleRefreshHistory = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.all([
        configStore.refreshConfig(),
        runtimeStore.refreshRuntime(),
      ]);
      setCalendarRefreshToken((v) => v + 1);
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="view-dashboard">
      <PageHeader
        title="运行总览"
        meta={
          <span
            data-testid="dashboard-queue-status"
            title={
              queueRunning && waitSeconds > 0
                ? `步间等待 (${waitSeconds}s)`
                : queueStatusLabel
            }
          >
            <GabBadge tone={queueBadgeTone} dot mono>
              {queueStatusLabel}
            </GabBadge>
          </span>
        }
      />

      <section
        aria-label="关键指标"
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        <MetricTile
          label="已纳管工具"
          value={String(tools.length)}
          subtitle={`${processes.length} 个流程 · ${games.length} 个游戏`}
          icon={<Terminal className="h-[18px] w-[18px]" aria-hidden="true" />}
          tone="blue"
          onClick={handleNavigateTools}
          ariaLabel="已纳管工具"
          title="前往脚本库"
        />
        <MetricTile
          label="运行中任务"
          value={String(runningCount)}
          subtitle={runningTaskSubtitle}
          icon={<Play className="h-[18px] w-[18px]" aria-hidden="true" />}
          tone="green"
          onClick={handleRunningTasksClick}
          ariaLabel="运行中任务"
          title={
            queueRunning || runningCount > 0
              ? "定位运行中的流水线并查看运行驾驶舱"
              : "查看运行驾驶舱"
          }
        />
        <MetricTile
          label="启用中的计划"
          value={`${enabledSchedules} / ${schedules.length}`}
          subtitle={`${windowsSynced} 个已同步 Windows`}
          icon={
            <CalendarClock className="h-[18px] w-[18px]" aria-hidden="true" />
          }
          tone="info"
          onClick={handleOpenSchedules}
          ariaLabel="启用中的计划"
          title="查看多周期定时计划"
        />
        <MetricTile
          label="累计拦截异常"
          value={String(anomalyCount)}
          subtitle={anomalyCount > 0 ? "点击查看诊断" : "运行平稳"}
          icon={<ShieldAlert className="h-[18px] w-[18px]" aria-hidden="true" />}
          tone="danger"
          valueTone={anomalyCount > 0 ? "danger" : "default"}
          onClick={() => focusRightRail("diagnostics")}
          ariaLabel="累计拦截异常"
          title="查看异常诊断"
        />
      </section>

      <div className="divide-y divide-divider">
        <div className="pb-2 first:pt-0">
          <PipelineSection
            open={pipelineOpen}
            onOpenChange={setPipelineOpen}
            sectionRef={pipelineRef}
          />
        </div>
        <div className="py-2">
          <SchedulesSection
            open={schedulesOpen}
            onOpenChange={setSchedulesOpen}
            sectionRef={schedulesRef}
          />
        </div>
        <div className="pt-2">
          <GabCollapsible
            title="运行历史记录"
            icon={<History className="h-4 w-4" />}
            ariaLabel="运行历史记录"
            meta={
              <span className="optical-tabular font-mono">
                {history.length} 条记录
              </span>
            }
            actions={
              <div
                className="flex items-center gap-2"
                onClick={(e) => e.stopPropagation()}
              >
                <GabTabs
                  items={HISTORY_VIEW_TABS}
                  value={historyViewMode}
                  onChange={handleHistoryViewModeChange}
                  variant="segmented"
                  size="sm"
                  ariaLabel="切换运行历史视图"
                />
                <GabButton
                  variant="ghost"
                  size="md"
                  iconOnly
                  onClick={() => {
                    void handleRefreshHistory();
                  }}
                  disabled={refreshing}
                  aria-label="刷新历史记录"
                  title="刷新历史记录"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
                    aria-hidden="true"
                  />
                </GabButton>
              </div>
            }
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            surface="plain"
            bodyClassName="pt-2.5"
          >
            <OpticalCollapse
              open
              contentKey={historyViewMode}
              allowOverflowWhenSettled
            >
              <OpticalSlideView
                activeKey={historyViewMode}
                order={["list", "calendar"]}
              >
                {historyViewMode === "calendar" ? (
                  <RunHistoryCalendar
                    games={games}
                    toolMap={toolMap}
                    toolIconRevisions={toolIconRevisions}
                    globalToolIconRevision={globalToolIconRevision}
                    refreshToken={calendarRefreshToken}
                    onOpenHistory={handleOpenHistory}
                  />
                ) : (
            <div className="pb-2">
          {/* Intentionally NO overscroll-contain so vertical wheel scroll chains naturally to page */}
          <div className="overflow-x-auto border-t border-b border-divider gab-scroll-thin">
            <table className="optical-table w-full min-w-[720px] border-collapse text-left">
              <thead className="text-[11px] font-mono text-ink-subtle">
                <tr className="border-b border-divider">
                  <th
                    scope="col"
                    className="whitespace-nowrap px-3 py-2.5 font-medium"
                  >
                    脚本工具
                  </th>
                  <th
                    scope="col"
                    className="whitespace-nowrap px-3 py-2.5 font-medium"
                  >
                    启动时间
                  </th>
                  <th
                    scope="col"
                    className="whitespace-nowrap px-3 py-2.5 font-medium"
                  >
                    结束时间
                  </th>
                  <th
                    scope="col"
                    className="whitespace-nowrap px-3 py-2.5 font-medium"
                  >
                    耗时
                  </th>
                  <th
                    scope="col"
                    className="whitespace-nowrap px-3 py-2.5 font-medium"
                  >
                    命令 / 参数
                  </th>
                  <th
                    scope="col"
                    className="whitespace-nowrap px-3 py-2.5 font-medium"
                  >
                    状态
                  </th>
                  <th
                    scope="col"
                    className="w-8 px-2 py-2.5"
                    aria-label="日志"
                  />
                </tr>
              </thead>
              <tbody>
                {visibleHistory.length === 0 ? (
                  <tr>
                    <td
                      colSpan={7}
                      className="gab-type-meta px-3 py-8 text-center text-ink-muted"
                    >
                      暂无运行记录，可点击上方流水线【立即执行】。
                    </td>
                  </tr>
                ) : (
                  visibleHistory.map((record) => {
                    const tool = record.tool_id
                      ? toolMap.get(record.tool_id)
                      : undefined;
                    const avatarTool =
                      tool ??
                      (record.tool_id
                        ? { id: record.tool_id, name: record.tool_name }
                        : null);
                    const revision =
                      (record.tool_id
                        ? toolIconRevisions?.[record.tool_id]
                        : undefined) ??
                      globalToolIconRevision ??
                      0;
                    const statusMeta = historyStatusMeta(record);
                    const commandLine = historyCommandLine(record);

                    return (
                      <tr
                        key={record.run_id}
                        onClick={() => handleOpenHistory(record.run_id)}
                        tabIndex={0}
                        role="button"
                        aria-label={`查看 ${record.tool_name || record.tool_id || "未知任务"} 运行日志`}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            handleOpenHistory(record.run_id);
                          }
                        }}
                        className="group cursor-pointer focus-visible:outline-[1.5px] focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--opt-focus-outline)]"
                      >
                        <td className="px-3 py-2.5 align-middle">
                          <div className="flex min-w-0 items-center gap-2">
                            <ToolAvatar
                              tool={avatarTool}
                              size={24}
                              revision={revision}
                            />
                            <span
                              className="gab-type-body truncate font-medium text-ink-primary"
                              title={
                                record.tool_name ||
                                record.tool_id ||
                                "未知任务"
                              }
                            >
                              {record.tool_name ||
                                record.tool_id ||
                                "未知任务"}
                            </span>
                          </div>
                        </td>
                        <td className="optical-tabular whitespace-nowrap px-3 py-2.5 align-middle font-mono text-xs tabular-nums text-ink-secondary">
                          {record.start_time || "-"}
                        </td>
                        <td className="optical-tabular whitespace-nowrap px-3 py-2.5 align-middle font-mono text-xs tabular-nums text-ink-secondary">
                          {record.end_time || "-"}
                        </td>
                        <td className="optical-tabular whitespace-nowrap px-3 py-2.5 align-middle font-mono text-xs tabular-nums text-ink-secondary">
                          {formatHistoryDuration(record.duration_seconds)}
                        </td>
                        <td className="px-3 py-2.5 align-middle">
                          <code
                            className="block max-w-[220px] truncate rounded-opt-sm bg-surface-3 px-1.5 py-0.5 font-mono text-xs text-ink-secondary"
                            title={commandLine || undefined}
                          >
                            {commandLine || "-"}
                          </code>
                        </td>
                        <td className="px-3 py-2.5 align-middle">
                          <GabBadge tone={statusMeta.tone} size="sm" dot>
                            {statusMeta.label}
                          </GabBadge>
                        </td>
                        <td className="w-8 px-2 py-2.5 align-middle">
                          <ChevronRight
                            className="h-3.5 w-3.5 text-ink-muted transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink-primary"
                            aria-hidden="true"
                          />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
                )}
              </OpticalSlideView>
            </OpticalCollapse>
      </GabCollapsible>
        </div>
      </div>

      {!onOpenHistoryLog ? (
        <HistoryLogDrawer
          runId={localHistoryRunId}
          onClose={() => setLocalHistoryRunId(null)}
        />
      ) : null}
    </div>
  );
}

export default DashboardView;
