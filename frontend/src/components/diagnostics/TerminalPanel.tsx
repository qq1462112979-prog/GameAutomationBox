import {
  ArrowDown,
  ArrowDownToLine,
  Copy,
  FileText,
  Send,
  Square,
  Terminal as TerminalIcon,
  Trash2,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type WheelEvent as ReactWheelEvent,
} from "react";
import {
  clearTerminalLogs,
  sendProcessStdin,
  stopActiveQueue,
  stopActiveSchedule,
  stopProcess,
  stopProcessWebService,
} from "../../api/client.js";
import type { RunningToolSnapshot } from "../../api/types.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import { OpticalSelect, type OpticalSelectOption } from "../../optical/react/index.js";
import {
  clearLogs,
  runtimeStore,
  useConfigSelector,
  useFilteredLogs,
  useLogSelector,
  useQueueState,
  useRuntimeSelector,
  useResolvedProcesses,
  useToolStates,
  type LogLevel,
} from "../../store/index.js";
import {
  isEditableContextTarget,
  useContextMenu,
  type ContextMenuContextValue,
  type ContextMenuItem,
} from "../common/ContextMenu.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabButton, GabCollapsible, OpticalInput } from "../ui/index.js";

export interface TerminalPanelProps {
  /** When true the panel owns the dedicated terminal tab and grows taller. */
  standalone?: boolean;
}

const MAX_VISIBLE_LINES = 800;
const BOTTOM_STICK_THRESHOLD_PX = 10;
const PAUSE_SCROLL_THRESHOLD_PX = 28;
const MENU_ICON_CLASS = "h-3.5 w-3.5 shrink-0";

const LOG_PREFIX_RE = /^(\s*)(\[[^\]]{1,96}\])(\s*)/;
const TIMESTAMP_PREFIX_RE = /^\[\s*\d/;
const SYSTEM_PREFIX_RE = /^\[\s*(gab|调度|系统|watchdog)/i;

function useOptionalContextMenu(): ContextMenuContextValue | null {
  try {
    return useContextMenu();
  } catch {
    return null;
  }
}

function levelTextClass(level: LogLevel): string {
  switch (level) {
    case "error":
      return "text-status-danger font-medium";
    case "warn":
      return "text-status-warning";
    case "ok":
      return "text-status-success";
    case "sys":
      return "text-status-info";
    default:
      return "text-[var(--gab-terminal-fg)]";
  }
}

function renderFormattedLine(text: string): ReactNode {
  const nodes: ReactNode[] = [];
  let rest = text;
  let prefixCount = 0;
  let idx = 0;
  while (prefixCount < 2) {
    const match = rest.match(LOG_PREFIX_RE);
    if (!match) break;
    const [full, lead, bracket, trail] = match;
    const isTimestamp = TIMESTAMP_PREFIX_RE.test(bracket);
    const isSystem = SYSTEM_PREFIX_RE.test(bracket);
    if (!isTimestamp && !isSystem) break;
    if (lead) nodes.push(lead);
    nodes.push(
      <span
        key={`p-${idx++}`}
        className={isSystem ? "font-semibold opacity-95" : "opacity-65"}
      >
        {bracket}
      </span>,
    );
    if (trail) nodes.push(trail);
    rest = rest.slice(full.length);
    prefixCount += 1;
  }
  nodes.push(rest);
  return nodes;
}

const TerminalLogRow = memo(function TerminalLogRow({
  level,
  text,
}: {
  level: LogLevel;
  text: string;
}) {
  return (
    <div className={`whitespace-pre-wrap break-words ${levelTextClass(level)}`}>
      {renderFormattedLine(text)}
    </div>
  );
});

async function writeClipboardText(text: string): Promise<boolean> {
  const content = String(text ?? "");
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(content);
      return true;
    } catch {
      // Fallback below.
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const tmp = document.createElement("textarea");
    tmp.value = content;
    tmp.setAttribute("readonly", "");
    tmp.style.position = "fixed";
    tmp.style.opacity = "0";
    document.body.appendChild(tmp);
    tmp.select();
    const ok = document.execCommand("copy");
    tmp.remove();
    return ok;
  } catch {
    return false;
  }
}

export function TerminalPanel({ standalone = false }: TerminalPanelProps) {
  const toast = useToast();
  const confirm = useConfirm();
  const contextMenu = useOptionalContextMenu();

  const [open, setOpen] = useCollapseMemory("terminal", true);

  // Tight subscriptions: logStore + minimal tool list + stoppable runtime slices.
  const tools = useResolvedProcesses();
  const settingAutoScroll = useConfigSelector(
    (s) => s.settings?.auto_scroll_terminal !== false,
  );
  const totalLogCount = useLogSelector((s) => s.entries.length);
  const toolStates = useToolStates();
  const queueState = useQueueState();
  const scheduleStates = useRuntimeSelector((s) => s.scheduleStates);

  const [filter, setFilter] = useState("all");
  const [autoFollow, setAutoFollow] = useState(settingAutoScroll);
  const [clearing, setClearing] = useState(false);
  const [stdinTarget, setStdinTarget] = useState("");
  const [stdinText, setStdinText] = useState("");
  const [sending, setSending] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const isProgrammaticScrollRef = useRef(false);
  const programmaticScrollAtRef = useRef(0);
  const scrollRafRef = useRef(0);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = 0;
      }
    };
  }, []);

  useEffect(() => {
    setAutoFollow(settingAutoScroll);
  }, [settingAutoScroll]);

  const runningTools = useMemo<RunningToolSnapshot[]>(
    () => Object.values(toolStates),
    [toolStates],
  );
  const taskTools = useMemo(
    () => runningTools.filter((tool) => tool.run_kind !== "service"),
    [runningTools],
  );
  const serviceTools = useMemo(
    () =>
      runningTools.filter(
        (tool) =>
          tool.run_kind === "service" ||
          (typeof tool.web_port === "number" && tool.web_port > 0),
      ),
    [runningTools],
  );
  const queueActive =
    Boolean(queueState.running) ||
    (queueState.wait_remaining_seconds ?? 0) > 0;
  const activeSchedules = useMemo(
    () =>
      Object.values(scheduleStates).filter(
        (schedule) => schedule.running !== false,
      ),
    [scheduleStates],
  );
  const hasStoppable =
    taskTools.length > 0 ||
    queueActive ||
    activeSchedules.length > 0 ||
    serviceTools.length > 0;

  const filterOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const names: string[] = [];
    const seen = new Set<string>();
    for (const tool of tools) {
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
  }, [runningTools, tools]);

  const effectiveFilter = filterOptions.some((opt) => opt.value === filter)
    ? filter
    : "all";

  const selectedToolName =
    effectiveFilter !== "all" && effectiveFilter !== "__gab__"
      ? effectiveFilter
      : undefined;

  const filteredEntries = useFilteredLogs(effectiveFilter, selectedToolName);
  const visibleEntries = useMemo(
    () =>
      filteredEntries.length > MAX_VISIBLE_LINES
        ? filteredEntries.slice(-MAX_VISIBLE_LINES)
        : filteredEntries,
    [filteredEntries],
  );

  const lastLineId = visibleEntries[visibleEntries.length - 1]?.lineId ?? 0;

  const scrollToBottom = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    programmaticScrollAtRef.current =
      typeof performance !== "undefined" ? performance.now() : Date.now();
    isProgrammaticScrollRef.current = true;
    el.scrollTop = el.scrollHeight;
    if (scrollRafRef.current) cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = 0;
        isProgrammaticScrollRef.current = false;
      });
    });
  }, []);

  // Auto-follow keyed on monotonic lastLineId so full ring buffers still advance cleanly.
  useEffect(() => {
    if (!autoFollow || !open) return;
    scrollToBottom();
  }, [autoFollow, open, effectiveFilter, lastLineId, scrollToBottom]);

  const handleViewportWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (event.deltaY < 0 && autoFollow) {
        setAutoFollow(false);
      }
    },
    [autoFollow],
  );

  const handleViewportScroll = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    // Guard against async scroll events fired by our own programmatic auto-follow writes.
    if (
      isProgrammaticScrollRef.current ||
      now - programmaticScrollAtRef.current < 180
    ) {
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom > PAUSE_SCROLL_THRESHOLD_PX) {
      setAutoFollow((prev) => (prev ? false : prev));
    } else if (distanceFromBottom <= BOTTOM_STICK_THRESHOLD_PX) {
      setAutoFollow((prev) => (prev ? prev : true));
    }
  }, []);

  const jumpToLatest = useCallback(() => {
    setAutoFollow(true);
    scrollToBottom();
  }, [scrollToBottom]);

  const handleClear = useCallback(async () => {
    setClearing(true);
    try {
      const res = await clearTerminalLogs();
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "清空日志失败",
          description: res.error || res.message || "操作未完成",
        });
      } else {
        clearLogs();
        toast.success("已清空终端日志");
      }
    } catch (error) {
      toast.push({
        tone: "error",
        title: "清空日志失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setClearing(false);
    }
  }, [toast]);

  const handleQuickStop = useCallback(() => {
    if (taskTools.length > 0) {
      const matched = taskTools.filter(
        (tool) =>
          tool.tool_name === effectiveFilter ||
          tool.tool_id === effectiveFilter,
      );
      const targets = matched.length > 0 ? matched : taskTools;
      const singleName =
        targets.length === 1
          ? targets[0]?.tool_name || targets[0]?.tool_id || "任务"
          : null;
      void confirm({
        title: singleName
          ? `终止任务 ${singleName}？`
          : `终止全部运行中任务（${targets.length}）？`,
        description:
          "将强制停止正在运行的任务并结束其关联的游戏进程，未保存的进度可能丢失。",
        confirmLabel: "终止运行",
        tone: "danger",
        onConfirm: async () => {
          let failed = 0;
          for (const tool of targets) {
            try {
              const res = await stopProcess(tool.tool_id, true);
              if (res.success === false) failed += 1;
            } catch {
              failed += 1;
            }
          }
          if (failed > 0) {
            toast.push({
              tone: "error",
              title: "部分任务终止失败",
              description: `${failed}/${targets.length} 个任务未能停止`,
            });
          } else {
            toast.push({
              tone: "success",
              title: "已请求终止运行中任务",
              description: singleName ?? `${targets.length} 个任务`,
            });
          }
          await runtimeStore.refreshRuntime();
        },
      });
      return;
    }

    if (queueActive) {
      const queueName = queueState.queue_name || "当前队列";
      void confirm({
        title: `终止队列 ${queueName}？`,
        description:
          "将中止当前队列的后续步骤，正在执行的子任务也会被终止。",
        confirmLabel: "终止运行",
        tone: "danger",
        onConfirm: async () => {
          const res = await stopActiveQueue();
          if (res.success === false) {
            toast.push({
              tone: "error",
              title: "终止队列失败",
              description: res.error || res.message || queueName,
            });
          } else {
            toast.push({
              tone: "success",
              title: "已请求终止队列",
              description: queueName,
            });
          }
          await runtimeStore.refreshRuntime();
        },
      });
      return;
    }

    if (activeSchedules.length > 0) {
      const singleName =
        activeSchedules.length === 1
          ? activeSchedules[0]?.schedule_name ||
            activeSchedules[0]?.schedule_id ||
            "计划任务"
          : null;
      void confirm({
        title: singleName
          ? `终止计划任务 ${singleName}？`
          : `终止全部活动计划任务（${activeSchedules.length}）？`,
        description: "将中止本次定时调度执行，后续触发不受影响。",
        confirmLabel: "终止运行",
        tone: "danger",
        onConfirm: async () => {
          let failed = 0;
          for (const schedule of activeSchedules) {
            try {
              const res = await stopActiveSchedule(schedule.schedule_id);
              if (res.success === false) failed += 1;
            } catch {
              failed += 1;
            }
          }
          if (failed > 0) {
            toast.push({
              tone: "error",
              title: "部分计划任务终止失败",
              description: `${failed}/${activeSchedules.length} 个计划任务未能停止`,
            });
          } else {
            toast.push({
              tone: "success",
              title: "已请求终止计划任务",
              description: singleName ?? `${activeSchedules.length} 个计划任务`,
            });
          }
          await runtimeStore.refreshRuntime();
        },
      });
      return;
    }

    if (serviceTools.length > 0) {
      const matched = serviceTools.filter(
        (tool) =>
          tool.tool_name === effectiveFilter ||
          tool.tool_id === effectiveFilter,
      );
      const targets = matched.length > 0 ? matched : serviceTools;
      const singleName =
        targets.length === 1
          ? targets[0]?.tool_name || targets[0]?.tool_id || "Web 服务"
          : null;
      void confirm({
        title: singleName
          ? `停止 Web 服务 ${singleName}？`
          : `停止全部运行中 Web 服务（${targets.length}）？`,
        description: "将停止正在运行的 Web 服务进程，WebUI 接管面板将离线。",
        confirmLabel: "停止服务",
        tone: "danger",
        onConfirm: async () => {
          let failed = 0;
          for (const tool of targets) {
            try {
              const res = await stopProcessWebService(tool.tool_id);
              if (res.success === false) failed += 1;
            } catch {
              failed += 1;
            }
          }
          if (failed > 0) {
            toast.push({
              tone: "error",
              title: "部分 Web 服务停止失败",
              description: `${failed}/${targets.length} 个 Web 服务未能停止`,
            });
          } else {
            toast.push({
              tone: "success",
              title: "已请求停止 Web 服务",
              description: singleName ?? `${targets.length} 个 Web 服务`,
            });
          }
          await runtimeStore.refreshRuntime();
        },
      });
      return;
    }

    toast.info("当前没有正在运行的自动化任务");
  }, [
    activeSchedules,
    confirm,
    effectiveFilter,
    queueActive,
    queueState.queue_name,
    serviceTools,
    taskTools,
    toast,
  ]);

  const targetOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = [];
    const seen = new Set<string>();
    for (const tool of tools) {
      const id = (tool.id || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      options.push({ value: id, label: (tool.name || id).trim() || id });
    }
    for (const tool of runningTools) {
      const id = (tool.tool_id || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      options.push({ value: id, label: (tool.tool_name || id).trim() || id });
    }
    return options;
  }, [runningTools, tools]);

  const effectiveTarget = targetOptions.some((opt) => opt.value === stdinTarget)
    ? stdinTarget
    : (targetOptions[0]?.value ?? "");

  const submitStdin = useCallback(async () => {
    if (!effectiveTarget || stdinText.length === 0 || sending) return;
    setSending(true);
    try {
      const res = await sendProcessStdin(effectiveTarget, stdinText);
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "指令发送失败",
          description: res.error || res.message || "操作未完成",
        });
      } else {
        setStdinText("");
      }
    } catch (error) {
      toast.push({
        tone: "error",
        title: "指令发送失败",
        description: describeError(error, "操作未完成"),
      });
    } finally {
      setSending(false);
    }
  }, [effectiveTarget, sending, stdinText, toast]);

  const handleTerminalContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (!contextMenu || isEditableContextTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();

      const selectedText = (
        (typeof window !== "undefined" ? window.getSelection()?.toString() : "") ||
        ""
      ).trim();
      const items: ContextMenuItem[] = [];
      if (selectedText) {
        items.push({
          id: "terminal-copy-selected",
          label: "复制选中文本",
          hint: "Ctrl+C",
          icon: <Copy className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => {
            void writeClipboardText(selectedText).then((ok) => {
              if (ok) toast.success("已复制选中日志");
            });
          },
        });
      }
      items.push({
        id: "terminal-copy-all",
        label: "复制当前筛选日志",
        icon: <FileText className={MENU_ICON_CLASS} aria-hidden="true" />,
        disabled: visibleEntries.length === 0,
        onSelect: () => {
          const text = visibleEntries.map((entry) => entry.text).join("\n");
          void writeClipboardText(text).then((ok) => {
            if (ok) toast.success(`已复制 ${visibleEntries.length} 条日志`);
          });
        },
      });
      items.push({ id: "terminal-divider", type: "divider" });
      items.push({
        id: "terminal-auto-scroll",
        label: "自动跟随最新",
        checked: autoFollow,
        onSelect: () => {
          if (autoFollow) {
            setAutoFollow(false);
          } else {
            jumpToLatest();
          }
        },
      });
      items.push({
        id: "terminal-clear",
        label: "清空终端日志",
        icon: <Trash2 className={MENU_ICON_CLASS} aria-hidden="true" />,
        danger: true,
        disabled: totalLogCount === 0 || clearing,
        onSelect: () => {
          void handleClear();
        },
      });

      contextMenu.openMenu(
        { clientX: event.clientX, clientY: event.clientY },
        items,
        {
          key: "terminal",
          targetId: "rcard_terminal",
          title: "终端实时日志",
          subtitle: `共 ${totalLogCount} 条记录`,
          icon: <TerminalIcon className={MENU_ICON_CLASS} aria-hidden="true" />,
        },
      );
    },
    [
      autoFollow,
      clearing,
      contextMenu,
      handleClear,
      jumpToLatest,
      toast,
      totalLogCount,
      visibleEntries,
    ],
  );

  return (
    <div className="min-w-0" onContextMenu={handleTerminalContextMenu}>
      <GabCollapsible
        title="终端日志"
        icon={<TerminalIcon className="h-4 w-4" aria-hidden="true" />}
        meta={
          <span className="optical-tabular font-mono">{totalLogCount} 条</span>
        }
        open={open}
        onOpenChange={setOpen}
        surface="plain"
        ariaLabel="终端日志"
        actions={
          hasStoppable ? (
            <GabButton
              variant="danger"
              size="sm"
              onClick={handleQuickStop}
              aria-label="终止运行"
              title="终止当前正在执行的任务"
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              终止
            </GabButton>
          ) : undefined
        }
        bodyClassName="pt-1.5"
      >
        <div className="pb-1">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
            <OpticalSelect
              options={filterOptions}
              value={effectiveFilter}
              onChange={setFilter}
              ariaLabel="日志筛选"
              size="xs"
              className="min-w-0"
              triggerClassName="max-w-[160px]"
            />
            <div className="flex shrink-0 items-center gap-1">
              <GabButton
                variant={autoFollow ? "tonal" : "secondary"}
                size="sm"
                aria-pressed={autoFollow}
                aria-label="自动跟随最新日志"
                onClick={() => {
                  if (autoFollow) {
                    setAutoFollow(false);
                  } else {
                    jumpToLatest();
                  }
                }}
                title="新日志自动滚动到底部"
              >
                <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{autoFollow ? "跟随" : "已暂停"}</span>
              </GabButton>
              <GabButton
                variant="ghost"
                size="sm"
                iconOnly
                onClick={() => {
                  void handleClear();
                }}
                disabled={clearing || totalLogCount === 0}
                aria-label="清空日志"
                title="清空日志"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </GabButton>
            </div>
          </div>

          <div className="relative overflow-hidden rounded-opt-md bg-[var(--gab-bg-terminal)]">
            <div
              ref={viewportRef}
              data-standalone={standalone ? "true" : undefined}
              onWheel={handleViewportWheel}
              onScroll={handleViewportScroll}
              className="gab-scroll-thin h-[280px] overflow-y-auto p-2.5 font-mono leading-5 text-[var(--gab-terminal-fg)] sm:p-3"
              style={{ fontSize: "var(--gab-terminal-font-size, 13px)" }}
            >
              {visibleEntries.length === 0 ? (
                <p className="text-xs text-ink-muted">暂无日志输出</p>
              ) : (
                visibleEntries.map((entry) => (
                  <TerminalLogRow
                    key={entry.lineId}
                    level={entry.level}
                    text={entry.text}
                  />
                ))
              )}
            </div>

            {!autoFollow && visibleEntries.length > 0 ? (
              <button
                type="button"
                onClick={jumpToLatest}
                className="gab-chip absolute bottom-2.5 right-3 h-7 cursor-pointer px-3 text-xs font-medium text-ink-primary shadow-[var(--opt-toast-shadow)]"
                aria-label="跳至最新日志"
              >
                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                <span>跳至最新</span>
              </button>
            ) : null}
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
              triggerClassName="max-w-[116px] bg-surface-2"
            />
            <OpticalInput
              type="text"
              surface="z2"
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
              wrapperClassName="min-w-0 flex-1"
              className="font-mono text-[13px]"
            />
            <GabButton
              variant="primary"
              size="md"
              onClick={() => {
                void submitStdin();
              }}
              disabled={!effectiveTarget || stdinText.length === 0 || sending}
              aria-label="发送指令"
              title="发送指令"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              发送
            </GabButton>
          </div>
        </div>
      </GabCollapsible>
    </div>
  );
}

export default TerminalPanel;
