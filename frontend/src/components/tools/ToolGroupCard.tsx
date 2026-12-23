import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  ChevronDown,
  Copy,
  Globe,
  Monitor,
  Play,
  RefreshCw,
  Square,
  Trash2,
} from "lucide-react";
import { launchToolGui, runTool, stopToolTask } from "../../api/client.js";
import type {
  AdapterSummaryItem,
  GameEntry,
  RunningToolSnapshot,
  ToolConfig,
} from "../../api/types.js";
import { ToolAvatar } from "../../lib/icons.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { normalizeDirPath } from "./toolsConstants.js";

export type AdapterSummary = AdapterSummaryItem;

export interface ToolGroupCardProps {
  groupKey: string;
  displayName: string;
  representativeTool: ToolConfig;
  processes: ToolConfig[];
  game: GameEntry | null;
  adapter?: AdapterSummary | null;
  runningTools: Record<string, RunningToolSnapshot>;
  allTools: ToolConfig[];
  isInToolsDir: boolean;
  defaultExpanded?: boolean;
  collapseAllSignal?: { expanded: boolean; seq: number } | null;
  onSelectProcess: (toolId: string) => void;
  onOpenToolSettings: (
    representativeTool: ToolConfig,
    siblingCount: number
  ) => void;
  onCreateProcess: (representativeTool: ToolConfig) => void;
  onCloneProcess: (tool: ToolConfig) => void;
  onDeleteProcess: (tool: ToolConfig) => void;
  onOpenAdapterEditor?: (adapterId: string) => void;
  onCheckToolUpdate: (representativeTool: ToolConfig) => Promise<void>;
  onExecuteToolUpdate: (representativeTool: ToolConfig) => Promise<void>;
  checkingUpdate?: boolean;
  updateProgress?: Record<string, unknown> | null;
}

interface RunningEntry {
  key: string;
  toolId: string;
  snapshot: RunningToolSnapshot;
}

interface ParsedUpdateProgress {
  active: boolean;
  percent: number;
  status: string;
  message: string;
  error: boolean;
}

const UPDATE_TERMINAL_STATUSES = new Set([
  "completed",
  "done",
  "success",
  "failed",
  "error",
  "idle",
  "unknown",
]);
const UPDATE_FAILURE_STATUSES = new Set(["failed", "error"]);

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

function formatVersionLabel(raw?: string | null): string {
  const text = (raw ?? "").trim();
  if (!text || text === "未知" || text === "未检测") return "";
  if (/^v\d/i.test(text)) return text;
  if (text.toLowerCase().startsWith("git@")) return text;
  return `v${text}`;
}

function resolveExecutionMode(
  tool: ToolConfig,
  adapter?: AdapterSummary | null
): string {
  return (
    tool.execution_mode_override ||
    tool.effective_execution_mode ||
    tool.execution_mode ||
    adapter?.execution_mode ||
    ""
  )
    .trim()
    .toLowerCase();
}

function formatExecutionMode(mode: string): string {
  if (mode === "cli" || mode === "") return "CLI";
  if (mode === "config_driven") return "配置驱动";
  if (mode === "gui_observe") return "GUI 观察";
  if (mode === "auto") return "自动";
  return mode;
}

function parseUpdateProgress(
  raw: Record<string, unknown> | null | undefined
): ParsedUpdateProgress | null {
  if (!raw) return null;
  const status = String(raw.status ?? "").trim().toLowerCase();
  const rawPercent =
    typeof raw.percent === "number" ? raw.percent : Number(raw.percent);
  const percent = Number.isFinite(rawPercent)
    ? Math.max(0, Math.min(100, rawPercent))
    : 0;
  const rawMessage =
    typeof raw.error === "string" && raw.error.trim()
      ? raw.error
      : typeof raw.message === "string"
        ? raw.message
        : "";
  const message = rawMessage.trim();
  const error = UPDATE_FAILURE_STATUSES.has(status) || Boolean(raw.error);
  const active = status
    ? !UPDATE_TERMINAL_STATUSES.has(status)
    : percent > 0 && percent < 100;
  if (!active && !percent && !message && !error) return null;
  return { active, percent, status, message, error };
}

function findRunningEntry(
  entries: readonly RunningEntry[],
  toolId: string
): RunningEntry | null {
  for (const entry of entries) {
    if (entry.key === toolId || entry.toolId === toolId) return entry;
  }
  return null;
}

function findSiblingRunningName(
  proc: ToolConfig,
  entries: readonly RunningEntry[],
  toolById: ReadonlyMap<string, ToolConfig>
): string | null {
  const ownDir = normalizeDirPath(proc.root_dir);
  if (!ownDir) return null;
  for (const entry of entries) {
    if (entry.key === proc.id || entry.toolId === proc.id) continue;
    const snapshot = entry.snapshot;
    if (String(snapshot.run_kind ?? "").toLowerCase() === "service") continue;
    const otherTool = toolById.get(entry.key) ?? toolById.get(entry.toolId);
    const otherDir = normalizeDirPath(otherTool?.root_dir ?? "");
    if (!otherDir || otherDir !== ownDir) continue;
    return (
      snapshot.tool_name || otherTool?.name || entry.toolId || "同目录流程"
    );
  }
  return null;
}

function badgeClass(tone: "blue" | "green" | "gray" | "amber" | "red"): string {
  return `gab-badge gab-badge-${tone} gab-badge-sm shrink-0 rounded-opt-sm`;
}

const HEADER_BTN_CLASS =
  "inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium disabled:cursor-not-allowed";

/**
 * Tool layer card (Wave 3B): unified tool header with adapter/location/version
 * metadata plus an expandable process list. Tool body fields live in
 * `ToolSettingsModal`; per-process config opens the process detail view.
 */
export function ToolGroupCard({
  groupKey,
  displayName,
  representativeTool,
  processes,
  game,
  adapter,
  runningTools,
  allTools,
  isInToolsDir,
  defaultExpanded = true,
  collapseAllSignal,
  onSelectProcess,
  onOpenToolSettings,
  onCreateProcess,
  onCloneProcess,
  onDeleteProcess,
  onOpenAdapterEditor,
  onCheckToolUpdate,
  onExecuteToolUpdate,
  checkingUpdate = false,
  updateProgress,
}: ToolGroupCardProps) {
  const store = useGabStore();
  const toast = useGabToast();

  const refreshState = store.refreshState;
  const openWebuiForTool =
    typeof store.openWebuiForTool === "function"
      ? store.openWebuiForTool
      : undefined;
  const toolIconRevisions = store.toolIconRevisions ?? {};
  const iconRevision = toolIconRevisions[representativeTool.id];

  const [expanded, setExpanded] = useState(defaultExpanded);
  const lastCollapseSeqRef = useRef(collapseAllSignal?.seq ?? 0);
  const prevGroupKeyRef = useRef(groupKey);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [launchingGui, setLaunchingGui] = useState(false);

  useEffect(() => {
    if (prevGroupKeyRef.current === groupKey) return;
    prevGroupKeyRef.current = groupKey;
    setExpanded(defaultExpanded);
  }, [groupKey, defaultExpanded]);

  useEffect(() => {
    if (!collapseAllSignal) return;
    if (collapseAllSignal.seq === lastCollapseSeqRef.current) return;
    lastCollapseSeqRef.current = collapseAllSignal.seq;
    setExpanded(collapseAllSignal.expanded);
  }, [collapseAllSignal]);

  const toggleExpanded = useCallback(() => {
    setExpanded((prev) => !prev);
  }, []);

  const handleGroupKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("button")
      ) {
        return;
      }
      event.preventDefault();
      toggleExpanded();
    },
    [toggleExpanded]
  );

  const toolName = (
    displayName ||
    representativeTool.name ||
    representativeTool.id ||
    "未命名工具"
  ).trim();

  const adapterId = (
    adapter?.adapter_id ||
    representativeTool.adapter_id ||
    "generic"
  ).trim() || "generic";
  const adapterName = (adapter?.name || "").trim() || adapterId;

  const rootDirBound = Boolean((representativeTool.root_dir ?? "").trim());
  const locationLabel = isInToolsDir
    ? "tools/ 托管"
    : rootDirBound
      ? "已绑定"
      : "未绑定";
  const locationTone = isInToolsDir ? "green" : "gray";

  const updateInfo = representativeTool.update ?? {};
  const localVersion = formatVersionLabel(updateInfo.current_version);
  const latestVersion = formatVersionLabel(updateInfo.latest_version);
  const hasUpdate = Boolean(
    latestVersion && localVersion !== latestVersion
  );
  const localVersionText = localVersion || "v未知";

  const parsedProgress = useMemo(
    () => parseUpdateProgress(updateProgress),
    [updateProgress]
  );
  const updateActive = parsedProgress?.active === true;
  const updatePercent = parsedProgress ? Math.round(parsedProgress.percent) : 0;

  const runningEntries = useMemo<RunningEntry[]>(() => {
    const entries: RunningEntry[] = [];
    for (const [key, snapshot] of Object.entries(runningTools ?? {})) {
      if (!snapshot) continue;
      entries.push({
        key,
        toolId: snapshot.tool_id || key,
        snapshot,
      });
    }
    return entries;
  }, [runningTools]);

  const toolById = useMemo(() => {
    const map = new Map<string, ToolConfig>();
    for (const item of allTools ?? []) map.set(item.id, item);
    for (const item of processes ?? []) map.set(item.id, item);
    return map;
  }, [allTools, processes]);

  const setToolBusy = useCallback((toolId: string, busy: boolean) => {
    setBusyIds((prev) => {
      if (busy) {
        if (prev[toolId]) return prev;
        return { ...prev, [toolId]: true };
      }
      if (!prev[toolId]) return prev;
      const next = { ...prev };
      delete next[toolId];
      return next;
    });
  }, []);

  const handleLaunchGui = async () => {
    if (launchingGui) return;
    setLaunchingGui(true);
    try {
      // AGENTS.md §2: client launch must invoke the native entry with NO extra args.
      const response = await launchToolGui(representativeTool.id);
      if (response.success === false || response.error) {
        toast({
          type: "error",
          title: "启动客户端失败",
          description:
            response.error || response.message || "无法启动原版客户端",
        });
        return;
      }
      toast({
        type: "success",
        title: "已启动原版客户端",
        description: response.message || `已无参启动「${toolName}」客户端`,
      });
      if (typeof refreshState === "function") await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "启动客户端失败",
        description: errorMessage(err, "无法启动原版客户端"),
      });
    } finally {
      setLaunchingGui(false);
    }
  };

  const handleRunProcess = async (proc: ToolConfig) => {
    const procName = (proc.name || proc.id || "未命名流程").trim();
    if (busyIds[proc.id]) return;
    setToolBusy(proc.id, true);
    try {
      const response = await runTool(proc.id, {
        override_args: "",
        use_gui: false,
        force_override_args: false,
      });
      if (response.success === false || response.error) {
        toast({
          type: "error",
          title: "启动流程失败",
          description: response.error || response.message || "无法启动流程",
        });
        return;
      }
      toast({
        type: "success",
        title: "已启动流程",
        description: response.message || `已启动「${procName}」`,
      });
      if (typeof refreshState === "function") await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "启动流程失败",
        description: errorMessage(err, "无法启动流程"),
      });
    } finally {
      setToolBusy(proc.id, false);
    }
  };

  const handleStopProcess = async (proc: ToolConfig) => {
    const procName = (proc.name || proc.id || "未命名流程").trim();
    if (busyIds[proc.id]) return;
    setToolBusy(proc.id, true);
    try {
      const response = await stopToolTask(proc.id);
      if (response.success === false || response.error) {
        toast({
          type: "error",
          title: "停止流程失败",
          description: response.error || response.message || "无法停止流程",
        });
        return;
      }
      toast({
        type: "success",
        title: "已请求停止流程",
        description: response.message || `正在停止「${procName}」`,
      });
      if (typeof refreshState === "function") await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "停止流程失败",
        description: errorMessage(err, "无法停止流程"),
      });
    } finally {
      setToolBusy(proc.id, false);
    }
  };

  const handleCheckUpdate = () => {
    if (checkingUpdate || updateActive) return;
    void Promise.resolve(onCheckToolUpdate(representativeTool)).catch(
      () => undefined
    );
  };

  const handleExecuteUpdate = () => {
    if (checkingUpdate || updateActive) return;
    void Promise.resolve(onExecuteToolUpdate(representativeTool)).catch(
      () => undefined
    );
  };

  return (
    <article
      className="overflow-hidden rounded-opt-lg bg-surface-2"
      data-tool-group={groupKey}
      aria-label={`工具 ${toolName}${game?.name ? ` · ${game.name}` : ""}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div
          role="button"
          tabIndex={0}
          aria-expanded={expanded}
          aria-label={expanded ? "收起流程列表" : "展开流程列表"}
          onClick={toggleExpanded}
          onKeyDown={handleGroupKeyDown}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-opt-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/40"
        >
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-ink-muted transition-transform duration-200 ${
              expanded ? "" : "-rotate-90"
            }`.trim()}
            aria-hidden="true"
          />

          <ToolAvatar
            tool={representativeTool}
            size={32}
            revision={iconRevision}
          />

          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <h3 className="min-w-0 max-w-full truncate text-sm font-semibold tracking-tight text-ink-primary">
                {toolName}
              </h3>
              {onOpenAdapterEditor ? (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenAdapterEditor(adapterId);
                  }}
                  title={`适配器：${adapterName}`}
                  className={`${badgeClass("blue")} cursor-pointer font-mono`}
                >
                  {adapterId}
                </button>
              ) : (
                <span
                  title={`适配器：${adapterName}`}
                  className={`${badgeClass("blue")} font-mono`}
                >
                  {adapterId}
                </span>
              )}
            </div>

            <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5">
              <span
                title={representativeTool.root_dir || "未绑定根目录"}
                className={`${badgeClass(locationTone)}`}
              >
                {locationLabel}
              </span>
              <span
                title="本地版本"
                className={`${badgeClass("gray")} optical-tabular font-mono tabular-nums`}
              >
                {localVersionText}
              </span>
              {hasUpdate ? (
                <span
                  title={`发现新版本 ${latestVersion}`}
                  className={`${badgeClass("amber")} optical-tabular font-mono tabular-nums`}
                >
                  {`有新版 ${latestVersion}`}
                </span>
              ) : null}
              <span className="optical-tabular shrink-0 font-mono text-xs tabular-nums text-ink-secondary">
                {`${processes.length} 个流程`}
              </span>
            </div>
          </div>
        </div>

        <div
          className="flex shrink-0 flex-wrap items-center justify-end gap-1.5"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {updateActive ? (
            <button
              type="button"
              disabled
              aria-busy="true"
              title={parsedProgress?.message || "正在更新工具本体"}
              className={`${HEADER_BTN_CLASS} optical-btn-tonal`}
            >
              <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              {`更新中 ${updatePercent}%`}
            </button>
          ) : hasUpdate ? (
            <button
              type="button"
              onClick={handleExecuteUpdate}
              disabled={checkingUpdate}
              className={`${HEADER_BTN_CLASS} optical-btn-primary`}
            >
              更新本体
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCheckUpdate}
              disabled={checkingUpdate}
              aria-busy={checkingUpdate || undefined}
              className={`${HEADER_BTN_CLASS} optical-btn-tonal`}
            >
              {checkingUpdate ? (
                <RefreshCw
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : null}
              检测更新
            </button>
          )}

          <button
            type="button"
            onClick={() => onCreateProcess(representativeTool)}
            className={`${HEADER_BTN_CLASS} optical-btn-primary`}
          >
            + 新建流程
          </button>

          <button
            type="button"
            onClick={() =>
              onOpenToolSettings(representativeTool, processes.length)
            }
            className={`${HEADER_BTN_CLASS} optical-btn-tonal`}
          >
            工具设置
          </button>

          <button
            type="button"
            onClick={() => void handleLaunchGui()}
            disabled={launchingGui}
            aria-busy={launchingGui || undefined}
            title="无参启动原版 GUI 客户端"
            className={`${HEADER_BTN_CLASS} optical-btn-tonal`}
          >
            {launchingGui ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            原版 GUI
          </button>

          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              toggleExpanded();
            }}
            aria-expanded={expanded}
            aria-label={expanded ? "收起流程列表" : "展开流程列表"}
            title={expanded ? "收起流程列表" : "展开流程列表"}
            className="optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-opt-md"
          >
            <ChevronDown
              className={`h-4 w-4 transition-transform duration-200 ${
                expanded ? "" : "-rotate-90"
              }`.trim()}
              aria-hidden="true"
            />
          </button>
        </div>
      </div>

      {expanded ? (
        <div className="px-3 pb-3">
          {processes.length === 0 ? (
            <p className="rounded-opt-md bg-surface-1 px-3.5 py-4 text-xs text-ink-muted">
              暂无流程，点击「+ 新建流程」创建第一个流程。
            </p>
          ) : (
            <div className="flex flex-col gap-1">
              {processes.map((proc) => {
              const procName = (proc.name || proc.id || "未命名流程").trim();
              const runningEntry = findRunningEntry(runningEntries, proc.id);
              const isRunning = Boolean(runningEntry);
              const snapshot = runningEntry?.snapshot ?? null;
              const isService =
                String(snapshot?.run_kind ?? "").toLowerCase() === "service";
              const lastStatus = String(proc.last_status ?? "").toLowerCase();
              const isError =
                lastStatus === "error" || lastStatus === "failed";
              const statusDotClass = isRunning
                ? "bg-status-success animate-pulse"
                : isError
                  ? "bg-status-danger"
                  : "bg-ink-subtle";
              const statusLabel = isRunning
                ? "运行中"
                : isError
                  ? lastStatus === "failed"
                    ? "上次运行失败"
                    : "上次运行异常"
                  : "空闲";
              const siblingRunningName = findSiblingRunningName(
                proc,
                runningEntries,
                toolById
              );
              const siblingMutexActive = Boolean(siblingRunningName);
              const busy = Boolean(busyIds[proc.id]);
              const executionModeLabel = formatExecutionMode(
                resolveExecutionMode(proc, adapter)
              );
              const presetActive = Boolean(proc.config_override_enabled);
              const presetMode = String(
                proc.config_override_mode ?? "sequence"
              ).toLowerCase();
              const presetLabel =
                presetMode === "blackbox"
                  ? `黑盒预设${
                      (proc.blackbox_profile_files ?? []).length > 0
                        ? ` ${(proc.blackbox_profile_files ?? []).length}`
                        : ""
                    }`
                  : `序列预设${
                      (proc.task_overrides ?? []).length > 0
                        ? ` ${(proc.task_overrides ?? []).length}`
                        : ""
                    }`;
              const watchdogEnabled = Boolean(proc.watchdog?.enabled);
              const policyOverride = String(
                proc.process_policy_override ?? ""
              ).trim();
              const windowOverride = proc.window_control_override != null;
              const hasWebUrl =
                Boolean((proc.web_ui_url ?? "").trim()) ||
                Boolean((representativeTool.web_ui_url ?? "").trim());
              const showWebButton =
                isRunning &&
                (hasWebUrl || adapter?.web_enabled === true || isService);

              return (
                <div
                  key={proc.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectProcess(proc.id)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    if (
                      event.target instanceof HTMLElement &&
                      event.target.closest("button")
                    ) {
                      return;
                    }
                    event.preventDefault();
                    onSelectProcess(proc.id);
                  }}
                  className="flex cursor-pointer flex-wrap items-center justify-between gap-2.5 rounded-opt-md bg-surface-1 px-3.5 py-2.5 transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-fg/40"
                >
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`}
                      title={statusLabel}
                      aria-hidden="true"
                    />
                    <span className="sr-only">{statusLabel}</span>
                    <span className="min-w-0 max-w-full truncate text-[13px] font-semibold tracking-tight text-ink-primary">
                      {procName}
                    </span>

                    <span className={badgeClass("blue")}>
                      {executionModeLabel}
                    </span>

                    {presetActive ? (
                      <span className={badgeClass("green")}>{presetLabel}</span>
                    ) : null}

                    {watchdogEnabled ? (
                      <span
                        title="Watchdog 看门狗已启用"
                        className={badgeClass("green")}
                      >
                        看门狗
                      </span>
                    ) : null}

                    {policyOverride ? (
                      <span className={badgeClass("blue")}>独立启停</span>
                    ) : null}

                    {windowOverride ? (
                      <span className={badgeClass("green")}>独立窗口</span>
                    ) : null}

                    {siblingRunningName ? (
                      <span
                        title={`同目录互斥：${siblingRunningName} 正在运行`}
                        className={badgeClass("amber")}
                      >
                        {`同目录互斥: ${siblingRunningName} 运行中`}
                      </span>
                    ) : null}
                  </div>

                  <div
                    className="flex shrink-0 flex-wrap items-center justify-end gap-1.5"
                    onClick={(event) => event.stopPropagation()}
                    onKeyDown={(event) => event.stopPropagation()}
                  >
                    {isRunning ? (
                      <button
                        type="button"
                        onClick={() => void handleStopProcess(proc)}
                        disabled={busy}
                        className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium text-status-danger disabled:cursor-not-allowed"
                      >
                        <Square className="h-3.5 w-3.5" aria-hidden="true" />
                        停止
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleRunProcess(proc)}
                        disabled={siblingMutexActive || busy}
                        title={
                          siblingMutexActive
                            ? `同目录流程「${siblingRunningName}」运行中，暂不可并发`
                            : "运行该流程"
                        }
                        className="optical-btn-primary inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium disabled:cursor-not-allowed"
                      >
                        <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        运行
                      </button>
                    )}

                    {showWebButton ? (
                      <button
                        type="button"
                        onClick={() => openWebuiForTool?.(proc.id)}
                        title="打开 WebUI 接管面板"
                        className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium disabled:cursor-not-allowed"
                      >
                        <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                        WebUI
                      </button>
                    ) : null}

                    <button
                      type="button"
                      onClick={() => onSelectProcess(proc.id)}
                      className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium disabled:cursor-not-allowed"
                    >
                      配置
                    </button>

                    <button
                      type="button"
                      onClick={() => onCloneProcess(proc)}
                      title="克隆流程"
                      aria-label={`克隆流程 ${procName}`}
                      className="optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-opt-md text-ink-secondary"
                    >
                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeleteProcess(proc)}
                      title="删除流程"
                      aria-label={`删除流程 ${procName}`}
                      className="optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-opt-md text-ink-secondary hover:bg-status-danger/10 hover:text-status-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
              })}
            </div>
          )}
        </div>
      ) : null}
    </article>
  );
}

export default ToolGroupCard;
