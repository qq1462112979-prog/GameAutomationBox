import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowDown,
  CalendarClock,
  CalendarDays,
  List,
  LogOut,
  MonitorSmartphone,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  TerminalSquare,
  Trash2,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  clearAllAnomalies,
  clearTerminalLogs,
  getRemoteAuthToken,
  killAllGameProcesses,
  killManagedProcess,
  logoutRemote,
  pairRemoteWithCode,
  runProcess,
  saveSchedule,
  setRemoteAuthToken,
  startQueue,
  stopActiveQueue,
  stopActiveSchedule,
  stopProcess,
  stopProcessWebService,
  triggerSchedule,
} from "../../api/client.js";
import type { GameProcessItem, ResolvedProcess, ScheduleItem } from "../../api/types.js";
import { GameIcon, ToolAvatar, type GameIconGame } from "../../lib/icons.js";
import { formatDuration } from "../../lib/logFormat.js";
import { isTauriShell } from "../../lib/tauri.js";
import {
  configStore,
  logStore,
  runtimeStore,
  useAppMeta,
  useConfigSelector,
  useGames,
  useLogs,
  useProcessMonitor,
  useQueueState,
  useQueues,
  useRunHistory,
  useRuntimeSelector,
  useSchedules,
  useResolvedProcesses,
  useToolStates,
  useWatchdogAlerts,
  useWsStatus,
  wsBridge,
  type WsStatus,
} from "../../store/index.js";
import {
  OpticalCollapse,
  OpticalSlideView,
} from "../../optical/react/index.js";
import { RunHistoryCalendar } from "../dashboard/RunHistoryCalendar.js";
import { HistoryLogDrawer } from "../diagnostics/HistoryLogDrawer.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { RemoteAuthModal } from "../shell/RemoteAuthModal.js";
import { ShutdownBanner } from "../shell/ShutdownBanner.js";
import { OpticalToggle, describeError } from "../ui/FormPrimitives.js";
import {
  GabBadge,
  GabButton,
  GabTabs,
  type GabBadgeTone,
  type GabTabItem,
} from "../ui/index.js";

type MobileHistoryViewMode = "list" | "calendar";

const MOBILE_HISTORY_VIEW_MODE_KEY = "gab_mobile_history_view_mode_v1";

function readPersistedMobileHistoryViewMode(): MobileHistoryViewMode {
  if (typeof window === "undefined") return "list";
  try {
    const raw = window.localStorage.getItem(MOBILE_HISTORY_VIEW_MODE_KEY);
    return raw === "calendar" ? "calendar" : "list";
  } catch {
    return "list";
  }
}

const MOBILE_HISTORY_VIEW_TABS: GabTabItem[] = [
  {
    id: "list",
    label: "列表",
    icon: <List className="h-3.5 w-3.5" aria-hidden="true" />,
  },
  {
    id: "calendar",
    label: "日历",
    icon: <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />,
  },
];

type MobileTab = "overview" | "processes" | "terminal" | "schedules";
type TerminalSubTab = "logs" | "anomalies" | "history";
type ConnDisplay = WsStatus | "polling";

interface ActionResult {
  success?: boolean;
  error?: string;
  message?: string;
}

const CONN_META: Record<ConnDisplay, { label: string; text: string; tone: GabBadgeTone }> = {
  connecting: { label: "重连中", text: "text-status-warning", tone: "warning" },
  connected: { label: "实时已连接", text: "text-status-success", tone: "success" },
  reconnecting: { label: "重连中", text: "text-status-warning", tone: "warning" },
  polling: { label: "轮询降级", text: "text-status-info", tone: "running" },
  disconnected: { label: "已断开", text: "text-status-danger", tone: "danger" },
};

const MOBILE_TABS: readonly { id: MobileTab; label: string }[] = [
  { id: "overview", label: "总览" },
  { id: "processes", label: "进程" },
  { id: "terminal", label: "终端" },
  { id: "schedules", label: "定时" },
];

const POST_ACTIONS: Record<string, string> = {
  none: "无动作",
  close_games: "关游戏与模拟器",
  close_gab_window: "关 GAB 窗口",
  exit_gab: "退出 GAB 服务",
  system_sleep: "电脑休眠",
  system_shutdown: "电脑关机",
};

function formatScheduleBrief(item: ScheduleItem): string {
  const timing =
    item.schedule_mode === "interval"
      ? `每 ${item.interval_minutes || 60} 分钟`
      : item.schedule_mode === "once"
        ? item.once_datetime || "单次"
        : item.daily_time || "04:00";
  const post = POST_ACTIONS[item.post_action] || "";
  return post && item.post_action !== "none" ? `${timing} · ${post}` : timing;
}

function logTone(level: string): string {
  if (level === "error") return "text-status-danger";
  if (level === "warn") return "text-status-warning";
  if (level === "ok") return "text-status-success";
  if (level === "sys") return "text-status-info";
  return "text-ink-primary";
}

function historyDot(status: string): string {
  const low = status.toLowerCase();
  if (low.includes("fail") || low.includes("error") || low.includes("abort") || status.includes("失败") || status.includes("异常")) return "bg-status-danger";
  if (low.includes("run") || status.includes("运行")) return "bg-status-info";
  if (low.includes("success") || low.includes("done") || low.includes("ok") || status.includes("成功") || status.includes("完成")) return "bg-status-success";
  return "bg-ink-subtle";
}

/**
 * Lean mobile `/m` PWA portal backed by `store/*`, `overlay/*`, and Optical Lens v3.0.
 * Critical fix: fixed bottom nav is rendered OUTSIDE `#optical-viewport` with
 * `pb-[env(safe-area-inset-bottom)]` so Filter L2 DOF scaling never detaches it.
 */
export function MobileApp() {
  const games = useGames();
  const tools = useResolvedProcesses();
  const queues = useQueues();
  const schedules = useSchedules();
  const appMeta = useAppMeta();
  const gameIconRev = useConfigSelector((s) => s.gameIconRevision);
  const toolIconRevs = useConfigSelector((s) => s.toolIconRevisions);
  const globalToolIconRev = useConfigSelector((s) => s.globalToolIconRevision);

  const wsStatus = useWsStatus();
  const pollingFallback = useRuntimeSelector((s) => s.pollingFallback);
  const authStatus = useRuntimeSelector((s) => s.authStatus);
  const toolStates = useToolStates();
  const queueState = useQueueState();
  const scheduleStates = useRuntimeSelector((s) => s.scheduleStates);
  const anomalies = useWatchdogAlerts();
  const history = useRunHistory();
  const logs = useLogs();

  const confirm = useConfirm();
  const toast = useToast();

  const [activeTab, setActiveTab] = useState<MobileTab>("overview");
  const [termTab, setTermTab] = useState<TerminalSubTab>("logs");
  const [selectedQueueId, setSelectedQueueId] = useState("");
  const [queueEditorOpen, setQueueEditorOpen] = useState(false);
  const [logToolFilter, setLogToolFilter] = useState("all");
  const [autoFollow, setAutoFollow] = useState(true);
  const [historyRunId, setHistoryRunId] = useState<string | null>(null);
  const [historyViewMode, setHistoryViewMode] = useState<MobileHistoryViewMode>(
    readPersistedMobileHistoryViewMode,
  );
  const [historyRefreshToken, setHistoryRefreshToken] = useState(0);
  const [busyMap, setBusyMap] = useState<Record<string, boolean>>({});
  const [hasToken, setHasToken] = useState(() => Boolean(getRemoteAuthToken()));

  const pairHandledRef = useRef(false);
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const lastHistorySigRef = useRef<string>("");
  const processMonitor = useProcessMonitor(activeTab === "processes");

  const handleHistoryViewModeChange = useCallback((nextId: string) => {
    const next: MobileHistoryViewMode = nextId === "calendar" ? "calendar" : "list";
    setHistoryViewMode(next);
    try {
      window.localStorage.setItem(MOBILE_HISTORY_VIEW_MODE_KEY, next);
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const latestHistorySignature = useMemo(() => {
    const head = history[0];
    if (!head) return "empty";
    return `${head.run_id}|${head.status}|${head.end_time ?? ""}|${history.length}`;
  }, [history]);

  useEffect(() => {
    if (
      activeTab !== "terminal" ||
      termTab !== "history" ||
      historyViewMode !== "calendar"
    ) {
      return;
    }
    if (!lastHistorySigRef.current) {
      lastHistorySigRef.current = latestHistorySignature;
      return;
    }
    if (lastHistorySigRef.current === latestHistorySignature) return;
    lastHistorySigRef.current = latestHistorySignature;
    const timer = window.setTimeout(() => {
      setHistoryRefreshToken((v) => v + 1);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [activeTab, termTab, historyViewMode, latestHistorySignature]);

  const toolMap = useMemo(() => {
    const map = new Map<string, ResolvedProcess>();
    for (const tool of tools) map.set(tool.id, tool);
    return map;
  }, [tools]);

  const isBusy = useCallback((key: string) => Boolean(busyMap[key]), [busyMap]);

  const refreshAll = useCallback(async () => {
    await Promise.allSettled([configStore.refreshConfig(), runtimeStore.refreshRuntime()]);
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

  // Handle `?pair=<code>` BEFORE bootstrapping WS/stores so token is set without a 401 flash.
  useEffect(() => {
    let disposed = false;
    void (async () => {
      if (!pairHandledRef.current && typeof window !== "undefined") {
        pairHandledRef.current = true;
        const params = new URLSearchParams(window.location.search);
        const pairCode = params.get("pair");
        if (pairCode) {
          params.delete("pair");
          const q = params.toString();
          window.history.replaceState({}, "", `${window.location.pathname}${q ? `?${q}` : ""}${window.location.hash}`);
          try {
            const res = await pairRemoteWithCode(pairCode, true);
            if (res.success === false) {
              toast.error("扫码配对失败", res.error || res.message || "配对码已失效");
            } else {
              if (typeof res.token === "string" && res.token.trim()) {
                setRemoteAuthToken(res.token);
                if (!disposed) setHasToken(true);
              }
              toast.success("扫码配对成功");
            }
          } catch (err) {
            toast.error("扫码配对失败", describeError(err, "配对请求异常"));
          }
        }
      }
      if (disposed) return;
      const ok = await wsBridge.bootstrap();
      if (!disposed && ok) void configStore.refreshAll().catch(() => {});
    })();
    return () => {
      disposed = true;
      wsBridge.stop();
    };
  }, [toast]);

  // Register PWA service worker in browsers (skip Tauri desktop shell).
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || isTauriShell()) return;
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);

  const visibleLogs = useMemo(() => {
    const list = logToolFilter === "all" ? logs : logs.filter((e) => e.toolId === logToolFilter);
    return list.length > 400 ? list.slice(list.length - 400) : list;
  }, [logs, logToolFilter]);

  useEffect(() => {
    if (!autoFollow || activeTab !== "terminal" || termTab !== "logs") return;
    if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [visibleLogs, autoFollow, activeTab, termTab]);

  const runningTools = useMemo(() => Object.values(toolStates), [toolStates]);
  const taskRunningCount = runningTools.filter((t) => t.run_kind !== "service").length;
  const isQueueRunning = Boolean(queueState.running);

  const activeQueueId = useMemo(() => {
    if (isQueueRunning && queueState.queue_id && queues.some((q) => q.id === queueState.queue_id)) return queueState.queue_id;
    if (selectedQueueId && queues.some((q) => q.id === selectedQueueId)) return selectedQueueId;
    return queues[0]?.id ?? "";
  }, [isQueueRunning, queueState.queue_id, queues, selectedQueueId]);

  const activeQueue = useMemo(() => queues.find((q) => q.id === activeQueueId) ?? null, [queues, activeQueueId]);
  const queueSteps = activeQueue?.steps ?? [];
  const totalSteps =
    isQueueRunning && typeof queueState.total_steps === "number" && queueState.total_steps > 0
      ? queueState.total_steps
      : queueSteps.length;
  const currentStep =
    isQueueRunning && typeof queueState.current_step_index === "number"
      ? Math.min(totalSteps || queueState.current_step_index + 1, queueState.current_step_index + 1)
      : 0;

  const toolGroups = useMemo(() => {
    const groups: { key: string; game: GameIconGame; platformLabel: string; tools: ResolvedProcess[] }[] = [];
    const seen = new Set<string>();
    for (const game of games) {
      const matched = tools.filter((t) => t.game_id === game.id);
      matched.forEach((t) => seen.add(t.id));
      if (matched.length > 0) {
        groups.push({ key: game.id, game, platformLabel: game.platform === "emulator" ? "模拟器" : "PC", tools: matched });
      }
    }
    const orphan = tools.filter((t) => !seen.has(t.id));
    if (orphan.length > 0) {
      groups.push({ key: "_other", game: { id: "_other", name: "未归类脚本", platform: "pc", icon_key: "generic" }, platformLabel: "未归类", tools: orphan });
    }
    return groups;
  }, [games, tools]);

  const allProcesses = useMemo<GameProcessItem[]>(() => {
    const s = processMonitor.data;
    return [...(s.tools ?? []), ...(s.games ?? []), ...(s.emulators ?? []), ...(s.others ?? [])];
  }, [processMonitor.data]);

  const handleKillAll = async () => {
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
    const label = proc.display_name || proc.name || `PID ${proc.pid}`;
    const ok = await confirm({
      title: "结束进程",
      description: `确定要强行结束「${label}」(PID ${proc.pid}) 吗？`,
      confirmLabel: "结束进程",
      tone: "danger",
    });
    if (!ok) return;
    await runAction(`proc:${proc.pid}`, () => killManagedProcess(proc), "已结束进程", "结束进程失败", label, false);
    void processMonitor.refreshNow(true);
  };

  const handleTriggerSchedule = async (item: ScheduleItem) => {
    if (item.post_action === "system_shutdown" || item.post_action === "exit_gab") {
      const ok = await confirm({
        title: "立即触发定时计划",
        description: `将立即执行【${item.name}】（完成后：${POST_ACTIONS[item.post_action] || item.post_action}），确认继续？`,
        confirmLabel: "立即触发",
        tone: "danger",
      });
      if (!ok) return;
    }
    await runAction(`sched-run:${item.id}`, () => triggerSchedule(item.id), "已触发定时计划", "触发定时失败", item.name);
  };

  const handleClearLogs = async () => {
    const ok = await confirm({ title: "清空终端日志", description: "确定清空当前实时终端缓冲区日志吗？", confirmLabel: "清空日志", tone: "danger" });
    if (!ok) return;
    await runAction("clear-logs", async () => { await clearTerminalLogs(); logStore.clearLogs(); }, "已清空终端日志", "清空日志失败", undefined, false);
  };

  const connDisplay: ConnDisplay = pollingFallback && wsStatus !== "connected" ? "polling" : wsStatus;
  const conn = CONN_META[connDisplay];
  const showLogout = authStatus?.is_local === false || hasToken || !appMeta.instanceInfo;

  return (
    <>
      <header className="optical-flat-nav bg-surface-1" data-testid="mobile-header">
        <div className="mx-auto flex min-h-12 max-w-3xl items-center gap-2 px-3 py-2">
          <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-opt-sm bg-surface-2 font-mono text-[10px] font-semibold text-ink-primary" aria-hidden="true">GB</span>
          <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-ink-primary">GAB</span>
          <div role="status" aria-live="polite" data-testid="mobile-conn-status" className="min-w-0 shrink">
            <GabBadge size="sm" tone={conn.tone} dot>
              {wsStatus === "connected" ? <Wifi className="h-3 w-3 shrink-0" aria-hidden="true" /> : <WifiOff className={`h-3 w-3 shrink-0 ${conn.text}`} aria-hidden="true" />}
              <span className="truncate">{conn.label}</span>
            </GabBadge>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <a href="/" className="gab-btn gab-btn-tonal gab-btn-sm shrink-0">PC</a>
            {showLogout ? (
              <GabButton
                variant="tonal"
                size="sm"
                disabled={isBusy("logout")}
                onClick={() => void runAction("logout", async () => { await logoutRemote(); setHasToken(false); await wsBridge.bootstrap(); }, "已退出远程登录", "退出登录失败", undefined, false)}
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                退出
              </GabButton>
            ) : null}
          </div>
        </div>
      </header>

      <div id="optical-viewport">
        <div className="mx-auto min-h-screen max-w-3xl px-3 pb-24 pt-2">
          <ShutdownBanner />

          <main className="mt-2" data-testid={`mobile-page-${activeTab}`}>
            {activeTab === "overview" ? (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-4 gap-2" data-testid="mobile-kpi-bar">
                  <div className="rounded-opt-md bg-surface-1 px-2 py-2.5 text-center">
                    <p className="text-[10px] text-ink-muted">运行中</p>
                    <p className={`optical-tabular mt-1 text-base font-semibold ${taskRunningCount > 0 ? "text-status-info" : "text-ink-primary"}`}>{taskRunningCount}</p>
                  </div>
                  <div className="rounded-opt-md bg-surface-1 px-2 py-2.5 text-center">
                    <p className="text-[10px] text-ink-muted">脚本数</p>
                    <p className="optical-tabular mt-1 text-base font-semibold text-ink-primary">{tools.length}</p>
                  </div>
                  <div className="rounded-opt-md bg-surface-1 px-2 py-2.5 text-center">
                    <p className="text-[10px] text-ink-muted">步骤数</p>
                    <p className="optical-tabular mt-1 text-base font-semibold text-ink-primary">{totalSteps}</p>
                  </div>
                  <button type="button" onClick={() => { setActiveTab("terminal"); setTermTab("anomalies"); }} className="cursor-pointer rounded-opt-md bg-surface-1 px-2 py-2.5 text-center focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]">
                    <p className="text-[10px] text-ink-muted">异常数</p>
                    <p className={`optical-tabular mt-1 text-base font-semibold ${anomalies.length > 0 ? "text-status-danger" : "text-ink-primary"}`}>{anomalies.length}</p>
                  </button>
                </div>

                {runningTools.length > 0 ? (
                  <section className="rounded-opt-lg bg-surface-1 p-4" data-testid="mobile-running-tools">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-medium text-ink-primary">运行中任务</h2>
                      <GabBadge size="sm" mono>{runningTools.length} 运行</GabBadge>
                    </div>
                    <div className="mt-2.5 flex flex-col gap-2">
                      {runningTools.map((snap) => {
                        const name = snap.tool_name || snap.tool_id;
                        const isSvc = snap.run_kind === "service";
                        return (
                          <div key={snap.tool_id} className="flex items-center gap-2.5 rounded-opt-md bg-surface-2 px-3 py-2.5">
                            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${isSvc ? "bg-status-info" : "bg-status-success"}`} />
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs font-medium text-ink-primary">{name}</p>
                              <p className="optical-tabular truncate font-mono text-[10px] text-ink-muted">PID {snap.pid || "-"} · {formatDuration(Math.max(0, snap.elapsed_seconds ?? 0))}</p>
                            </div>
                            <GabButton
                              variant="tonal"
                              size="md"
                              disabled={isBusy(`tool:${snap.tool_id}`)}
                              onClick={() => void runAction(`tool:${snap.tool_id}`, () => (isSvc ? stopProcessWebService(snap.tool_id) : stopProcess(snap.tool_id, true)), isSvc ? "已停止 Web 服务" : "已停止任务", "停止失败", name)}
                              className="text-status-danger"
                            >
                              <Square className="h-3 w-3" aria-hidden="true" />
                              {isSvc ? "停服" : "停止"}
                            </GabButton>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : null}

                <section className="rounded-opt-lg bg-surface-1 p-4" data-testid="mobile-queue-card">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-medium text-ink-primary">任务队列</h2>
                    <div className="flex items-center gap-1.5">
                      <GabBadge size="sm" tone={isQueueRunning ? "running" : "neutral"}>
                        {isQueueRunning ? `执行中 ${currentStep}/${totalSteps}` : "空闲待命"}
                      </GabBadge>
                      <GabButton variant="tonal" size="sm" onClick={() => setQueueEditorOpen((v) => !v)}>
                        {queueEditorOpen ? "收起步骤" : "步骤管理"}
                      </GabButton>
                    </div>
                  </div>

                  {queues.length > 1 ? (
                    <div role="tablist" aria-label="选择任务队列" className="gab-scroll-thin mt-2.5 flex gap-1 overflow-x-auto pb-1">
                      {queues.map((q) => (
                        <button key={q.id} type="button" role="tab" aria-selected={q.id === activeQueueId} onClick={() => setSelectedQueueId(q.id)} className="optical-file-tab inline-flex h-7 shrink-0 cursor-pointer items-center rounded-opt-sm px-2.5 text-xs font-medium">
                          {q.name || q.id}
                        </button>
                      ))}
                    </div>
                  ) : null}

                  {queueSteps.length > 0 ? (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {queueSteps.map((step, idx) => {
                        const stepName = tools.find((t) => t.id === step.tool_id)?.name || step.tool_id;
                        const st = queueState.stepResultsById[step.step_id];
                        const tone: GabBadgeTone = st === "running" ? "running" : st === "completed" || st === "done" ? "success" : st === "failed" || st === "stuck" ? "danger" : "neutral";
                        return (
                          <GabBadge key={`${step.step_id}-${idx}`} size="sm" mono tone={tone}>
                            {idx + 1}. {stepName}
                            {step.wait_after_seconds > 0 ? ` · 等待 ${step.wait_after_seconds}s` : ""}
                          </GabBadge>
                        );
                      })}
                    </div>
                  ) : null}

                  {queueEditorOpen ? (
                    <div className="mt-2.5 flex flex-col gap-1.5 rounded-opt-md bg-surface-2 p-2.5">
                      {queueSteps.length === 0 ? (
                        <p className="py-2 text-center text-[11px] text-ink-muted">暂无步骤，请在电脑端编排序列。</p>
                      ) : (
                        queueSteps.map((step, idx) => {
                          const stepName = tools.find((t) => t.id === step.tool_id)?.name || step.tool_id;
                          return (
                            <div key={`${step.step_id}-${idx}`} className="flex items-center justify-between gap-2 rounded-opt-sm bg-surface-1 px-2.5 py-2">
                              <span className="truncate text-[11px] font-medium text-ink-primary">{idx + 1}. {stepName}</span>
                              <span className="optical-tabular shrink-0 font-mono text-[10px] text-ink-muted">等待 {step.wait_after_seconds ?? 0}s</span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  ) : null}

                  <div className="mt-3">
                    {isQueueRunning ? (
                      <GabButton variant="tonal" size="lg" className="w-full text-status-danger" disabled={isBusy("queue:stop")} onClick={() => void runAction("queue:stop", () => stopActiveQueue(), "已请求停止队列", "停止队列失败")}>
                        <Square className="h-3.5 w-3.5" aria-hidden="true" />
                        中止序列
                      </GabButton>
                    ) : (
                      <GabButton variant="primary" size="lg" className="w-full" disabled={!activeQueueId || isBusy(`queue:${activeQueueId}`)} onClick={() => void runAction(`queue:${activeQueueId}`, () => startQueue(activeQueueId), "已启动队列", "启动队列失败")}>
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        执行 {activeQueue?.name || "默认队列"}
                      </GabButton>
                    )}
                  </div>
                </section>

                <section className="rounded-opt-lg bg-surface-1 p-4" data-testid="mobile-quick-tools">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-medium text-ink-primary">游戏与脚本控台</h2>
                    <GabBadge size="sm" mono>{tools.length} 个</GabBadge>
                  </div>
                  {toolGroups.length === 0 ? (
                    <p className="mt-3 rounded-opt-md bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">尚未配置脚本卡片</p>
                  ) : (
                    <div className="mt-3 flex flex-col gap-2.5">
                      {toolGroups.map((group) => (
                        <div key={group.key} className="rounded-opt-md bg-surface-2 p-2.5">
                          <div className="flex items-center gap-2">
                            <GameIcon game={group.game} size={20} revision={gameIconRev} />
                            <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink-primary">{group.game.name}</span>
                            <GabBadge size="sm" mono>{group.platformLabel}</GabBadge>
                          </div>
                          <div className="mt-2 flex flex-col gap-2">
                            {group.tools.map((tool) => {
                              const snap = toolStates[tool.id];
                              const isRun = Boolean(snap);
                              const isSvc = snap?.run_kind === "service";
                              const name = tool.name || tool.id;
                              return (
                                <div key={tool.id} className="flex items-center gap-2.5 rounded-opt-md bg-surface-3 px-3 py-2.5">
                                  <ToolAvatar tool={tool} size={22} revision={toolIconRevs[tool.id] ?? gameIconRev} />
                                  <div className="min-w-0 flex-1">
                                    <p className="truncate text-xs font-medium text-ink-primary">{name}</p>
                                    <p className="text-[10px] text-ink-muted">{isRun ? (isSvc ? "Web 托管" : "运行中") : tool.last_status || "待机"}</p>
                                  </div>
                                  {isRun ? (
                                    <GabButton variant="tonal" size="md" className="text-status-danger" disabled={isBusy(`tool:${tool.id}`)} onClick={() => void runAction(`tool:${tool.id}`, () => (isSvc ? stopProcessWebService(tool.id) : stopProcess(tool.id, true)), isSvc ? "已停止 Web 服务" : "已停止任务", "停止失败", name)}>
                                      <Square className="h-3 w-3" aria-hidden="true" />
                                      {isSvc ? "停服" : "停止"}
                                    </GabButton>
                                  ) : (
                                    <GabButton variant="primary" size="md" disabled={isBusy(`tool:${tool.id}`)} onClick={() => void runAction(`tool:${tool.id}`, () => runProcess(tool.id), "已启动任务", "启动任务失败", name)}>
                                      <Play className="h-3 w-3" aria-hidden="true" />
                                      运行
                                    </GabButton>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <section className="flex items-center justify-between gap-3 rounded-opt-lg bg-surface-1 p-4" data-testid="mobile-emergency-kill">
                  <div className="min-w-0">
                    <h2 className="flex items-center gap-1.5 text-sm font-medium text-ink-primary">
                      <ShieldAlert className="h-3.5 w-3.5 text-status-danger" aria-hidden="true" />
                      应急进程清理
                    </h2>
                    <p className="mt-0.5 text-[11px] text-ink-muted">强杀全部模拟器及二游客户端残留进程</p>
                  </div>
                  <GabButton variant="tonal" size="lg" className="shrink-0 text-status-danger" disabled={isBusy("kill-all")} onClick={() => void handleKillAll()}>
                    一键清理
                  </GabButton>
                </section>
              </div>
            ) : activeTab === "processes" ? (
              <section className="rounded-opt-lg bg-surface-1 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-medium text-ink-primary">托管进程监控</h2>
                    <p className="optical-tabular mt-0.5 font-mono text-[11px] text-ink-muted">
                      共 {allProcesses.length} 个 · {Math.round(processMonitor.data.summary?.total_memory_mb ?? 0)} MB
                    </p>
                  </div>
                  <GabButton variant="tonal" size="md" disabled={processMonitor.refreshing} onClick={() => void processMonitor.refreshNow(true)}>
                    <RefreshCw className={`h-3.5 w-3.5 ${processMonitor.refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
                    刷新
                  </GabButton>
                </div>
                {allProcesses.length === 0 ? (
                  <p className="mt-3 rounded-opt-md bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">未检测到活跃的关联进程</p>
                ) : (
                  <div className="mt-3 flex flex-col gap-2">
                    {allProcesses.map((proc) => (
                      <div key={`${proc.pid}-${proc.name}`} className="flex items-center gap-2.5 rounded-opt-md bg-surface-2 px-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-medium text-ink-primary">{proc.display_name || proc.name}</p>
                          <p className="optical-tabular font-mono text-[10px] text-ink-muted">PID {proc.pid} · {Math.round(proc.memory_mb ?? 0)} MB{proc.uptime_str ? ` · ${proc.uptime_str}` : ""}</p>
                        </div>
                        <GabButton variant="tonal" size="sm" className="text-status-danger" disabled={isBusy(`proc:${proc.pid}`)} onClick={() => void handleKillProcess(proc)}>
                          结束
                        </GabButton>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ) : activeTab === "terminal" ? (
              <div className="flex flex-col gap-3">
                <div role="tablist" aria-label="终端子视图" className="grid grid-cols-3 gap-1 rounded-opt-md bg-surface-2 p-1">
                  {([{ id: "logs", label: "实时终端" }, { id: "anomalies", label: `异常 (${anomalies.length})` }, { id: "history", label: "运行历史" }] as const).map((tab) => (
                    <button key={tab.id} type="button" role="tab" aria-selected={termTab === tab.id} onClick={() => setTermTab(tab.id)} className={`h-8 cursor-pointer rounded-opt-sm text-[11px] font-medium transition-colors ${termTab === tab.id ? "bg-surface-1 text-ink-primary" : "text-ink-muted hover:text-ink-primary"}`}>
                      {tab.label}
                    </button>
                  ))}
                </div>

                {termTab === "logs" ? (
                  <section className="relative rounded-opt-lg bg-surface-1 p-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="gab-scroll-thin flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                        <button type="button" aria-pressed={logToolFilter === "all"} onClick={() => setLogToolFilter("all")} className="gab-chip h-6 shrink-0 px-2 text-[11px] font-medium">全部</button>
                        {tools.map((t) => (
                          <button key={t.id} type="button" aria-pressed={logToolFilter === t.id} onClick={() => setLogToolFilter(t.id)} className="gab-chip h-6 shrink-0 px-2 text-[11px] font-medium">
                            {t.name || t.id}
                          </button>
                        ))}
                      </div>
                      <GabButton variant="ghost" size="sm" iconOnly className="shrink-0" disabled={isBusy("clear-logs")} onClick={() => void handleClearLogs()} aria-label="清空日志">
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </GabButton>
                    </div>
                    <div
                      ref={logBoxRef}
                      onScroll={() => {
                        const box = logBoxRef.current;
                        if (box) setAutoFollow(box.scrollHeight - box.scrollTop - box.clientHeight <= 32);
                      }}
                      className="gab-scroll-thin h-[56dvh] overflow-y-auto overscroll-contain rounded-opt-md bg-canvas p-2.5 font-mono text-[11px] leading-5"
                    >
                      {visibleLogs.length === 0 ? (
                        <p className="py-8 text-center font-sans text-xs text-ink-muted">暂无实时日志输出</p>
                      ) : (
                        visibleLogs.map((entry) => (
                          <div key={entry.lineId} className={`whitespace-pre-wrap break-all ${logTone(entry.level)}`}>
                            {entry.text}
                          </div>
                        ))
                      )}
                    </div>
                    {!autoFollow ? (
                      <GabButton
                        variant="primary"
                        size="md"
                        onClick={() => {
                          setAutoFollow(true);
                          if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
                        }}
                        className="absolute bottom-5 right-5 shadow-md"
                      >
                        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                        跳至最新
                      </GabButton>
                    ) : null}
                  </section>
                ) : termTab === "anomalies" ? (
                  <section className="rounded-opt-lg bg-surface-1 p-4">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-medium text-ink-primary">异常诊断</h2>
                      {anomalies.length > 0 ? (
                        <GabButton variant="tonal" size="sm" disabled={isBusy("clear-anomalies")} onClick={() => void runAction("clear-anomalies", async () => { await clearAllAnomalies(); runtimeStore.clearWatchdogAlerts(); }, "已清空异常记录", "清空异常失败", undefined, false)}>
                          清空
                        </GabButton>
                      ) : null}
                    </div>
                    {anomalies.length === 0 ? (
                      <p className="mt-3 rounded-opt-md bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">近期无异常拦截记录</p>
                    ) : (
                      <div className="mt-3 flex flex-col gap-2">
                        {anomalies.map((item) => (
                          <div key={item.id} className="rounded-opt-md bg-surface-2 px-3 py-2.5">
                            <p className="text-xs font-medium text-status-danger">{item.tool_name || item.tool_id || "未知脚本"} · {item.anomaly_type}</p>
                            <p className="mt-0.5 text-[11px] text-ink-secondary">{item.summary}</p>
                            <p className="mt-0.5 font-mono text-[10px] text-ink-muted">{item.timestamp}{item.policy_taken ? ` · ${item.policy_taken}` : ""}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                ) : (
                  <section className="flex flex-col gap-3" data-testid="mobile-history-panel">
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <h2 className="text-sm font-medium text-ink-primary">运行历史</h2>
                      <div className="flex items-center gap-1.5">
                        <GabTabs
                          items={MOBILE_HISTORY_VIEW_TABS}
                          value={historyViewMode}
                          onChange={handleHistoryViewModeChange}
                          variant="segmented"
                          size="sm"
                          ariaLabel="切换运行历史视图"
                        />
                        <GabButton
                          variant="ghost"
                          size="sm"
                          iconOnly
                          onClick={() => {
                            void refreshAll();
                            setHistoryRefreshToken((v) => v + 1);
                          }}
                          aria-label="刷新运行历史"
                          title="刷新运行历史"
                        >
                          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        </GabButton>
                      </div>
                    </div>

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
                            compact
                            games={games}
                            toolMap={toolMap}
                            toolIconRevisions={toolIconRevs}
                            globalToolIconRevision={globalToolIconRev}
                            refreshToken={historyRefreshToken}
                            onOpenHistory={setHistoryRunId}
                          />
                        ) : (
                          <div className="rounded-opt-lg bg-surface-1 p-3">
                            {history.length === 0 ? (
                              <p className="rounded-opt-md bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">暂无运行历史</p>
                            ) : (
                              <div className="flex flex-col gap-2">
                                {history.slice(0, 25).map((rec) => (
                                  <div key={rec.run_id} className="flex items-center gap-2.5 rounded-opt-md bg-surface-2 px-3 py-2.5">
                                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${historyDot(rec.status || "")}`} />
                                    <div className="min-w-0 flex-1">
                                      <p className="truncate text-xs font-medium text-ink-primary">{rec.tool_name || rec.tool_id || "未命名任务"}</p>
                                      <p className="optical-tabular truncate font-mono text-[10px] text-ink-muted">
                                        {rec.status} · {rec.start_time || "-"} · {typeof rec.duration_seconds === "number" ? formatDuration(rec.duration_seconds) : "-"}
                                      </p>
                                    </div>
                                    <GabButton variant="tonal" size="sm" onClick={() => setHistoryRunId(rec.run_id)}>日志</GabButton>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </OpticalSlideView>
                    </OpticalCollapse>
                  </section>
                )}
              </div>
            ) : (
              <section className="rounded-opt-lg bg-surface-1 p-4" data-testid="mobile-schedules-list">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-medium text-ink-primary">定时计划</h2>
                  <GabBadge size="sm" mono>{schedules.length} 项</GabBadge>
                </div>
                {schedules.length === 0 ? (
                  <p className="mt-3 rounded-opt-md bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">暂无定时计划</p>
                ) : (
                  <div className="mt-3 flex flex-col gap-2">
                    {schedules.map((item) => {
                      const active = Boolean(scheduleStates[item.id]?.running) || Object.values(scheduleStates).some((s) => s.schedule_id === item.id && s.running);
                      return (
                        <div key={item.id} className="rounded-opt-md bg-surface-2 px-3 py-2.5">
                          <div className="flex items-center gap-2.5">
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs font-medium text-ink-primary">{item.name}</p>
                              <p className="optical-tabular truncate font-mono text-[10px] text-ink-muted">{formatScheduleBrief(item)}</p>
                            </div>
                            <OpticalToggle checked={item.enabled} disabled={isBusy(`sched:${item.id}`)} ariaLabel={`启用定时 ${item.name}`} onChange={() => void runAction(`sched:${item.id}`, () => saveSchedule({ ...item, enabled: !item.enabled }), item.enabled ? "已停用定时计划" : "已启用定时计划", "保存定时失败", item.name)} />
                          </div>
                          <div className="mt-2">
                            {active ? (
                              <GabButton variant="tonal" size="md" className="w-full text-status-danger" disabled={isBusy(`sched-stop:${item.id}`)} onClick={() => void runAction(`sched-stop:${item.id}`, () => stopActiveSchedule(item.id), "已请求停止定时", "停止定时失败", item.name)}>
                                <Square className="h-3 w-3" aria-hidden="true" />
                                停止
                              </GabButton>
                            ) : (
                              <GabButton variant="tonal" size="md" className="w-full" disabled={isBusy(`sched-run:${item.id}`)} onClick={() => void handleTriggerSchedule(item)}>
                                <Play className="h-3 w-3" aria-hidden="true" />
                                立即触发
                              </GabButton>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
          </main>
        </div>
      </div>

      {/* CRITICAL FIX: Fixed bottom nav lives OUTSIDE #optical-viewport so DOF scaling never detaches it */}
      <nav aria-label="移动端主导航" data-testid="mobile-bottom-nav" className="optical-liquid-glass fixed inset-x-0 bottom-0 z-40 border-t border-divider bg-surface-1/95 pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto grid max-w-3xl grid-cols-4 gap-1 px-2 py-1.5">
          {MOBILE_TABS.map((tab) => {
            const active = activeTab === tab.id;
            const Icon = tab.id === "processes" ? MonitorSmartphone : tab.id === "terminal" ? TerminalSquare : tab.id === "schedules" ? CalendarClock : Activity;
            return (
              <button key={tab.id} type="button" aria-current={active ? "page" : undefined} onClick={() => setActiveTab(tab.id)} className={`flex h-11 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-opt-md text-[11px] font-medium transition-colors ${active ? "bg-surface-3 text-ink-primary" : "text-ink-muted hover:text-ink-primary"}`}>
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      <HistoryLogDrawer runId={historyRunId} onClose={() => setHistoryRunId(null)} />
      <RemoteAuthModal />
    </>
  );
}

export default MobileApp;
