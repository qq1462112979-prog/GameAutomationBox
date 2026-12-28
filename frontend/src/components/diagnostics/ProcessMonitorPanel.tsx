import { AppWindow, Cpu, Globe, Minus, RefreshCw, Trash2, X } from "lucide-react";
import {
  useCallback,
  useMemo,
  useState,
} from "react";
import {
  killAllGameProcesses,
  killManagedProcess,
  takeoverProcessWeb,
  takeoverProcessWindow,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  GameEntry,
  GameProcessItem,
  ResolvedProcess,
} from "../../api/types.js";
import { GameIcon, type GameIconGame } from "../../lib/icons.js";
import { formatMemoryMb } from "../../lib/logFormat.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import {
  openWebuiForTool,
  runtimeStore,
  useAdapters,
  useConfigSelector,
  useGames,
  useProcessMonitor,
  useResolvedProcesses,
} from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabButton, GabCollapsible } from "../ui/index.js";

export interface ProcessMonitorPanelProps {
  /** Whether this panel is currently visible in the rail (controls shared poller ref-count). */
  isVisible?: boolean;
}

type ProcessGroupKey = "emulators" | "games" | "tools" | "others";
type TakeoverMode = "webui" | "native_window" | "none";
type TakeoverKind = "web" | "window" | null;

const PROCESS_GROUPS: readonly {
  key: ProcessGroupKey;
  label: string;
  dot: string;
}[] = [
  { key: "emulators", label: "模拟器", dot: "bg-status-info" },
  { key: "games", label: "游戏", dot: "bg-status-success" },
  { key: "tools", label: "工具", dot: "bg-status-warning" },
  { key: "others", label: "其他", dot: "bg-ink-subtle" },
];

function isWebServiceRunning(presence: unknown): boolean {
  if (!presence || typeof presence !== "object") return false;
  return (presence as Record<string, unknown>).web_running === true;
}

function resolveTakeoverMode(
  tool: ResolvedProcess | null,
  adapters: readonly AdapterSummaryItem[],
  item: GameProcessItem,
): TakeoverMode {
  if (tool) {
    const aid = tool.adapter_id || "generic";
    const adapter = adapters.find((a) => a.adapter_id === aid) ?? null;
    const declared = String(adapter?.takeover_mode ?? "auto")
      .trim()
      .toLowerCase();
    if (declared === "webui" || declared === "native_window" || declared === "none") {
      return declared;
    }
    if ((tool.web_ui_url ?? "").trim() || adapter?.web_enabled) {
      return "webui";
    }
    if ((tool.gui_exec_path ?? "").trim() || (tool.cli_exec_path ?? "").trim()) {
      return "native_window";
    }
  }
  if (item.role === "web_service") return "webui";
  if (item.role === "gui") return "native_window";
  return "none";
}

function resolveTakeoverKind(
  mode: TakeoverMode,
  item: GameProcessItem,
  ports: readonly number[],
): TakeoverKind {
  if (mode === "webui" && (item.role === "web_service" || ports.length > 0)) {
    return "web";
  }
  if (mode === "native_window" || (mode !== "none" && item.role === "gui")) {
    return "window";
  }
  return null;
}

function resolveGameForProcess(
  item: GameProcessItem,
  games: readonly GameEntry[],
): GameIconGame | null {
  if (games.length === 0) return null;
  const label = (item.display_name || item.name || "").trim().toLowerCase();
  const rawName = (item.name || "").trim().toLowerCase();
  const packageName = (item.android_package || "").trim().toLowerCase();
  for (const game of games) {
    const gameName = (game.name || "").trim().toLowerCase();
    const gamePackage = (game.android_package || "").trim().toLowerCase();
    if (packageName && gamePackage && gamePackage === packageName) return game;
    if (gameName && (label.includes(gameName) || rawName.includes(gameName))) {
      return game;
    }
    const execBase =
      (game.game_exec_path || "")
        .trim()
        .split(/[\\/]/)
        .pop()
        ?.toLowerCase() ?? "";
    if (execBase && rawName && execBase === rawName) return game;
  }
  for (const game of games) {
    const declaredNames = game.game_process_names;
    if (!Array.isArray(declaredNames)) continue;
    for (const candidate of declaredNames) {
      if (
        typeof candidate === "string" &&
        candidate.trim().toLowerCase() === rawName
      ) {
        return game;
      }
    }
  }
  return null;
}

export function ProcessMonitorPanel({
  isVisible = true,
}: ProcessMonitorPanelProps) {
  const toast = useToast();
  const confirm = useConfirm();
  const tools = useResolvedProcesses();
  const games = useGames();
  const adapters = useAdapters();
  const gameIconRevision = useConfigSelector((s) => s.gameIconRevision);

  const [open, setOpen] = useCollapseMemory("process_monitor", true);

  // Single shared ref-counted poller — active only when panel is visible & expanded.
  const {
    data,
    loading,
    refreshing,
    error,
    lastUpdatedAt,
    refreshNow,
  } = useProcessMonitor(isVisible && open);

  const [pendingAction, setPendingAction] = useState<string | null>(null);

  const requestKillProcess = useCallback(
    (item: GameProcessItem, groupLabel: string) => {
      const label = item.display_name || item.name;
      void confirm({
        title: `结束进程 ${label}？`,
        description: `将结束${groupLabel}进程 PID ${item.pid}${item.is_adb ? "（ADB 目标）" : ""}，未保存的进度可能丢失。`,
        confirmLabel: "结束进程",
        tone: "danger",
        onConfirm: async () => {
          try {
            const res = await killManagedProcess(item);
            if (res.success === false) {
              toast.push({
                tone: "error",
                title: "结束进程失败",
                description: res.error || res.message || `${label} · PID ${item.pid}`,
              });
            } else {
              toast.push({
                tone: "success",
                title: "已结束进程",
                description: `${label} · PID ${item.pid}`,
              });
            }
          } catch (err) {
            toast.push({
              tone: "error",
              title: "结束进程失败",
              description: describeError(err, label),
            });
          } finally {
            await Promise.all([refreshNow(true), runtimeStore.refreshRuntime()]);
          }
        },
      });
    },
    [confirm, refreshNow, toast],
  );

  const requestKillAll = useCallback(() => {
    void confirm({
      title: "清理全部残留进程？",
      description:
        "将结束当前由 GAB 管理的全部游戏、模拟器与相关残留进程，未保存的进度可能丢失。",
      confirmLabel: "清理残留",
      tone: "danger",
      onConfirm: async () => {
        try {
          const res = await killAllGameProcesses();
          if (res.success === false) {
            toast.push({
              tone: "error",
              title: "清理残留失败",
              description: res.error || res.message || "操作未完成",
            });
          } else {
            toast.success("已清理残留进程");
          }
        } catch (err) {
          toast.push({
            tone: "error",
            title: "清理残留失败",
            description: describeError(err, "操作未完成"),
          });
        } finally {
          await Promise.all([refreshNow(true), runtimeStore.refreshRuntime()]);
        }
      },
    });
  }, [confirm, refreshNow, toast]);

  const handleWebTakeover = useCallback(
    async (toolId: string) => {
      if (!toolId) return;
      setPendingAction(`web:${toolId}`);
      openWebuiForTool(toolId);
      try {
        const res = await takeoverProcessWeb(toolId, false);
        if (res && res.success === false) {
          toast.push({
            tone: "error",
            title: "WebUI 接管失败",
            description: res.error || res.message || "未能接管目标 Web 服务",
          });
          return;
        }
        toast.push({
          tone: "success",
          title: "已打开 WebUI 接管面板",
          description: res?.message || toolId,
        });
        await Promise.all([runtimeStore.refreshRuntime(), refreshNow(true)]);
      } catch (err) {
        toast.push({
          tone: "error",
          title: "WebUI 接管失败",
          description: describeError(err, "操作未完成"),
        });
      } finally {
        setPendingAction(null);
      }
    },
    [refreshNow, toast],
  );

  const handleWindowTakeover = useCallback(
    async (toolId: string, action: "focus" | "minimize") => {
      if (!toolId) return;
      setPendingAction(`window:${toolId}:${action}`);
      try {
        const res = await takeoverProcessWindow(toolId, action, false);
        if (res && res.success === false) {
          toast.push({
            tone: "error",
            title: action === "focus" ? "唤起窗口失败" : "最小化窗口失败",
            description: res.error || res.message || "原生窗口接管失败",
          });
          return;
        }
        toast.push({
          tone: res && res.found === false ? "info" : "success",
          title:
            action === "focus" ? "已前置唤起客户端窗口" : "已最小化客户端窗口",
          description: res?.message || toolId,
        });
        void refreshNow(true);
      } catch (err) {
        toast.push({
          tone: "error",
          title: action === "focus" ? "唤起窗口失败" : "最小化窗口失败",
          description: describeError(err, "原生窗口接管失败"),
        });
      } finally {
        setPendingAction(null);
      }
    },
    [refreshNow, toast],
  );

  const grouped = useMemo(
    () =>
      PROCESS_GROUPS.map((group) => ({
        ...group,
        items: data[group.key] ?? [],
      })).filter((group) => group.items.length > 0),
    [data],
  );

  const totalRunning = data.summary?.total_running ?? 0;
  const totalMemory = data.summary?.total_memory_mb ?? 0;
  const isInitialLoading = loading && lastUpdatedAt === null;

  return (
    <GabCollapsible
      title="进程监控"
      icon={<Cpu className="h-4 w-4" aria-hidden="true" />}
      ariaLabel="游戏与进程监控"
      surface="plain"
      open={open}
      onOpenChange={setOpen}
      meta={
        <span
          className={`optical-tabular font-mono ${
            totalRunning > 0 ? "text-status-success" : ""
          }`}
        >
          {totalRunning} 运行 · {formatMemoryMb(totalMemory)}
        </span>
      }
      actions={
        <div className="flex items-center gap-0.5">
          <GabButton
            variant="ghost"
            size="sm"
            iconOnly
            onClick={() => {
              void requestKillAll();
            }}
            aria-label="清理残留"
            title="清理全部游戏与模拟器残留进程"
            className="text-ink-muted hover:bg-[var(--gab-status-danger-bg)] hover:text-status-danger"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </GabButton>
          <GabButton
            variant="ghost"
            size="sm"
            iconOnly
            onClick={() => {
              void refreshNow(true);
            }}
            disabled={refreshing}
            aria-label="刷新进程状态"
            title="强制刷新进程状态"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </GabButton>
        </div>
      }
      bodyClassName="pt-1.5"
    >
      <div className="pb-1">
        {error ? (
          <p className="mb-2 text-xs text-status-danger" role="status">
            {error}
          </p>
        ) : null}

        {isInitialLoading ? (
          <div className="space-y-1.5">
            <div className="optical-shimmer h-10 rounded-opt-md" />
            <div className="optical-shimmer h-10 rounded-opt-md" />
          </div>
        ) : grouped.length === 0 ? (
          <div className="py-1">
            <p className="text-xs text-ink-muted">当前未检测到相关进程</p>
          </div>
        ) : (
          <div className="space-y-3">
            {grouped.map((group) => (
              <div key={group.key}>
                <div className="flex items-center justify-between px-1 pb-1.5">
                  <span className="text-xs font-medium text-ink-secondary">
                    {group.label}
                  </span>
                  <span className="optical-tabular font-mono text-xs text-ink-muted tabular-nums">
                    {group.items.length}
                  </span>
                </div>
                <div
                  className="optical-luma-list divide-y divide-divider border-t border-b border-divider"
                  role="list"
                  aria-label={group.label}
                >
                    {group.items.map((item) => {
                      const label = item.display_name || item.name;
                      const ports = item.ports ?? [];
                      const toolId = (item.tool_id ?? "").trim();
                      const presence =
                        toolId && data.tool_presence
                          ? data.tool_presence[toolId]
                          : undefined;
                      const webOnline = isWebServiceRunning(presence);
                      const matchedTool =
                        toolId && group.key === "tools"
                          ? (tools.find((t) => t.id === toolId) ?? null)
                          : null;
                      const takeoverMode =
                        !item.is_adb && toolId && group.key === "tools"
                          ? resolveTakeoverMode(matchedTool, adapters, item)
                          : "none";
                      const takeoverKind =
                        !item.is_adb && toolId && group.key === "tools"
                          ? resolveTakeoverKind(takeoverMode, item, ports)
                          : null;
                      const rawName = (item.name ?? "").trim();
                      const entryLabel = (item.entry_label ?? "").trim();
                      const showName =
                        Boolean(rawName) &&
                        rawName.toLowerCase() !== label.toLowerCase();
                      const showEntry =
                        Boolean(entryLabel) &&
                        entryLabel.toLowerCase() !== rawName.toLowerCase();
                      const gameIcon =
                        group.key === "games"
                          ? (resolveGameForProcess(item, games) ?? {
                              name: label,
                            })
                          : null;

                      return (
                        <div
                          key={`${group.key}-${item.pid}-${item.name}`}
                          className="optical-luma-item flex items-center gap-2 px-1.5 py-2"
                          role="listitem"
                        >
                          {gameIcon ? (
                            <GameIcon
                              game={gameIcon}
                              size={22}
                              revision={gameIconRevision}
                              className="shrink-0"
                            />
                          ) : (
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${group.dot}`}
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <span className="truncate text-[13px] font-medium text-ink-primary">
                                {label}
                              </span>
                              {item.is_adb ? (
                                <span className="gab-badge gab-badge-blue gab-badge-sm shrink-0 font-mono">
                                  ADB
                                </span>
                              ) : null}
                              {webOnline ? (
                                <span className="gab-badge gab-badge-green gab-badge-sm shrink-0">
                                  WebUI 在线
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-xs text-ink-secondary tabular-nums">
                              {showName ? (
                                <span className="truncate">{rawName}</span>
                              ) : null}
                              {showEntry ? (
                                <span className="truncate">{entryLabel}</span>
                              ) : null}
                              {item.is_adb ? (
                                <>
                                  <span className="optical-tabular">
                                    Android PID {item.pid}
                                  </span>
                                  {item.adb_address ? (
                                    <span className="truncate">
                                      ADB {item.adb_address}
                                    </span>
                                  ) : null}
                                </>
                              ) : (
                                <>
                                  <span className="optical-tabular">
                                    PID {item.pid}
                                  </span>
                                  {item.uptime_str ? (
                                    <span className="optical-tabular">
                                      {item.uptime_str}
                                    </span>
                                  ) : null}
                                  <span className="optical-tabular">
                                    {formatMemoryMb(item.memory_mb)}
                                  </span>
                                </>
                              )}
                              {ports.map((port) => (
                                <span
                                  key={port}
                                  className="optical-tabular gab-badge gab-badge-gray gab-badge-sm font-mono"
                                >
                                  :{port}
                                </span>
                              ))}
                            </div>
                          </div>

                          {takeoverKind === "web" ? (
                            <GabButton
                              variant="ghost"
                              size="sm"
                              iconOnly
                              onClick={() => {
                                void handleWebTakeover(toolId);
                              }}
                              disabled={pendingAction === `web:${toolId}`}
                              title="在 GAB WebUI 面板中接管该服务"
                              aria-label={`接管 ${label} WebUI`}
                            >
                              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
                            </GabButton>
                          ) : null}
                          {takeoverKind === "window" ? (
                            <>
                              <GabButton
                                variant="ghost"
                                size="sm"
                                iconOnly
                                onClick={() => {
                                  void handleWindowTakeover(toolId, "focus");
                                }}
                                disabled={
                                  pendingAction === `window:${toolId}:focus`
                                }
                                title="恢复并前置唤起该客户端窗口"
                                aria-label={`唤起 ${label} 窗口`}
                              >
                                <AppWindow className="h-3.5 w-3.5" aria-hidden="true" />
                              </GabButton>
                              <GabButton
                                variant="ghost"
                                size="sm"
                                iconOnly
                                onClick={() => {
                                  void handleWindowTakeover(toolId, "minimize");
                                }}
                                disabled={
                                  pendingAction === `window:${toolId}:minimize`
                                }
                                title="最小化该客户端窗口"
                                aria-label={`最小化 ${label} 窗口`}
                              >
                                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                              </GabButton>
                            </>
                          ) : null}
                          <GabButton
                            variant="ghost"
                            size="sm"
                            iconOnly
                            onClick={() => requestKillProcess(item, group.label)}
                            aria-label={`结束进程 ${label}`}
                            title={`结束进程 ${label}`}
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </GabButton>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
      </div>
    </GabCollapsible>
  );
}

export default ProcessMonitorPanel;
