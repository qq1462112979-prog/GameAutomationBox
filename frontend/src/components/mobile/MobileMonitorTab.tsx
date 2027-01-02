import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ChevronDown,
  ChevronUp,
  Play,
  RefreshCw,
  Square,
  Trash2,
} from "lucide-react";
import {
  clearAllAnomalies,
  clearTerminalLogs,
  killAllGameProcesses,
  killManagedProcess,
  stopActiveQueue,
  stopProcess,
  stopProcessWebService,
} from "../../api/client.js";
import type { AnomalyReport, GameProcessItem } from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { ToolAvatar } from "../../lib/icons.js";
import {
  configStore,
  logStore,
  runtimeStore,
  useConfigSelector,
  useFilteredLogs,
  useLiveToolDelta,
  useProcessMonitor,
  useQueueState,
  useResolvedProcesses,
  useRunHistory,
  useToolStates,
  useTools,
  useWatchdogAlerts,
} from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import {
  GabBadge,
  GabButton,
  GabSurfaceCard,
  OpticalToggle,
  type GabBadgeTone,
} from "../ui/index.js";
import type { MobileMonitorSubTab, MobileTab } from "./MobileApp.js";
import { MobileSectionHeader } from "./MobileSectionHeader.js";

export interface MobileMonitorTabProps {
  initialSection?: MobileMonitorSubTab;
  initialSectionToken?: number;
  terminalFilterToolId?: string | null;
  isOffline?: boolean;
  isActive?: boolean;
  onOpenHistoryLog?: (runId: string) => void;
  onJumpTab?: (tab: MobileTab) => void;
}

interface ActionResult {
  success?: boolean;
  error?: string;
  message?: string;
}

const OFFLINE_TOAST_TITLE = "当前处于离线模式，请先重连主机";

interface ProcessRow {
  proc: GameProcessItem;
  category: string;
  tone: GabBadgeTone;
}

function logTone(level: string): string {
  if (level === "error") return "text-status-danger";
  if (level === "warn") return "text-status-warning";
  if (level === "ok") return "text-status-success";
  if (level === "sys") return "text-status-info";
  return "text-ink-primary";
}

const PROCESS_CATEGORIES: Array<{
  key: "tools" | "games" | "emulators" | "others";
  label: string;
  tone: GabBadgeTone;
}> = [
  { key: "tools", label: "工具", tone: "neutral" },
  { key: "games", label: "游戏", tone: "success" },
  { key: "emulators", label: "模拟器", tone: "running" },
  { key: "others", label: "其他", tone: "neutral" },
];

/**
 * Sequential Monitor view: `01 / 运行中任务`, `02 / 托管进程`, `03 / 实时终端`
 * stacked with host-style numbered headers and anchor scrolling (no segmented tabs).
 */
export function MobileMonitorTab({
  initialSection,
  initialSectionToken = 0,
  terminalFilterToolId = null,
  isOffline = false,
  onOpenHistoryLog,
  onJumpTab,
}: MobileMonitorTabProps) {
  const toast = useToast();
  const confirm = useConfirm();

  const notifyOffline = useCallback(() => {
    toast.info(OFFLINE_TOAST_TITLE, "连接主机后可执行此操作");
  }, [toast]);

  const resolvedProcesses = useResolvedProcesses();
  const toolEntries = useTools();
  const toolStates = useToolStates();
  const queueState = useQueueState();
  const handleStaleRuntime = useCallback(() => {
    if (!isOffline) {
      void runtimeStore.refreshRuntime().catch(() => {});
    }
  }, [isOffline]);
  const liveDeltaSec = useLiveToolDelta(
    !isOffline && Object.keys(toolStates).length > 0,
    handleStaleRuntime,
  );
  const history = useRunHistory();
  const anomalies = useWatchdogAlerts();
  const toolIconRevisions = useConfigSelector((s) => s.toolIconRevisions);
  const globalToolIconRevision = useConfigSelector((s) => s.globalToolIconRevision);

  // Always poll host processes while the Monitor tab is mounted (unless offline).
  const processMonitor = useProcessMonitor(!isOffline);

  const [busyMap, setBusyMap] = useState<Record<string, boolean>>({});
  const [logFilter, setLogFilter] = useState<string>(terminalFilterToolId || "all");
  const [autoFollow, setAutoFollow] = useState(true);
  const [terminalExpanded, setTerminalExpanded] = useState(false);
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const tasksRef = useRef<HTMLElement | null>(null);
  const processesRef = useRef<HTMLElement | null>(null);
  const terminalRef = useRef<HTMLElement | null>(null);

  const isBusy = useCallback((key: string) => Boolean(busyMap[key]), [busyMap]);

  const refreshAll = useCallback(async () => {
    await Promise.allSettled([
      configStore.refreshConfig(),
      runtimeStore.refreshRuntime(),
    ]);
  }, []);

  const runAction = useCallback(
    async (
      busyKey: string,
      fn: () => Promise<ActionResult | void>,
      okTitle: string,
      errTitle: string,
      detail?: string,
      shouldRefresh = true,
    ) => {
      setBusyMap((prev) => (prev[busyKey] ? prev : { ...prev, [busyKey]: true }));
      try {
        const res = await fn();
        if (res && res.success === false) {
          toast.error(errTitle, res.error || res.message || detail || "操作未完成");
        } else {
          toast.success(okTitle, (res && res.message) || detail);
        }
        if (shouldRefresh) await refreshAll();
      } catch (err) {
        toast.error(errTitle, describeError(err, detail || "操作未完成"));
      } finally {
        setBusyMap((prev) => {
          if (!prev[busyKey]) return prev;
          const next = { ...prev };
          delete next[busyKey];
          return next;
        });
      }
    },
    [refreshAll, toast],
  );

  useEffect(() => {
    if (!terminalFilterToolId) return;
    setLogFilter(terminalFilterToolId);
    setAutoFollow(true);
  }, [terminalFilterToolId]);

  const scrollToSection = useCallback((section: MobileMonitorSubTab) => {
    const target =
      section === "tasks"
        ? tasksRef.current
        : section === "processes"
          ? processesRef.current
          : terminalRef.current;
    if (!target) return;
    const reduced =
      typeof document !== "undefined" &&
      (document.documentElement.getAttribute("data-optical-reduced") === "true" ||
        (typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches));
    try {
      target.scrollIntoView({
        behavior: reduced ? "auto" : "smooth",
        block: "start",
      });
    } catch {
      target.scrollIntoView();
    }
  }, []);

  useEffect(() => {
    if (!initialSection) return;
    const timer = window.setTimeout(() => scrollToSection(initialSection), 0);
    return () => window.clearTimeout(timer);
  }, [initialSection, initialSectionToken, scrollToSection]);

  const toolEntryMap = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const tool of toolEntries) {
      map.set(tool.id, { id: tool.id, name: tool.name || tool.id });
    }
    return map;
  }, [toolEntries]);

  const resolveParentTool = useCallback(
    (procId: string, fallbackName?: string) => {
      const proc = resolvedProcesses.find((p) => p.id === procId);
      if (proc) {
        const parent = toolEntryMap.get(proc.tool_id);
        if (parent) return parent;
        return { id: proc.tool_id || proc.id, name: proc.tool_name || proc.name };
      }
      return { id: procId, name: fallbackName || procId };
    },
    [resolvedProcesses, toolEntryMap],
  );

  const runningTools = useMemo(() => Object.values(toolStates), [toolStates]);
  const isQueueRunning = Boolean(queueState.running);

  const processRows = useMemo<ProcessRow[]>(() => {
    const data = processMonitor.data;
    const rows: ProcessRow[] = [];
    for (const category of PROCESS_CATEGORIES) {
      const list = data?.[category.key] ?? [];
      for (const proc of list) {
        rows.push({ proc, category: category.label, tone: category.tone });
      }
    }
    return rows;
  }, [processMonitor.data]);

  const filterToolIds = useMemo(() => {
    const ids: string[] = [];
    const seen = new Set<string>();
    const add = (id?: string | null) => {
      if (!id || seen.has(id)) return;
      seen.add(id);
      ids.push(id);
    };
    for (const snap of runningTools) add(snap.tool_id);
    for (const rec of history) add(rec.tool_id);
    if (terminalFilterToolId) add(terminalFilterToolId);
    if (logFilter !== "all") add(logFilter);
    return ids;
  }, [runningTools, history, terminalFilterToolId, logFilter]);

  const toolLabelById = useCallback(
    (id: string): string => {
      const proc = resolvedProcesses.find((p) => p.id === id);
      if (proc?.name) return proc.name;
      const snap = runningTools.find((s) => s.tool_id === id);
      if (snap?.tool_name) return snap.tool_name;
      const rec = history.find((r) => r.tool_id === id);
      return rec?.tool_name || id;
    },
    [resolvedProcesses, runningTools, history],
  );

  const filterToolName = useMemo(() => {
    if (logFilter === "all") return undefined;
    const proc = resolvedProcesses.find((p) => p.id === logFilter);
    if (proc?.name) return proc.name;
    const snap = runningTools.find((s) => s.tool_id === logFilter);
    if (snap?.tool_name) return snap.tool_name;
    return history.find((r) => r.tool_id === logFilter)?.tool_name || undefined;
  }, [logFilter, resolvedProcesses, runningTools, history]);

  const filteredLogs = useFilteredLogs(logFilter, filterToolName);
  const visibleLogs = useMemo(
    () =>
      filteredLogs.length > 400
        ? filteredLogs.slice(filteredLogs.length - 400)
        : filteredLogs,
    [filteredLogs],
  );

  useEffect(() => {
    if (!autoFollow) return;
    if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [visibleLogs, autoFollow]);

  const jumpToTerminal = (toolId?: string) => {
    if (toolId) {
      setLogFilter(toolId);
      setAutoFollow(true);
    }
    scrollToSection("terminal");
  };

  const handleStopRunningTool = async (toolId: string, name: string, isService: boolean) => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    await runAction(
      `tool:${toolId}`,
      () => (isService ? stopProcessWebService(toolId) : stopProcess(toolId, true)),
      isService ? "已停止 Web 服务" : "已停止任务",
      "停止失败",
      name,
    );
  };

  const handleStopQueue = async () => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    await runAction(
      "queue:stop",
      () => stopActiveQueue(),
      "已请求停止队列",
      "停止队列失败",
    );
  };

  const handleKillAll = async () => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    const ok = await confirm({
      title: "一键清理全部进程",
      description: "将强行关闭电脑上全部关联的模拟器与游戏客户端进程，确认继续？",
      confirmLabel: "全部清理",
      tone: "danger",
    });
    if (!ok) return;
    await runAction("kill-all", () => killAllGameProcesses(), "已清理所有相关进程", "清理失败");
    void processMonitor.refreshNow(true);
  };

  const handleKillProcess = async (proc: GameProcessItem) => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    const label = proc.display_name || proc.name || `PID ${proc.pid}`;
    const ok = await confirm({
      title: "结束进程",
      description: `确定要强行结束「${label}」(PID ${proc.pid}) 吗？`,
      confirmLabel: "结束进程",
      tone: "danger",
    });
    if (!ok) return;
    await runAction(
      `proc:${proc.pid}`,
      () => killManagedProcess(proc),
      "已结束进程",
      "结束进程失败",
      label,
      false,
    );
    void processMonitor.refreshNow(true);
  };

  const handleClearAnomalies = async () => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    await runAction(
      "clear-anomalies",
      async () => {
        const res = await clearAllAnomalies();
        if (!res || res.success !== false) runtimeStore.clearWatchdogAlerts();
        return res;
      },
      "已清空异常记录",
      "清空异常失败",
      undefined,
      false,
    );
  };

  const handleClearLogs = async () => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    const ok = await confirm({
      title: "清空终端日志",
      description: "确定清空当前实时终端缓冲区日志吗？",
      confirmLabel: "清空日志",
      tone: "danger",
    });
    if (!ok) return;
    await runAction(
      "clear-logs",
      async () => {
        const res = await clearTerminalLogs();
        if (!res || res.success !== false) logStore.clearLogs();
        return res;
      },
      "已清空终端日志",
      "清空日志失败",
      undefined,
      false,
    );
  };

  const findAnomalyRunId = (item: AnomalyReport): string | null => {
    const direct = (item as AnomalyReport & { run_id?: string }).run_id;
    if (direct) return direct;
    const matched = history.find((rec) => rec.anomaly_id === item.id);
    return matched?.run_id || null;
  };

  return (
    <div className="flex min-w-0 flex-col gap-5" data-testid="mobile-monitor-tab">
      <section
        ref={tasksRef}
        className="flex flex-col gap-3 scroll-mt-2"
        data-testid="mobile-monitor-tasks"
      >
        <MobileSectionHeader
          title="01 / 运行中任务"
          actions={
            <GabBadge size="sm" mono>
              {runningTools.length} 个运行中
            </GabBadge>
          }
        />

        {isQueueRunning ? (
          <GabSurfaceCard
            padding="sm"
            interactive={false}
            active
            data-testid="mobile-monitor-queue"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <GabBadge tone="running" dot mono>
                    流水线执行中
                  </GabBadge>
                  <span className="min-w-0 truncate text-xs font-medium text-ink-primary">
                    {queueState.queue_name ||
                      (queueState.queue_id ? `队列 ${queueState.queue_id}` : "任务队列")}
                  </span>
                </div>
                <p className="gab-type-meta mt-1 break-words text-ink-secondary">
                  当前：
                  {queueState.current_tool_name || "等待中"}
                  {typeof queueState.current_step_index === "number" &&
                  typeof queueState.total_steps === "number"
                    ? `（${queueState.current_step_index + 1}/${queueState.total_steps}）`
                    : ""}
                  {typeof queueState.wait_remaining_seconds === "number" &&
                  queueState.wait_remaining_seconds > 0
                    ? ` · 等待 ${queueState.wait_remaining_seconds}s`
                    : ""}
                </p>
              </div>
              <GabButton
                variant="danger"
                size="sm"
                disabled={isOffline || isBusy("queue:stop")}
                onClick={() => void handleStopQueue()}
              >
                <Square className="h-3 w-3" aria-hidden="true" />
                停止流水线
              </GabButton>
            </div>
          </GabSurfaceCard>
        ) : null}

        {runningTools.length === 0 ? (
          <GabSurfaceCard
            padding="sm"
            interactive={false}
            data-testid="mobile-tasks-empty"
          >
            <p className="py-1.5 text-center text-xs text-ink-muted">
              当前没有运行中的任务
            </p>
            <div className="mt-2 flex items-center justify-center gap-2">
              <GabButton variant="tonal" size="sm" onClick={() => onJumpTab?.("library")}>
                脚本库
              </GabButton>
              <GabButton variant="primary" size="sm" onClick={() => onJumpTab?.("overview")}>
                <Play className="h-3 w-3" aria-hidden="true" />
                运行总览
              </GabButton>
            </div>
          </GabSurfaceCard>
        ) : (
          <GabSurfaceCard padding="none" interactive={false} data-testid="mobile-tasks-list">
            <div className="divide-y divide-divider">
              {runningTools.map((snap) => {
                const toolId = snap.tool_id || "";
                const proc = resolvedProcesses.find((p) => p.id === toolId);
                const name = proc?.name || snap.tool_name || toolId || "未命名任务";
                const parentTool = resolveParentTool(toolId, name);
                const revision =
                  toolIconRevisions[parentTool.id] ?? globalToolIconRevision;
                const isSvc = snap.run_kind === "service";
                const metaParts = [
                  proc?.game_name,
                  proc?.tool_name,
                  snap.target_label || snap.source_label,
                ].filter(Boolean);
                return (
                  <div
                    key={toolId || name}
                    className="flex items-start gap-2.5 px-3 py-3"
                    data-testid={`mobile-running-task-${toolId}`}
                  >
                    <div className="relative shrink-0">
                      <ToolAvatar tool={parentTool} size={32} revision={revision} />
                      <span
                        className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 animate-pulse rounded-full border-2 border-surface-1 bg-status-info"
                        aria-hidden="true"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="gab-type-row-title min-w-0 truncate">{name}</span>
                        <GabBadge size="sm" mono tone={isSvc ? "running" : "neutral"}>
                          {isSvc ? "常驻服务" : "任务"}
                        </GabBadge>
                      </div>
                      <p className="gab-type-meta mt-0.5 truncate text-ink-muted">
                        {metaParts.length > 0 ? metaParts.join(" · ") : "托管任务"}
                      </p>
                      <p className="optical-tabular mt-0.5 font-mono text-[10px] text-ink-muted">
                        PID {snap.pid ?? "-"} ·{" "}
                        {formatDuration(
                          Math.max(0, (snap.elapsed_seconds ?? 0) + liveDeltaSec),
                        )}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <GabButton
                        variant="tonal"
                        size="sm"
                        onClick={() => jumpToTerminal(toolId)}
                      >
                        终端
                      </GabButton>
                      <GabButton
                        variant="danger"
                        size="sm"
                        disabled={isOffline || isBusy(`tool:${toolId}`)}
                        onClick={() => void handleStopRunningTool(toolId, name, isSvc)}
                      >
                        <Square className="h-3 w-3" aria-hidden="true" />
                        停止
                      </GabButton>
                    </div>
                  </div>
                );
              })}
            </div>
          </GabSurfaceCard>
        )}
      </section>

      <section
        ref={processesRef}
        className="flex flex-col gap-3 border-t border-divider pt-2 scroll-mt-2"
        data-testid="mobile-monitor-processes"
      >
        <MobileSectionHeader
          title="02 / 托管进程"
          actions={
            <>
              <GabButton
                variant="tonal"
                size="sm"
                disabled={isOffline || processMonitor.refreshing}
                onClick={() => void processMonitor.refreshNow(true)}
              >
                <RefreshCw
                  className={`h-3 w-3 ${processMonitor.refreshing ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                刷新
              </GabButton>
              {!isOffline ? (
                <GabButton
                  variant="danger"
                  size="sm"
                  disabled={isBusy("kill-all")}
                  onClick={() => void handleKillAll()}
                >
                  一键清理
                </GabButton>
              ) : null}
            </>
          }
        />

        {isOffline ? (
          <GabSurfaceCard padding="md" interactive={false}>
            <p className="py-4 text-center text-xs text-ink-muted">
              离线状态下无法查看主机托管进程，连接主机后可刷新。
            </p>
          </GabSurfaceCard>
        ) : (
          <>
            <div
              className="flex flex-wrap items-center gap-2 px-0.5"
              data-testid="mobile-process-summary"
            >
              <span className="gab-type-meta text-ink-secondary">进程 {processRows.length}</span>
              <span className="gab-type-meta text-ink-muted">
                总内存 {Math.round(processMonitor.data.summary?.total_memory_mb ?? 0)} MB
              </span>
            </div>

            {processRows.length === 0 ? (
              <div className="gab-card rounded-opt-lg px-3 py-8 text-center text-xs text-ink-muted">
                {processMonitor.loading ? "正在获取进程列表…" : "未检测到活跃的关联进程"}
              </div>
            ) : (
              <GabSurfaceCard padding="none" interactive={false} data-testid="mobile-process-list">
                <div className="divide-y divide-divider">
                  {processRows.map(({ proc, category, tone }) => (
                    <div
                      key={`${proc.pid}-${proc.name}`}
                      className="flex items-center gap-2.5 px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="gab-type-row-title min-w-0 truncate">
                            {proc.display_name || proc.name}
                          </p>
                          <GabBadge size="sm" mono tone={tone}>
                            {category}
                          </GabBadge>
                        </div>
                        <p className="optical-tabular mt-0.5 font-mono text-[10px] text-ink-muted">
                          PID {proc.pid} · {Math.round(proc.memory_mb ?? 0)} MB
                          {proc.uptime_str ? ` · ${proc.uptime_str}` : ""}
                        </p>
                      </div>
                      <GabButton
                        variant="danger"
                        size="sm"
                        disabled={isOffline || isBusy(`proc:${proc.pid}`)}
                        onClick={() => void handleKillProcess(proc)}
                      >
                        结束
                      </GabButton>
                    </div>
                  ))}
                </div>
              </GabSurfaceCard>
            )}
          </>
        )}
      </section>

      <section
        ref={terminalRef}
        className="flex flex-col gap-3 border-t border-divider pt-2 scroll-mt-2"
        data-testid="mobile-monitor-terminal"
      >
        <MobileSectionHeader
          title="03 / 实时终端"
          actions={
            anomalies.length > 0 ? (
              <GabBadge size="sm" mono tone="danger">
                {anomalies.length} 条异常
              </GabBadge>
            ) : undefined
          }
        />

        {anomalies.length > 0 ? (
          <GabSurfaceCard
            padding="sm"
            interactive={false}
            data-testid="mobile-anomalies-callout"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="gab-type-row-title text-status-danger">
                  异常告警（{anomalies.length}）
                </p>
                <p className="gab-type-meta mt-0.5 text-ink-muted">Watchdog 拦截</p>
              </div>
              <GabButton
                variant="tonal"
                size="sm"
                disabled={isOffline || isBusy("clear-anomalies")}
                onClick={() => void handleClearAnomalies()}
              >
                清空异常
              </GabButton>
            </div>
            <div className="mt-2 divide-y divide-divider border-t border-divider pt-1">
              {anomalies.map((item) => {
                const linkedRunId = findAnomalyRunId(item);
                return (
                  <div
                    key={item.id}
                    className="flex items-start gap-2 py-2"
                    data-testid={`mobile-anomaly-${item.id}`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="gab-type-row-title break-words text-status-danger">
                        {item.tool_name || item.tool_id || "未知脚本"} · {item.anomaly_type}
                      </p>
                      <p className="gab-type-meta mt-0.5 break-words text-ink-secondary">
                        {item.summary}
                      </p>
                      <p className="optical-tabular mt-0.5 font-mono text-[10px] text-ink-muted">
                        {item.timestamp}
                        {item.policy_taken ? ` · ${item.policy_taken}` : ""}
                      </p>
                    </div>
                    {linkedRunId && onOpenHistoryLog ? (
                      <GabButton
                        variant="tonal"
                        size="sm"
                        onClick={() => onOpenHistoryLog(linkedRunId)}
                      >
                        查看日志
                      </GabButton>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </GabSurfaceCard>
        ) : null}

        <GabSurfaceCard padding="sm" interactive={false} data-testid="mobile-terminal-card">
          <div className="gab-scroll-thin flex items-center gap-1 overflow-x-auto pb-1">
            <button
              type="button"
              aria-pressed={logFilter === "all"}
              onClick={() => setLogFilter("all")}
              className="gab-chip h-7 shrink-0 px-2.5 text-xs font-medium"
            >
              全部
            </button>
            {filterToolIds.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={logFilter === id}
                onClick={() => setLogFilter(id)}
                className="gab-chip h-7 shrink-0 px-2.5 text-xs font-medium"
              >
                {toolLabelById(id)}
              </button>
            ))}
          </div>

          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-2">
            <label className="flex items-center gap-1.5 text-[11px] text-ink-secondary">
              <span>自动跟随</span>
              <OpticalToggle
                checked={autoFollow}
                onChange={setAutoFollow}
                ariaLabel="自动跟随"
              />
            </label>
            <div className="flex shrink-0 items-center gap-1.5">
              <GabButton
                variant="ghost"
                size="sm"
                onClick={() => setTerminalExpanded((v) => !v)}
              >
                {terminalExpanded ? (
                  <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {terminalExpanded ? "收起" : "展开"}
              </GabButton>
              <GabButton
                variant="ghost"
                size="sm"
                disabled={isOffline || isBusy("clear-logs")}
                onClick={() => void handleClearLogs()}
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                清空
              </GabButton>
            </div>
          </div>

          <div
            ref={logBoxRef}
            onScroll={() => {
              const box = logBoxRef.current;
              if (box) {
                setAutoFollow(box.scrollHeight - box.scrollTop - box.clientHeight <= 32);
              }
            }}
            className={`gab-inset gab-scroll-thin mt-2 overflow-y-auto p-2.5 font-mono text-[11px] leading-5 ${
              terminalExpanded ? "max-h-[75dvh]" : "max-h-[42dvh]"
            }`}
            data-testid="mobile-terminal-log"
          >
            {visibleLogs.length === 0 ? (
              <p className="py-8 text-center font-sans text-xs text-ink-muted">
                暂无实时日志输出
              </p>
            ) : (
              visibleLogs.map((entry) => (
                <div
                  key={entry.lineId}
                  className={`whitespace-pre-wrap break-all ${logTone(entry.level)}`}
                >
                  {entry.text}
                </div>
              ))
            )}
          </div>

          {!autoFollow ? (
            <div className="mt-2 flex justify-end">
              <GabButton
                variant="tonal"
                size="sm"
                onClick={() => {
                  setAutoFollow(true);
                  if (logBoxRef.current) {
                    logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
                  }
                }}
              >
                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                跳至最新
              </GabButton>
            </div>
          ) : null}
        </GabSurfaceCard>
      </section>
    </div>
  );
}

export default MobileMonitorTab;
