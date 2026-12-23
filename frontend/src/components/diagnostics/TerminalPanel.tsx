import {
  ArrowDownToLine,
  ChevronDown,
  Copy,
  FileText,
  Send,
  Square,
  Terminal as TerminalIcon,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  ApiError,
  clearTerminalLogs,
  sendToolStdin,
  stopActiveQueue,
  stopActiveSchedule,
  stopToolTask,
  stopToolWebService,
} from "../../api/client.js";
import type { RunningToolSnapshot } from "../../api/types.js";
import { classifyLogSeverity, matchesLogFilter } from "../../lib/logFormat.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import {
  OpticalCollapse,
  OpticalScrollArea,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import {
  isEditableContextTarget,
  useContextMenu,
  type ContextMenuContextValue,
  type ContextMenuItem,
} from "../common/ContextMenu.js";
import type { ConfirmRequest } from "./DiagnosticsRail.js";

export interface TerminalPanelProps {
  onRequestConfirm: (request: ConfirmRequest) => void;
  /** When true the panel owns the dedicated terminal tab and can grow taller. */
  standalone?: boolean;
}

const MAX_VISIBLE_LINES = 500;
const MENU_ICON_CLASS = "h-3.5 w-3.5 shrink-0";

interface FallbackMenuState {
  x: number;
  y: number;
  title: string;
  subtitle: string;
  items: ContextMenuItem[];
}

function useOptionalContextMenu(): ContextMenuContextValue | null {
  try {
    return useContextMenu();
  } catch {
    // ContextMenuProvider is optional for isolated renders of this panel.
    return null;
  }
}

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
    default:
      return "text-ink-primary";
  }
}

const LOG_PREFIX_RE = /^(\s*)(\[[^\]]{1,96}\])(\s*)/;
const TIMESTAMP_PREFIX_RE = /^\[\s*\d/;
const SYSTEM_PREFIX_RE = /^\[\s*(gab|调度|系统|watchdog)/i;

function renderLogLine(line: string) {
  const nodes: ReactNode[] = [];
  let rest = line;
  let prefixCount = 0;
  let key = 0;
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
        key={`prefix-${key++}`}
        className={
          isSystem
            ? "font-semibold text-status-info"
            : "text-[var(--gab-success-fg)]"
        }
      >
        {bracket}
      </span>
    );
    if (trail) nodes.push(trail);
    rest = rest.slice(full.length);
    prefixCount += 1;
  }
  nodes.push(rest);
  return nodes;
}

async function writeClipboardText(text: string): Promise<boolean> {
  const content = String(text ?? "");
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(content);
      return true;
    } catch {
      // Fall through to the legacy textarea copy fallback.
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

export function TerminalPanel({ onRequestConfirm, standalone = false }: TerminalPanelProps) {
  const { state, refreshState } = useGabStore();
  const toast = useGabToast();
  const contextMenu = useOptionalContextMenu();
  const [fallbackMenu, setFallbackMenu] = useState<FallbackMenuState | null>(null);
  const [open, setIsOpen] = useCollapseMemory("terminal", true);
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

  const [filter, setFilter] = useState("all");
  const [autoScrollOverride, setAutoScrollOverride] = useState<boolean | null>(null);
  const [clearing, setClearing] = useState(false);
  const [stdinTarget, setStdinTarget] = useState("");
  const [stdinText, setStdinText] = useState("");
  const [sending, setSending] = useState(false);

  const scrollWrapRef = useRef<HTMLDivElement | null>(null);

  const settingAutoScroll = state.config?.settings?.auto_scroll_terminal;
  const autoScroll = autoScrollOverride ?? (settingAutoScroll !== false);
  const toggleAutoScroll = useCallback(() => {
    setAutoScrollOverride((prev) => !(prev ?? (settingAutoScroll !== false)));
  }, [settingAutoScroll]);

  const runningTools = useMemo<RunningToolSnapshot[]>(
    () => Object.values(state.running_tools),
    [state.running_tools]
  );
  const taskTools = useMemo(
    () => runningTools.filter((tool) => tool.run_kind !== "service"),
    [runningTools]
  );
  const serviceTools = useMemo(
    () =>
      runningTools.filter(
        (tool) =>
          tool.run_kind === "service" ||
          (typeof tool.web_port === "number" && tool.web_port > 0)
      ),
    [runningTools]
  );
  const queue = state.queue_state;
  const queueActive = Boolean(queue.running) || (queue.wait_remaining_seconds ?? 0) > 0;
  const activeSchedules = useMemo(
    () => Object.values(state.schedule_states).filter((schedule) => schedule.running !== false),
    [state.schedule_states]
  );
  const hasStoppable =
    taskTools.length > 0 ||
    queueActive ||
    activeSchedules.length > 0 ||
    serviceTools.length > 0;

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
    if (taskTools.length > 0) {
      const matched = taskTools.filter(
        (tool) => tool.tool_name === effectiveFilter || tool.tool_id === effectiveFilter
      );
      const targets = matched.length > 0 ? matched : taskTools;
      const singleName =
        targets.length === 1 ? targets[0]?.tool_name || targets[0]?.tool_id || "任务" : null;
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
      return;
    }

    if (queueActive) {
      const queueName = queue.queue_name || "当前队列";
      onRequestConfirm({
        title: `终止队列 ${queueName}？`,
        message: "将中止当前队列的后续步骤，正在执行的子任务也会被终止。",
        confirmText: "终止运行",
        isDanger: true,
        onConfirm: async () => {
          try {
            const res = await stopActiveQueue();
            if (res.success === false) {
              toast({
                type: "error",
                title: "终止队列失败",
                description: res.error || res.message || queueName,
              });
            } else {
              toast({ type: "success", title: "已请求终止队列", description: queueName });
            }
          } catch (error) {
            toast({
              type: "error",
              title: "终止队列失败",
              description: describeError(error, queueName),
            });
          }
          await refreshState();
        },
      });
      return;
    }

    if (activeSchedules.length > 0) {
      const singleName =
        activeSchedules.length === 1
          ? activeSchedules[0]?.schedule_name || activeSchedules[0]?.schedule_id || "计划任务"
          : null;
      onRequestConfirm({
        title: singleName
          ? `终止计划任务 ${singleName}？`
          : `终止全部活动计划任务（${activeSchedules.length}）？`,
        message: "将中止本次定时调度执行，后续触发不受影响。",
        confirmText: "终止运行",
        isDanger: true,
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
            toast({
              type: "error",
              title: "部分计划任务终止失败",
              description: `${failed}/${activeSchedules.length} 个计划任务未能停止`,
            });
          } else {
            toast({
              type: "success",
              title: "已请求终止计划任务",
              description: singleName ?? `${activeSchedules.length} 个计划任务`,
            });
          }
          await refreshState();
        },
      });
      return;
    }

    if (serviceTools.length > 0) {
      const matched = serviceTools.filter(
        (tool) => tool.tool_name === effectiveFilter || tool.tool_id === effectiveFilter
      );
      const targets = matched.length > 0 ? matched : serviceTools;
      const singleName =
        targets.length === 1 ? targets[0]?.tool_name || targets[0]?.tool_id || "Web 服务" : null;
      onRequestConfirm({
        title: singleName
          ? `停止 Web 服务 ${singleName}？`
          : `停止全部运行中 Web 服务（${targets.length}）？`,
        message: "将停止正在运行的 Web 服务进程，WebUI 接管面板将离线。",
        confirmText: "终止运行",
        isDanger: true,
        onConfirm: async () => {
          let failed = 0;
          for (const tool of targets) {
            try {
              const res = await stopToolWebService(tool.tool_id);
              if (res.success === false) failed += 1;
            } catch {
              failed += 1;
            }
          }
          if (failed > 0) {
            toast({
              type: "error",
              title: "部分 Web 服务停止失败",
              description: `${failed}/${targets.length} 个 Web 服务未能停止`,
            });
          } else {
            toast({
              type: "success",
              title: "已请求停止 Web 服务",
              description: singleName ?? `${targets.length} 个 Web 服务`,
            });
          }
          await refreshState();
        },
      });
      return;
    }

    toast({ type: "info", title: "当前没有正在运行的自动化任务" });
  }, [
    activeSchedules,
    effectiveFilter,
    onRequestConfirm,
    queue.queue_name,
    queueActive,
    refreshState,
    serviceTools,
    taskTools,
    toast,
  ]);

  const targetOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = [];
    const seen = new Set<string>();
    for (const tool of state.config.tools ?? []) {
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
  }, [runningTools, state.config.tools]);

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

  const handleTerminalContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      if (isEditableContextTarget(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      const selectedText = (
        (typeof window !== "undefined" ? window.getSelection()?.toString() : "") || ""
      ).trim();
      const logs = state.logs ?? [];
      const items: ContextMenuItem[] = [];
      if (selectedText) {
        items.push({
          id: "terminal-copy-selected",
          label: "复制选中文本",
          hint: "Ctrl+C",
          icon: <Copy className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => {
            void (async () => {
              const ok = await writeClipboardText(selectedText);
              if (ok) {
                toast({ type: "success", title: "已复制选中日志" });
              }
            })();
          },
        });
      }
      items.push({
        id: "terminal-copy-all",
        label: "复制全部日志",
        icon: <FileText className={MENU_ICON_CLASS} aria-hidden="true" />,
        disabled: logs.length === 0,
        onSelect: () => {
          void (async () => {
            const ok = await writeClipboardText(logs.join("\n"));
            if (ok) {
              toast({ type: "success", title: `已复制 ${logs.length} 条日志` });
            }
          })();
        },
      });
      items.push({ id: "terminal-divider", type: "divider" });
      items.push({
        id: "terminal-auto-scroll",
        label: "自动滚屏",
        checked: autoScroll,
        onSelect: toggleAutoScroll,
      });
      items.push({
        id: "terminal-clear",
        label: "清空终端日志",
        icon: <Trash2 className={MENU_ICON_CLASS} aria-hidden="true" />,
        danger: true,
        disabled: logs.length === 0 || clearing,
        onSelect: () => {
          void handleClear();
        },
      });
      const meta = {
        key: "terminal",
        targetId: "rcard_terminal",
        title: "终端实时日志",
        subtitle: `共 ${logs.length} 条记录`,
        icon: <TerminalIcon className={MENU_ICON_CLASS} aria-hidden="true" />,
      };
      if (contextMenu) {
        contextMenu.openMenu(
          { clientX: event.clientX, clientY: event.clientY },
          items,
          meta
        );
      } else {
        setFallbackMenu({
          x: event.clientX,
          y: event.clientY,
          title: meta.title,
          subtitle: meta.subtitle,
          items,
        });
      }
    },
    [autoScroll, clearing, contextMenu, handleClear, state.logs, toast, toggleAutoScroll]
  );

  const viewportHeightClass = standalone
    ? "h-[calc(100dvh_-_17rem)] min-h-[260px]"
    : "h-[240px]";

  return (
    <section
      className="gab-card overflow-hidden"
      aria-label="终端日志"
      onContextMenu={handleTerminalContextMenu}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={toggleOpen}
        onKeyDown={handleHeaderKeyDown}
        className="flex w-full cursor-pointer select-none items-center justify-between gap-2 border-b border-divider px-3.5 py-2.5 transition-colors hover:bg-surface-3/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-status-success/50"
      >
        <div className="flex min-w-0 items-center gap-2">
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
              open ? "rotate-0" : "-rotate-90"
            }`}
            aria-hidden="true"
          />
          <TerminalIcon className="h-[15px] w-[15px] shrink-0 text-ink-muted" aria-hidden="true" />
          <h2 className="truncate text-sm font-semibold text-ink-primary">终端日志</h2>
          <span className="gab-badge gab-badge-gray gab-badge-sm optical-tabular shrink-0 font-mono tabular-nums">
            {state.logs.length} 条
          </span>
        </div>
        <div
          className="flex shrink-0 items-center gap-1"
          onClick={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
        >
          {hasStoppable ? (
            <button
              type="button"
              onClick={handleQuickStop}
              className="gab-btn gab-btn-neutral gab-btn-sm"
              aria-label="终止运行"
              title="终止当前正在执行的任务"
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              终止
            </button>
          ) : null}
          <button
            type="button"
            aria-pressed={autoScroll}
            aria-label="自动滚屏"
            onClick={toggleAutoScroll}
            className={`inline-flex min-h-7 h-7 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-medium transition-colors ${
              autoScroll
                ? "border-[var(--gab-success-border)] bg-[var(--gab-success-soft)] text-status-success"
                : "border-divider bg-surface-3 text-ink-muted hover:text-ink-primary"
            }`}
            title="新日志自动滚动到底部"
          >
            <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{autoScroll ? "自动滚屏" : "已暂停"}</span>
          </button>
          <OpticalSelect
            options={filterOptions}
            value={effectiveFilter}
            onChange={setFilter}
            ariaLabel="日志筛选"
            size="xs"
            className="min-w-0"
            triggerClassName="max-w-[92px]"
          />
          <button
            type="button"
            onClick={() => {
              void handleClear();
            }}
            disabled={clearing}
            className="optical-btn-ghost inline-flex h-7 w-7 items-center justify-center rounded-lg disabled:opacity-50"
            aria-label="清空日志"
            title="清空日志"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      <OpticalCollapse open={open}>
        <div className="px-3 pb-3 pt-1">
          <div ref={scrollWrapRef}>
            <OpticalScrollArea
              className="rounded-lg border border-divider bg-[var(--gab-terminal-bg)]"
              viewportClassName={`${viewportHeightClass} p-2.5 sm:p-3 font-mono text-[13px] leading-5`}
            >
              {visibleLines.length === 0 ? (
                <p className="text-xs text-ink-muted">暂无日志输出</p>
              ) : (
                visibleLines.map((line, index) => (
                  <div
                    key={`${index}-${line.slice(0, 16)}`}
                    className={`whitespace-pre-wrap break-words ${severityClass(line)}`}
                  >
                    {renderLogLine(line)}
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
              triggerClassName="max-w-[116px]"
            />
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
              className="optical-input h-8 min-w-0 flex-1 font-mono text-[13px]"
            />
            <button
              type="button"
              onClick={() => {
                void submitStdin();
              }}
              disabled={!effectiveTarget || stdinText.length === 0 || sending}
              className="gab-btn gab-btn-primary shrink-0"
              aria-label="发送指令"
              title="发送指令"
            >
              <Send className="h-3.5 w-3.5" aria-hidden="true" />
              发送
            </button>
          </div>
        </div>
      </OpticalCollapse>

      {fallbackMenu && typeof document !== "undefined"
        ? createPortal(
            <div
              className="fixed inset-0 z-[9990]"
              onPointerDown={() => setFallbackMenu(null)}
              onContextMenu={(event) => {
                event.preventDefault();
                setFallbackMenu(null);
              }}
            >
              <div
                role="menu"
                aria-label={fallbackMenu.title}
                data-context-menu="true"
                data-context-menu-key="terminal"
                style={{ left: fallbackMenu.x, top: fallbackMenu.y }}
                className="fixed min-w-[188px] max-w-[280px] overflow-y-auto rounded-xl border border-divider bg-surface-2 p-1 text-ink-primary shadow-2xl"
                onPointerDown={(event) => event.stopPropagation()}
              >
                <div className="border-b border-divider/60 px-2.5 py-1.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-ink-primary">
                    <TerminalIcon className={MENU_ICON_CLASS} aria-hidden="true" />
                    <span className="truncate">{fallbackMenu.title}</span>
                  </div>
                  <div className="mt-0.5 truncate text-xs text-ink-muted">
                    {fallbackMenu.subtitle}
                  </div>
                </div>
                {fallbackMenu.items.map((item, index) => {
                  const itemType = item.type ?? "item";
                  const key = item.id ?? `${itemType}-${index}`;
                  if (itemType === "divider") {
                    return <div key={key} role="separator" className="my-1 h-px bg-divider" />;
                  }
                  if (itemType === "label") {
                    return (
                      <div
                        key={key}
                        role="presentation"
                        className="px-2.5 py-1 text-xs font-medium uppercase tracking-wider text-ink-muted"
                      >
                        {item.label ?? ""}
                      </div>
                    );
                  }
                  const disabled = item.disabled === true;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="menuitem"
                      disabled={disabled}
                      aria-label={item.label ?? ""}
                      aria-checked={item.checked === undefined ? undefined : item.checked}
                      data-context-menu-item={item.id ?? String(index)}
                      onClick={() => {
                        if (disabled) return;
                        setFallbackMenu(null);
                        item.onSelect?.();
                      }}
                      className={`flex w-full items-center gap-2 rounded-opt-sm px-2.5 py-1.5 text-left text-xs transition-colors duration-100 select-none ${
                        disabled
                          ? "cursor-not-allowed text-ink-subtle opacity-50"
                          : item.danger
                            ? "cursor-pointer text-status-danger hover:bg-status-danger/10"
                            : "cursor-pointer text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
                      }`}
                    >
                      {item.icon ? (
                        <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                          {item.icon}
                        </span>
                      ) : (
                        <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center font-mono text-xs">
                          {item.checked ? "✓" : ""}
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate">{item.label ?? ""}</span>
                      {item.hint ? (
                        <span className="ml-auto shrink-0 font-mono text-xs text-ink-muted">
                          {item.hint}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>,
            document.body
          )
        : null}
    </section>
  );
}
