import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  Copy,
  Globe,
  Monitor,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  Square,
  Trash2,
} from "lucide-react";
import {
  launchToolGui,
  runProcess,
  stopProcess,
  stopProcessWebService,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  GameEntry,
  ResolvedProcess,
  RunningToolSnapshot,
  ToolEntry,
} from "../../api/types.js";
import type { ToolUpdateProgressState } from "../../hooks/useToolUpdateRunner.js";
import { ToolAvatar } from "../../lib/icons.js";
import {
  configStore,
  openWebuiForTool,
  useConfigSelector,
} from "../../store/index.js";
import {
  useContextMenu,
  type ContextMenuContextValue,
  type ContextMenuItem,
} from "../common/ContextMenu.js";
import { useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, GabCollapsible } from "../ui/index.js";
import {
  formatVersionDisplay,
  formatVersionLabel,
  isNewerVersion,
  normalizeDirPath,
} from "./toolsConstants.js";
import { ToolUpdateActionButton } from "./ToolUpdateActionButton.js";

export type AdapterSummary = AdapterSummaryItem;

export interface ProcessHeroOriginRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ToolGroupCardProps {
  groupKey?: string;
  tool: ToolEntry;
  processes: ResolvedProcess[];
  game: GameEntry | null;
  adapter?: AdapterSummary | null;
  runningTools: Record<string, RunningToolSnapshot>;
  allProcesses?: ResolvedProcess[];
  isInToolsDir?: boolean;
  defaultExpanded?: boolean;
  collapseAllSignal?: { expanded: boolean; seq: number } | null;
  onSelectProcess: (
    processId: string,
    originRect?: ProcessHeroOriginRect | null
  ) => void;
  onOpenToolSettings: (tool: ToolEntry, processCount: number) => void;
  onCreateProcess: (tool: ToolEntry) => void;
  onCloneProcess: (process: ResolvedProcess) => void;
  onDeleteProcess: (process: ResolvedProcess) => void;
  onDeleteToolGroup: (
    tool: ToolEntry,
    displayName: string,
    processCount: number
  ) => void;
  onOpenWebui?: (processId: string) => void;
  onOpenAdapterEditor?: (adapterId: string) => void;
  onCheckToolUpdate: (tool: ToolEntry) => Promise<void>;
  onExecuteToolUpdate: (tool: ToolEntry) => Promise<void>;
  onCancelToolUpdate?: (tool: ToolEntry) => Promise<void> | void;
  checkingUpdate?: boolean;
  updatingTool?: boolean;
  updateProgress?: ToolUpdateProgressState | null;
}

interface RunningEntry {
  key: string;
  processId: string;
  snapshot: RunningToolSnapshot;
}

const MENU_ICON_CLASS = "h-3.5 w-3.5 shrink-0";

function useOptionalContextMenu(): ContextMenuContextValue | null {
  try {
    return useContextMenu();
  } catch {
    return null;
  }
}

function resolveExecutionMode(
  proc: ResolvedProcess,
  adapter?: AdapterSummary | null
): string {
  return (
    proc.execution_mode_override ||
    proc.effective_execution_mode ||
    adapter?.execution_mode ||
    ""
  )
    .trim()
    .toLowerCase();
}

function formatExecutionMode(mode: string): string {
  if (mode === "cli" || mode === "") return "CLI";
  if (mode === "config_driven") return "配置驱动";
  if (mode === "gui_observe") return "GUI 观测";
  if (mode === "auto") return "自动";
  return mode;
}

function findRunningEntry(
  entries: readonly RunningEntry[],
  processId: string
): RunningEntry | null {
  for (const entry of entries) {
    if (entry.key === processId || entry.processId === processId) return entry;
  }
  return null;
}

function findSiblingRunningName(
  proc: ResolvedProcess,
  entries: readonly RunningEntry[],
  processById: ReadonlyMap<string, ResolvedProcess>
): string | null {
  const ownDir = normalizeDirPath(proc.root_dir);
  if (!ownDir) return null;
  for (const entry of entries) {
    if (entry.key === proc.id || entry.processId === proc.id) continue;
    const snapshot = entry.snapshot;
    if (String(snapshot.run_kind ?? "").toLowerCase() === "service") continue;
    const other = processById.get(entry.key) ?? processById.get(entry.processId);
    const otherDir = normalizeDirPath(other?.root_dir ?? "");
    if (!otherDir || otherDir !== ownDir) continue;
    return snapshot.tool_name || other?.name || other?.tool_name || entry.processId;
  }
  return null;
}

/**
 * Tool-tier card (ToolEntry -> child ProcessConfig rows).
 * Supports 0-process tools with a lightweight inline empty state.
 */
export function ToolGroupCard({
  groupKey,
  tool,
  processes,
  game,
  adapter,
  runningTools,
  allProcesses = [],
  collapseAllSignal,
  onSelectProcess,
  onOpenToolSettings,
  onCreateProcess,
  onCloneProcess,
  onDeleteProcess,
  onDeleteToolGroup,
  onOpenWebui,
  onOpenAdapterEditor,
  onCheckToolUpdate,
  onExecuteToolUpdate,
  onCancelToolUpdate,
  checkingUpdate = false,
  updatingTool = false,
  updateProgress,
}: ToolGroupCardProps) {
  const toast = useToast();
  const contextMenu = useOptionalContextMenu();
  const iconRevision = useConfigSelector(
    (s) => s.toolIconRevisions[tool.id] ?? s.globalToolIconRevision
  );

  const [expanded, setExpanded] = useState(true);
  const lastCollapseSeqRef = useRef(collapseAllSignal?.seq ?? 0);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [launchingGui, setLaunchingGui] = useState(false);

  useEffect(() => {
    if (!collapseAllSignal) return;
    if (collapseAllSignal.seq === lastCollapseSeqRef.current) return;
    lastCollapseSeqRef.current = collapseAllSignal.seq;
    setExpanded(collapseAllSignal.expanded);
  }, [collapseAllSignal]);

  const toolName = (tool.name || tool.id || "未命名工具").trim();
  const adapterId =
    (adapter?.adapter_id || tool.adapter_id || "generic").trim() || "generic";
  const adapterName = (adapter?.name || "").trim() || adapterId;
  const rootDirBound = Boolean((tool.root_dir ?? "").trim());

  const updateInfo = tool.update ?? {};
  const localVersion = formatVersionDisplay(updateInfo.current_version);
  const latestVersion = formatVersionLabel(updateInfo.latest_version);
  const hasUpdate = isNewerVersion(
    updateInfo.current_version,
    updateInfo.latest_version
  );
  const localVersionText = localVersion || "未知";

  const updateActive = updatingTool || updateProgress?.active === true;
  const updatePercent = updateProgress ? Math.round(updateProgress.percent) : 0;

  const runningEntries = useMemo<RunningEntry[]>(() => {
    const entries: RunningEntry[] = [];
    for (const [key, snapshot] of Object.entries(runningTools ?? {})) {
      if (!snapshot) continue;
      entries.push({
        key,
        processId: snapshot.tool_id || key,
        snapshot,
      });
    }
    return entries;
  }, [runningTools]);

  const processById = useMemo(() => {
    const map = new Map<string, ResolvedProcess>();
    for (const item of allProcesses) map.set(item.id, item);
    for (const item of processes) map.set(item.id, item);
    return map;
  }, [allProcesses, processes]);

  const setProcessBusy = useCallback((processId: string, busy: boolean) => {
    setBusyIds((prev) => {
      if (busy) {
        if (prev[processId]) return prev;
        return { ...prev, [processId]: true };
      }
      if (!prev[processId]) return prev;
      const next = { ...prev };
      delete next[processId];
      return next;
    });
  }, []);

  const openWebui = useCallback(
    (processId: string) => {
      if (onOpenWebui) {
        onOpenWebui(processId);
      } else {
        openWebuiForTool(processId);
      }
    },
    [onOpenWebui]
  );

  const hasLaunchableExec = Boolean(
    (tool.gui_exec_path || "").trim() || (tool.cli_exec_path || "").trim()
  );

  const hasWebUi = useMemo(() => {
    if ((tool.web_ui_url || "").trim()) return true;
    const toolEntry = findRunningEntry(runningEntries, tool.id);
    if (String(toolEntry?.snapshot?.run_kind ?? "").toLowerCase() === "service") {
      return true;
    }
    return processes.some((proc) => {
      const entry = findRunningEntry(runningEntries, proc.id);
      return (
        String(entry?.snapshot?.run_kind ?? "").toLowerCase() === "service"
      );
    });
  }, [processes, runningEntries, tool.id, tool.web_ui_url]);

  const handleLaunchGui = useCallback(async () => {
    if (launchingGui || !hasLaunchableExec) return;
    setLaunchingGui(true);
    try {
      // Client launch invokes the native entry with NO extra args (args="").
      const response = await launchToolGui(tool.id);
      if (response.success === false || response.error) {
        toast.push({
          tone: "error",
          title: "启动客户端失败",
          description:
            response.error || response.message || "无法启动原版客户端",
        });
        return;
      }
      toast.push({
        tone: "success",
        title: "已启动原版客户端",
        description: response.message || `已无参启动「${toolName}」客户端`,
      });
      await configStore.refreshConfig({ force: true });
    } catch (err: unknown) {
      toast.push({
        tone: "error",
        title: "启动客户端失败",
        description: describeError(err, "无法启动原版客户端"),
      });
    } finally {
      setLaunchingGui(false);
    }
  }, [hasLaunchableExec, launchingGui, toast, tool.id, toolName]);

  const handleRunProcess = useCallback(
    async (proc: ResolvedProcess) => {
      const procName = (proc.name || proc.id || "未命名流程").trim();
      if (busyIds[proc.id]) return;
      setProcessBusy(proc.id, true);
      try {
        const response = await runProcess(proc.id, {
          override_args: "",
          use_gui: false,
          force_override_args: false,
        });
        if (response.success === false || response.error) {
          toast.push({
            tone: "error",
            title: "启动流程失败",
            description: response.error || response.message || "无法启动流程",
          });
          return;
        }
        toast.push({
          tone: "success",
          title: "流程已启动",
          description: response.message || `已启动「${procName}」`,
        });
        await configStore.refreshConfig({ force: true });
      } catch (err: unknown) {
        toast.push({
          tone: "error",
          title: "启动流程失败",
          description: describeError(err, "无法启动流程"),
        });
      } finally {
        setProcessBusy(proc.id, false);
      }
    },
    [busyIds, setProcessBusy, toast]
  );

  const handleStopProcess = useCallback(
    async (proc: ResolvedProcess) => {
      const procName = (proc.name || proc.id || "未命名流程").trim();
      if (busyIds[proc.id]) return;
      setProcessBusy(proc.id, true);
      try {
        const response = await stopProcess(proc.id);
        if (response.success === false || response.error) {
          toast.push({
            tone: "error",
            title: "停止流程失败",
            description: response.error || response.message || "无法停止流程",
          });
          return;
        }
        toast.push({
          tone: "success",
          title: "流程已停止",
          description: response.message || `已停止「${procName}」`,
        });
        await configStore.refreshConfig({ force: true });
      } catch (err: unknown) {
        toast.push({
          tone: "error",
          title: "停止流程失败",
          description: describeError(err, "无法停止流程"),
        });
      } finally {
        setProcessBusy(proc.id, false);
      }
    },
    [busyIds, setProcessBusy, toast]
  );

  const handleStopWebService = useCallback(
    async (proc: ResolvedProcess) => {
      const procName = (proc.name || proc.id || "未命名流程").trim();
      if (busyIds[proc.id]) return;
      setProcessBusy(proc.id, true);
      try {
        const response = await stopProcessWebService(proc.id);
        if (response.success === false || response.error) {
          toast.push({
            tone: "error",
            title: "停止 Web 服务失败",
            description:
              response.error || response.message || "无法停止 Web 服务",
          });
          return;
        }
        toast.push({
          tone: "success",
          title: "已停止 Web 服务",
          description: response.message || `已停止「${procName}」Web 服务`,
        });
        await configStore.refreshConfig({ force: true });
      } catch (err: unknown) {
        toast.push({
          tone: "error",
          title: "停止 Web 服务失败",
          description: describeError(err, "无法停止 Web 服务"),
        });
      } finally {
        setProcessBusy(proc.id, false);
      }
    },
    [busyIds, setProcessBusy, toast]
  );

  const handleCheckUpdate = useCallback(() => {
    if (checkingUpdate || updateActive) return;
    void Promise.resolve(onCheckToolUpdate(tool)).catch(() => undefined);
  }, [checkingUpdate, onCheckToolUpdate, tool, updateActive]);

  const handleExecuteUpdate = useCallback(() => {
    if (checkingUpdate || updateActive) return;
    void Promise.resolve(onExecuteToolUpdate(tool)).catch(() => undefined);
  }, [checkingUpdate, onExecuteToolUpdate, tool, updateActive]);

  const handleCancelUpdate = useCallback(() => {
    if (!updateActive || !onCancelToolUpdate) return;
    void Promise.resolve(onCancelToolUpdate(tool)).catch(() => undefined);
  }, [onCancelToolUpdate, tool, updateActive]);

  const handleGroupContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (!contextMenu) return;
      event.preventDefault();
      event.stopPropagation();
      const items: ContextMenuItem[] = [
        {
          id: "tool-group-new-process",
          label: "添加流程",
          icon: <Plus className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => onCreateProcess(tool),
        },
        {
          id: "tool-group-settings",
          label: "工具设置",
          icon: <Settings2 className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => onOpenToolSettings(tool, processes.length),
        },
        {
          id: "tool-group-launch-gui",
          label: "无参启动原版 GUI",
          icon: <Monitor className={MENU_ICON_CLASS} aria-hidden="true" />,
          disabled: launchingGui || !hasLaunchableExec,
          onSelect: () => void handleLaunchGui(),
        },
        ...(hasWebUi
          ? [
              {
                id: "tool-group-open-webui",
                label: "打开 WebUI",
                icon: <Globe className={MENU_ICON_CLASS} aria-hidden="true" />,
                onSelect: () => openWebui(tool.id),
              },
            ]
          : []),
        updateActive
          ? {
              id: "tool-group-update",
              label: updateProgress?.isCancelling
                ? "正在中止更新…"
                : updateProgress?.cancellable === false
                  ? "正在覆盖安装…"
                  : `中止更新 (${updatePercent}%)`,
              icon: <Pause className={MENU_ICON_CLASS} aria-hidden="true" />,
              danger: updateProgress?.cancellable !== false && !updateProgress?.isCancelling,
              disabled:
                !onCancelToolUpdate ||
                updateProgress?.isCancelling === true ||
                updateProgress?.cancellable === false,
              onSelect: handleCancelUpdate,
            }
          : {
              id: "tool-group-update",
              label: hasUpdate ? `更新本体 (${latestVersion})` : "检测更新",
              icon: <RefreshCw className={MENU_ICON_CLASS} aria-hidden="true" />,
              disabled: checkingUpdate || updateActive,
              onSelect: () =>
                hasUpdate ? handleExecuteUpdate() : handleCheckUpdate(),
            },
        { id: "tool-group-divider", type: "divider" },
        {
          id: "tool-group-delete",
          label: "删除工具",
          icon: <Trash2 className={MENU_ICON_CLASS} aria-hidden="true" />,
          danger: true,
          disabled: updateActive,
          onSelect: () => onDeleteToolGroup(tool, toolName, processes.length),
        },
      ];
      contextMenu.openMenu(event, items, {
        key: "tool-group",
        targetId: tool.id,
        title: toolName,
        subtitle: `${adapterId} · ${processes.length} 个流程`,
      });
    },
    [
      adapterId,
      checkingUpdate,
      contextMenu,
      handleCancelUpdate,
      handleCheckUpdate,
      handleExecuteUpdate,
      handleLaunchGui,
      hasLaunchableExec,
      hasUpdate,
      hasWebUi,
      latestVersion,
      launchingGui,
      onCancelToolUpdate,
      onCreateProcess,
      onDeleteToolGroup,
      onOpenToolSettings,
      openWebui,
      processes.length,
      tool,
      toolName,
      updateActive,
      updatePercent,
      updateProgress?.cancellable,
      updateProgress?.isCancelling,
    ]
  );

  const handleProcessContextMenu = useCallback(
    (
      event: ReactMouseEvent<HTMLElement>,
      proc: ResolvedProcess,
      isRunning: boolean,
      isService: boolean,
      siblingMutexActive: boolean
    ) => {
      if (!contextMenu) return;
      event.preventDefault();
      event.stopPropagation();
      const procName = (proc.name || proc.id || "未命名流程").trim();
      const busy = Boolean(busyIds[proc.id]);
      const items: ContextMenuItem[] = [
        isRunning
          ? isService
            ? {
                id: "proc-stop-web",
                label: "停止 Web 服务",
                icon: <Square className={MENU_ICON_CLASS} aria-hidden="true" />,
                danger: true,
                disabled: busy,
                onSelect: () => void handleStopWebService(proc),
              }
            : {
                id: "proc-stop",
                label: "停止运行",
                icon: <Square className={MENU_ICON_CLASS} aria-hidden="true" />,
                danger: true,
                disabled: busy,
                onSelect: () => void handleStopProcess(proc),
              }
          : {
              id: "proc-run",
              label: "运行此流程",
              icon: <Play className={MENU_ICON_CLASS} aria-hidden="true" />,
              disabled: busy || siblingMutexActive,
              onSelect: () => void handleRunProcess(proc),
            },
        ...(isService
          ? [
              {
                id: "proc-open-webui",
                label: "打开 WebUI",
                icon: <Globe className={MENU_ICON_CLASS} aria-hidden="true" />,
                onSelect: () => openWebui(proc.id),
              },
            ]
          : []),
        {
          id: "proc-configure",
          label: "配置流程详情",
          icon: <Settings2 className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => onSelectProcess(proc.id),
        },
        {
          id: "proc-clone",
          label: "克隆流程",
          icon: <Copy className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => onCloneProcess(proc),
        },
        { id: "proc-divider", type: "divider" },
        {
          id: "proc-delete",
          label: "删除流程",
          icon: <Trash2 className={MENU_ICON_CLASS} aria-hidden="true" />,
          danger: true,
          disabled: isRunning,
          onSelect: () => onDeleteProcess(proc),
        },
      ];
      contextMenu.openMenu(event, items, {
        key: "process",
        targetId: proc.id,
        title: procName,
        subtitle: isRunning
          ? isService
            ? "Web 服务运行中"
            : "运行中"
          : formatExecutionMode(resolveExecutionMode(proc, adapter)),
      });
    },
    [
      adapter,
      busyIds,
      contextMenu,
      handleRunProcess,
      handleStopProcess,
      handleStopWebService,
      onCloneProcess,
      onDeleteProcess,
      onSelectProcess,
      openWebui,
    ]
  );

  const headerMeta = (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ink-muted">
      {onOpenAdapterEditor ? (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onOpenAdapterEditor(adapterId);
          }}
          title={`适配器：${adapterName}`}
          className="gab-focus-text cursor-pointer rounded-opt-sm font-mono text-[11px] focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]"
        >
          {adapterId}
        </button>
      ) : (
        <span className="font-mono text-[11px]" title={`适配器：${adapterName}`}>
          {adapterId}
        </span>
      )}
      <span aria-hidden="true">·</span>
      <span
        className="optical-tabular font-mono text-[11px]"
        title="本地版本"
      >
        {localVersionText}
      </span>
      {!rootDirBound ? (
        <>
          <span aria-hidden="true">·</span>
          <span title="未绑定根目录">未绑定</span>
        </>
      ) : null}
      <span aria-hidden="true">·</span>
      <span className="optical-tabular">{`${processes.length} 个流程`}</span>
      {updateActive ? (
        <GabBadge
          tone="running"
          size="sm"
          mono
          title={updateProgress?.message || `正在更新工具本体 (${updatePercent}%)`}
        >
          {updateProgress?.isCancelling
            ? "正在中止…"
            : updateProgress?.status === "extracting"
              ? "安装中…"
              : updateProgress?.status === "preparing"
                ? "准备更新…"
                : `更新中 ${updatePercent}%`}
        </GabBadge>
      ) : hasUpdate ? (
        <GabBadge
          tone="warning"
          size="sm"
          mono
          title={`发现新版本 ${latestVersion}`}
        >
          {`有新版 ${latestVersion}`}
        </GabBadge>
      ) : null}
    </span>
  );

  const headerActions = (
    <>
      <ToolUpdateActionButton
        hasUpdate={hasUpdate}
        latestVersion={latestVersion}
        checkingUpdate={checkingUpdate}
        updating={updateActive}
        progress={updateProgress}
        onCheckUpdate={handleCheckUpdate}
        onExecuteUpdate={handleExecuteUpdate}
        onCancelUpdate={onCancelToolUpdate ? handleCancelUpdate : undefined}
      />

      <GabButton
        size="sm"
        variant="ghost"
        iconOnly
        onClick={() => onCreateProcess(tool)}
        title="添加流程"
        aria-label="添加流程"
      >
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
      </GabButton>

      <GabButton
        size="sm"
        variant="ghost"
        iconOnly
        onClick={() => onOpenToolSettings(tool, processes.length)}
        title="工具设置"
        aria-label="工具设置"
      >
        <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
      </GabButton>

      <GabButton
        size="sm"
        variant="ghost"
        iconOnly
        onClick={() => void handleLaunchGui()}
        disabled={launchingGui || !hasLaunchableExec}
        aria-busy={launchingGui || undefined}
        title={
          hasLaunchableExec
            ? "无参启动原版 GUI 客户端"
            : "请先在工具设置中填写 GUI 或 CLI 程序路径"
        }
        aria-label="原版 GUI"
      >
        {launchingGui ? (
          <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </GabButton>

      {hasWebUi ? (
        <GabButton
          size="sm"
          variant="ghost"
          iconOnly
          onClick={() => openWebui(tool.id)}
          title="打开工具 WebUI"
          aria-label="打开 WebUI"
        >
          <Globe className="h-3.5 w-3.5" aria-hidden="true" />
        </GabButton>
      ) : null}

      <GabButton
        size="sm"
        variant="ghost"
        iconOnly
        onClick={() => onDeleteToolGroup(tool, toolName, processes.length)}
        disabled={updateActive}
        title="删除工具"
        aria-label={`删除工具 ${toolName}`}
        className="hover:text-status-danger"
      >
        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
      </GabButton>
    </>
  );

  const hasRunningProcess = useMemo(
    () => processes.some((proc) => Boolean(findRunningEntry(runningEntries, proc.id))),
    [processes, runningEntries]
  );

  const heroAnchorRef = useRef<HTMLSpanElement | null>(null);
  const selectProcessWithAnchor = useCallback(
    (processId: string) => {
      const rect = heroAnchorRef.current?.getBoundingClientRect();
      const origin: ProcessHeroOriginRect | null =
        rect && rect.width > 0 && rect.height > 0
          ? {
              left: rect.left,
              top: rect.top,
              width: rect.width,
              height: rect.height,
            }
          : null;
      onSelectProcess(processId, origin);
    },
    [onSelectProcess]
  );

  return (
    <article
      className="relative min-w-0"
      data-tool-group={groupKey ?? tool.id}
      data-tool-id={tool.id}
      aria-label={`工具 ${toolName}${game?.name ? ` · ${game.name}` : ""}`}
      onContextMenu={handleGroupContextMenu}
    >
      <GabCollapsible
        surface="plain"
        open={expanded}
        onOpenChange={setExpanded}
        running={hasRunningProcess}
        title={
          <span
            ref={heroAnchorRef}
            className="flex min-w-0 items-center gap-2"
          >
            <ToolAvatar tool={tool} size={28} revision={iconRevision} />
            <span className="truncate">{toolName}</span>
          </span>
        }
        meta={headerMeta}
        actions={headerActions}
        bodyClassName="pt-2.5"
        className="min-w-0"
      >
        <div className="pb-1">
          {processes.length === 0 ? (
            <div className="gab-panel flex flex-wrap items-center justify-between gap-2 rounded-opt-lg px-3.5 py-3">
              <p className="gab-type-meta text-ink-muted">
                暂无流程预设，添加流程开始编排
              </p>
              <GabButton
                size="sm"
                variant="tonal"
                onClick={() => onCreateProcess(tool)}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                添加流程
              </GabButton>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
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
                  ? isService
                    ? "Web 服务运行中"
                    : "运行中"
                  : isError
                    ? lastStatus === "failed"
                      ? "上次运行失败"
                      : "上次运行异常"
                    : "空闲";
                const siblingRunningName = findSiblingRunningName(
                  proc,
                  runningEntries,
                  processById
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
                const hasWebUrl = Boolean((proc.web_ui_url ?? "").trim());
                const showWebButton =
                  isRunning &&
                  (hasWebUrl || adapter?.web_enabled === true || isService);

                const metaParts: string[] = [executionModeLabel];
                if (isService) metaParts.push("Web 服务");
                if (presetActive) metaParts.push(presetLabel);
                if (watchdogEnabled) metaParts.push("看门狗");
                if (policyOverride) metaParts.push("独立启停");
                if (windowOverride) metaParts.push("独立窗口");

                return (
                  <div
                    key={proc.id}
                    role="button"
                    tabIndex={0}
                    data-process-id={proc.id}
                    onClick={() => selectProcessWithAnchor(proc.id)}
                    onContextMenu={(event) =>
                      handleProcessContextMenu(
                        event,
                        proc,
                        isRunning,
                        isService,
                        siblingMutexActive
                      )
                    }
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      if (
                        event.target instanceof HTMLElement &&
                        event.target.closest("button")
                      ) {
                        return;
                      }
                      event.preventDefault();
                      selectProcessWithAnchor(proc.id);
                    }}
                    className={[
                      "gab-panel optical-prism prism-hover flex cursor-pointer flex-wrap items-center justify-between gap-2.5 rounded-opt-lg px-3.5 py-2.5 focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)]",
                      isRunning ? "prism-active gab-running-prism" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                  >
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`}
                        title={statusLabel}
                        aria-hidden="true"
                      />
                      <span className="sr-only">{statusLabel}</span>
                      <span className="gab-type-card min-w-0 max-w-full truncate text-ink-primary">
                        {procName}
                      </span>

                      <span className="gab-type-meta min-w-0 truncate text-ink-muted">
                        {metaParts.join(" · ")}
                      </span>

                      {isRunning ? (
                        <GabBadge tone="running" size="sm" dot>
                          {isService ? "Web 服务运行中" : "运行中"}
                        </GabBadge>
                      ) : isError ? (
                        <GabBadge tone="danger" size="sm">
                          {lastStatus === "failed" ? "失败" : "异常"}
                        </GabBadge>
                      ) : null}

                      {siblingRunningName ? (
                        <GabBadge
                          tone="warning"
                          size="sm"
                          title={`同目录互斥：${siblingRunningName} 正在运行`}
                        >
                          {`同目录互斥: ${siblingRunningName} 运行中`}
                        </GabBadge>
                      ) : null}
                    </div>

                    <div
                      className="flex shrink-0 flex-wrap items-center justify-end gap-1"
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      {isRunning ? (
                        isService ? (
                          <GabButton
                            size="sm"
                            variant="danger"
                            iconOnly
                            onClick={() => void handleStopWebService(proc)}
                            disabled={busy}
                            title="停止 WebUI 服务进程"
                            aria-label="停止服务"
                          >
                            <Square className="h-3.5 w-3.5" aria-hidden="true" />
                          </GabButton>
                        ) : (
                          <GabButton
                            size="sm"
                            variant="danger"
                            iconOnly
                            onClick={() => void handleStopProcess(proc)}
                            disabled={busy}
                            title="停止运行"
                            aria-label="停止"
                          >
                            <Square className="h-3.5 w-3.5" aria-hidden="true" />
                          </GabButton>
                        )
                      ) : (
                        <GabButton
                          size="sm"
                          variant="ghost"
                          iconOnly
                          onClick={() => void handleRunProcess(proc)}
                          disabled={siblingMutexActive || busy}
                          title={
                            siblingMutexActive
                              ? `同目录流程「${siblingRunningName}」运行中，暂不可并发`
                              : "运行该流程"
                          }
                          aria-label="运行"
                        >
                          <Play className="h-3.5 w-3.5" aria-hidden="true" />
                        </GabButton>
                      )}

                      {showWebButton ? (
                        <GabButton
                          size="sm"
                          variant="ghost"
                          iconOnly
                          onClick={() => openWebui(proc.id)}
                          title="打开 WebUI 接管面板"
                          aria-label="WebUI"
                        >
                          <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                        </GabButton>
                      ) : null}

                      <GabButton
                        size="sm"
                        variant="ghost"
                        iconOnly
                        onClick={() => selectProcessWithAnchor(proc.id)}
                        title="配置流程"
                        aria-label="配置"
                      >
                        <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </GabButton>

                      <GabButton
                        size="sm"
                        variant="ghost"
                        iconOnly
                        onClick={() => onCloneProcess(proc)}
                        title="克隆流程"
                        aria-label={`克隆流程 ${procName}`}
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      </GabButton>

                      <GabButton
                        size="sm"
                        variant="ghost"
                        iconOnly
                        onClick={() => onDeleteProcess(proc)}
                        title="删除流程"
                        aria-label={`删除流程 ${procName}`}
                        className="hover:text-status-danger"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </GabButton>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </GabCollapsible>
    </article>
  );
}

export default ToolGroupCard;
