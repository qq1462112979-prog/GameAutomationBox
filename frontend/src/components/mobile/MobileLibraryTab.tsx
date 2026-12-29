import { useCallback, useMemo, useState } from "react";
import { Lock, Play, Square, TerminalSquare } from "lucide-react";
import {
  runProcess,
  stopProcess,
  stopProcessWebService,
} from "../../api/client.js";
import type {
  ResolvedProcess,
  RunningToolSnapshot,
} from "../../api/types.js";
import { ToolAvatar } from "../../lib/icons.js";
import {
  configStore,
  runtimeStore,
  useConfigSelector,
  useLogs,
  useResolvedProcesses,
  useToolStates,
  useTools,
} from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import {
  GabBadge,
  GabButton,
} from "../ui/index.js";
import { normalizeDirPath } from "../tools/toolsConstants.js";
import type { MobileMonitorSubTab, MobileTab } from "./MobileApp.js";
import { MobileSectionHeader } from "./MobileSectionHeader.js";

export interface MobileLibraryTabProps {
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

interface RunningEntry {
  key: string;
  processId: string;
  snapshot: RunningToolSnapshot;
}

/**
 * Flat mobile process library: every `ProcessConfig` in one list with its parent
 * tool's real icon, primary run/stop action, and terminal jump.
 */
export function MobileLibraryTab({
  isOffline = false,
  onJumpMonitor,
}: MobileLibraryTabProps) {
  const toast = useToast();
  const confirm = useConfirm();

  const notifyOffline = useCallback(() => {
    toast.info(OFFLINE_TOAST_TITLE, "连接主机后可执行此操作");
  }, [toast]);

  const toolEntries = useTools();
  const resolvedProcesses = useResolvedProcesses();
  const toolStates = useToolStates();
  const logs = useLogs();
  const toolIconRevs = useConfigSelector((s) => s.toolIconRevisions);
  const globalToolIconRev = useConfigSelector((s) => s.globalToolIconRevision);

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
    ) => {
      setBusyMap((prev) => (prev[busyKey] ? prev : { ...prev, [busyKey]: true }));
      try {
        const res = await fn();
        if (res && res.success === false) {
          toast.error(errTitle, res.error || res.message || detail || "操作未完成");
        } else {
          toast.success(okTitle, (res && res.message) || detail);
        }
        await refreshAll();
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

  const toolEntryMap = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const tool of toolEntries) {
      map.set(tool.id, { id: tool.id, name: tool.name || tool.id });
    }
    return map;
  }, [toolEntries]);

  const processById = useMemo(() => {
    const map = new Map<string, ResolvedProcess>();
    for (const proc of resolvedProcesses) map.set(proc.id, proc);
    return map;
  }, [resolvedProcesses]);

  const runningEntries = useMemo<RunningEntry[]>(() => {
    const entries: RunningEntry[] = [];
    for (const [key, snapshot] of Object.entries(toolStates)) {
      if (!snapshot) continue;
      entries.push({ key, processId: snapshot.tool_id || key, snapshot });
    }
    return entries;
  }, [toolStates]);

  const findRunning = useCallback(
    (processId: string): RunningEntry | null =>
      runningEntries.find(
        (entry) => entry.key === processId || entry.processId === processId,
      ) ?? null,
    [runningEntries],
  );

  const findConflict = useCallback(
    (proc: ResolvedProcess): string | null => {
      const ownDir = normalizeDirPath(proc.root_dir);
      if (!ownDir) return null;
      for (const entry of runningEntries) {
        if (entry.key === proc.id || entry.processId === proc.id) continue;
        if (String(entry.snapshot.run_kind ?? "").toLowerCase() === "service") continue;
        const other =
          processById.get(entry.key) ?? processById.get(entry.processId);
        const otherDir = normalizeDirPath(other?.root_dir ?? "");
        if (!otherDir || otherDir !== ownDir) continue;
        return (
          entry.snapshot.tool_name ||
          other?.name ||
          other?.tool_name ||
          entry.processId
        );
      }
      return null;
    },
    [runningEntries, processById],
  );

  const hasLogsFor = useCallback(
    (proc: ResolvedProcess): boolean => {
      const name = proc.name || proc.id;
      return logs.some(
        (entry) =>
          entry.toolId === proc.id ||
          entry.toolId === proc.tool_id ||
          (entry.source && (entry.source === name || entry.source === proc.tool_name)) ||
          entry.text.includes(`[${name}]`),
      );
    },
    [logs],
  );

  const handleRunProcess = async (proc: ResolvedProcess) => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    await runAction(
      `proc:${proc.id}`,
      () => runProcess(proc.id),
      "已启动任务",
      "启动任务失败",
      proc.name || proc.id,
    );
  };

  const handleStopProcess = async (
    proc: ResolvedProcess,
    isService: boolean,
  ) => {
    if (isOffline) {
      notifyOffline();
      return;
    }
    const name = proc.name || proc.id;
    const ok = await confirm({
      title: isService ? "停止常驻服务" : "停止流程",
      description: `确定要停止「${name}」吗？`,
      confirmLabel: "停止",
      tone: "danger",
    });
    if (!ok) return;
    await runAction(
      `proc:${proc.id}`,
      () =>
        isService
          ? stopProcessWebService(proc.id)
          : stopProcess(proc.id, true),
      isService ? "已停止 Web 服务" : "已停止任务",
      "停止失败",
      name,
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="mobile-library-tab">
      <MobileSectionHeader
        title="01 / 全部流程"
        actions={
          <GabBadge size="sm" mono>
            {resolvedProcesses.length} 个流程
          </GabBadge>
        }
      />

      {resolvedProcesses.length === 0 ? (
        <div className="gab-card rounded-opt-lg px-3 py-8 text-center text-xs text-ink-muted">
          尚未配置流程预设
        </div>
      ) : (
        <div className="space-y-2" data-testid="mobile-process-list">
          {resolvedProcesses.map((proc) => {
            const running = findRunning(proc.id);
            const isRunning = Boolean(running);
            const isService =
              String(running?.snapshot.run_kind ?? "").toLowerCase() === "service";
            const conflict = isRunning ? null : findConflict(proc);
            const parentTool =
              toolEntryMap.get(proc.tool_id) ?? { id: proc.id, name: proc.name };
            const revision =
              toolIconRevs[parentTool.id] ?? globalToolIconRev;
            const procName = proc.name || proc.id;
            const toolLabel =
              parentTool.name || proc.tool_name || proc.id || "未归类工具";
            const gameLabel = proc.game_name || "";
            const metaParts = [
              toolLabel,
              gameLabel && gameLabel !== toolLabel ? gameLabel : "",
            ].filter(Boolean);
            const subtitle = metaParts.join(" · ");
            const showTerminal = isRunning || hasLogsFor(proc);
            return (
              <div
                key={proc.id}
                className={[
                  "gab-panel optical-prism prism-hover flex items-center gap-3 rounded-opt-lg px-4 py-3",
                  isRunning ? "prism-active gab-running-prism" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                data-testid={`mobile-process-row-${proc.id}`}
              >
                <ToolAvatar
                  tool={parentTool}
                  size={28}
                  revision={revision}
                  className="shrink-0"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span
                      className="gab-type-card min-w-0 truncate text-ink-primary"
                      title={procName}
                    >
                      {procName}
                    </span>
                    {isRunning ? (
                      <GabBadge
                        size="sm"
                        mono
                        dot
                        tone={isService ? "running" : "success"}
                      >
                        {isService ? "常驻服务" : "运行中"}
                      </GabBadge>
                    ) : null}
                  </div>
                  <div
                    className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 gab-type-meta text-ink-secondary"
                    title={subtitle}
                  >
                    <span className="min-w-0 truncate">{subtitle}</span>
                    {conflict ? (
                      <span
                        className="inline-flex min-w-0 items-center gap-1 text-status-warning"
                        data-testid={`mobile-process-conflict-${proc.id}`}
                      >
                        <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 truncate">
                          同目录运行中：{conflict}
                        </span>
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {showTerminal ? (
                    <GabButton
                      variant="ghost"
                      size="sm"
                      iconOnly
                      onClick={() => onJumpMonitor("terminal", proc.id)}
                      aria-label="终端"
                      title="查看终端"
                    >
                      <TerminalSquare className="h-3.5 w-3.5" aria-hidden="true" />
                    </GabButton>
                  ) : null}
                  {isRunning ? (
                    <GabButton
                      variant="danger"
                      size="sm"
                      disabled={isOffline || isBusy(`proc:${proc.id}`)}
                      onClick={() => void handleStopProcess(proc, isService)}
                    >
                      <Square className="h-3 w-3" aria-hidden="true" />
                      停止
                    </GabButton>
                  ) : (
                    <GabButton
                      variant="primary"
                      size="sm"
                      disabled={
                        isOffline ||
                        Boolean(conflict) ||
                        isBusy(`proc:${proc.id}`)
                      }
                      title={
                        conflict
                          ? `同目录运行中：${conflict}`
                          : `运行 ${procName}`
                      }
                      onClick={() => void handleRunProcess(proc)}
                    >
                      <Play className="h-3 w-3" aria-hidden="true" />
                      运行
                    </GabButton>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default MobileLibraryTab;
