import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Activity,
  CalendarClock,
  CircleStop,
  ListChecks,
  LogOut,
  MonitorSmartphone,
  Play,
  Square,
  TerminalSquare,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  ApiError,
  getRemoteAuthToken,
  logoutRemote,
  pairRemoteWithCode,
  runTool,
  saveSchedule,
  setRemoteAuthToken,
  startQueue,
  stopActiveQueue,
  stopActiveSchedule,
  stopToolTask,
  triggerSchedule,
} from "../../api/client.js";
import type {
  AppConfigSummary,
  RealtimeConnectionState,
  RunHistoryRecord,
  ScheduleItem,
} from "../../api/types.js";
import { formatDuration } from "../../lib/logFormat.js";
import { isTauriShell } from "../../lib/tauri.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import {
  createEmptySchedule,
  formatScheduleSummary,
} from "../dashboard/dashboardConstants.js";
import { AnomaliesPanel } from "../diagnostics/AnomaliesPanel.js";
import type { ConfirmRequest } from "../diagnostics/DiagnosticsRail.js";
import { HistoryLogDrawer } from "../diagnostics/HistoryLogDrawer.js";
import { ProcessMonitorPanel } from "../diagnostics/ProcessMonitorPanel.js";
import { TerminalPanel } from "../diagnostics/TerminalPanel.js";
import {
  ConfirmDialog,
  type ConfirmDialogSecondaryAction,
  type ConfirmDialogTone,
} from "../shell/ConfirmDialog.js";
import { RemoteAuthModal } from "../shell/RemoteAuthModal.js";
import { ShutdownBanner } from "../shell/ShutdownBanner.js";

type MobileTab = "overview" | "processes" | "terminal" | "schedules";

interface MobileConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  tone: ConfirmDialogTone;
  details?: string[];
  secondaryAction?: ConfirmDialogSecondaryAction;
  onConfirm: () => void | Promise<void>;
}

const CONNECTION_META: Record<
  RealtimeConnectionState,
  { label: string; dot: string; text: string }
> = {
  connecting: { label: "重连中", dot: "bg-status-warning", text: "text-status-warning" },
  connected: { label: "实时已连接", dot: "bg-status-success", text: "text-status-success" },
  reconnecting: { label: "重连中", dot: "bg-status-warning", text: "text-status-warning" },
  polling: { label: "轮询降级", dot: "bg-status-info", text: "text-status-info" },
  disconnected: { label: "已断开", dot: "bg-status-danger", text: "text-status-danger" },
};

const MOBILE_TABS: readonly { value: MobileTab; label: string }[] = [
  { value: "overview", label: "总览" },
  { value: "processes", label: "进程" },
  { value: "terminal", label: "终端" },
  { value: "schedules", label: "定时" },
];

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.status > 0
      ? `${fallback} (${error.status}): ${error.message}`
      : `${fallback}: ${error.message}`;
  }
  if (error instanceof Error) {
    return `${fallback}: ${error.message}`;
  }
  return fallback;
}

function tabIcon(tab: MobileTab): ReactNode {
  switch (tab) {
    case "processes":
      return <MonitorSmartphone className="h-4 w-4" aria-hidden="true" />;
    case "terminal":
      return <TerminalSquare className="h-4 w-4" aria-hidden="true" />;
    case "schedules":
      return <CalendarClock className="h-4 w-4" aria-hidden="true" />;
    case "overview":
    default:
      return <Activity className="h-4 w-4" aria-hidden="true" />;
  }
}

function toScheduleItem(
  partial: NonNullable<AppConfigSummary["schedules"]>[number]
): ScheduleItem {
  const base = createEmptySchedule(partial.id, "queue");
  const source = partial as Partial<ScheduleItem>;
  return {
    ...base,
    ...source,
    id: partial.id,
    name: partial.name || base.name,
    enabled: partial.enabled ?? base.enabled,
    weekdays: source.weekdays ? [...source.weekdays] : base.weekdays,
    month_days: source.month_days ? [...source.month_days] : base.month_days,
  };
}

/**
 * Unified mobile `/m` PWA portal built on the shared GAB realtime store,
 * typed API client, and diagnostics panels (`Vercel × Optical Lens v3.0`).
 */
export function MobileApp() {
  const {
    authStatus,
    state,
    instanceInfo,
    connectionState,
    refreshState,
  } = useGabStore();
  const toast = useGabToast();

  const [activeTab, setActiveTab] = useState<MobileTab>("overview");
  const [historyRecord, setHistoryRecord] = useState<RunHistoryRecord | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<MobileConfirmRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [hasRemoteToken, setHasRemoteToken] = useState<boolean>(() =>
    Boolean(getRemoteAuthToken())
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const pairHandledRef = useRef(false);

  // Auto-pairing via `?pair=<code>`: strip the query param immediately, exchange the
  // one-time code for a token, persist it, and refresh the shared store.
  useEffect(() => {
    if (pairHandledRef.current) return;
    pairHandledRef.current = true;
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const pairCode = params.get("pair");
    if (!pairCode) return;

    params.delete("pair");
    const query = params.toString();
    const cleanUrl = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", cleanUrl);

    const runPairing = async () => {
      try {
        const res = await pairRemoteWithCode(pairCode, true);
        if (res.success === false) {
          toast({
            type: "error",
            title: "扫码配对失败",
            description: res.error || res.message || "配对码已失效，请在电脑端重新生成",
          });
          return;
        }
        if (typeof res.token === "string" && res.token.length > 0) {
          setRemoteAuthToken(res.token);
          setHasRemoteToken(true);
        }
        toast({ type: "success", title: "扫码配对成功" });
        await refreshState();
      } catch (error) {
        toast({
          type: "error",
          title: "扫码配对失败",
          description: describeError(error, "配对请求异常，请重试或输入访问口令"),
        });
      }
    };

    void runPairing();
  }, [refreshState, toast]);

  // Register the PWA service worker on browsers (skip the Tauri desktop shell).
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    if (isTauriShell()) return;
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);

  const handleRequestConfirm = useCallback((request: ConfirmRequest) => {
    setConfirmRequest({
      title: request.title,
      message: request.message,
      confirmLabel: request.confirmText ?? "确认",
      tone: request.isDanger ? "danger" : "warning",
      onConfirm: request.onConfirm,
    });
  }, []);

  const handleCancelConfirm = useCallback(() => {
    if (confirmBusy) return;
    setConfirmRequest(null);
  }, [confirmBusy]);

  const handleConfirm = useCallback(async () => {
    if (!confirmRequest || confirmBusy) return;
    setConfirmBusy(true);
    try {
      await confirmRequest.onConfirm();
    } catch {
      // Action handlers surface their own errors via toast.
    } finally {
      setConfirmBusy(false);
      setConfirmRequest(null);
    }
  }, [confirmRequest, confirmBusy]);

  const handleLogout = useCallback(async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutRemote();
      setHasRemoteToken(false);
      toast({ type: "success", title: "已退出远程登录" });
      await refreshState();
    } catch (error) {
      toast({
        type: "error",
        title: "退出登录失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setLoggingOut(false);
    }
  }, [loggingOut, refreshState, toast]);

  const handleStopTool = useCallback(
    async (toolId: string, toolName: string) => {
      if (busyAction !== null) return;
      setBusyAction(`stop:${toolId}`);
      try {
        const res = await stopToolTask(toolId, true);
        if (res.success === false) {
          toast({
            type: "error",
            title: "停止任务失败",
            description: res.error || res.message || toolName,
          });
        } else {
          toast({ type: "success", title: "已请求停止任务", description: toolName });
        }
        await refreshState();
      } catch (error) {
        toast({
          type: "error",
          title: "停止任务失败",
          description: describeError(error, toolName),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, refreshState, toast]
  );

  const handleRunTool = useCallback(
    async (tool: { id: string; name?: string }) => {
      if (busyAction !== null) return;
      setBusyAction(`run:${tool.id}`);
      try {
        const res = await runTool(tool.id);
        if (res.success === false) {
          toast({
            type: "error",
            title: "启动任务失败",
            description: res.error || res.message || tool.name,
          });
        } else {
          toast({ type: "success", title: "已启动任务", description: tool.name });
        }
        await refreshState();
      } catch (error) {
        toast({
          type: "error",
          title: "启动任务失败",
          description: describeError(error, tool.name || tool.id),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, refreshState, toast]
  );

  const handleStartQueue = useCallback(
    async (queueId: string) => {
      if (busyAction !== null) return;
      setBusyAction("queue:start");
      try {
        const res = await startQueue(queueId);
        if (res.success === false) {
          toast({
            type: "error",
            title: "启动队列失败",
            description: res.error || res.message || "操作未完成",
          });
        } else {
          toast({
            type: "success",
            title: "已启动队列",
            description: res.message || undefined,
          });
        }
        await refreshState();
      } catch (error) {
        toast({
          type: "error",
          title: "启动队列失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, refreshState, toast]
  );

  const handleStopQueue = useCallback(async () => {
    if (busyAction !== null) return;
    setBusyAction("queue:stop");
    try {
      const res = await stopActiveQueue();
      if (res.success === false) {
        toast({
          type: "error",
          title: "停止队列失败",
          description: res.error || res.message || "操作未完成",
        });
      } else {
        toast({ type: "success", title: "已请求停止队列" });
      }
      await refreshState();
    } catch (error) {
      toast({
        type: "error",
        title: "停止队列失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, refreshState, toast]);

  const handleToggleSchedule = useCallback(
    async (item: ScheduleItem) => {
      if (busyAction !== null) return;
      setBusyAction(`schedule:save:${item.id}`);
      try {
        const res = await saveSchedule({ ...item, enabled: !item.enabled });
        if (res.success === false) {
          toast({
            type: "error",
            title: "保存定时计划失败",
            description: res.error || res.message || item.name,
          });
        } else {
          toast({
            type: "success",
            title: item.enabled ? "已停用定时计划" : "已启用定时计划",
            description: item.name,
          });
        }
        await refreshState();
      } catch (error) {
        toast({
          type: "error",
          title: "保存定时计划失败",
          description: describeError(error, item.name),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, refreshState, toast]
  );

  const handleTriggerSchedule = useCallback(
    async (item: ScheduleItem) => {
      if (busyAction !== null) return;
      setBusyAction(`schedule:run:${item.id}`);
      try {
        const res = await triggerSchedule(item.id);
        if (res.success === false) {
          toast({
            type: "error",
            title: "触发定时计划失败",
            description: res.error || res.message || item.name,
          });
        } else {
          toast({ type: "success", title: "已触发定时计划", description: item.name });
        }
        await refreshState();
      } catch (error) {
        toast({
          type: "error",
          title: "触发定时计划失败",
          description: describeError(error, item.name),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, refreshState, toast]
  );

  const handleStopSchedule = useCallback(
    async (item: ScheduleItem) => {
      if (busyAction !== null) return;
      setBusyAction(`schedule:stop:${item.id}`);
      try {
        const res = await stopActiveSchedule(item.id);
        if (res.success === false) {
          toast({
            type: "error",
            title: "停止定时计划失败",
            description: res.error || res.message || item.name,
          });
        } else {
          toast({ type: "success", title: "已请求停止定时计划", description: item.name });
        }
        await refreshState();
      } catch (error) {
        toast({
          type: "error",
          title: "停止定时计划失败",
          description: describeError(error, item.name),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, refreshState, toast]
  );

  const runningTools = useMemo(
    () => Object.values(state.running_tools ?? {}),
    [state.running_tools]
  );
  const queues = state.config?.queues ?? [];
  const queueState = state.queue_state ?? { running: false };
  const isQueueRunning = Boolean(queueState.running);
  const primaryQueueId = queueState.queue_id || queues[0]?.id || "";
  const primaryQueueName =
    queueState.queue_name ||
    queues.find((queue) => queue.id === primaryQueueId)?.name ||
    "默认队列";
  const primaryQueue = queues.find((queue) => queue.id === primaryQueueId);
  const totalSteps =
    queueState.total_steps ?? primaryQueue?.steps?.length ?? 0;
  const currentStepNumber =
    typeof queueState.current_step_index === "number"
      ? queueState.current_step_index + 1
      : 0;

  const quickTools = state.config?.tools ?? [];
  const scheduleItems = useMemo(
    () => (state.config?.schedules ?? []).map(toScheduleItem),
    [state.config?.schedules]
  );

  const connection = CONNECTION_META[connectionState];
  const instanceIsLocal = instanceInfo
    ? (instanceInfo as typeof instanceInfo & { is_local?: boolean }).is_local
    : undefined;
  const showLogout =
    instanceIsLocal === false ||
    authStatus?.is_local === false ||
    hasRemoteToken ||
    !instanceInfo;

  const processPanelProps: Parameters<typeof ProcessMonitorPanel>[0] & {
    active: boolean;
  } = {
    active: activeTab === "processes",
    onRequestConfirm: handleRequestConfirm,
  };

  const terminalPanelProps: Parameters<typeof TerminalPanel>[0] & {
    active: boolean;
  } = {
    active: activeTab === "terminal",
    onRequestConfirm: handleRequestConfirm,
  };

  return (
    <>
      <header className="optical-flat-nav" data-testid="mobile-header">
        <div className="mx-auto flex min-h-12 max-w-3xl items-center gap-2 px-3 py-2">
          <span
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-opt-sm bg-surface-2 font-mono text-[10px] font-semibold text-ink-primary"
            aria-hidden="true"
          >
            GB
          </span>
          <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-ink-primary">
            GAB
          </span>

          <div
            role="status"
            aria-live="polite"
            data-testid="mobile-conn-status"
            className="inline-flex h-7 min-w-0 shrink items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-2 px-2.5 text-[11px] text-ink-secondary"
          >
            {connectionState === "connected" ? (
              <Wifi className="h-3 w-3 shrink-0 text-status-success" aria-hidden="true" />
            ) : (
              <WifiOff
                className={`h-3 w-3 shrink-0 ${connection.text}`}
                aria-hidden="true"
              />
            )}
            <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${connection.dot}`} aria-hidden="true" />
            <span className="truncate">{connection.label}</span>
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <a
              href="/"
              className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-3 text-xs font-medium"
            >
              PC
            </a>
            {showLogout ? (
              <button
                type="button"
                disabled={loggingOut}
                onClick={() => {
                  void handleLogout();
                }}
                className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2.5 text-xs font-medium disabled:opacity-50"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                退出
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <div id="optical-viewport">
        <div className="mx-auto min-h-screen max-w-3xl px-3 pb-24 pt-2">
          <ShutdownBanner />

          <main className="mt-1" data-testid={`mobile-page-${activeTab}`}>
            {activeTab === "overview" ? (
              <div className="flex flex-col gap-3">
                <section
                  className="rounded-2xl bg-surface-1 p-4"
                  aria-label="运行中的任务"
                  data-testid="mobile-running-tools"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="gab-eyebrow">Running Now</p>
                      <h2 className="mt-1 flex items-center gap-1.5 text-sm font-medium text-ink-primary">
                        <CircleStop className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                        运行中的任务
                      </h2>
                    </div>
                    <span className="optical-tabular rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] text-ink-muted">
                      {runningTools.length} 运行
                    </span>
                  </div>

                  {runningTools.length === 0 ? (
                    <p className="mt-3 rounded-xl bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
                      当前没有运行中的任务
                    </p>
                  ) : (
                    <div className="mt-3 flex flex-col gap-2">
                      {runningTools.map((tool) => {
                        const name = tool.tool_name || tool.tool_id;
                        const isService = tool.run_kind === "service";
                        const elapsed =
                          typeof tool.elapsed_seconds === "number"
                            ? formatDuration(tool.elapsed_seconds)
                            : null;
                        return (
                          <div
                            key={tool.tool_id}
                            className="flex items-center gap-2.5 rounded-xl bg-surface-2 px-3 py-2.5"
                          >
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                isService ? "bg-status-info" : "bg-status-success"
                              }`}
                              aria-hidden="true"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate text-xs font-medium text-ink-primary">
                                  {name}
                                </span>
                                {isService ? (
                                  <span className="shrink-0 rounded-full bg-surface-3 px-1.5 py-0.5 font-mono text-[9px] text-status-info">
                                    服务
                                  </span>
                                ) : null}
                              </div>
                              <p className="optical-tabular mt-0.5 truncate font-mono text-[10px] text-ink-subtle">
                                {tool.phase || tool.mode_label || "执行中"}
                                {elapsed ? ` · ${elapsed}` : ""}
                                {tool.pid ? ` · PID ${tool.pid}` : ""}
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={busyAction !== null}
                              onClick={() => {
                                void handleStopTool(tool.tool_id, name);
                              }}
                              className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                            >
                              <Square className="h-3 w-3" aria-hidden="true" />
                              停止
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section
                  className="rounded-2xl bg-surface-1 p-4"
                  aria-label="当前任务队列"
                  data-testid="mobile-queue-card"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="gab-eyebrow">Active Queue</p>
                      <h2 className="mt-1 flex items-center gap-1.5 text-sm font-medium text-ink-primary">
                        <ListChecks className="h-3.5 w-3.5 text-ink-muted" aria-hidden="true" />
                        当前队列
                      </h2>
                    </div>
                    <span
                      className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full bg-surface-2 px-2.5 text-[10px] font-medium ${
                        isQueueRunning ? "text-status-info" : "text-ink-muted"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isQueueRunning ? "bg-status-info" : "bg-ink-subtle"
                        }`}
                        aria-hidden="true"
                      />
                      {isQueueRunning ? "运行中" : "空闲"}
                    </span>
                  </div>

                  <div className="mt-3 rounded-xl bg-surface-2 px-3 py-2.5">
                    <p className="truncate text-xs font-medium text-ink-primary">
                      {primaryQueueName}
                    </p>
                    <p className="optical-tabular mt-1 font-mono text-[10px] text-ink-subtle">
                      {isQueueRunning && queueState.current_tool_name
                        ? `${queueState.current_tool_name} · `
                        : ""}
                      步骤 {currentStepNumber}/{totalSteps}
                    </p>
                  </div>

                  <div className="mt-3 flex items-center gap-2">
                    {isQueueRunning ? (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => {
                          void handleStopQueue();
                        }}
                        className="optical-btn-tonal inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium disabled:opacity-50"
                      >
                        <Square className="h-3.5 w-3.5" aria-hidden="true" />
                        停止队列
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyAction !== null || !primaryQueueId}
                        onClick={() => {
                          void handleStartQueue(primaryQueueId);
                        }}
                        className="optical-btn-primary inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-xs font-medium disabled:opacity-50"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        启动队列
                      </button>
                    )}
                  </div>
                </section>

                <section
                  className="rounded-2xl bg-surface-1 p-4"
                  aria-label="快捷工具"
                  data-testid="mobile-quick-tools"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="gab-eyebrow">Quick Tools</p>
                      <h2 className="mt-1 text-sm font-medium text-ink-primary">快捷工具</h2>
                    </div>
                    <span className="optical-tabular rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] text-ink-muted">
                      {quickTools.length} 个
                    </span>
                  </div>

                  {quickTools.length === 0 ? (
                    <p className="mt-3 rounded-xl bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
                      尚未配置脚本卡片
                    </p>
                  ) : (
                    <div className="mt-3 flex flex-col gap-2">
                      {quickTools.map((tool) => {
                        const running = Boolean(state.running_tools?.[tool.id]);
                        const gameName = tool.game_id
                          ? state.config?.games?.find((game) => game.id === tool.game_id)?.name
                          : undefined;
                        return (
                          <div
                            key={tool.id}
                            className="flex items-center gap-2.5 rounded-xl bg-surface-2 px-3 py-2.5"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate text-xs font-medium text-ink-primary">
                                {tool.name || tool.id}
                              </p>
                              <p className="mt-0.5 truncate font-mono text-[10px] text-ink-subtle">
                                {running
                                  ? "运行中"
                                  : gameName || tool.adapter_id || tool.execution_mode || "待机"}
                              </p>
                            </div>
                            {running ? (
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() => {
                                  void handleStopTool(tool.id, tool.name || tool.id);
                                }}
                                className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                              >
                                <Square className="h-3 w-3" aria-hidden="true" />
                                停止
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() => {
                                  void handleRunTool(tool);
                                }}
                                className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                              >
                                <Play className="h-3 w-3" aria-hidden="true" />
                                运行
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <AnomaliesPanel onOpenHistoryLog={setHistoryRecord} />
              </div>
            ) : activeTab === "processes" ? (
              <ProcessMonitorPanel {...processPanelProps} />
            ) : activeTab === "terminal" ? (
              <TerminalPanel {...terminalPanelProps} />
            ) : (
              <section
                className="rounded-2xl bg-surface-1 p-4"
                aria-label="定时计划"
                data-testid="mobile-schedules-list"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="gab-eyebrow">Schedules</p>
                    <h2 className="mt-1 text-sm font-medium text-ink-primary">定时计划</h2>
                  </div>
                  <span className="optical-tabular rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] text-ink-muted">
                    {scheduleItems.length} 项
                  </span>
                </div>

                {scheduleItems.length === 0 ? (
                  <p className="mt-3 rounded-xl bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
                    暂无定时计划
                  </p>
                ) : (
                  <div className="mt-3 flex flex-col gap-2">
                    {scheduleItems.map((item) => {
                      const scheduleState = state.schedule_states?.[item.id];
                      const active =
                        Boolean(scheduleState?.running) ||
                        Object.values(state.schedule_states ?? {}).some(
                          (entry) => entry.schedule_id === item.id && entry.running
                        );
                      return (
                        <div
                          key={item.id}
                          className="rounded-xl bg-surface-2 px-3 py-2.5"
                          data-testid={`mobile-schedule-${item.id}`}
                        >
                          <div className="flex items-center gap-2.5">
                            <div className="min-w-0 flex-1">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate text-xs font-medium text-ink-primary">
                                  {item.name}
                                </span>
                                {active ? (
                                  <span className="shrink-0 rounded-full bg-surface-3 px-1.5 py-0.5 font-mono text-[9px] text-status-info">
                                    运行中
                                  </span>
                                ) : null}
                              </div>
                              <p className="optical-tabular mt-0.5 truncate font-mono text-[10px] text-ink-subtle">
                                {formatScheduleSummary(item)}
                                {scheduleState?.current_tool_name
                                  ? ` · ${scheduleState.current_tool_name}`
                                  : ""}
                              </p>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={item.enabled}
                              aria-label={`启用定时 ${item.name}`}
                              disabled={busyAction !== null}
                              onClick={() => {
                                void handleToggleSchedule(item);
                              }}
                              className="optical-switch shrink-0 disabled:opacity-50"
                            />
                          </div>
                          <div className="mt-2 flex items-center gap-2">
                            {active ? (
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() => {
                                  void handleStopSchedule(item);
                                }}
                                className="optical-btn-tonal inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                              >
                                <Square className="h-3 w-3" aria-hidden="true" />
                                停止
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busyAction !== null}
                                onClick={() => {
                                  void handleTriggerSchedule(item);
                                }}
                                className="optical-btn-tonal inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
                              >
                                <Play className="h-3 w-3" aria-hidden="true" />
                                立即运行
                              </button>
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

        <nav
          data-testid="mobile-nav"
          aria-label="移动端主导航"
          className="fixed inset-x-0 bottom-0 z-30 border-t border-divider/60 bg-surface-1/95 backdrop-blur-md"
        >
          <div className="mx-auto grid max-w-3xl grid-cols-4 gap-1 px-2 py-1.5">
            {MOBILE_TABS.map((tab) => {
              const active = activeTab === tab.value;
              return (
                <button
                  key={tab.value}
                  type="button"
                  data-mpage={tab.value}
                  aria-current={active ? "page" : undefined}
                  onClick={() => setActiveTab(tab.value)}
                  className={`inline-flex h-11 flex-col items-center justify-center gap-0.5 rounded-xl text-[10px] font-medium transition-colors duration-150 ${
                    active
                      ? "bg-accent-bg text-ink-primary"
                      : "text-ink-muted hover:bg-surface-hover hover:text-ink-secondary"
                  }`}
                >
                  {tabIcon(tab.value)}
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      </div>

      <ConfirmDialog
        open={confirmRequest !== null}
        title={confirmRequest?.title ?? ""}
        description={confirmRequest?.message ?? ""}
        details={confirmRequest?.details}
        confirmLabel={confirmRequest?.confirmLabel ?? "确认"}
        tone={confirmRequest?.tone ?? "warning"}
        secondaryAction={confirmRequest?.secondaryAction}
        busy={confirmBusy}
        onConfirm={() => {
          void handleConfirm();
        }}
        onCancel={handleCancelConfirm}
      />
      <RemoteAuthModal />
      <HistoryLogDrawer
        record={historyRecord}
        onClose={() => setHistoryRecord(null)}
      />
    </>
  );
}

export default MobileApp;
