import { ChevronDown, Cpu, RefreshCw, Trash2, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  ApiError,
  fetchGameProcesses,
  killAllGameProcesses,
  killManagedProcess,
  takeoverToolWeb,
  takeoverToolWindow,
} from "../../api/client.js";
import type {
  GameProcessItem,
  GameProcessesPayload,
  ToolConfigSummary,
} from "../../api/types.js";
import { GameIcon, type GameIconGame } from "../../lib/icons.js";
import { formatMemoryMb } from "../../lib/logFormat.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import { OpticalCollapse } from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import type { ConfirmRequest } from "./DiagnosticsRail.js";

export interface ProcessMonitorPanelProps {
  onRequestConfirm: (request: ConfirmRequest) => void;
}

type ProcessGroupKey = "emulators" | "games" | "tools" | "others";
type TakeoverMode = "webui" | "native_window" | "none";
type TakeoverKind = "web" | "window" | null;

interface ProcessGroupMeta {
  key: ProcessGroupKey;
  label: string;
  dot: string;
}

interface ProcessGameEntry extends GameIconGame {
  game_process_names?: string[];
}

interface AdapterSummaryLike {
  adapter_id: string;
  takeover_mode?: string;
  web_enabled?: boolean;
  web_launch_mode?: string;
}

const PROCESS_GROUPS: readonly ProcessGroupMeta[] = [
  { key: "emulators", label: "模拟器", dot: "bg-status-info" },
  { key: "games", label: "游戏", dot: "bg-status-success" },
  { key: "tools", label: "工具", dot: "bg-status-warning" },
  { key: "others", label: "其他", dot: "bg-ink-subtle" },
];

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.status > 0 ? `${fallback} (${error.status}): ${error.message}` : `${fallback}: ${error.message}`;
  }
  if (error instanceof Error) {
    return `${fallback}: ${error.message}`;
  }
  return fallback;
}

function isWebServiceRunning(presence: unknown): boolean {
  if (!presence || typeof presence !== "object") return false;
  return (presence as Record<string, unknown>).web_running === true;
}

function findAdapterSummary(adapters: unknown, adapterId: string): AdapterSummaryLike | null {
  const aid = adapterId || "generic";
  const candidates: unknown[] = Array.isArray(adapters)
    ? adapters
    : adapters && typeof adapters === "object"
      ? Object.values(adapters as Record<string, unknown>)
      : [];
  for (const raw of candidates) {
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    const id =
      typeof record.adapter_id === "string"
        ? record.adapter_id
        : typeof record.id === "string"
          ? record.id
          : "";
    if (id !== aid) continue;
    return {
      adapter_id: id,
      takeover_mode: typeof record.takeover_mode === "string" ? record.takeover_mode : undefined,
      web_enabled: record.web_enabled === true,
      web_launch_mode: typeof record.web_launch_mode === "string" ? record.web_launch_mode : undefined,
    };
  }
  return null;
}

function resolveTakeoverMode(
  tool: ToolConfigSummary | null,
  adapters: unknown,
  item: GameProcessItem
): TakeoverMode {
  if (tool) {
    const adapter = findAdapterSummary(adapters, tool.adapter_id ?? "generic");
    const declared = String(adapter?.takeover_mode ?? tool.takeover_mode ?? "auto")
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
  ports: readonly number[]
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
  games: readonly ProcessGameEntry[]
): GameIconGame | null {
  if (games.length === 0) return null;
  const label = (item.display_name || item.name || "").trim().toLowerCase();
  const rawName = (item.name || "").trim().toLowerCase();
  const packageName = (item.android_package || "").trim().toLowerCase();
  for (const game of games) {
    const gameName = (game.name || "").trim().toLowerCase();
    const gamePackage = (game.android_package || game.package_name || "").trim().toLowerCase();
    if (packageName && gamePackage && gamePackage === packageName) return game;
    if (gameName && (label.includes(gameName) || rawName.includes(gameName))) return game;
    const execBase = (game.game_exec_path || game.exec_path || "").trim().split(/[\\/]/).pop()?.toLowerCase() ?? "";
    if (execBase && rawName && execBase === rawName) return game;
  }
  for (const game of games) {
    const declaredNames = game.game_process_names;
    if (!Array.isArray(declaredNames)) continue;
    for (const candidate of declaredNames) {
      if (typeof candidate === "string" && candidate.trim().toLowerCase() === rawName) {
        return game;
      }
    }
  }
  return null;
}

export function ProcessMonitorPanel({ onRequestConfirm }: ProcessMonitorPanelProps) {
  const {
    processRefreshSeq,
    refreshState,
    openWebuiForTool,
    state,
    gameIconRevision,
  } = useGabStore();
  const toast = useGabToast();
  const [open, setIsOpen] = useCollapseMemory("process_monitor", true);
  const toggleOpen = useCallback(() => setIsOpen((prev) => !prev), [setIsOpen]);
  const handleHeaderKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.target !== event.currentTarget) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggleOpen();
      }
    },
    [toggleOpen]
  );

  const [data, setData] = useState<GameProcessesPayload | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);

  const inFlightRef = useRef(false);
  const seqRef = useRef(0);

  useEffect(() => {
    return () => {
      seqRef.current += 1;
    };
  }, []);

  const loadProcesses = useCallback(async (showSpinner = false, force = false) => {
    if (inFlightRef.current && !force) return;
    inFlightRef.current = true;
    const seq = ++seqRef.current;
    if (showSpinner) setRefreshing(true);
    try {
      const next = await fetchGameProcesses();
      if (seq === seqRef.current) {
        setData(next);
        setError(null);
      }
    } catch (err) {
      if (seq === seqRef.current) {
        setError(describeError(err, "进程状态获取失败"));
      }
    } finally {
      if (seq === seqRef.current) {
        inFlightRef.current = false;
        if (showSpinner) {
          setRefreshing(false);
        }
      }
    }
  }, []);

  // Initial load + immediate refetch whenever the realtime layer bumps processRefreshSeq.
  useEffect(() => {
    void loadProcesses(false, true);
  }, [loadProcesses, processRefreshSeq]);

  // Poll every 2000ms, skipping while the document is hidden.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadProcesses(false);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [loadProcesses]);

  const requestKillProcess = useCallback(
    (item: GameProcessItem, groupLabel: string) => {
      const label = item.display_name || item.name;
      onRequestConfirm({
        title: `结束进程 ${label}？`,
        message: `将结束${groupLabel}进程 PID ${item.pid}${item.is_adb ? "（ADB 目标）" : ""}，未保存的进度可能丢失。`,
        confirmText: "结束进程",
        isDanger: true,
        onConfirm: async () => {
          try {
            const res = await killManagedProcess(item);
            if (res.success === false) {
              toast({
                type: "error",
                title: "结束进程失败",
                description: res.error || res.message || `${label} · PID ${item.pid}`,
              });
            } else {
              toast({
                type: "success",
                title: "已结束进程",
                description: `${label} · PID ${item.pid}`,
              });
            }
          } catch (err) {
            toast({
              type: "error",
              title: "结束进程失败",
              description: describeError(err, label),
            });
          } finally {
            await Promise.all([loadProcesses(true, true), refreshState()]);
          }
        },
      });
    },
    [loadProcesses, onRequestConfirm, refreshState, toast]
  );

  const requestKillAll = useCallback(() => {
    onRequestConfirm({
      title: "清理全部残留进程？",
      message: "将结束当前由 GAB 管理的全部游戏、模拟器与相关残留进程，未保存的进度可能丢失。",
      confirmText: "清理残留",
      isDanger: true,
      onConfirm: async () => {
        try {
          const res = await killAllGameProcesses();
          if (res.success === false) {
            toast({
              type: "error",
              title: "清理残留失败",
              description: res.error || res.message || "操作未完成",
            });
          } else {
            toast({ type: "success", title: "已清理残留进程" });
          }
        } catch (err) {
          toast({
            type: "error",
            title: "清理残留失败",
            description: describeError(err, "操作未完成"),
          });
        } finally {
          await Promise.all([loadProcesses(true, true), refreshState()]);
        }
      },
    });
  }, [loadProcesses, onRequestConfirm, refreshState, toast]);

  const handleWebTakeover = useCallback(
    async (toolId: string) => {
      if (!toolId) return;
      setPendingAction(`web:${toolId}`);
      openWebuiForTool(toolId);
      try {
        const res = await takeoverToolWeb(toolId, false);
        if (res && res.success === false) {
          toast({
            type: "error",
            title: "WebUI 接管失败",
            description: res.error || res.message || "未能接管目标 Web 服务",
          });
          return;
        }
        toast({
          type: "success",
          title: "已打开 WebUI 接管面板",
          description: res?.message || toolId,
        });
        await refreshState();
        void loadProcesses(false, true);
      } catch (err) {
        toast({
          type: "error",
          title: "WebUI 接管失败",
          description: describeError(err, "操作未完成"),
        });
      } finally {
        setPendingAction(null);
      }
    },
    [loadProcesses, openWebuiForTool, refreshState, toast]
  );

  const handleWindowTakeover = useCallback(
    async (toolId: string, action: "focus" | "minimize") => {
      if (!toolId) return;
      setPendingAction(`window:${toolId}:${action}`);
      try {
        const res = await takeoverToolWindow(toolId, action, false);
        if (res && res.success === false) {
          toast({
            type: "error",
            title: action === "focus" ? "唤起窗口失败" : "最小化窗口失败",
            description: res.error || res.message || "原生窗口接管失败",
          });
          return;
        }
        toast({
          type: res && res.found === false ? "info" : "success",
          title: action === "focus" ? "已前置唤起客户端窗口" : "已最小化客户端窗口",
          description: res?.message || toolId,
        });
        void loadProcesses(true, true);
      } catch (err) {
        toast({
          type: "error",
          title: action === "focus" ? "唤起窗口失败" : "最小化窗口失败",
          description: describeError(err, "原生窗口接管失败"),
        });
      } finally {
        setPendingAction(null);
      }
    },
    [loadProcesses, toast]
  );

  const games = useMemo<readonly ProcessGameEntry[]>(
    () => (state.config.games ?? []) as readonly ProcessGameEntry[],
    [state.config.games]
  );

  const grouped = useMemo(() => {
    if (!data) return [];
    return PROCESS_GROUPS.map((group) => ({
      ...group,
      items: data[group.key] ?? [],
    })).filter((group) => group.items.length > 0);
  }, [data]);

  const summary = data?.summary;
  const totalRunning = summary?.total_running ?? 0;
  const totalMemory = summary?.total_memory_mb ?? 0;

  return (
    <section className="overflow-hidden rounded-xl bg-surface-2" aria-label="游戏与进程监控">
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={toggleOpen}
        onKeyDown={handleHeaderKeyDown}
        className="flex w-full cursor-pointer select-none items-center justify-between gap-2 px-3.5 py-2.5 transition-colors hover:bg-surface-3/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-status-success/50"
      >
        <div className="flex min-w-0 items-center gap-2">
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
              open ? "rotate-0" : "-rotate-90"
            }`}
            aria-hidden="true"
          />
          <Cpu className="h-[15px] w-[15px] shrink-0 text-ink-muted" aria-hidden="true" />
          <h2 className="truncate text-sm font-semibold text-ink-primary">进程监控</h2>
          <span className="optical-tabular inline-flex shrink-0 items-center rounded-full bg-surface-3 px-2 py-0.5 font-mono text-[10px] font-medium text-ink-muted">
            {totalRunning} 个进程 · {formatMemoryMb(totalMemory)}
          </span>
        </div>
        <div
          className="flex shrink-0 items-center gap-1"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              void loadProcesses(true, true);
            }}
            disabled={refreshing}
            className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-lg disabled:opacity-50"
            aria-label="刷新进程状态"
            title="刷新进程状态"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            onClick={requestKillAll}
            className="optical-btn-tonal inline-flex h-7 items-center justify-center gap-1 rounded-lg px-2.5 text-[11px] font-medium"
            title="清理全部游戏与模拟器进程"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            清理残留
          </button>
        </div>
      </div>

      <OpticalCollapse open={open}>
        <div className="px-3 pb-3 pt-1">
          {error ? (
            <p className="mb-2 text-[11px] text-status-danger" role="status">
              {error}
            </p>
          ) : null}

          {data === null && !error ? (
            <p className="rounded-xl bg-surface-3/60 px-3 py-4 text-center text-xs text-ink-muted">
              正在读取进程列表…
            </p>
          ) : null}
          {data !== null && grouped.length === 0 ? (
            <p className="rounded-xl bg-surface-3/60 px-3 py-4 text-center text-xs text-ink-muted">
              当前未检测到相关进程
            </p>
          ) : null}
          {grouped.length > 0 ? (
            <div className="space-y-2.5">
              {grouped.map((group) => (
                <div key={group.key}>
                  <div className="flex items-center justify-between px-1 pb-1">
                    <span className="text-[10px] font-medium text-ink-muted">{group.label}</span>
                    <span className="optical-tabular font-mono text-[10px] text-ink-subtle">
                      {group.items.length}
                    </span>
                  </div>
                  <div className="optical-luma-list space-y-1.5" role="list" aria-label={group.label}>
                    {group.items.map((item) => {
                      const label = item.display_name || item.name;
                      const ports = item.ports ?? [];
                      const toolId = (item.tool_id ?? "").trim();
                      const presence = toolId && data?.tool_presence ? data.tool_presence[toolId] : undefined;
                      const webOnline = isWebServiceRunning(presence);
                      const matchedTool =
                        toolId && group.key === "tools"
                          ? (state.config.tools ?? []).find((tool) => tool.id === toolId) ?? null
                          : null;
                      const takeoverMode =
                        !item.is_adb && toolId && group.key === "tools"
                          ? resolveTakeoverMode(
                              matchedTool
                                ? {
                                    id: matchedTool.id,
                                    name: matchedTool.name,
                                    adapter_id: matchedTool.adapter_id,
                                    takeover_mode: matchedTool.takeover_mode,
                                    web_ui_url: matchedTool.web_ui_url,
                                  }
                                : null,
                              state.adapters,
                              item,
                            )
                          : "none";
                      const takeoverKind =
                        !item.is_adb && toolId && group.key === "tools"
                          ? resolveTakeoverKind(takeoverMode, item, ports)
                          : null;
                      const rawName = (item.name ?? "").trim();
                      const entryLabel = (item.entry_label ?? "").trim();
                      const showName = Boolean(rawName) && rawName.toLowerCase() !== label.toLowerCase();
                      const showEntry =
                        Boolean(entryLabel) && entryLabel.toLowerCase() !== rawName.toLowerCase();
                      const gameIcon =
                        group.key === "games"
                          ? resolveGameForProcess(item, games) ?? { name: label }
                          : null;
                      const webPending = pendingAction === `web:${toolId}`;
                      const focusPending = pendingAction === `window:${toolId}:focus`;
                      const minimizePending = pendingAction === `window:${toolId}:minimize`;
                      return (
                        <div
                          key={`${group.key}-${item.pid}-${item.name}`}
                          className="optical-luma-item flex items-center gap-2 rounded-xl bg-surface-3/70 px-2.5 py-2"
                          data-selected="false"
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
                              <span className="truncate text-xs font-medium text-ink-primary">{label}</span>
                              {item.is_adb ? (
                                <span className="shrink-0 rounded-full bg-surface-3 px-1.5 py-0.5 font-mono text-[9px] text-status-info">
                                  ADB
                                </span>
                              ) : null}
                              {webOnline ? (
                                <span className="shrink-0 rounded-full bg-status-success/15 px-1.5 py-0.5 text-[9px] font-medium text-status-success">
                                  WebUI 在线
                                </span>
                              ) : null}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-ink-subtle">
                              {showName ? <span className="truncate">{rawName}</span> : null}
                              {showEntry ? <span className="truncate">{entryLabel}</span> : null}
                              {item.is_adb ? (
                                <>
                                  <span className="optical-tabular">Android PID {item.pid}</span>
                                  {item.adb_address ? (
                                    <span className="truncate">ADB {item.adb_address}</span>
                                  ) : null}
                                </>
                              ) : (
                                <>
                                  <span className="optical-tabular">PID {item.pid}</span>
                                  {item.uptime_str ? (
                                    <span className="optical-tabular">{item.uptime_str}</span>
                                  ) : null}
                                  <span className="optical-tabular">{formatMemoryMb(item.memory_mb)}</span>
                                </>
                              )}
                              {ports.map((port) => (
                                <span
                                  key={port}
                                  className="optical-tabular rounded-full bg-surface-3 px-1.5 py-0.5 text-[9px] text-ink-muted"
                                >
                                  :{port}
                                </span>
                              ))}
                            </div>
                          </div>
                          {takeoverKind === "web" ? (
                            <button
                              type="button"
                              onClick={() => {
                                void handleWebTakeover(toolId);
                              }}
                              disabled={webPending}
                              className="optical-btn-tonal inline-flex h-6 shrink-0 items-center justify-center rounded-lg px-2 text-[10px] font-medium disabled:opacity-50"
                              title="在 GAB WebUI 面板中接管该服务"
                              aria-label={`接管 ${label} WebUI`}
                            >
                              接管
                            </button>
                          ) : null}
                          {takeoverKind === "window" ? (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  void handleWindowTakeover(toolId, "focus");
                                }}
                                disabled={focusPending}
                                className="optical-btn-tonal inline-flex h-6 shrink-0 items-center justify-center rounded-lg px-2 text-[10px] font-medium disabled:opacity-50"
                                title="恢复并前置唤起该客户端窗口"
                                aria-label={`唤起 ${label} 窗口`}
                              >
                                唤起
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void handleWindowTakeover(toolId, "minimize");
                                }}
                                disabled={minimizePending}
                                className="optical-btn-ghost inline-flex h-6 shrink-0 items-center justify-center rounded-lg px-2 text-[10px] font-medium disabled:opacity-50"
                                title="最小化该客户端窗口"
                                aria-label={`最小化 ${label} 窗口`}
                              >
                                最小化
                              </button>
                            </>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => requestKillProcess(item, group.label)}
                            className="optical-btn-ghost inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg"
                            aria-label={`结束进程 ${label}`}
                            title={`结束进程 ${label}`}
                          >
                            <X className="h-3 w-3" aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </OpticalCollapse>
    </section>
  );
}
