import { ArrowDownToLine, Send, Square, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  clearTerminalLogs,
  sendToolStdin,
  stopToolTask,
} from "../../api/client.js";
import type { RunningToolSnapshot } from "../../api/types.js";
import { classifyLogSeverity, matchesLogFilter } from "../../lib/logFormat.js";
import {
  OpticalScrollArea,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import type { ConfirmRequest } from "./DiagnosticsRail.js";

export interface TerminalPanelProps {
  onRequestConfirm: (request: ConfirmRequest) => void;
}

const MAX_VISIBLE_LINES = 500;

function describeError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.status > 0 ? `${fallback} (${error.status}): ${error.message}` : `${fallback}: ${error.message}`;
  }
  if (error instanceof Error) {
    return `${fallback}: ${error.message}`;
  }
  return fallback;
}

function severityClass(line: string): string {
  switch (classifyLogSeverity(line)) {
    case "error":
      return "text-status-danger";
    case "warn":
      return "text-status-warning";
    case "ok":
      return "text-status-success";
    case "sys":
      return "text-status-info";
    default:
      return "text-ink-secondary";
  }
}

export function TerminalPanel({ onRequestConfirm }: TerminalPanelProps) {
  const { state, refreshState } = useGabStore();
  const toast = useGabToast();

  const [filter, setFilter] = useState("all");
  const [autoScroll, setAutoScroll] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [stdinTarget, setStdinTarget] = useState("");
  const [stdinText, setStdinText] = useState("");
  const [sending, setSending] = useState(false);

  const scrollWrapRef = useRef<HTMLDivElement | null>(null);

  const runningTools = useMemo<RunningToolSnapshot[]>(
    () => Object.values(state.running_tools),
    [state.running_tools]
  );
  const taskTools = useMemo(
    () => runningTools.filter((tool) => tool.run_kind !== "service"),
    [runningTools]
  );

  const filterOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const tool of state.config.tools ?? []) {
      const name = (tool.name || "").trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
    for (const tool of runningTools) {
      const name = (tool.tool_name || tool.tool_id || "").trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
    return [
      { value: "all", label: "全部日志" },
      { value: "__gab__", label: "仅系统日志" },
      ...names.map((name) => ({ value: name, label: name })),
    ];
  }, [runningTools, state.config.tools]);

  const effectiveFilter = filterOptions.some((opt) => opt.value === filter) ? filter : "all";

  const visibleLines = useMemo(() => {
    const filtered = state.logs.filter((line) => matchesLogFilter(line, effectiveFilter));
    return filtered.slice(-MAX_VISIBLE_LINES);
  }, [effectiveFilter, state.logs]);

  // Keep the terminal pinned to the bottom while auto-scroll is enabled.
  useEffect(() => {
    if (!autoScroll) return;
    const viewport = scrollWrapRef.current?.querySelector<HTMLElement>(".optical-scroll-viewport");
    if (viewport) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }, [autoScroll, effectiveFilter, visibleLines.length]);

  const handleClear = useCallback(async () => {
    setClearing(true);
    try {
      const res = await clearTerminalLogs();
      if (res.success === false) {
        toast({
          type: "error",
          title: "清空日志失败",
          description: res.error || res.message || "操作未完成",
        });
      } else {
        toast({ type: "success", title: "已清空终端日志" });
      }
      await refreshState();
    } catch (error) {
      toast({
        type: "error",
        title: "清空日志失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setClearing(false);
    }
  }, [refreshState, toast]);

  const handleQuickStop = useCallback(() => {
    if (taskTools.length === 0) return;
    const matched = taskTools.filter(
      (tool) => tool.tool_name === effectiveFilter || tool.tool_id === effectiveFilter
    );
    const targets = matched.length > 0 ? matched : taskTools;
    const singleName = targets.length === 1 ? targets[0]?.tool_name || targets[0]?.tool_id || "任务" : null;
    onRequestConfirm({
      title: singleName ? `终止任务 ${singleName}？` : `终止全部运行中任务（${targets.length}）？`,
      message: "将强制停止正在运行的任务并结束其关联的游戏进程，未保存的进度可能丢失。",
      confirmText: "终止运行",
      isDanger: true,
      onConfirm: async () => {
        let failed = 0;
        for (const tool of targets) {
          try {
            const res = await stopToolTask(tool.tool_id, true);
            if (res.success === false) failed += 1;
          } catch {
            failed += 1;
          }
        }
        if (failed > 0) {
          toast({
            type: "error",
            title: "部分任务终止失败",
            description: `${failed}/${targets.length} 个任务未能停止`,
          });
        } else {
          toast({
            type: "success",
            title: "已请求终止运行中任务",
            description: singleName ?? `${targets.length} 个任务`,
          });
        }
        await refreshState();
      },
    });
  }, [effectiveFilter, onRequestConfirm, refreshState, taskTools, toast]);

  const targetOptions = useMemo<readonly OpticalSelectOption[]>(
    () =>
      runningTools.map((tool) => ({
        value: tool.tool_id,
        label: tool.tool_name || tool.tool_id,
      })),
    [runningTools]
  );

  const effectiveTarget = targetOptions.some((opt) => opt.value === stdinTarget)
    ? stdinTarget
    : targetOptions[0]?.value ?? "";

  const submitStdin = useCallback(async () => {
    if (!effectiveTarget || stdinText.length === 0 || sending) return;
    setSending(true);
    try {
      const res = await sendToolStdin(effectiveTarget, stdinText);
      if (res.success === false) {
        toast({
          type: "error",
          title: "指令发送失败",
          description: res.error || res.message || "操作未完成",
        });
      } else {
        setStdinText("");
      }
    } catch (error) {
      toast({
        type: "error",
        title: "指令发送失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setSending(false);
    }
  }, [effectiveTarget, sending, stdinText, toast]);

  return (
    <section className="rounded-2xl bg-surface-1 p-4" aria-label="终端日志">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="gab-eyebrow">Terminal</p>
          <h2 className="mt-1 text-sm font-medium text-ink-primary">终端日志</h2>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {taskTools.length > 0 ? (
            <button
              type="button"
              onClick={handleQuickStop}
              className="optical-btn-tonal inline-flex h-7 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium"
              title="终止当前正在执行的任务"
            >
              <Square className="h-3 w-3" aria-hidden="true" />
              终止运行
            </button>
          ) : null}
          <button
            type="button"
            aria-pressed={autoScroll}
            onClick={() => setAutoScroll((prev) => !prev)}
            className="optical-btn-tonal inline-flex h-7 min-w-[76px] items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium"
            title="新日志自动滚动到底部"
          >
            <ArrowDownToLine className="h-3 w-3" aria-hidden="true" />
            <span>{autoScroll ? "自动滚屏" : "已暂停"}</span>
          </button>
          <OpticalSelect
            options={filterOptions}
            value={effectiveFilter}
            onChange={setFilter}
            ariaLabel="日志筛选"
            size="xs"
            className="min-w-0"
            triggerClassName="max-w-[150px]"
          />
          <button
            type="button"
            onClick={() => {
              void handleClear();
            }}
            disabled={clearing}
            className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-full disabled:opacity-50"
            aria-label="清空日志"
            title="清空日志"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div ref={scrollWrapRef} className="mt-3">
        <OpticalScrollArea
          className="rounded-xl bg-surface-2"
          viewportClassName="h-[280px] p-3 font-mono text-[12px] leading-relaxed"
        >
          {visibleLines.length === 0 ? (
            <p className="text-[11px] text-ink-subtle">暂无日志输出</p>
          ) : (
            visibleLines.map((line, index) => (
              <div
                key={`${index}-${line.slice(0, 16)}`}
                className={`whitespace-pre-wrap break-words ${severityClass(line)}`}
              >
                {line}
              </div>
            ))
          )}
        </OpticalScrollArea>
      </div>

      <div className="mt-2 flex items-center gap-1.5">
        <OpticalSelect
          options={targetOptions}
          value={effectiveTarget}
          onChange={setStdinTarget}
          ariaLabel="交互指令目标工具"
          placeholder="无可交互目标"
          disabled={targetOptions.length === 0}
          size="xs"
          className="min-w-0 shrink-0"
          triggerClassName="max-w-[120px]"
        />
        <div className="optical-prism prism-focus-within min-w-0 flex-1 rounded-opt-md bg-surface-2 transition-colors duration-150 focus-within:bg-surface-3">
          <input
            type="text"
            value={stdinText}
            onChange={(event) => setStdinText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submitStdin();
              }
            }}
            placeholder="交互指令 (回车发送)..."
            aria-label="交互指令"
            className="w-full bg-surface-2 px-2.5 py-1.5 text-xs text-ink-primary placeholder:text-ink-subtle focus:bg-surface-3"
          />
        </div>
        <button
          type="button"
          onClick={() => {
            void submitStdin();
          }}
          disabled={!effectiveTarget || stdinText.length === 0 || sending}
          className="optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-full px-2.5 text-[11px] font-medium disabled:opacity-50"
          aria-label="发送指令"
          title="发送指令"
        >
          <Send className="h-3 w-3" aria-hidden="true" />
          发送
        </button>
      </div>
    </section>
  );
}
