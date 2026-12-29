import { useCallback, useMemo, useState } from "react";
import { Layers, Play, Square } from "lucide-react";
import {
  saveSchedule,
  startQueue,
  stopActiveQueue,
  stopActiveSchedule,
  triggerSchedule,
} from "../../api/client.js";
import type { PostAction, ScheduleItem } from "../../api/types.js";
import { OpticalSelect } from "../../optical/react/index.js";
import { ToolAvatar } from "../../lib/icons.js";
import {
  configStore,
  runtimeStore,
  useConfigSelector,
  useProcessMonitor,
  useQueues,
  useQueueState,
  useResolvedProcesses,
  useRunHistory,
  useRuntimeSelector,
  useSchedules,
  useToolStates,
  useTools,
  useWatchdogAlerts,
} from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import {
  formatScheduleSummary,
  getActionConditionLabel,
  getPostActionLabel,
} from "../dashboard/dashboardConstants.js";
import { describeError } from "../ui/FormPrimitives.js";
import {
  GabBadge,
  GabButton,
  GabReadoutCard,
  GabSurfaceCard,
  OpticalToggle,
  type GabBadgeTone,
} from "../ui/index.js";
import type { MobileMonitorSubTab, MobileTab } from "./MobileApp.js";
import { MobileSectionHeader } from "./MobileSectionHeader.js";

export interface MobileOverviewTabProps {
  isOffline?: boolean;
  onJumpMonitor: (subTab: MobileMonitorSubTab, toolId?: string) => void;
  onJumpTab?: (tab: MobileTab) => void;
}

const OFFLINE_TOAST_TITLE = "当前处于离线模式，请先重连主机";

interface ActionResult {
  success?: boolean;
  error?: string;
  message?: string;
}

const DANGER_POST_ACTIONS: readonly PostAction[] = [
  "exit_gab",
  "system_sleep",
  "system_shutdown",
];

function stepStatusTone(status?: string): string {
  const low = (status || "").toLowerCase();
  if (low === "running" || low.includes("运行")) return "bg-status-info";
  if (low === "completed" || low === "done" || low === "success") return "bg-status-success";
  if (low === "failed" || low === "stuck" || low === "error") return "bg-status-danger";
  if (low === "terminated" || low === "skipped") return "bg-status-warning";
  return "bg-ink-subtle";
}

function stepStatusLabel(status?: string): string {
  const low = (status || "").toLowerCase();
  if (low === "running" || low.includes("运行")) return "运行中";
  if (low === "completed" || low === "done" || low === "success") return "已完成";
  if (low === "failed" || low === "stuck" || low === "error") return "失败";
  if (low === "terminated") return "已中止";
  if (low === "skipped") return "已跳过";
  return "待执行";
}

function stepStatusToneBadge(status?: string): GabBadgeTone {
  const low = (status || "").toLowerCase();
  if (low === "running" || low.includes("运行")) return "running";
  if (low === "completed" || low === "done" || low === "success") return "success";
  if (low === "failed" || low === "stuck" || low === "error") return "danger";
  if (low === "terminated" || low === "skipped") return "warning";
  return "neutral";
}

export function MobileOverviewTab({
  isOffline = false,
  onJumpMonitor,
  onJumpTab,
}: MobileOverviewTabProps) {
  const toast = useToast();
  const confirm = useConfirm();

  const tools = useResolvedProcesses();
  const toolEntries = useTools();
  const queues = useQueues();
  const schedules = useSchedules();
  const history = useRunHistory();
  const queueState = useQueueState();
  const scheduleStates = useRuntimeSelector((s) => s.scheduleStates);
  const toolStates = useToolStates();
  const anomalies = useWatchdogAlerts();
  const toolIconRevisions = useConfigSelector((s) => s.toolIconRevisions);
  const globalToolIconRevision = useConfigSelector((s) => s.globalToolIconRevision);
  const processMonitor = useProcessMonitor(!isOffline);

  const notifyOffline = useCallback(() => {
    toast.info(OFFLINE_TOAST_TITLE, "连接主机后可执行此操作");
  }, [toast]);

  const [selectedQueueId, setSelectedQueueId] = useState("");
  const [busyMap, setBusyMap] = useState<Record<string, boolean>>({});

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

  const parentToolMap = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const tool of toolEntries) {
      map.set(tool.id, { id: tool.id, name: tool.name || tool.id });
    }
    return map;
  }, [toolEntries]);

  const toolForProcess = useCallback(
    (proc: { id?: string; tool_id?: string; name?: string; tool_name?: string } | undefined) => {
      if (!proc) return null;
      const parentId = proc.tool_id || "";
      const matched = parentId ? parentToolMap.get(parentId) : undefined;
      if (matched) return matched;
      if (proc.id) {
        return {
          id: parentId || proc.id,
          name: proc.tool_name || proc.name || parentId || proc.id,
        };
      }
      return null;
    },
    [parentToolMap],
  );

  const runningTools = useMemo(() => Object.values(toolStates), [toolStates]);
  const taskRunningCount = runningTools.filter((t) => t.run_kind !== "service").length;
  const managedProcessCount = processMonitor.data.summary?.total_running ?? 0;
  const managedMemory = Math.round(processMonitor.data.summary?.total_memory_mb ?? 0);
  const enabledSchedules = schedules.filter((s) => s.enabled !== false).length;
  const isQueueRunning = Boolean(queueState.running);

  const todayKey = useMemo(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  }, []);
  const todayRuns = useMemo(
    () =>
      history.filter((rec) => String(rec.start_time ?? "").startsWith(todayKey)).length,
    [history, todayKey],
  );

  const activeQueueId = useMemo(() => {
    if (
      isQueueRunning &&
      queueState.queue_id &&
      queues.some((q) => q.id === queueState.queue_id)
    ) {
      return queueState.queue_id;
    }
    if (selectedQueueId && queues.some((q) => q.id === selectedQueueId)) {
      return selectedQueueId;
    }
    return queues[0]?.id ?? "";
  }, [isQueueRunning, queueState.queue_id, queues, selectedQueueId]);

  const activeQueue = useMemo(
    () => queues.find((q) => q.id === activeQueueId) ?? null,
    [queues, activeQueueId],
  );

  const queueSelectOptions = useMemo(
    () =>
      queues.map((queue) => ({
        value: queue.id,
        label: queue.name || queue.id,
      })),
    [queues],
  );

  const queueSteps = activeQueue?.steps ?? [];
  const totalSteps =
    isQueueRunning &&
    typeof queueState.total_steps === "number" &&
    queueState.total_steps > 0
      ? queueState.total_steps
      : queueSteps.length;
  const currentStep =
    isQueueRunning && typeof queueState.current_step_index === "number"
      ? Math.min(
          totalSteps || queueState.current_step_index + 1,
          queueState.current_step_index + 1,
        )
      : 0;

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

  const handleStartQueue = async () => {
    if (!activeQueue) return;
    if (isOffline) {
      notifyOffline();
      return;
    }
    if (DANGER_POST_ACTIONS.includes(activeQueue.post_action)) {
      const ok = await confirm({
        title: "立即运行流水线",
        description: `序列完成后将执行「${getPostActionLabel(activeQueue.post_action)}」，确认继续？`,
        confirmLabel: "立即运行",
        tone: "danger",
      });
      if (!ok) return;
    }
    await runAction(
      `queue:${activeQueue.id}`,
      () => startQueue(activeQueue.id),
      "已启动队列",
      "启动队列失败",
      activeQueue.name,
    );
  };

  const handleToggleSchedule = async (item: ScheduleItem) => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    await runAction(
      `sched:${item.id}`,
      () => saveSchedule({ ...item, enabled: !item.enabled }),
      item.enabled ? "已停用定时计划" : "已启用定时计划",
      "保存定时失败",
      item.name,
    );
  };

  const handleTriggerSchedule = async (item: ScheduleItem) => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    if (
      item.post_action === "system_shutdown" ||
      item.post_action === "exit_gab" ||
      item.post_action === "system_sleep"
    ) {
      const ok = await confirm({
        title: "立即触发定时计划",
        description: `将立即执行【${item.name}】（完成后：${getPostActionLabel(item.post_action)}），确认继续？`,
        confirmLabel: "立即触发",
        tone: "danger",
      });
      if (!ok) return;
    }
    await runAction(
      `sched-run:${item.id}`,
      () => triggerSchedule(item.id),
      "已触发定时计划",
      "触发定时失败",
      item.name,
    );
  };

  const handleStopSchedule = async (item: ScheduleItem) => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    await runAction(
      `sched-stop:${item.id}`,
      () => stopActiveSchedule(item.id),
      "已请求停止定时",
      "停止定时失败",
      item.name,
    );
  };

  const resolveScheduleTarget = (item: ScheduleItem) => {
    if (item.target_type === "queue") {
      const queue = queues.find((q) => q.id === item.target_id);
      return {
        kind: "queue" as const,
        label: queue?.name || item.target_id || "默认队列",
        tool: null as { id: string; name: string } | null,
      };
    }
    const proc = tools.find((t) => t.id === item.target_id);
    const tool = toolForProcess(proc) ?? {
      id: proc?.tool_id || item.target_id,
      name: proc?.tool_name || proc?.name || item.target_id || "流程",
    };
    return {
      kind: "tool" as const,
      label: proc?.name || proc?.tool_name || item.target_id || "流程",
      tool,
    };
  };

  const isWindowsManaged = (item: ScheduleItem): boolean => {
    const extra = item as ScheduleItem & {
      use_windows_scheduler?: boolean;
      managed_by_windows?: boolean;
    };
    return Boolean(
      item.sync_to_windows ||
        extra.use_windows_scheduler ||
        extra.managed_by_windows,
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-5" data-testid="mobile-overview-tab">
      <div className="mt-3 grid grid-cols-3 gap-2" data-testid="mobile-kpi-bar">
        <button
          type="button"
          onClick={() => onJumpMonitor("tasks")}
          aria-label="运行中任务"
          className="block min-w-0 cursor-pointer rounded-opt-lg text-left focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
          data-testid="mobile-kpi-running-tasks"
        >
          <GabReadoutCard
            compact
            interactive={false}
            label="运行中任务"
            value={String(taskRunningCount)}
            subtext={isQueueRunning ? "队列执行中" : "点击查看"}
          />
        </button>
        <button
          type="button"
          onClick={() => onJumpMonitor("processes")}
          aria-label="托管进程"
          className="block min-w-0 cursor-pointer rounded-opt-lg text-left focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
          data-testid="mobile-kpi-managed-processes"
        >
          <GabReadoutCard
            compact
            interactive={false}
            label="托管进程"
            value={String(managedProcessCount)}
            subtext={`${managedMemory} MB`}
          />
        </button>
        <button
          type="button"
          onClick={() => onJumpTab?.("history")}
          aria-label="今日汇总"
          className="block min-w-0 cursor-pointer rounded-opt-lg text-left focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
          data-testid="mobile-kpi-today-summary"
        >
          <GabReadoutCard
            compact
            interactive={false}
            label="今日汇总"
            value={String(todayRuns)}
            subtext={anomalies.length > 0 ? `异常 ${anomalies.length}` : "点击查看历史"}
            className={anomalies.length > 0 ? "text-status-danger" : ""}
          />
        </button>
      </div>

      <section className="flex flex-col gap-3" data-testid="mobile-pipeline-card">
        <MobileSectionHeader
          title="01 / 自动化流水线"
          subtitle={
            <>
              <GabBadge
                size="sm"
                mono
                dot
                tone={isQueueRunning ? "running" : "neutral"}
              >
                {isQueueRunning ? `执行中 ${currentStep}/${totalSteps}` : "空闲待命"}
              </GabBadge>
              <span className="gab-type-meta">
                {queueSteps.length} 步
                {isQueueRunning && queueState.current_tool_name
                  ? ` · 当前 ${queueState.current_tool_name}`
                  : ""}
              </span>
            </>
          }
          actions={
            isQueueRunning ? (
              <GabButton
                variant="danger"
                size="md"
                disabled={isOffline || isBusy("queue:stop")}
                onClick={() => void handleStopQueue()}
              >
                <Square className="h-3.5 w-3.5" aria-hidden="true" />
                停止流水线
              </GabButton>
            ) : (
              <GabButton
                variant="primary"
                size="md"
                disabled={!activeQueue || isOffline || isBusy(`queue:${activeQueueId}`)}
                onClick={() => void handleStartQueue()}
              >
                <Play className="h-3.5 w-3.5" aria-hidden="true" />
                运行流水线
              </GabButton>
            )
          }
        />

        {queues.length > 0 ? (
          <div className="flex items-center gap-2">
            <span className="gab-type-meta shrink-0 font-medium text-ink-muted">预设</span>
            <div className="min-w-0 flex-1" data-testid="mobile-pipeline-select">
              <OpticalSelect<string>
                ariaLabel="选择流水线预设"
                options={queueSelectOptions}
                value={activeQueueId}
                onChange={setSelectedQueueId}
                size="sm"
                disabled={isQueueRunning}
              />
            </div>
          </div>
        ) : null}

        {!activeQueue ? (
          <GabSurfaceCard padding="md" interactive={false}>
            <p className="py-3 text-center text-[11px] text-ink-muted">暂无流水线预设</p>
          </GabSurfaceCard>
        ) : queueSteps.length === 0 ? (
          <GabSurfaceCard padding="md" interactive={false}>
            <p className="py-3 text-center text-[11px] text-ink-muted">
              当前流水线暂无步骤，可在电脑端控制台编辑步骤序列。
            </p>
          </GabSurfaceCard>
        ) : (
          <GabSurfaceCard padding="none" interactive={false} data-testid="mobile-pipeline-steps">
            <ol className="divide-y divide-divider">
              {queueSteps.map((step, idx) => {
                const proc = tools.find((t) => t.id === step.tool_id);
                const parentTool = toolForProcess(proc) ?? {
                  id: proc?.tool_id || step.tool_id,
                  name: proc?.tool_name || proc?.name || step.tool_id || "未知流程",
                };
                const stepName = proc?.name || proc?.tool_name || step.tool_id || "未知流程";
                const subtitle =
                  proc?.tool_name || proc?.game_name || parentTool.name || "未归类";
                const liveStatus = isQueueRunning
                  ? queueState.stepResultsById[step.step_id]
                  : undefined;
                const isActiveStep =
                  isQueueRunning &&
                  (liveStatus === "running" ||
                    (!liveStatus && idx === currentStep - 1));
                const status = liveStatus || (isActiveStep ? "running" : "");
                const revision =
                  toolIconRevisions[parentTool.id] ?? globalToolIconRevision;
                return (
                  <li
                    key={`${step.step_id}-${idx}`}
                    className="flex items-center gap-2.5 px-3 py-2.5"
                    data-step-id={step.step_id}
                    data-running={isActiveStep ? "true" : undefined}
                  >
                    <span className="gab-type-code optical-tabular w-5 shrink-0 text-center text-ink-muted">
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                    <ToolAvatar tool={parentTool} size={28} revision={revision} />
                    <div className="min-w-0 flex-1">
                      <p className="gab-type-row-title truncate">{stepName}</p>
                      <p className="gab-type-meta truncate text-ink-muted">{subtitle}</p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      {step.wait_after_seconds > 0 ? (
                        <span className="optical-tabular font-mono text-[10px] text-ink-muted">
                          等待 {step.wait_after_seconds}s
                        </span>
                      ) : null}
                      {status ? (
                        <span
                          className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                            status === "running" || isActiveStep
                              ? "text-status-info"
                              : status === "failed" || status === "stuck"
                                ? "text-status-danger"
                                : status === "completed" || status === "done" || status === "success"
                                  ? "text-status-success"
                                  : "text-ink-muted"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${stepStatusTone(
                              isActiveStep ? "running" : status,
                            )} ${isActiveStep ? "animate-pulse" : ""}`}
                            aria-hidden="true"
                          />
                          {isActiveStep ? "运行中" : stepStatusLabel(status)}
                        </span>
                      ) : (
                        <GabBadge
                          size="sm"
                          mono
                          tone={stepStatusToneBadge(status)}
                        >
                          待执行
                        </GabBadge>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </GabSurfaceCard>
        )}

        {activeQueue ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-0.5" data-testid="mobile-pipeline-footer">
            <p className="gab-type-meta text-ink-secondary">
              完成后动作：
              <span className="text-ink-primary">
                {getPostActionLabel(activeQueue.post_action)}
              </span>
            </p>
            <p className="gab-type-meta text-ink-secondary">
              触发条件：
              <span className="text-ink-primary">
                {getActionConditionLabel(activeQueue.action_condition)}
              </span>
            </p>
          </div>
        ) : null}
      </section>

      <section
        className="flex flex-col gap-3 border-t border-divider pt-2"
        data-testid="mobile-schedules-card"
      >
        <MobileSectionHeader
          title="02 / 多周期定时计划"
          actions={
            <GabBadge size="sm" mono>
              {enabledSchedules} / {schedules.length} 启用
            </GabBadge>
          }
        />

        {schedules.length === 0 ? (
          <GabSurfaceCard padding="md" interactive={false}>
            <p className="py-3 text-center text-[11px] text-ink-muted">暂无定时计划</p>
          </GabSurfaceCard>
        ) : (
          <div className="space-y-2" data-testid="mobile-schedules-list">
            {schedules.map((item) => {
              const st = scheduleStates[item.id];
              const active = Boolean(st && st.running !== false);
              const target = resolveScheduleTarget(item);
              const revision = target.tool
                ? toolIconRevisions[target.tool.id] ?? globalToolIconRevision
                : globalToolIconRevision;
              const windowsManaged = isWindowsManaged(item);
              const actionBusy = active
                ? isBusy(`sched-stop:${item.id}`)
                : isBusy(`sched-run:${item.id}`);
              return (
                <div
                  key={item.id}
                  className={[
                    "gab-panel optical-prism prism-hover flex items-center gap-3 rounded-opt-lg px-4 py-3",
                    active ? "prism-active gab-running-prism" : "",
                    item.enabled ? "" : "opacity-80",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  data-testid={`mobile-schedule-${item.id}`}
                >
                  <OpticalToggle
                    checked={item.enabled}
                    disabled={isOffline || isBusy(`sched:${item.id}`)}
                    ariaLabel={`启用定时 ${item.name}`}
                    className="shrink-0"
                    onChange={() => void handleToggleSchedule(item)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span
                        className="gab-type-card min-w-0 truncate text-ink-primary"
                        title={item.name}
                      >
                        {item.name}
                      </span>
                      {active ? (
                        <GabBadge tone="running" size="sm" dot>
                          {st?.phase_label || "运行中"}
                        </GabBadge>
                      ) : null}
                    </div>
                    <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                      <span className="gab-type-code optical-tabular shrink-0 text-ink-secondary">
                        {formatScheduleSummary(item)}
                      </span>
                      <span
                        className="gab-type-meta inline-flex min-w-0 max-w-full items-center gap-1.5 text-ink-secondary"
                        title={target.label}
                      >
                        <span className="shrink-0 text-ink-muted" aria-hidden="true">
                          ·
                        </span>
                        {target.kind === "queue" ? (
                          <Layers
                            className="h-3.5 w-3.5 shrink-0 text-ink-tertiary"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                        ) : (
                          <ToolAvatar
                            tool={target.tool}
                            size={16}
                            revision={revision}
                          />
                        )}
                        <span className="truncate">{target.label}</span>
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {windowsManaged ? (
                      <GabBadge size="sm" mono>
                        Win 托管
                      </GabBadge>
                    ) : null}
                    <GabButton
                      variant="ghost"
                      size="sm"
                      iconOnly
                      disabled={isOffline || actionBusy}
                      onClick={() =>
                        active
                          ? void handleStopSchedule(item)
                          : void handleTriggerSchedule(item)
                      }
                      aria-label={
                        active
                          ? `停止定时 ${item.name}`
                          : `立即运行 ${item.name}`
                      }
                      title={active ? "中止当前执行" : "立即执行"}
                    >
                      {active ? (
                        <Square className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </GabButton>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export default MobileOverviewTab;
