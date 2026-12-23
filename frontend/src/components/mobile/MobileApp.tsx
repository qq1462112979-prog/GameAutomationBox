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
  Download,
  ListChecks,
  LogOut,
  MonitorSmartphone,
  Play,
  ShieldAlert,
  Square,
  TerminalSquare,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import {
  ApiError,
  getRemoteAuthToken,
  killAllGameProcesses,
  logoutRemote,
  pairRemoteWithCode,
  runTool,
  saveQueue,
  saveSchedule,
  setRemoteAuthToken,
  startQueue,
  stopActiveQueue,
  stopActiveSchedule,
  stopToolTask,
  stopToolWebService,
  triggerSchedule,
} from "../../api/client.js";
import type {
  AppConfigSummary,
  RealtimeConnectionState,
  RunHistoryRecord,
  ScheduleItem,
  SequenceStep,
  TaskQueueConfig,
} from "../../api/types.js";
import { GameIcon, ToolAvatar, type GameIconGame } from "../../lib/icons.js";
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

type TerminalSubTab = "logs" | "anomalies" | "history";

const TERMINAL_TABS: readonly { value: TerminalSubTab; label: string }[] = [
  { value: "logs", label: "实时终端" },
  { value: "anomalies", label: "异常诊断" },
  { value: "history", label: "运行历史" },
];

type MobileTool = NonNullable<AppConfigSummary["tools"]>[number];

interface MobileToolGroup {
  key: string;
  game: GameIconGame;
  platformLabel: string;
  tools: MobileTool[];
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
}

const INSTALL_DISMISS_KEY = "gab_m_install_dismissed";

const POST_ACTION_LABELS: Record<string, string> = {
  none: "无动作",
  close_games: "关游戏与模拟器",
  close_gab_window: "关 GAB 窗口",
  exit_gab: "退出 GAB 服务",
  system_sleep: "电脑休眠",
  system_shutdown: "电脑关机",
};

function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const navigatorWithStandalone = window.navigator as Navigator & {
    standalone?: boolean;
  };
  const mediaMatch =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(display-mode: standalone)").matches
      : false;
  return mediaMatch || navigatorWithStandalone.standalone === true;
}

function readInstallDismissed(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(INSTALL_DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

function resolveStepStatus(stepResults: unknown, stepId: string): string | undefined {
  if (Array.isArray(stepResults)) {
    for (const item of stepResults) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (record.step_id === stepId && typeof record.status === "string") {
        return record.status;
      }
    }
    return undefined;
  }
  if (stepResults && typeof stepResults === "object") {
    const value = (stepResults as Record<string, unknown>)[stepId];
    return typeof value === "string" ? value : undefined;
  }
  return undefined;
}

function historyDotClass(status: string): string {
  const low = (status || "").toLowerCase();
  if (
    low.includes("fail") ||
    low.includes("error") ||
    low.includes("abort") ||
    low.includes("cancel") ||
    status.includes("失败") ||
    status.includes("异常")
  ) {
    return "bg-status-danger";
  }
  if (low.includes("run") || low.includes("start") || status.includes("运行") || status.includes("执行")) {
    return "bg-status-info";
  }
  if (
    low.includes("success") ||
    low.includes("done") ||
    low.includes("ok") ||
    low.includes("complete") ||
    status.includes("成功") ||
    status.includes("完成")
  ) {
    return "bg-status-success";
  }
  return "bg-ink-subtle";
}

function EmergencyKillCard({
  disabled,
  onKill,
}: {
  disabled: boolean;
  onKill: () => void;
}) {
  return (
    <section
      className="rounded-opt-lg bg-surface-1 p-4"
      aria-label="应急进程清理"
      data-testid="mobile-emergency-kill"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="gab-eyebrow">Emergency Cleanup</p>
          <h2 className="mt-1 flex items-center gap-1.5 text-sm font-medium text-ink-primary">
            <ShieldAlert className="h-3.5 w-3.5 text-status-danger" aria-hidden="true" />
            应急进程清理
          </h2>
          <p className="mt-1 text-[11px] leading-4 text-ink-muted">
            强杀全部模拟器及二游客户端残留进程
          </p>
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={onKill}
          className="inline-flex h-9 shrink-0 items-center justify-center rounded-full bg-surface-3 px-3.5 text-xs font-medium text-status-danger disabled:cursor-not-allowed"
        >
          一键清理
        </button>
      </div>
    </section>
  );
}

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
    gameIconRevision,
    toolIconRevisions,
  } = useGabStore();
  const toast = useGabToast();

  const [activeTab, setActiveTab] = useState<MobileTab>("overview");
  const [terminalSubTab, setTerminalSubTab] = useState<TerminalSubTab>("logs");
  const [queueEditorOpen, setQueueEditorOpen] = useState(false);
  const [historyRecord, setHistoryRecord] = useState<RunHistoryRecord | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<MobileConfirmRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [hasRemoteToken, setHasRemoteToken] = useState<boolean>(() =>
    Boolean(getRemoteAuthToken())
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [installDismissed, setInstallDismissed] = useState<boolean>(
    () => isStandalonePwa() || readInstallDismissed()
  );
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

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

  // Capture the browser's install prompt (Chromium) and react to completed installs.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const handleAppInstalled = () => {
      setDeferredInstallPrompt(null);
      setInstallDismissed(true);
      setInstallGuideOpen(false);
      try {
        window.localStorage.setItem(INSTALL_DISMISS_KEY, "1");
      } catch {
        // localStorage unavailable: keep the in-memory dismissal only.
      }
    };
    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("appinstalled", handleAppInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("appinstalled", handleAppInstalled);
    };
  }, []);

  const handleDismissInstallBanner = useCallback(() => {
    setInstallDismissed(true);
    setInstallGuideOpen(false);
    try {
      window.localStorage.setItem(INSTALL_DISMISS_KEY, "1");
    } catch {
      // localStorage unavailable: keep the in-memory dismissal only.
    }
  }, []);

  const handleTriggerNativeInstall = useCallback(async () => {
    const promptEvent = deferredInstallPrompt;
    if (!promptEvent) {
      setInstallGuideOpen((prev) => !prev);
      return;
    }
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice.outcome === "accepted") {
        handleDismissInstallBanner();
        toast({ type: "success", title: "已发起添加到主屏幕安装" });
      }
    } catch {
      // User closed the native prompt or the browser denied it.
    }
    setDeferredInstallPrompt(null);
  }, [deferredInstallPrompt, handleDismissInstallBanner, toast]);

  const jumpToTerminalSubtab = useCallback((tab: TerminalSubTab) => {
    setActiveTab("terminal");
    setTerminalSubTab(tab);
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
    async (toolId: string, toolName: string, isService = false) => {
      if (busyAction !== null) return;
      setBusyAction(`stop:${toolId}`);
      try {
        const res = isService
          ? await stopToolWebService(toolId)
          : await stopToolTask(toolId, true);
        if (res.success === false) {
          toast({
            type: "error",
            title: isService ? "停止 Web 服务失败" : "停止任务失败",
            description: res.error || res.message || toolName,
          });
        } else {
          toast({
            type: "success",
            title: isService ? "已请求停止 Web 服务" : "已请求停止任务",
            description: toolName,
          });
        }
        await refreshState();
      } catch (error) {
        toast({
          type: "error",
          title: isService ? "停止 Web 服务失败" : "停止任务失败",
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

  const executeTriggerSchedule = useCallback(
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

  const handleTriggerSchedule = useCallback(
    (item: ScheduleItem) => {
      if (busyAction !== null) return;
      const dangerous =
        item.post_action === "system_shutdown" || item.post_action === "exit_gab";
      if (dangerous) {
        const postTxt = POST_ACTION_LABELS[item.post_action] || "无动作";
        setConfirmRequest({
          title: "立即触发定时计划",
          message: `将立即执行计划【${item.name}】（完成后预设动作：${postTxt}），确认继续？`,
          confirmLabel: "立即触发",
          tone: "danger",
          onConfirm: () => executeTriggerSchedule(item),
        });
        return;
      }
      void executeTriggerSchedule(item);
    },
    [busyAction, executeTriggerSchedule]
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
  const quickTools = state.config?.tools ?? [];
  const mobileGames = state.config?.games ?? [];
  const anomalies = state.anomalies ?? [];
  const historyRecords = state.history ?? [];
  const gameRevision = gameIconRevision ?? 0;
  const taskRunningCount = runningTools.filter((tool) => tool.run_kind !== "service").length;

  const queues = state.config?.queues ?? [];
  const queueState = state.queue_state ?? { running: false };
  const isQueueRunning = Boolean(queueState.running);
  const primaryQueueId = queueState.queue_id || queues[0]?.id || "";
  const primaryQueueName =
    queueState.queue_name ||
    queues.find((queue) => queue.id === primaryQueueId)?.name ||
    "默认队列";
  const primaryQueue = queues.find((queue) => queue.id === primaryQueueId);
  const queueSteps: SequenceStep[] = primaryQueue?.steps ?? [];
  const enabledStepCount = queueSteps.filter((step) => step.enabled !== false).length;
  const derivedStepTotal = enabledStepCount > 0 ? enabledStepCount : queueSteps.length;
  const totalSteps =
    queueSteps.length > 0
      ? typeof queueState.total_steps === "number" && queueState.total_steps > 0
        ? queueState.total_steps
        : derivedStepTotal
      : queueState.total_steps ?? 0;
  const currentStepNumber =
    typeof queueState.current_step_index === "number"
      ? Math.min(
          totalSteps > 0 ? totalSteps : queueState.current_step_index + 1,
          queueState.current_step_index + 1
        )
      : isQueueRunning && totalSteps > 0
        ? 1
        : 0;

  const toolGroups: MobileToolGroup[] = [];
  const usedToolIds = new Set<string>();
  for (const game of mobileGames) {
    const innerTools = quickTools.filter((tool) => tool.game_id === game.id);
    innerTools.forEach((tool) => usedToolIds.add(tool.id));
    if (innerTools.length > 0) {
      toolGroups.push({
        key: game.id,
        game,
        platformLabel: game.platform === "emulator" ? "模拟器" : "PC 客户端",
        tools: innerTools,
      });
    }
  }
  const orphanTools = quickTools.filter((tool) => !usedToolIds.has(tool.id));
  if (orphanTools.length > 0) {
    toolGroups.push({
      key: "_other",
      game: { id: "_other", name: "未归类脚本", platform: "pc", icon_key: "generic" },
      platformLabel: "未归类",
      tools: orphanTools,
    });
  }

  const handleToggleQueueStep = useCallback(
    async (stepIndex: number, nextEnabled: boolean) => {
      if (!primaryQueue || busyAction !== null) return;
      const baseSteps = primaryQueue.steps ?? [];
      if (!baseSteps[stepIndex]) return;
      const nextQueue: TaskQueueConfig = {
        id: primaryQueue.id,
        name: primaryQueue.name,
        steps: baseSteps.map((step, index) =>
          index === stepIndex ? { ...step, enabled: nextEnabled } : step
        ),
        post_action: primaryQueue.post_action ?? "none",
        action_condition: primaryQueue.action_condition ?? "always",
      };
      setBusyAction(`queue:step:${stepIndex}`);
      try {
        const res = await saveQueue(nextQueue);
        if (res.success === false) {
          toast({
            type: "error",
            title: "保存步骤失败",
            description: res.error || res.message || "操作未完成",
          });
        } else {
          toast({ type: "success", title: "序列步骤已保存" });
        }
        await refreshState();
      } catch (error) {
        toast({
          type: "error",
          title: "保存步骤失败",
          description: describeError(error, "操作未完成"),
        });
      } finally {
        setBusyAction(null);
      }
    },
    [busyAction, primaryQueue, refreshState, toast]
  );

  const handleRequestKillAllGames = useCallback(() => {
    if (busyAction !== null) return;
    setConfirmRequest({
      title: "一键清理全部进程",
      message: "将强行关闭电脑上全部关联的模拟器与游戏客户端进程，确认继续？",
      confirmLabel: "全部清理",
      tone: "danger",
      onConfirm: async () => {
        setBusyAction("process:kill-all");
        try {
          const res = await killAllGameProcesses();
          if (res.success === false) {
            toast({
              type: "error",
              title: "清理失败",
              description: res.error || res.message || "操作未完成",
            });
          } else {
            toast({ type: "success", title: res.message || "已清理所有相关进程" });
          }
          await refreshState();
        } catch (error) {
          toast({
            type: "error",
            title: "清理失败",
            description: describeError(error, "操作未完成"),
          });
        } finally {
          setBusyAction(null);
        }
      },
    });
  }, [busyAction, refreshState, toast]);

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
    active: activeTab === "terminal" && terminalSubTab === "logs",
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
                className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2.5 text-xs font-medium disabled:cursor-not-allowed"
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

          {!installDismissed ? (
            <div className="mt-2 flex flex-col gap-2">
              <section
                data-testid="mobile-install-banner"
                className="flex items-center gap-2 rounded-opt-lg bg-surface-1 px-3 py-2.5"
                aria-label="添加到主屏幕"
              >
                <Download className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                <div className="min-w-0 flex-1 text-[11px] leading-4 text-ink-secondary">
                  可添加至主屏幕，作为独立桌面应用使用
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {deferredInstallPrompt ? (
                    <button
                      type="button"
                      onClick={() => {
                        void handleTriggerNativeInstall();
                      }}
                      className="optical-btn-primary inline-flex h-7 items-center justify-center rounded-full px-2.5 text-[11px] font-medium"
                    >
                      安装应用
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => setInstallGuideOpen((prev) => !prev)}
                    className="optical-btn-tonal inline-flex h-7 items-center justify-center rounded-full px-2.5 text-[11px] font-medium"
                  >
                    查看步骤
                  </button>
                  <button
                    type="button"
                    aria-label="关闭安装提示"
                    title="关闭提示"
                    onClick={handleDismissInstallBanner}
                    className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </section>

              {installGuideOpen ? (
                <section
                  className="rounded-opt-lg bg-surface-1 p-3.5"
                  aria-label="添加到主屏幕指引"
                  data-testid="mobile-install-guide"
                >
                  <p className="text-xs font-medium text-ink-primary">
                    添加到主屏幕
                  </p>
                  <div className="mt-2 flex flex-col gap-2 text-[11px] leading-5 text-ink-secondary">
                    <div className="rounded-opt-md bg-surface-2 px-3 py-2">
                      <p className="font-medium text-ink-primary">
                        安卓：Chrome / Edge 浏览器（推荐）
                      </p>
                      <p className="mt-0.5">
                        1. 点击浏览器右上角 ⋮ 菜单
                        <br />
                        2. 选择「添加到主屏幕」或「安装应用」
                        <br />
                        3. 确认名称为 GAB 后添加，桌面即出现独立图标
                      </p>
                    </div>
                    <div className="rounded-opt-md bg-surface-2 px-3 py-2">
                      <p className="font-medium text-ink-primary">
                        iOS：Safari 浏览器
                      </p>
                      <p className="mt-0.5">
                        1. 点击底部工具栏的分享按钮
                        <br />
                        2. 选择「添加到主屏幕」并确认添加
                      </p>
                    </div>
                    <p className="text-[10px] leading-4 text-ink-muted">
                      若外出使用蜂窝流量控制家中电脑，请先打开手机上的异地组网客户端（Tailscale / Radmin / FRP），再访问本页。
                    </p>
                  </div>
                </section>
              ) : null}
            </div>
          ) : null}

          <main className="mt-1" data-testid={`mobile-page-${activeTab}`}>
            {activeTab === "overview" ? (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-4 gap-2" data-testid="mobile-kpi-bar">
                  <div
                    className="rounded-opt-md bg-surface-1 px-2 py-2.5 text-center"
                    data-testid="mobile-kpi-running"
                  >
                    <p className="text-[10px] leading-tight text-ink-muted">运行中任务</p>
                    <p
                      className={`optical-tabular mt-1 text-base font-semibold leading-none ${
                        taskRunningCount > 0 ? "text-status-info" : "text-ink-primary"
                      }`}
                    >
                      {taskRunningCount}
                    </p>
                  </div>
                  <div
                    className="rounded-opt-md bg-surface-1 px-2 py-2.5 text-center"
                    data-testid="mobile-kpi-tools"
                  >
                    <p className="text-[10px] leading-tight text-ink-muted">已配置脚本</p>
                    <p className="optical-tabular mt-1 text-base font-semibold leading-none text-ink-primary">
                      {quickTools.length}
                    </p>
                  </div>
                  <div
                    className="rounded-opt-md bg-surface-1 px-2 py-2.5 text-center"
                    data-testid="mobile-kpi-steps"
                  >
                    <p className="text-[10px] leading-tight text-ink-muted">流水线步骤</p>
                    <p className="optical-tabular mt-1 text-base font-semibold leading-none text-ink-primary">
                      {totalSteps}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => jumpToTerminalSubtab("anomalies")}
                    data-testid="mobile-kpi-anomalies"
                    className="rounded-opt-md bg-surface-1 px-2 py-2.5 text-center"
                  >
                    <p className="text-[10px] leading-tight text-ink-muted">异常拦截数</p>
                    <p
                      className={`optical-tabular mt-1 text-base font-semibold leading-none ${
                        anomalies.length > 0 ? "text-status-danger" : "text-ink-primary"
                      }`}
                    >
                      {anomalies.length}
                    </p>
                  </button>
                </div>

                <section
                  className="rounded-opt-lg bg-surface-1 p-4"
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
                    <p className="mt-3 rounded-opt-md bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
                      当前没有运行中的任务
                    </p>
                  ) : (
                    <div className="mt-3 flex flex-col gap-2">
                      {runningTools.map((tool) => {
                        const name = tool.tool_name || tool.tool_id;
                        const isService = tool.run_kind === "service";
                        const elapsedSec =
                          typeof tool.elapsed_seconds === "number"
                            ? Math.max(0, tool.elapsed_seconds)
                            : 0;
                        const maxDur =
                          typeof tool.max_duration_seconds === "number"
                            ? Math.max(0, tool.max_duration_seconds)
                            : 0;
                        const durPct =
                          maxDur > 0 ? Math.min(100, Math.round((elapsedSec / maxDur) * 100)) : 0;
                        const durBar =
                          durPct >= 85
                            ? "bg-status-danger"
                            : durPct >= 65
                              ? "bg-status-warning"
                              : "bg-status-info";
                        const idleSec =
                          typeof tool.idle_seconds === "number"
                            ? Math.max(0, tool.idle_seconds)
                            : 0;
                        const maxIdle =
                          typeof tool.log_idle_limit_seconds === "number"
                            ? Math.max(0, tool.log_idle_limit_seconds)
                            : 0;
                        const idlePct =
                          maxIdle > 0 ? Math.min(100, Math.round((idleSec / maxIdle) * 100)) : 0;
                        const idleBar =
                          idlePct >= 80
                            ? "bg-status-danger"
                            : idlePct >= 50
                              ? "bg-status-warning"
                              : "bg-status-success";
                        let gameLabel = isService ? "Web 托管" : tool.game_status_label || "未绑进程";
                        let gameTone = isService ? "text-status-info" : "text-ink-muted";
                        if (!isService) {
                          if (
                            tool.game_status_label === "重启/重连中" ||
                            tool.game_status_label === "收尾确认中"
                          ) {
                            gameTone = "text-status-warning";
                          } else if (
                            tool.game_alive === true ||
                            tool.game_status_label === "已完成" ||
                            tool.game_status_label === "收尾中" ||
                            tool.game_status_label === "游戏在线"
                          ) {
                            gameTone = "text-status-success";
                          } else if (tool.game_alive === false) {
                            gameTone = "text-status-danger";
                          }
                        }
                        if (isService) gameLabel = "Web 托管";
                        return (
                          <div
                            key={tool.tool_id}
                            className="rounded-opt-md bg-surface-2 px-3 py-2.5"
                            data-testid={`mobile-cockpit-item-${tool.tool_id}`}
                          >
                            <div className="flex items-center gap-2.5">
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                  isService ? "bg-status-info" : "bg-status-success"
                                }`}
                                aria-hidden="true"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  <span className="truncate text-xs font-medium text-ink-primary">
                                    {name}
                                  </span>
                                  <span
                                    className={`shrink-0 rounded-full bg-surface-3 px-1.5 py-0.5 font-mono text-[9px] ${gameTone}`}
                                  >
                                    {gameLabel}
                                  </span>
                                </div>
                                <p className="optical-tabular mt-0.5 truncate font-mono text-[10px] text-ink-muted">
                                  PID {tool.pid || "-"} · 模式 {tool.mode_label || "直连"} · 已跑{" "}
                                  {formatDuration(elapsedSec)}
                                  {maxDur > 0 ? ` / ${formatDuration(maxDur)}` : ""}
                                </p>
                              </div>
                              <button
                                type="button"
                                aria-label={isService ? `停止服务 ${name}` : `停止任务 ${name}`}
                                disabled={busyAction !== null}
                                onClick={() => {
                                  void handleStopTool(tool.tool_id, name, isService);
                                }}
                                className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1 rounded-full px-3 text-[11px] font-medium disabled:cursor-not-allowed"
                              >
                                <Square className="h-3 w-3" aria-hidden="true" />
                                {isService ? "停服" : "停止"}
                              </button>
                            </div>
                            {maxDur > 0 ? (
                              <div className="mt-2">
                                <div className="flex items-center justify-between font-mono text-[10px] text-ink-muted">
                                  <span>执行时长</span>
                                  <span>{durPct}%</span>
                                </div>
                                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-3">
                                  <div
                                    className={`h-full rounded-full ${durBar}`}
                                    style={{ width: `${durPct}%` }}
                                  />
                                </div>
                              </div>
                            ) : null}
                            {maxIdle > 0 ? (
                              <div className="mt-2">
                                <div className="flex items-center justify-between font-mono text-[10px] text-ink-muted">
                                  <span>
                                    日志静默 {formatDuration(idleSec)} / {formatDuration(maxIdle)}
                                  </span>
                                  <span>{idlePct}%</span>
                                </div>
                                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-3">
                                  <div
                                    className={`h-full rounded-full ${idleBar}`}
                                    style={{ width: `${idlePct}%` }}
                                  />
                                </div>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section
                  className="rounded-opt-lg bg-surface-1 p-4"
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
                    <div className="flex shrink-0 items-center gap-1.5">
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
                        {isQueueRunning && (queueState.wait_remaining_seconds ?? 0) > 0
                          ? `步间等待 ${queueState.wait_remaining_seconds}s`
                          : isQueueRunning
                            ? `执行中 ${currentStepNumber}/${totalSteps}`
                            : "空闲待命"}
                      </span>
                      <button
                        type="button"
                        aria-expanded={queueEditorOpen}
                        onClick={() => setQueueEditorOpen((prev) => !prev)}
                        className="optical-btn-tonal inline-flex h-6 items-center justify-center rounded-full px-2.5 text-[10px] font-medium"
                      >
                        {queueEditorOpen ? "收起步骤" : "步骤管理"}
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 rounded-opt-md bg-surface-2 px-3 py-2.5">
                    <p className="truncate text-xs font-medium text-ink-primary">
                      {primaryQueueName}
                    </p>
                    <p className="optical-tabular mt-1 font-mono text-[10px] text-ink-muted">
                      {isQueueRunning && queueState.current_tool_name
                        ? `${queueState.current_tool_name} · `
                        : ""}
                      步骤 {currentStepNumber}/{totalSteps}
                    </p>
                  </div>

                  {queueSteps.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1.5" data-testid="mobile-queue-step-chips">
                      {queueSteps.map((step, index) => {
                        const stepTool = quickTools.find((tool) => tool.id === step.tool_id);
                        const stepName = stepTool?.name || step.tool_id;
                        const status = resolveStepStatus(queueState.step_results, step.step_id);
                        let chipTone = "text-ink-muted";
                        if (!step.enabled) {
                          chipTone = "text-ink-muted line-through";
                        } else if (status === "running") {
                          chipTone = "text-status-info";
                        } else if (status === "completed" || status === "done") {
                          chipTone = "text-status-success";
                        } else if (status === "failed" || status === "stuck") {
                          chipTone = "text-status-danger";
                        }
                        return (
                          <span
                            key={`${step.step_id}-${index}`}
                            className={`rounded-full bg-surface-2 px-2 py-0.5 font-mono text-[10px] ${chipTone}`}
                          >
                            {index + 1}. {stepName}
                          </span>
                        );
                      })}
                    </div>
                  ) : null}

                  {queueEditorOpen ? (
                    <div
                      className="mt-3 flex flex-col gap-1.5 rounded-opt-md bg-surface-2 p-2.5"
                      data-testid="mobile-queue-step-editor"
                    >
                      {queueSteps.length === 0 ? (
                        <p className="py-2 text-center text-[11px] text-ink-muted">
                          暂无步骤，请在电脑端编排序列。
                        </p>
                      ) : (
                        queueSteps.map((step, index) => {
                          const stepTool = quickTools.find((tool) => tool.id === step.tool_id);
                          const stepName = stepTool?.name || step.tool_id;
                          const isPreset = step.param_mode !== "custom";
                          const argsLabel = isPreset
                            ? "脚本库预设"
                            : step.override_args
                              ? `自定义: ${step.override_args}`
                              : "自定义(空)";
                          return (
                            <div
                              key={`${step.step_id}-${index}`}
                              className="flex items-center gap-2.5 rounded-opt-sm bg-surface-1 px-2.5 py-2"
                            >
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-[11px] font-medium text-ink-primary">
                                  {index + 1}. {stepName}
                                </p>
                                <p className="mt-0.5 truncate text-[10px] text-ink-muted">
                                  <span
                                    className={
                                      isPreset ? "text-status-success" : "text-status-info"
                                    }
                                  >
                                    {argsLabel}
                                  </span>{" "}
                                  · 等待 {step.wait_after_seconds || 0}s
                                </p>
                              </div>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={step.enabled}
                                aria-label={`切换步骤 ${index + 1} ${stepName}`}
                                disabled={busyAction !== null}
                                onClick={() => {
                                  void handleToggleQueueStep(index, !step.enabled);
                                }}
                                className="optical-switch shrink-0 disabled:cursor-not-allowed"
                              />
                            </div>
                          );
                        })
                      )}
                    </div>
                  ) : null}

                  <div className="mt-3 flex items-center gap-2">
                    {isQueueRunning ? (
                      <button
                        type="button"
                        aria-label="停止队列"
                        disabled={busyAction !== null}
                        onClick={() => {
                          void handleStopQueue();
                        }}
                        className="optical-btn-tonal inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-opt-md px-3 text-xs font-medium disabled:cursor-not-allowed"
                      >
                        <Square className="h-3.5 w-3.5" aria-hidden="true" />
                        中止序列
                      </button>
                    ) : (
                      <button
                        type="button"
                        aria-label="启动队列"
                        disabled={busyAction !== null || !primaryQueueId}
                        onClick={() => {
                          void handleStartQueue(primaryQueueId);
                        }}
                        className="optical-btn-primary inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-opt-md px-3 text-xs font-medium disabled:cursor-not-allowed"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        立即执行序列
                      </button>
                    )}
                  </div>
                </section>

                <section
                  className="rounded-opt-lg bg-surface-1 p-4"
                  aria-label="游戏与脚本控台"
                  data-testid="mobile-quick-tools"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="gab-eyebrow">Games &amp; Scripts</p>
                      <h2 className="mt-1 text-sm font-medium text-ink-primary">游戏与脚本控台</h2>
                    </div>
                    <span className="optical-tabular rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] text-ink-muted">
                      {quickTools.length} 个
                    </span>
                  </div>

                  {quickTools.length === 0 ? (
                    <p className="mt-3 rounded-opt-md bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
                      尚未配置脚本卡片
                    </p>
                  ) : (
                    <div className="mt-3 flex flex-col gap-3">
                      {toolGroups.map((group) => (
                        <div
                          key={group.key}
                          className="rounded-opt-md bg-surface-2 p-2.5"
                          data-testid={`mobile-game-group-${group.key}`}
                        >
                          <div className="flex items-center gap-2">
                            <GameIcon
                              game={group.game}
                              size={20}
                              revision={gameRevision}
                            />
                            <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink-primary">
                              {group.game.name}
                            </span>
                            <span className="shrink-0 rounded-full bg-surface-3 px-2 py-0.5 font-mono text-[9px] text-ink-muted">
                              {group.platformLabel}
                            </span>
                          </div>
                          <div className="mt-2 flex flex-col gap-2">
                            {group.tools.map((tool) => {
                              const running = state.running_tools?.[tool.id];
                              const isRun = Boolean(running);
                              const isService = running?.run_kind === "service";
                              const name = tool.name || tool.id;
                              const statusText = isRun
                                ? isService
                                  ? "Web 托管"
                                  : "运行中"
                                : tool.last_status || "待机";
                              const revision =
                                toolIconRevisions?.[tool.id] ?? gameRevision;
                              return (
                                <div
                                  key={tool.id}
                                  className="rounded-opt-md bg-surface-3 p-3"
                                  data-testid={`mobile-tool-${tool.id}`}
                                >
                                  <div className="flex items-center gap-2.5">
                                    <ToolAvatar tool={tool} size={24} revision={revision} />
                                    <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink-primary">
                                      {name}
                                    </span>
                                    <span
                                      className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[9px] ${
                                        isRun
                                          ? isService
                                            ? "bg-surface-3 text-status-info"
                                            : "bg-surface-3 text-status-success"
                                          : "bg-surface-3 text-ink-muted"
                                      }`}
                                    >
                                      {statusText}
                                    </span>
                                  </div>
                                  <div className="mt-2.5">
                                    {isRun ? (
                                      <button
                                        type="button"
                                        disabled={busyAction !== null}
                                        onClick={() => {
                                          void handleStopTool(tool.id, name, isService);
                                        }}
                                        className="optical-btn-tonal inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-opt-md px-3 text-xs font-medium text-status-danger disabled:cursor-not-allowed"
                                      >
                                        <Square className="h-3.5 w-3.5" aria-hidden="true" />
                                        {isService ? "停服" : "停止"}
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={busyAction !== null}
                                        onClick={() => {
                                          void handleRunTool(tool);
                                        }}
                                        className="optical-btn-primary inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-opt-md px-3 text-xs font-medium disabled:cursor-not-allowed"
                                      >
                                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                                        立即运行
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                <EmergencyKillCard
                  disabled={busyAction !== null}
                  onKill={handleRequestKillAllGames}
                />
              </div>
            ) : activeTab === "processes" ? (
              <div className="flex flex-col gap-3">
                <ProcessMonitorPanel {...processPanelProps} />
                <EmergencyKillCard
                  disabled={busyAction !== null}
                  onKill={handleRequestKillAllGames}
                />
              </div>
            ) : activeTab === "terminal" ? (
              <div className="flex flex-col gap-3">
                <div
                  role="tablist"
                  aria-label="终端子视图"
                  className="grid grid-cols-3 gap-1 rounded-opt-md bg-surface-2 p-1"
                >
                  {TERMINAL_TABS.map((tab) => {
                    const active = terminalSubTab === tab.value;
                    return (
                      <button
                        key={tab.value}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        data-testid={`mobile-terminal-tab-${tab.value}`}
                        onClick={() => setTerminalSubTab(tab.value)}
                        className={`inline-flex h-8 items-center justify-center gap-1 rounded-opt-sm px-2 text-[11px] font-medium transition-colors duration-150 ${
                          active
                            ? "bg-accent-bg text-ink-primary"
                            : "text-ink-muted hover:bg-surface-2 hover:text-ink-secondary"
                        }`}
                      >
                        {tab.label}
                        {tab.value === "anomalies" && anomalies.length > 0 ? (
                          <span className="rounded-full bg-surface-3 px-1.5 font-mono text-[9px] text-status-danger">
                            {anomalies.length}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
                {terminalSubTab === "logs" ? (
                  <TerminalPanel {...terminalPanelProps} />
                ) : terminalSubTab === "anomalies" ? (
                  <div data-testid="mobile-terminal-anomalies">
                    <AnomaliesPanel onOpenHistoryLog={setHistoryRecord} />
                  </div>
                ) : (
                  <section
                    className="rounded-opt-lg bg-surface-1 p-4"
                    aria-label="近期任务运行历史"
                    data-testid="mobile-terminal-history"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="gab-eyebrow">Run History</p>
                        <h2 className="mt-1 text-sm font-medium text-ink-primary">
                          近期任务运行历史
                        </h2>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="optical-tabular rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] text-ink-muted">
                          {historyRecords.length} 条
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            void refreshState();
                          }}
                          className="optical-btn-tonal inline-flex h-7 items-center justify-center rounded-full px-2.5 text-[11px] font-medium"
                        >
                          刷新
                        </button>
                      </div>
                    </div>
                    {historyRecords.length === 0 ? (
                      <p className="mt-3 rounded-opt-md bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
                        暂无运行历史
                      </p>
                    ) : (
                      <div className="mt-3 flex flex-col gap-2">
                        {historyRecords.slice(0, 25).map((record, index) => {
                          const status = record.status || "unknown";
                          return (
                            <div
                              key={`${record.run_id}-${index}`}
                              className="flex items-center gap-2.5 rounded-opt-md bg-surface-2 px-3 py-2.5"
                            >
                              <span
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${historyDotClass(status)}`}
                                aria-hidden="true"
                              />
                              <div className="min-w-0 flex-1">
                                <p className="truncate text-xs font-medium text-ink-primary">
                                  {record.tool_name || record.tool_id || "未命名任务"}
                                </p>
                                <p className="optical-tabular mt-0.5 truncate font-mono text-[10px] text-ink-muted">
                                  {status} · {record.start_time || "-"} · 耗时{" "}
                                  {typeof record.duration_seconds === "number"
                                    ? formatDuration(record.duration_seconds)
                                    : "-"}
                                </p>
                              </div>
                              <button
                                type="button"
                                onClick={() => setHistoryRecord(record)}
                                className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center rounded-full px-3 text-[11px] font-medium"
                              >
                                日志
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>
                )}
              </div>
            ) : (
              <section
                className="rounded-opt-lg bg-surface-1 p-4"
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
                  <p className="mt-3 rounded-opt-md bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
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
                          className="rounded-opt-md bg-surface-2 px-3 py-2.5"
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
                              <p className="optical-tabular mt-0.5 truncate font-mono text-[10px] text-ink-muted">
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
                              className="optical-switch shrink-0 disabled:cursor-not-allowed"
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
                                className="optical-btn-tonal inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:cursor-not-allowed"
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
                                className="optical-btn-tonal inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:cursor-not-allowed"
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
          className="fixed inset-x-0 bottom-0 z-30 bg-surface-1"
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
                  className={`relative inline-flex h-11 flex-col items-center justify-center gap-0.5 rounded-opt-md text-[10px] font-medium transition-colors duration-150 ${
                    active
                      ? "bg-accent-bg text-ink-primary"
                      : "text-ink-muted hover:bg-surface-2 hover:text-ink-secondary"
                  }`}
                >
                  {tabIcon(tab.value)}
                  <span>{tab.label}</span>
                  {tab.value === "terminal" && anomalies.length > 0 ? (
                    <span
                      data-testid="mobile-nav-anomaly-badge"
                      className="absolute right-2 top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-status-danger px-1 font-mono text-[9px] font-semibold leading-none text-white"
                    >
                      {anomalies.length > 99 ? "99+" : anomalies.length}
                    </span>
                  ) : null}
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
