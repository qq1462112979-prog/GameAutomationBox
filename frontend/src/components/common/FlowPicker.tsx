import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Folder, ListChecks, Zap } from "lucide-react";
import {
  GameIcon,
  ToolAvatar,
  type GameIconGame,
  type ToolAvatarTool,
} from "../../lib/icons.js";

const QUEUE_GROUP_KEY = "__queue__";
const UNCAT_GROUP_KEY = "__uncat__";

const VIEWPORT_MARGIN = 8;
const TRIGGER_GAP = 4;
const MIN_MENU_WIDTH = 360;
const COMPACT_MENU_WIDTH = 320;
const MAX_MENU_WIDTH = 520;
const MAX_MENU_HEIGHT = 320;
const FALLBACK_VIEWPORT_WIDTH = 1024;
const FALLBACK_VIEWPORT_HEIGHT = 768;

export type FlowPickerTargetType = "tool" | "queue";

export interface FlowPickerSelection {
  targetType: FlowPickerTargetType;
  targetId: string;
}

export type FlowPickerGame = GameIconGame;

export interface FlowPickerTool extends ToolAvatarTool {
  id: string;
  name?: string;
  game_id?: string;
  adapter_id?: string;
  execution_mode?: string;
  effective_execution_mode?: string;
  execution_mode_override?: string;
  use_gui_mode?: boolean;
  cli_exec_path?: string;
  gui_exec_path?: string;
  cli_args?: string;
  gui_args?: string;
  root_dir?: string;
  exec_path?: string;
  icon_key?: string;
  config_override_enabled?: boolean;
  config_override_mode?: string;
  blackbox_profile_files?: readonly string[];
  task_overrides?: readonly unknown[];
}

export interface FlowPickerQueue {
  id: string;
  name?: string;
  steps?: readonly { enabled?: boolean }[];
}

export interface FlowPickerAdapter {
  adapter_id: string;
  name?: string;
  execution_mode?: string;
  has_cli_flags?: boolean;
}

export interface FlowPickerProps {
  games: readonly FlowPickerGame[];
  tools: readonly FlowPickerTool[];
  queues?: readonly FlowPickerQueue[];
  /** Enables schedule-target mode: adds the Pipeline Queue group alongside games/scripts. */
  includeQueues?: boolean;
  value?: FlowPickerSelection | null;
  onChange: (next: FlowPickerSelection) => void;
  gameIconRevision?: number | string;
  toolIconRevisions?: Readonly<Record<string, number | string>>;
  adapters?: readonly FlowPickerAdapter[];
  disabled?: boolean;
  compact?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
}

type FlowGroupKind = "queue" | "game" | "uncat";

interface FlowGroup {
  key: string;
  kind: FlowGroupKind;
  label: string;
  count: number;
  game: FlowPickerGame | null;
}

interface FlowItem {
  targetType: FlowPickerTargetType;
  targetId: string;
  key: string;
  label: string;
  kind: "tool" | "queue";
  badgeText: string;
  tooltip: string;
  tool: FlowPickerTool | null;
}

interface ExecutionModeMeta {
  shortLabel: string;
  emptyArgsLabel: string;
}

interface MenuPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  placement: "top" | "bottom";
}

const EMPTY_QUEUES: readonly FlowPickerQueue[] = [];
const EMPTY_ADAPTERS: readonly FlowPickerAdapter[] = [];
const EMPTY_TOOL_REVISIONS: Readonly<Record<string, number | string>> = {};

function getAdapterSummary(
  adapterId: string,
  adapters: readonly FlowPickerAdapter[]
): FlowPickerAdapter | null {
  const aid = adapterId || "generic";
  return adapters.find((adapter) => adapter.adapter_id === aid) ?? null;
}

function getAdapterDisplayName(
  adapterId: string,
  adapters: readonly FlowPickerAdapter[]
): string {
  const aid = adapterId || "generic";
  const found = getAdapterSummary(aid, adapters);
  if (found?.name?.trim()) return found.name;
  return aid === "generic" ? "通用标准脚本适配器" : aid;
}

function resolveToolExecutionMode(
  tool: FlowPickerTool,
  adapters: readonly FlowPickerAdapter[]
): string {
  const isKnownMode = (value: string): boolean =>
    value === "cli" || value === "config_driven" || value === "gui_observe";

  const override = String(tool.execution_mode_override ?? "").trim().toLowerCase();
  if (isKnownMode(override)) return override;

  const effective = String(tool.effective_execution_mode ?? "").trim().toLowerCase();
  if (isKnownMode(effective)) return effective;

  const adapter = getAdapterSummary(tool.adapter_id || "generic", adapters);
  const declared = String(adapter?.execution_mode || "cli").trim().toLowerCase();
  if (isKnownMode(declared)) return declared;

  if ((tool.cli_args ?? "").trim() || adapter?.has_cli_flags) return "cli";
  if (!(tool.cli_exec_path ?? "").trim() && (tool.gui_exec_path ?? "").trim()) {
    return "gui_observe";
  }
  return "cli";
}

function getExecutionModeMeta(mode: string): ExecutionModeMeta {
  const normalized = String(mode || "cli").trim().toLowerCase();
  if (normalized === "gui_observe") {
    return { shortLabel: "GUI 观测", emptyArgsLabel: "(纯 GUI 启动 · 无参)" };
  }
  if (normalized === "config_driven") {
    return { shortLabel: "配置驱动", emptyArgsLabel: "(配置驱动 · 无参)" };
  }
  if (normalized === "auto") {
    return { shortLabel: "自动识别", emptyArgsLabel: "(未配置参数)" };
  }
  return { shortLabel: "CLI", emptyArgsLabel: "(未配置参数)" };
}

function isEnabledOverride(item: unknown): boolean {
  if (!item || typeof item !== "object") return false;
  return (item as { enabled?: unknown }).enabled !== false;
}

function buildFlowGroups(
  includeQueues: boolean,
  tools: readonly FlowPickerTool[],
  games: readonly FlowPickerGame[],
  queues: readonly FlowPickerQueue[]
): FlowGroup[] {
  const groups: FlowGroup[] = [];

  if (includeQueues && queues.length > 0) {
    groups.push({
      key: QUEUE_GROUP_KEY,
      kind: "queue",
      label: "流水线队列",
      count: queues.length,
      game: null,
    });
  }

  const gameIdSet = new Set<string>();
  for (const game of games) {
    if (!game.id) continue;
    gameIdSet.add(game.id);
    const count = tools.filter((tool) => tool.game_id === game.id).length;
    if (count > 0) {
      groups.push({
        key: game.id,
        kind: "game",
        label: (game.name ?? "").trim() || game.id,
        count,
        game,
      });
    }
  }

  const uncategorizedCount = tools.filter(
    (tool) => !tool.game_id || !gameIdSet.has(tool.game_id)
  ).length;
  if (uncategorizedCount > 0) {
    groups.push({
      key: UNCAT_GROUP_KEY,
      kind: "uncat",
      label: "未归类",
      count: uncategorizedCount,
      game: null,
    });
  }

  return groups;
}

function buildFlowItems(
  groupKey: string,
  includeQueues: boolean,
  tools: readonly FlowPickerTool[],
  games: readonly FlowPickerGame[],
  queues: readonly FlowPickerQueue[],
  adapters: readonly FlowPickerAdapter[]
): FlowItem[] {
  if (includeQueues && groupKey === QUEUE_GROUP_KEY) {
    return queues.map((queue) => {
      const steps = queue.steps ?? [];
      const enabledCount = steps.filter((step) => step && step.enabled).length;
      const label = (queue.name ?? "").trim() || "日常集中执行序列";
      return {
        targetType: "queue",
        targetId: queue.id,
        key: `queue:${queue.id}`,
        label,
        kind: "queue",
        badgeText: `${enabledCount}/${steps.length} 步`,
        tooltip: `流水线队列: ${label} (已启用 ${enabledCount}/${steps.length} 步)`,
        tool: null,
      };
    });
  }

  const gameIdSet = new Set<string>();
  for (const game of games) {
    if (game.id) gameIdSet.add(game.id);
  }
  const matchedTools =
    groupKey === UNCAT_GROUP_KEY
      ? tools.filter((tool) => !tool.game_id || !gameIdSet.has(tool.game_id))
      : tools.filter((tool) => tool.game_id === groupKey);

  return matchedTools.map((tool) => {
    const execMode = resolveToolExecutionMode(tool, adapters);
    const execMeta = getExecutionModeMeta(execMode);
    const adapterName = getAdapterDisplayName(tool.adapter_id ?? "generic", adapters);
    const rawArgs = (
      execMode === "gui_observe"
        ? tool.gui_args || tool.cli_args
        : tool.cli_args || tool.gui_args
    ) || "";
    const argsDesc = rawArgs.trim() || execMeta.emptyArgsLabel;

    const overrideMode = (tool.config_override_mode || "sequence").toLowerCase();
    const blackboxFiles = tool.blackbox_profile_files ?? [];
    const overrides = tool.task_overrides ?? [];
    const hasBlackbox = Boolean(
      tool.config_override_enabled &&
        overrideMode === "blackbox" &&
        Array.isArray(blackboxFiles) &&
        blackboxFiles.length > 0
    );
    const hasSequence = Boolean(
      tool.config_override_enabled &&
        overrideMode !== "blackbox" &&
        Array.isArray(overrides) &&
        overrides.length > 0
    );

    let badgeText = "";
    if (hasBlackbox) {
      badgeText = "黑盒";
    } else if (hasSequence) {
      const enabledCount = overrides.filter(isEnabledOverride).length;
      badgeText = `预设 ${enabledCount}/${overrides.length}`;
    }

    const label = (tool.name ?? "").trim() || tool.id;
    return {
      targetType: "tool",
      targetId: tool.id,
      key: `tool:${tool.id}`,
      label,
      kind: "tool",
      badgeText,
      tooltip: `${label}\n适配器: ${adapterName} (${execMeta.shortLabel})\n参数: ${argsDesc}`,
      tool,
    };
  });
}

function resolveGroupKeyFromSelection(
  selection: FlowPickerSelection | null | undefined,
  groups: readonly FlowGroup[],
  includeQueues: boolean,
  tools: readonly FlowPickerTool[],
  games: readonly FlowPickerGame[]
): string {
  if (selection?.targetType === "queue" && includeQueues) {
    const hasQueueGroup = groups.some((group) => group.key === QUEUE_GROUP_KEY);
    return hasQueueGroup ? QUEUE_GROUP_KEY : groups[0]?.key ?? "";
  }

  if (selection?.targetType === "tool" && selection.targetId) {
    const tool = tools.find((candidate) => candidate.id === selection.targetId);
    if (tool) {
      if (tool.game_id && games.some((game) => game.id === tool.game_id)) {
        return tool.game_id;
      }
      return UNCAT_GROUP_KEY;
    }
  }

  return groups[0]?.key ?? "";
}

function QueueGlyph() {
  return (
    <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-accent-bg text-accent-fg">
      <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
    </span>
  );
}

function renderGroupIcon(group: FlowGroup, revision?: number | string) {
  if (group.kind === "queue") return <QueueGlyph />;
  if (group.kind === "uncat") {
    return (
      <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-surface-3 text-ink-muted">
        <Folder className="h-3.5 w-3.5" aria-hidden="true" />
      </span>
    );
  }
  return <GameIcon game={group.game} size={20} revision={revision} />;
}

function renderItemIcon(item: FlowItem, revision?: number | string) {
  if (item.kind === "queue") return <QueueGlyph />;
  return <ToolAvatar tool={item.tool} size={20} revision={revision} />;
}

/**
 * Unified legacy flow-picker port with two modes:
 * - Tool Flow Mode (`includeQueues` false): pick a script grouped by Game / Uncategorized.
 * - Schedule Target Mode (`includeQueues` true): pick a Pipeline Queue or Script in one picker.
 *
 * The popover is rendered in a `document.body` portal, clamped to the viewport, and
 * dismisses on outside pointerdown, Escape, resize, or outside scroll.
 */
export function FlowPicker({
  games,
  tools,
  queues = EMPTY_QUEUES,
  includeQueues = false,
  value = null,
  onChange,
  gameIconRevision,
  toolIconRevisions = EMPTY_TOOL_REVISIONS,
  adapters = EMPTY_ADAPTERS,
  disabled = false,
  compact = false,
  placeholder = "请选择流程...",
  ariaLabel,
  className = "",
}: FlowPickerProps) {
  const popoverId = `flow-picker-${useId().replace(/:/g, "")}`;
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);
  const [activeGroupKey, setActiveGroupKey] = useState("");

  const groups = useMemo(
    () => buildFlowGroups(includeQueues, tools, games, queues),
    [games, includeQueues, queues, tools]
  );

  const committedGroupKey = useMemo(
    () => resolveGroupKeyFromSelection(value, groups, includeQueues, tools, games),
    [games, groups, includeQueues, tools, value]
  );

  const committedItems = useMemo(
    () =>
      buildFlowItems(
        committedGroupKey,
        includeQueues,
        tools,
        games,
        queues,
        adapters
      ),
    [adapters, committedGroupKey, games, includeQueues, queues, tools]
  );

  const selectedItem = useMemo(() => {
    if (!value || !value.targetId) return null;
    return (
      committedItems.find(
        (item) =>
          item.targetType === value.targetType && item.targetId === value.targetId
      ) ?? null
    );
  }, [committedItems, value]);

  const selectedGroup =
    selectedItem?.kind === "queue"
      ? groups.find((group) => group.key === QUEUE_GROUP_KEY) ?? null
      : groups.find((group) => group.key === committedGroupKey) ?? null;

  const effectiveGroupKey = groups.some((group) => group.key === activeGroupKey)
    ? activeGroupKey
    : committedGroupKey;
  const activeGroup = groups.find((group) => group.key === effectiveGroupKey) ?? null;

  const activeItems = useMemo(
    () =>
      buildFlowItems(
        effectiveGroupKey,
        includeQueues,
        tools,
        games,
        queues,
        adapters
      ),
    [adapters, effectiveGroupKey, games, includeQueues, queues, tools]
  );

  const isMenuVisible = open && menuPos !== null;
  const hasValue = Boolean(value && value.targetId);
  const displayLabel = selectedItem
    ? selectedItem.kind === "tool" &&
      selectedGroup &&
      selectedGroup.kind !== "queue" &&
      selectedGroup.label
      ? `[${selectedGroup.label}] ${selectedItem.label}`
      : selectedItem.label
    : hasValue
      ? value?.targetId ?? ""
      : placeholder;
  const displayTooltip = selectedItem
    ? selectedItem.tooltip
    : hasValue
      ? value?.targetId ?? ""
      : "点击选择流程";
  const displayBadge = selectedItem?.badgeText ?? "";
  const isPlaceholder = !selectedItem && !hasValue;

  const selectedToolRevision =
    selectedItem?.tool?.id !== undefined
      ? toolIconRevisions[selectedItem.tool.id]
      : undefined;

  const closeMenu = useCallback((restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const openMenu = useCallback(() => {
    if (disabled) return;
    setActiveGroupKey(committedGroupKey);
    setOpen(true);
  }, [committedGroupKey, disabled]);

  const selectItem = useCallback(
    (item: FlowItem) => {
      setOpen(false);
      onChange({ targetType: item.targetType, targetId: item.targetId });
      triggerRef.current?.focus();
    },
    [onChange]
  );

  const handleGroupClick = useCallback(
    (groupKey: string) => {
      const items = buildFlowItems(
        groupKey,
        includeQueues,
        tools,
        games,
        queues,
        adapters
      );
      if (items.length === 0) return;
      if (items.length === 1) {
        const onlyItem = items[0];
        if (onlyItem) selectItem(onlyItem);
        return;
      }
      setActiveGroupKey(groupKey);
    },
    [adapters, games, includeQueues, queues, selectItem, tools]
  );

  // Close automatically when the trigger becomes disabled.
  useEffect(() => {
    if (disabled && open) setOpen(false);
  }, [disabled, open]);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw =
      window.innerWidth ||
      document.documentElement.clientWidth ||
      FALLBACK_VIEWPORT_WIDTH;
    const vh =
      window.innerHeight ||
      document.documentElement.clientHeight ||
      FALLBACK_VIEWPORT_HEIGHT;
    const menu = menuRef.current;

    const fallbackHeight = 220;
    const measuredHeight = menu
      ? Math.max(menu.scrollHeight, menu.offsetHeight) || fallbackHeight
      : fallbackHeight;
    const naturalHeight = Math.min(measuredHeight, MAX_MENU_HEIGHT);

    const minWidth = compact ? COMPACT_MENU_WIDTH : MIN_MENU_WIDTH;
    const desiredWidth = Math.max(rect.width, minWidth);
    const width = Math.min(
      desiredWidth,
      MAX_MENU_WIDTH,
      Math.max(160, vw - VIEWPORT_MARGIN * 2)
    );

    let left = rect.left;
    left = Math.min(
      Math.max(left, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN)
    );

    const spaceBelow = vh - rect.bottom - TRIGGER_GAP - VIEWPORT_MARGIN;
    const spaceAbove = rect.top - TRIGGER_GAP - VIEWPORT_MARGIN;
    const placement: "top" | "bottom" =
      naturalHeight <= spaceBelow || spaceBelow >= spaceAbove ? "bottom" : "top";
    const available = placement === "bottom" ? spaceBelow : spaceAbove;
    const maxHeight = Math.max(120, Math.min(naturalHeight, Math.floor(available)));
    const visibleHeight = Math.min(naturalHeight, maxHeight);

    let top =
      placement === "bottom"
        ? rect.bottom + TRIGGER_GAP
        : rect.top - TRIGGER_GAP - visibleHeight;
    top = Math.min(
      Math.max(top, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, vh - visibleHeight - VIEWPORT_MARGIN)
    );

    const next: MenuPosition = {
      top: Math.round(top),
      left: Math.round(left),
      width: Math.round(width),
      maxHeight: Math.round(maxHeight),
      placement,
    };
    setMenuPos((prev) => {
      if (
        prev &&
        prev.top === next.top &&
        prev.left === next.left &&
        prev.width === next.width &&
        prev.maxHeight === next.maxHeight &&
        prev.placement === next.placement
      ) {
        return prev;
      }
      return next;
    });
  }, [compact]);

  useLayoutEffect(() => {
    if (!open || disabled) return;
    updatePosition();
  }, [
    activeItems.length,
    disabled,
    effectiveGroupKey,
    groups.length,
    open,
    updatePosition,
  ]);

  // Outside pointerdown / Escape / resize / outside scroll dismissal.
  useEffect(() => {
    if (!open) return;

    const isInside = (target: EventTarget | null): boolean => {
      if (!(target instanceof Node)) return false;
      return Boolean(
        triggerRef.current?.contains(target) || menuRef.current?.contains(target)
      );
    };

    const handlePointerDown = (event: Event): void => {
      if (isInside(event.target)) return;
      setOpen(false);
    };

    const handleScroll = (event: Event): void => {
      if (isInside(event.target)) return;
      setOpen(false);
    };

    const handleResize = (): void => {
      setOpen(false);
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("mousedown", handlePointerDown, true);
    document.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleResize);
    document.addEventListener("keydown", handleKeyDown, true);

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("mousedown", handlePointerDown, true);
      document.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [open]);

  const handleTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      const menu = menuRef.current;
      if (!menu) return;
      const preferred =
        menu.querySelector<HTMLButtonElement>(
          'button[data-flow-item="true"][aria-current="true"]'
        ) ?? menu.querySelector<HTMLButtonElement>('button[data-flow-option="true"]');
      preferred?.focus();
      return;
    }
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    }
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    const menu = menuRef.current;
    if (!menu) return;
    const buttons = Array.from(
      menu.querySelectorAll<HTMLButtonElement>(
        'button[data-flow-option="true"]:not(:disabled)'
      )
    );
    if (buttons.length === 0) return;

    const activeElement = document.activeElement;
    const currentIndex =
      activeElement instanceof HTMLButtonElement ? buttons.indexOf(activeElement) : -1;
    let nextIndex = 0;
    if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = buttons.length - 1;
    } else if (event.key === "ArrowDown") {
      nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % buttons.length;
    } else {
      nextIndex =
        currentIndex < 0
          ? buttons.length - 1
          : (currentIndex - 1 + buttons.length) % buttons.length;
    }
    event.preventDefault();
    buttons[nextIndex]?.focus();
  };

  const canPortal = typeof document !== "undefined";

  const triggerClasses = [
    "optical-prism prism-hover inline-flex w-full max-w-full items-center gap-2 rounded-opt-md bg-surface-2 font-medium text-ink-primary transition-colors duration-150 hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg disabled:cursor-not-allowed disabled:opacity-50",
    compact
      ? "h-7 min-w-[180px] px-2 text-[11px]"
      : "h-8 min-w-[220px] px-2.5 text-xs",
    open ? "bg-surface-3 ring-1 ring-accent-fg/40" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const menuStyle: CSSProperties = menuPos
    ? {
        top: `${menuPos.top}px`,
        left: `${menuPos.left}px`,
        width: `${menuPos.width}px`,
        maxHeight: `${menuPos.maxHeight}px`,
      }
    : {
        top: "0px",
        left: "0px",
        width: `${compact ? COMPACT_MENU_WIDTH : MIN_MENU_WIDTH}px`,
        maxHeight: `${MAX_MENU_HEIGHT}px`,
      };

  const columnMaxHeight = menuPos
    ? `${Math.max(96, menuPos.maxHeight - 12)}px`
    : `${MAX_MENU_HEIGHT - 12}px`;

  return (
    <div
      className={["relative inline-flex max-w-full", className]
        .filter(Boolean)
        .join(" ")}
    >
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-label={ariaLabel ?? "选择流程"}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={popoverId}
        disabled={disabled}
        title={displayTooltip}
        onClick={() => {
          if (open) closeMenu(false);
          else openMenu();
        }}
        onKeyDown={handleTriggerKeyDown}
        className={triggerClasses}
      >
        {selectedItem ? (
          selectedItem.kind === "queue" ? (
            <QueueGlyph />
          ) : (
            <ToolAvatar
              tool={selectedItem.tool}
              size={compact ? 18 : 20}
              revision={selectedToolRevision}
            />
          )
        ) : (
          <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center text-ink-muted">
            <Zap className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        )}
        <span
          className={`min-w-0 flex-1 truncate text-left ${
            isPlaceholder ? "text-ink-subtle" : "text-ink-primary"
          }`}
        >
          {displayLabel}
        </span>
        {displayBadge ? (
          <span className="shrink-0 rounded-full bg-accent-bg px-1.5 py-0.5 text-[10px] font-medium leading-4 text-accent-fg">
            {displayBadge}
          </span>
        ) : null}
        <ChevronDown
          className={`h-3 w-3 shrink-0 text-ink-muted transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
        />
      </button>

      {canPortal && open
        ? createPortal(
            <div
              ref={menuRef}
              id={popoverId}
              role="dialog"
              aria-label={ariaLabel ?? "选择流程"}
              aria-hidden={!isMenuVisible}
              data-open={isMenuVisible ? "true" : "false"}
              data-placement={menuPos?.placement ?? "bottom"}
              className="optical-popover optical-prism prism-hover flex flex-col bg-surface-2 p-1.5"
              style={menuStyle}
              onKeyDown={handleMenuKeyDown}
            >
              {groups.length === 0 ? (
                <div
                  className="px-3 py-4 text-center text-xs text-ink-muted"
                  style={{ maxHeight: columnMaxHeight }}
                >
                  请先在脚本库中添加脚本
                </div>
              ) : (
                <div
                  className="flex min-h-0 flex-1 overflow-hidden"
                  style={{ maxHeight: columnMaxHeight }}
                >
                  <div
                    role="group"
                    aria-label="游戏与分类"
                    className="optical-thin-scroll flex w-[152px] shrink-0 flex-col gap-0.5 overflow-y-auto py-0.5 pr-1.5"
                  >
                    {groups.map((group, index) => {
                      const isActive = group.key === effectiveGroupKey;
                      const needDivider =
                        includeQueues &&
                        index === 1 &&
                        groups[0]?.kind === "queue";
                      return (
                        <div key={group.key} className="contents">
                          {needDivider ? (
                            <div
                              className="my-1 h-px shrink-0 bg-divider"
                              aria-hidden="true"
                            />
                          ) : null}
                          <button
                            type="button"
                            data-flow-option="true"
                            data-flow-group={group.key}
                            aria-pressed={isActive}
                            title={`所属分类: ${group.label} (${group.count} 项)`}
                            onClick={() => handleGroupClick(group.key)}
                            className={[
                              "flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-opt-sm px-2 py-1.5 text-left text-xs transition-colors duration-100",
                              isActive
                                ? "bg-accent-bg text-ink-primary"
                                : "text-ink-secondary hover:bg-surface-3 hover:text-ink-primary",
                            ].join(" ")}
                          >
                            {renderGroupIcon(group, gameIconRevision)}
                            <span className="min-w-0 flex-1 truncate">
                              {group.label}
                            </span>
                            <span className="optical-tabular shrink-0 rounded-full bg-surface-3 px-1.5 py-0.5 font-mono text-[10px] leading-4 text-ink-muted">
                              {group.count}
                            </span>
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mx-0.5 w-px shrink-0 self-stretch bg-divider" aria-hidden="true" />

                  <div
                    role="group"
                    aria-label="可选流程"
                    className="optical-thin-scroll flex min-w-0 flex-1 flex-col gap-0.5 overflow-y-auto py-0.5 pl-1.5"
                  >
                    {activeItems.length === 0 ? (
                      <div className="px-2 py-4 text-center text-xs text-ink-muted">
                        {activeGroup ? "当前分类下暂无脚本流程" : "请先在脚本库中添加脚本"}
                      </div>
                    ) : (
                      activeItems.map((item) => {
                        const isSelected = Boolean(
                          value &&
                            value.targetType === item.targetType &&
                            value.targetId === item.targetId
                        );
                        const itemRevision =
                          item.tool?.id !== undefined
                            ? toolIconRevisions[item.tool.id]
                            : undefined;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            data-flow-option="true"
                            data-flow-item="true"
                            data-flow-type={item.targetType}
                            data-flow-id={item.targetId}
                            aria-current={isSelected ? "true" : undefined}
                            title={item.tooltip}
                            onClick={() => selectItem(item)}
                            className={[
                              "flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-opt-sm px-2 py-1.5 text-left text-xs transition-colors duration-100",
                              isSelected
                                ? "bg-accent-bg text-ink-primary"
                                : "text-ink-secondary hover:bg-surface-3 hover:text-ink-primary",
                            ].join(" ")}
                          >
                            {renderItemIcon(item, itemRevision)}
                            <span className="min-w-0 flex-1 truncate">
                              {item.label}
                            </span>
                            {item.badgeText ? (
                              <span className="shrink-0 rounded-full bg-accent-bg px-1.5 py-0.5 text-[10px] font-medium leading-4 text-accent-fg">
                                {item.badgeText}
                              </span>
                            ) : null}
                            {isSelected ? (
                              <Check
                                className="h-3.5 w-3.5 shrink-0 text-accent-fg"
                                aria-hidden="true"
                              />
                            ) : null}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
