import { RefreshCw, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  fetchGameProcesses,
  killAllGameProcesses,
  killManagedProcess,
} from "../../api/client.js";
import type { GameProcessItem, GameProcessesPayload } from "../../api/types.js";
import { formatMemoryMb } from "../../lib/logFormat.js";
import { OpticalScrollArea } from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import type { ConfirmRequest } from "./DiagnosticsRail.js";

export interface ProcessMonitorPanelProps {
  onRequestConfirm: (request: ConfirmRequest) => void;
}

type ProcessGroupKey = "emulators" | "games" | "tools" | "others";

interface ProcessGroupMeta {
  key: ProcessGroupKey;
  label: string;
  dot: string;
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

export function ProcessMonitorPanel({ onRequestConfirm }: ProcessMonitorPanelProps) {
  const { processRefreshSeq } = useGabStore();
  const toast = useGabToast();

  const [data, setData] = useState<GameProcessesPayload | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
            void loadProcesses(true, true);
          }
        },
      });
    },
    [loadProcesses, onRequestConfirm, toast]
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
          void loadProcesses(true, true);
        }
      },
    });
  }, [loadProcesses, onRequestConfirm, toast]);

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
    <section className="rounded-2xl bg-surface-1 p-4" aria-label="游戏与进程监控">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="gab-eyebrow">Process Monitor</p>
          <h2 className="mt-1 text-sm font-medium text-ink-primary">游戏与进程</h2>
          <p className="optical-tabular mt-1 font-mono text-[11px] text-ink-muted">
            {totalRunning} 个进程 · {formatMemoryMb(totalMemory)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              void loadProcesses(true, true);
            }}
            disabled={refreshing}
            className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full disabled:opacity-50"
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
            className="optical-btn-tonal inline-flex h-7 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium"
            title="清理全部游戏与模拟器进程"
          >
            <Trash2 className="h-3 w-3" aria-hidden="true" />
            清理残留
          </button>
        </div>
      </div>

      {error ? (
        <p className="mt-2 text-[11px] text-status-danger" role="status">
          {error}
        </p>
      ) : null}

      {data === null && !error ? (
        <p className="mt-3 rounded-xl bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
          正在读取进程列表…
        </p>
      ) : grouped.length === 0 ? (
        <p className="mt-3 rounded-xl bg-surface-2 px-3 py-4 text-center text-xs text-ink-muted">
          当前未检测到相关进程
        </p>
      ) : (
        <OpticalScrollArea
          className="mt-3 rounded-xl bg-surface-2"
          viewportClassName="max-h-[340px] space-y-2.5 p-2"
        >
          {grouped.map((group) => (
            <div key={group.key}>
              <div className="flex items-center justify-between px-1 pb-1">
                <span className="text-[10px] font-medium text-ink-subtle">{group.label}</span>
                <span className="optical-tabular font-mono text-[10px] text-ink-subtle">
                  {group.items.length}
                </span>
              </div>
              <div className="optical-luma-list space-y-0.5" role="list" aria-label={group.label}>
                {group.items.map((item) => {
                  const label = item.display_name || item.name;
                  const ports = item.ports ?? [];
                  return (
                    <div
                      key={`${group.key}-${item.pid}-${item.name}`}
                      className="optical-luma-item flex items-center gap-2 rounded-opt-sm px-2 py-1.5"
                      data-selected="false"
                      role="listitem"
                    >
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${group.dot}`}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate text-xs font-medium text-ink-primary">{label}</span>
                          {item.is_adb ? (
                            <span className="shrink-0 rounded-full bg-surface-3 px-1.5 py-0.5 font-mono text-[9px] text-status-info">
                              ADB
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[10px] text-ink-subtle">
                          {!item.is_adb ? (
                            <span className="optical-tabular">PID {item.pid}</span>
                          ) : null}
                          {item.uptime_str ? (
                            <span className="optical-tabular">{item.uptime_str}</span>
                          ) : null}
                          <span className="optical-tabular">{formatMemoryMb(item.memory_mb)}</span>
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
                      <button
                        type="button"
                        onClick={() => requestKillProcess(item, group.label)}
                        className="optical-btn-ghost inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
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
        </OpticalScrollArea>
      )}
    </section>
  );
}
