import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronRight,
  FolderOpen,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ScanSearch,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import * as clientApi from "../../api/client.js";
import {
  checkManagedToolUpdate,
  deleteGame,
  deleteTool,
  executeManagedToolUpdate,
  fetchManagedTools,
  getLocalDiscoverySummary,
  getToolUpdateProgress as fetchToolUpdateProgress,
  launchGame,
  openLocalToolsFolder,
  saveTool,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  GameEntry,
  LocalDiscoverySummary,
  ManagedToolUnit,
  ToolConfig,
} from "../../api/types.js";
import { GameIcon } from "../../lib/icons.js";
import {
  STORAGE_DISCOVERY_DISMISSED,
  usePersistedString,
} from "../../lib/uiMemory.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import {
  useContextMenu,
  type ContextMenuContextValue,
  type ContextMenuItem,
  type ContextMenuMeta,
} from "../common/ContextMenu.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";
import { GameModal } from "./GameModal.js";
import { ProcessDetailView } from "./ProcessDetailView.js";
import { ToolDiscoveryModal } from "./ToolDiscoveryModal.js";
import { ToolGroupCard } from "./ToolGroupCard.js";
import { ToolSettingsModal } from "./ToolSettingsModal.js";
import {
  cloneSiblingTool,
  createEmptyTool,
  getPlatformLabel,
  getProcessPolicyLabel,
  normalizeDirPath,
  normalizeProcessNames,
} from "./toolsConstants.js";

export const ACTIVE_GAME_STORAGE_KEY = "gab_active_game_id";
export const UNCATEGORIZED_TAB_ID = "__uncategorized__";

const MENU_ICON_CLASS = "h-3.5 w-3.5 shrink-0";

const UPDATE_POLL_INTERVAL_MS = 1200;
const UPDATE_MAX_POLL_ATTEMPTS = 150;
const UPDATE_TERMINAL_STATUSES = new Set([
  "completed",
  "done",
  "success",
  "failed",
  "error",
  "idle",
  "unknown",
]);
const UPDATE_SUCCESS_STATUSES = new Set(["completed", "done", "success"]);
const UPDATE_FAILURE_STATUSES = new Set(["failed", "error"]);

interface FallbackGameMenuState {
  x: number;
  y: number;
  title: string;
  subtitle: string;
  items: ContextMenuItem[];
}

interface OpenDirResponse {
  success?: boolean;
  tools_dir?: string;
  message?: string;
  error?: string;
}

interface ToolGroup {
  groupKey: string;
  displayName: string;
  representativeTool: ToolConfig;
  processes: ToolConfig[];
  adapter: AdapterSummaryItem | null;
  isInToolsDir: boolean;
}

type UpdateProgressRecord = Record<string, unknown>;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

function readStoredTabId(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(ACTIVE_GAME_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function buildDiscoverySignature(summary: LocalDiscoverySummary | null): string {
  if (!summary) return "";
  const folders = Array.isArray(summary.unmanaged_folders)
    ? summary.unmanaged_folders
        .filter((folder): folder is string => typeof folder === "string")
        .map((folder) => folder.trim())
        .filter((folder) => folder.length > 0)
        .sort((a, b) => a.localeCompare(b))
    : [];
  if (folders.length > 0) return folders.join("|");
  return `${summary.tools_dir}::${summary.managed_count}::${summary.unmanaged_count}`;
}

async function callOpenLocalToolsFolder(): Promise<OpenDirResponse> {
  const result: unknown = await openLocalToolsFolder();
  if (result && typeof result === "object") {
    return result as OpenDirResponse;
  }
  return {};
}

function useOptionalContextMenu(): ContextMenuContextValue | null {
  try {
    return useContextMenu();
  } catch {
    // ContextMenuProvider is optional for isolated renders of the workspace.
    return null;
  }
}

function detectGameIconApi(): boolean {
  try {
    const namespace = clientApi as unknown as Record<string, unknown>;
    return typeof namespace.getGameIconUrl === "function";
  } catch {
    return false;
  }
}

const GAME_ICON_API_AVAILABLE = detectGameIconApi();

function WorkspaceGameIcon({
  game,
  size,
  revision,
}: {
  game: GameEntry;
  size: number;
  revision: number;
}) {
  if (GAME_ICON_API_AVAILABLE) {
    return <GameIcon game={game} size={size} revision={revision} />;
  }
  const name = (game.name || game.id || "").trim();
  const initials = Array.from(name).slice(0, size >= 32 ? 2 : 1).join("") || "G";
  return (
    <span
      role="img"
      aria-label={name ? `${name} 图标` : "游戏图标"}
      title={name || undefined}
      className="inline-flex shrink-0 select-none items-center justify-center rounded-[6px] bg-surface-2 font-semibold leading-none text-ink-secondary"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, Math.round(size * 0.42)),
      }}
    >
      {initials}
    </span>
  );
}

function FallbackGameContextMenu({
  menu,
  onClose,
}: {
  menu: FallbackGameMenuState | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!menu) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [menu, onClose]);

  if (!menu || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9990]"
      onPointerDown={onClose}
      onContextMenu={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div
        role="menu"
        aria-label={menu.title || "游戏上下文菜单"}
        data-context-menu="true"
        data-context-menu-key="game"
        style={{ left: menu.x, top: menu.y }}
        className="gab-popover-enter fixed max-h-[min(420px,calc(100vh-16px))] min-w-[188px] max-w-[280px] overflow-y-auto rounded-opt-lg bg-surface-2 p-1 text-ink-primary shadow-2xl"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="px-2.5 py-1.5">
          <div className="truncate text-xs font-semibold text-ink-primary">
            {menu.title}
          </div>
          {menu.subtitle ? (
            <div className="mt-0.5 truncate text-xs text-ink-secondary">
              {menu.subtitle}
            </div>
          ) : null}
        </div>
        {menu.items.map((item, index) => {
          const itemType = item.type ?? "item";
          const key = item.id ?? `${itemType}-${index}`;
          if (itemType === "divider") {
            return (
              <div
                key={key}
                role="separator"
                className="my-1 h-px bg-divider"
              />
            );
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
              data-context-menu-item={item.id ?? String(index)}
              onClick={(event) => {
                event.stopPropagation();
                if (disabled) return;
                onClose();
                item.onSelect?.();
              }}
              className={`flex w-full items-center gap-2 rounded-opt-sm px-2.5 py-1.5 text-left text-xs transition-colors duration-100 select-none disabled:cursor-not-allowed disabled:text-ink-muted ${
                item.danger
                  ? "text-status-danger hover:bg-status-danger/10"
                  : "text-ink-secondary hover:bg-surface-hover hover:text-ink-primary"
              }`}
            >
              <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                {item.icon}
              </span>
              <span className="min-w-0 flex-1 truncate">{item.label ?? ""}</span>
            </button>
          );
        })}
      </div>
    </div>,
    document.body
  );
}

function normalizeAdapters(raw: unknown): AdapterSummaryItem[] {
  const source = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? Object.values(raw as Record<string, unknown>)
      : [];
  return source.filter((item): item is AdapterSummaryItem => {
    if (!item || typeof item !== "object") return false;
    const candidate = item as Record<string, unknown>;
    return typeof candidate.adapter_id === "string" && candidate.adapter_id.trim().length > 0;
  }) as AdapterSummaryItem[];
}

function computeToolGroupKey(tool: ToolConfig): string {
  const raw = (tool.root_dir ?? "").trim();
  if (!raw) return `standalone:${tool.id}`;
  const normalized = normalizeDirPath(raw)
    .replace(/\//g, "\\")
    .replace(/\\{2,}/g, "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
  return normalized || `standalone:${tool.id}`;
}

function rootDirBasename(rootDir?: string): string {
  const normalized = normalizeDirPath(rootDir ?? "");
  const stripped = normalized.replace(/[\\/]+$/, "");
  if (!stripped) return "";
  const parts = stripped.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? "";
}

function isToolsDirPath(rootDir?: string): boolean {
  const raw = (rootDir ?? "").trim();
  if (!raw) return false;
  const normalized = raw.replace(/\//g, "\\").toLowerCase();
  return (
    normalized === "tools" ||
    normalized.startsWith("tools\\") ||
    normalized.includes("\\tools\\")
  );
}

function buildGamePathSummary(game: GameEntry): string {
  const parts: string[] = [];
  if ((game.platform ?? "emulator") === "emulator" && game.emulator_dir) {
    const emuPath = game.emulator_dir.trim();
    if (emuPath) {
      parts.push(emuPath, `索引 #${game.emulator_index ?? 0}`);
    }
  }
  const extraExecRaw = (game as GameEntry & { exec_path?: unknown }).exec_path;
  const extraExecPath = typeof extraExecRaw === "string" ? extraExecRaw.trim() : "";
  const execPath = (game.game_exec_path || extraExecPath || "").trim();
  if (execPath) parts.push(execPath);
  return parts.join(" · ");
}

/**
 * Tools workspace (`Vercel × Optical Lens v3.0`): 3-tier Game -> Tool -> Process
 * architecture with global game/tool toolbar, game tab strip, active game card,
 * tool group cards, and drill-down process detail view.
 */
export function ToolsWorkspaceView() {
  const {
    state,
    stateLoaded,
    refreshState,
    openSettingsTab,
    gameIconRevision,
    bumpGameIconRevision,
    refreshLocalDiscovery,
  } = useGabStore();
  const toast = useGabToast();
  const contextMenu = useOptionalContextMenu();
  const iconRevision =
    typeof gameIconRevision === "number" ? gameIconRevision : 0;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const games: GameEntry[] = state.config?.games ?? [];
  const tools = (state.config?.tools ?? []) as unknown as ToolConfig[];
  const runningTools = state.running_tools ?? {};

  const adapters = useMemo<AdapterSummaryItem[]>(
    () => normalizeAdapters(state.adapters),
    [state.adapters]
  );
  const adapterById = useMemo(() => {
    const map = new Map<string, AdapterSummaryItem>();
    for (const adapter of adapters) map.set(adapter.adapter_id, adapter);
    return map;
  }, [adapters]);

  const [dismissedDiscoverySignature, setDismissedDiscoverySignature] =
    usePersistedString<string>(STORAGE_DISCOVERY_DISMISSED, "");

  const [activeTabId, setActiveTabId] = useState<string>(readStoredTabId);
  const [selectedProcessId, setSelectedProcessId] = useState<string | null>(null);
  const [collapseAllSignal, setCollapseAllSignal] = useState<{
    seq: number;
    expanded: boolean;
  }>({ seq: 0, expanded: true });

  const [gameModalOpen, setGameModalOpen] = useState(false);
  const [editingGame, setEditingGame] = useState<GameEntry | null>(null);
  const [deleteGameTarget, setDeleteGameTarget] = useState<GameEntry | null>(null);
  const [deleteGameBusy, setDeleteGameBusy] = useState(false);

  const [deleteProcessTarget, setDeleteProcessTarget] = useState<ToolConfig | null>(
    null
  );
  const [deleteProcessBusy, setDeleteProcessBusy] = useState(false);

  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [toolSettingsTarget, setToolSettingsTarget] = useState<{
    tool: ToolConfig;
    siblingCount: number;
  } | null>(null);

  const [summary, setSummary] = useState<LocalDiscoverySummary | null>(null);
  const [openingToolsDir, setOpeningToolsDir] = useState(false);
  const [checkingAllUpdates, setCheckingAllUpdates] = useState(false);
  const [checkingUpdateByRepId, setCheckingUpdateByRepId] = useState<
    Record<string, boolean>
  >({});
  const [executingUpdateByRepId, setExecutingUpdateByRepId] = useState<
    Record<string, boolean>
  >({});
  const [updateProgressByRepId, setUpdateProgressByRepId] = useState<
    Record<string, UpdateProgressRecord | null>
  >({});

  const [managedUnits, setManagedUnits] = useState<ManagedToolUnit[]>([]);

  const [creating, setCreating] = useState(false);
  const [launchingGameId, setLaunchingGameId] = useState<string | null>(null);
  const [fallbackGameMenu, setFallbackGameMenu] =
    useState<FallbackGameMenuState | null>(null);

  const closeFallbackGameMenu = useCallback(() => {
    setFallbackGameMenu(null);
  }, []);

  const loadDiscovery = useCallback(async () => {
    try {
      const res = await getLocalDiscoverySummary();
      if (res && res.success !== false) {
        setSummary(res);
      }
    } catch {
      // Discovery is an enhancement; offline/unsupported backends stay silent.
    }
  }, []);

  useEffect(() => {
    void loadDiscovery();
  }, [loadDiscovery, tools.length]);

  useEffect(() => {
    let cancelled = false;
    const loader =
      typeof fetchManagedTools === "function" ? fetchManagedTools : null;
    if (!loader) return undefined;
    void Promise.resolve()
      .then(() => loader())
      .then((response) => {
        if (cancelled) return;
        const list = Array.isArray(response?.tools)
          ? response.tools
          : Array.isArray(response?.managed_tools)
            ? response.managed_tools
            : [];
        setManagedUnits(list);
      })
      .catch(() => {
        // Managed tool metadata is an optional enhancement over local path inference.
      });
    return () => {
      cancelled = true;
    };
  }, [tools.length, stateLoaded]);

  const resolvedTabId = useMemo(() => {
    if (activeTabId === UNCATEGORIZED_TAB_ID) return UNCATEGORIZED_TAB_ID;
    if (activeTabId && games.some((game) => game.id === activeTabId)) {
      return activeTabId;
    }
    return games[0]?.id ?? UNCATEGORIZED_TAB_ID;
  }, [activeTabId, games]);

  useEffect(() => {
    try {
      window.localStorage.setItem(ACTIVE_GAME_STORAGE_KEY, activeTabId);
    } catch {
      // localStorage unavailable: keep in-memory tab selection only.
    }
  }, [activeTabId]);

  useEffect(() => {
    if (!stateLoaded) return;
    if (resolvedTabId !== activeTabId) {
      setActiveTabId(resolvedTabId);
      setSelectedProcessId(null);
    }
  }, [stateLoaded, resolvedTabId, activeTabId]);

  const switchTab = useCallback((nextTabId: string) => {
    setSelectedProcessId(null);
    setActiveTabId(nextTabId);
  }, []);

  const toolById = useMemo(
    () => new Map(tools.map((tool) => [tool.id, tool])),
    [tools]
  );

  const uncategorizedTools = useMemo(() => {
    const gameIds = new Set(games.map((game) => game.id));
    return tools.filter((tool) => !tool.game_id || !gameIds.has(tool.game_id));
  }, [games, tools]);

  const toolCountByGame = useMemo(() => {
    const counts = new Map<string, number>();
    const gameIds = new Set(games.map((game) => game.id));
    for (const tool of tools) {
      if (tool.game_id && gameIds.has(tool.game_id)) {
        counts.set(tool.game_id, (counts.get(tool.game_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [games, tools]);

  const activeGame = useMemo(
    () =>
      resolvedTabId === UNCATEGORIZED_TAB_ID
        ? null
        : games.find((game) => game.id === resolvedTabId) ?? null,
    [games, resolvedTabId]
  );

  const visibleTools = useMemo(() => {
    if (resolvedTabId === UNCATEGORIZED_TAB_ID) return uncategorizedTools;
    return tools.filter((tool) => tool.game_id === resolvedTabId);
  }, [resolvedTabId, tools, uncategorizedTools]);

  const showUncategorizedTab =
    uncategorizedTools.length > 0 || games.length === 0;

  const discoverySignature = useMemo(
    () => buildDiscoverySignature(summary),
    [summary]
  );
  const showDiscoveryStrip = Boolean(
    summary &&
      summary.unmanaged_count > 0 &&
      dismissedDiscoverySignature !== discoverySignature
  );
  const unmanagedCount = summary?.unmanaged_count ?? 0;
  const unmanagedFolders = summary?.unmanaged_folders ?? [];
  const folderPreview = unmanagedFolders.slice(0, 3).join("、");
  const folderPreviewSuffix =
    unmanagedFolders.length > 3
      ? ` 等 ${unmanagedFolders.length} 个目录`
      : "";

  const toolGroups = useMemo<ToolGroup[]>(() => {
    const buckets = new Map<string, ToolConfig[]>();
    for (const tool of visibleTools) {
      const groupKey = computeToolGroupKey(tool);
      const bucket = buckets.get(groupKey);
      if (bucket) {
        bucket.push(tool);
      } else {
        buckets.set(groupKey, [tool]);
      }
    }

    return Array.from(buckets.entries()).map(([groupKey, processes]) => {
      const managedUnit =
        managedUnits.find(
          (unit) =>
            (unit.group_key ?? "").trim().toLowerCase() === groupKey ||
            unit.representative_tool_id === processes[0]?.id
        ) ?? null;
      const representativeTool =
        processes.find(
          (process) => process.id === managedUnit?.representative_tool_id
        ) ??
        processes[0] ??
        createEmptyTool();
      const adapterId =
        (managedUnit?.adapter_id ||
          representativeTool.adapter_id ||
          "generic"
        ).trim() || "generic";
      const adapter = adapterById.get(adapterId) ?? null;

      const displayName =
        processes.length === 1
          ? (processes[0].name || processes[0].id || "未命名流程").trim()
          : (
              rootDirBasename(representativeTool.root_dir) ||
              adapter?.name?.trim() ||
              managedUnit?.display_name?.trim() ||
              representativeTool.name ||
              representativeTool.id ||
              "未命名工具"
            ).trim();

      const isInToolsDir =
        managedUnit?.is_in_tools_dir === true ||
        isToolsDirPath(representativeTool.root_dir);

      return {
        groupKey,
        displayName,
        representativeTool,
        processes,
        adapter,
        isInToolsDir,
      };
    });
  }, [visibleTools, managedUnits, adapterById]);

  const selectedProcess = useMemo(
    () => (selectedProcessId ? toolById.get(selectedProcessId) ?? null : null),
    [selectedProcessId, toolById]
  );

  const selectedProcessGroup = useMemo(
    () =>
      selectedProcess
        ? toolGroups.find((group) =>
            group.processes.some((process) => process.id === selectedProcess.id)
          ) ?? null
        : null,
    [selectedProcess, toolGroups]
  );

  const selectedProcessGame = useMemo(() => {
    if (!selectedProcess) return null;
    const gameId = (selectedProcess.game_id ?? "").trim();
    if (!gameId) return null;
    return games.find((game) => game.id === gameId) ?? null;
  }, [selectedProcess, games]);

  const selectedProcessAdapter = useMemo(() => {
    if (!selectedProcess) return null;
    const adapterId =
      (selectedProcess.adapter_id ?? "").trim() || "generic";
    return adapterById.get(adapterId) ?? null;
  }, [selectedProcess, adapterById]);

  const openCreateGame = useCallback(() => {
    setEditingGame(null);
    setGameModalOpen(true);
  }, []);

  const openEditGame = useCallback((game: GameEntry) => {
    setEditingGame(game);
    setGameModalOpen(true);
  }, []);

  const closeGameModal = useCallback(() => {
    setGameModalOpen(false);
    setEditingGame(null);
  }, []);

  const handleLaunchGame = useCallback(
    async (game: GameEntry) => {
      if (launchingGameId) return;
      setLaunchingGameId(game.id);
      try {
        const res = await launchGame(game.id);
        if (res.success === false) {
          toast({
            type: "error",
            title: "启动游戏失败",
            description: res.error || res.message || "未能启动游戏",
          });
          return;
        }
        toast({
          type: "success",
          title: res.already_running ? "游戏已在运行" : "已启动游戏",
          description: res.message || game.name || game.id,
        });
      } catch (error) {
        toast({
          type: "error",
          title: "启动游戏失败",
          description: describeError(error, "请求失败，请稍后重试"),
        });
      } finally {
        setLaunchingGameId(null);
      }
    },
    [launchingGameId, toast]
  );

  const handleAddTool = useCallback(async () => {
    if (creating) return;
    setCreating(true);
    try {
      const gameId = activeGame?.id ?? "";
      const gameName = activeGame?.name || activeGame?.id || "";
      const draft = createEmptyTool(gameId, gameName);
      const res = await saveTool(draft);
      if (res.success === false) {
        toast({
          type: "error",
          title: "创建工具流程失败",
          description: res.error || "服务端未确认保存结果",
        });
        return;
      }
      const created = res.tool ?? draft;
      await refreshState();
      toast({
        type: "success",
        title: "已创建工具流程",
        description: created.name || created.id,
      });
      if (created.id) setSelectedProcessId(created.id);
    } catch (error) {
      toast({
        type: "error",
        title: "创建工具流程失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setCreating(false);
    }
  }, [activeGame?.id, activeGame?.name, creating, refreshState, toast]);

  const handleCreateToolForGame = useCallback(
    async (gameId: string, gameName: string) => {
      if (creating) return;
      setCreating(true);
      try {
        const draft = createEmptyTool(gameId, gameName);
        const res = await saveTool(draft);
        if (res.success === false) {
          toast({
            type: "error",
            title: "创建工具流程失败",
            description: res.error || "服务端未确认保存结果",
          });
          return;
        }
        const created = res.tool ?? draft;
        await refreshState();
        toast({
          type: "success",
          title: "已创建工具流程",
          description: created.name || created.id,
        });
        if (gameId) setActiveTabId(gameId);
        if (created.id) setSelectedProcessId(created.id);
      } catch (error) {
        toast({
          type: "error",
          title: "创建工具流程失败",
          description: describeError(error, "请求失败，请稍后重试"),
        });
      } finally {
        setCreating(false);
      }
    },
    [creating, refreshState, toast]
  );

  const handleCreateProcess = useCallback(
    async (representativeTool: ToolConfig) => {
      if (creating) return;
      setCreating(true);
      try {
        const group =
          toolGroups.find((item) =>
            item.processes.some((process) => process.id === representativeTool.id)
          ) ?? null;
        const baseName = (
          group?.displayName ||
          representativeTool.name ||
          representativeTool.id ||
          "未命名工具"
        ).trim();
        const base = createEmptyTool(
          representativeTool.game_id ?? activeGame?.id ?? "",
          representativeTool.game_name ?? activeGame?.name ?? ""
        );
        const draft: ToolConfig = {
          ...base,
          name: `${baseName} (新流程)`,
          game_id: representativeTool.game_id ?? activeGame?.id ?? "",
          game_name: representativeTool.game_name ?? activeGame?.name ?? "",
          adapter_id: representativeTool.adapter_id ?? "generic",
          root_dir: representativeTool.root_dir ?? "",
          cli_exec_path: representativeTool.cli_exec_path ?? "",
          gui_exec_path: representativeTool.gui_exec_path ?? "",
          web_ui_url: representativeTool.web_ui_url ?? "",
          require_admin: representativeTool.require_admin ?? false,
          update: representativeTool.update
            ? { ...representativeTool.update }
            : base.update,
          cli_args: "",
          gui_args: "",
          task_overrides: [],
          process_policy_override: null,
          policy_custom_config_override: null,
          window_control_override: null,
        };

        const res = await saveTool(draft);
        if (res.success === false) {
          toast({
            type: "error",
            title: "新建流程失败",
            description: res.error || "服务端未确认保存结果",
          });
          return;
        }
        const created = res.tool ?? draft;
        await refreshState();
        toast({
          type: "success",
          title: "已新建流程",
          description: created.name || created.id,
        });
        if (created.id) setSelectedProcessId(created.id);
      } catch (error) {
        toast({
          type: "error",
          title: "新建流程失败",
          description: describeError(error, "请求失败，请稍后重试"),
        });
      } finally {
        setCreating(false);
      }
    },
    [
      activeGame?.id,
      activeGame?.name,
      creating,
      refreshState,
      toast,
      toolGroups,
    ]
  );

  const handleCloneProcess = useCallback(
    async (tool: ToolConfig) => {
      if (creating) return;
      setCreating(true);
      try {
        const existingNames = tools.map((item) => item.name || "");
        const cloned = cloneSiblingTool(tool, existingNames);
        const baseName = (tool.name || tool.id || "未命名流程").trim();
        const draft: ToolConfig = {
          ...cloned,
          name: `${baseName} (副本)`,
        };
        const res = await saveTool(draft);
        if (res.success === false) {
          toast({
            type: "error",
            title: "克隆流程失败",
            description: res.error || "服务端未确认保存结果",
          });
          return;
        }
        await refreshState();
        toast({
          type: "success",
          title: "已克隆流程",
          description: draft.name || draft.id,
        });
      } catch (error) {
        toast({
          type: "error",
          title: "克隆流程失败",
          description: describeError(error, "请求失败，请稍后重试"),
        });
      } finally {
        setCreating(false);
      }
    },
    [creating, refreshState, toast, tools]
  );

  const handleRequestDeleteProcess = useCallback((tool: ToolConfig) => {
    setDeleteProcessTarget(tool);
  }, []);

  const handleConfirmDeleteProcess = useCallback(async () => {
    const target = deleteProcessTarget;
    if (!target || deleteProcessBusy) return;
    setDeleteProcessBusy(true);
    try {
      const res = await deleteTool(target.id);
      if (res.success === false) {
        toast({
          type: "error",
          title: "删除流程失败",
          description: res.error || "服务端未确认删除结果",
        });
        return;
      }
      await refreshState();
      setDeleteProcessTarget(null);
      if (selectedProcessId === target.id) setSelectedProcessId(null);
      setToolSettingsTarget((prev) =>
        prev?.tool.id === target.id ? null : prev
      );
      toast({
        type: "success",
        title: "流程已删除",
        description: target.name || target.id,
      });
    } catch (error) {
      toast({
        type: "error",
        title: "删除流程失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setDeleteProcessBusy(false);
    }
  }, [
    deleteProcessBusy,
    deleteProcessTarget,
    refreshState,
    selectedProcessId,
    toast,
  ]);

  const handleCheckToolUpdate = useCallback(
    async (representativeTool: ToolConfig) => {
      const repId = representativeTool.id;
      if (!repId || checkingUpdateByRepId[repId] || executingUpdateByRepId[repId]) {
        return;
      }
      setCheckingUpdateByRepId((prev) => ({ ...prev, [repId]: true }));
      try {
        const res = await checkManagedToolUpdate(repId);
        if (res.success === false || res.error) {
          toast({
            type: "error",
            title: "检查更新失败",
            description: res.error || "无法检测工具更新",
          });
          return;
        }
        await refreshState();
        if (res.has_update) {
          toast({
            type: "info",
            title: "发现新版本",
            description: `${representativeTool.name || repId}: ${
              res.current_version || "未知"
            } → ${res.latest_version || "未知"}`,
          });
        } else {
          toast({
            type: "success",
            title: "已是最新版本",
            description: `${representativeTool.name || repId}: ${
              res.current_version || "未知"
            }`,
          });
        }
      } catch (error) {
        toast({
          type: "error",
          title: "检查更新失败",
          description: describeError(error, "请求失败，请稍后重试"),
        });
      } finally {
        setCheckingUpdateByRepId((prev) => {
          if (!prev[repId]) return prev;
          const next = { ...prev };
          delete next[repId];
          return next;
        });
      }
    },
    [
      checkingUpdateByRepId,
      executingUpdateByRepId,
      refreshState,
      toast,
    ]
  );

  const handleExecuteToolUpdate = useCallback(
    async (representativeTool: ToolConfig) => {
      const repId = representativeTool.id;
      if (!repId || executingUpdateByRepId[repId] || checkingUpdateByRepId[repId]) {
        return;
      }
      setExecutingUpdateByRepId((prev) => ({ ...prev, [repId]: true }));
      setUpdateProgressByRepId((prev) => ({
        ...prev,
        [repId]: { status: "preparing", percent: 0, message: "正在初始化更新任务…" },
      }));
      try {
        const res = await executeManagedToolUpdate(repId);
        if (!mountedRef.current) return;
        if (res.success === false || res.error) {
          toast({
            type: "error",
            title: "无法启动更新",
            description: res.error || res.message || "启动更新失败",
          });
          setUpdateProgressByRepId((prev) => ({ ...prev, [repId]: null }));
          return;
        }
        toast({
          type: "info",
          title: "已启动更新",
          description: res.message || "正在后台执行更新",
        });

        let terminal = false;
        for (let attempt = 0; attempt < UPDATE_MAX_POLL_ATTEMPTS; attempt += 1) {
          await delay(UPDATE_POLL_INTERVAL_MS);
          if (!mountedRef.current) return;
          let snapshot;
          try {
            snapshot = await fetchToolUpdateProgress(repId);
          } catch (pollError) {
            if (attempt >= UPDATE_MAX_POLL_ATTEMPTS - 1) throw pollError;
            continue;
          }
          if (!mountedRef.current) return;
          setUpdateProgressByRepId((prev) => ({
            ...prev,
            [repId]: {
              status: snapshot.status ?? "",
              percent: snapshot.percent ?? 0,
              message: snapshot.message ?? "",
              error: snapshot.error ?? "",
              speed_str: snapshot.speed_str ?? "",
            },
          }));
          const status = String(snapshot.status ?? "").toLowerCase();
          if (!UPDATE_TERMINAL_STATUSES.has(status)) continue;
          terminal = true;
          await refreshState();
          if (!mountedRef.current) return;
          if (UPDATE_SUCCESS_STATUSES.has(status)) {
            toast({
              type: "success",
              title: "工具更新完成",
              description:
                snapshot.message || `${representativeTool.name || repId} 更新已完成`,
            });
          } else if (UPDATE_FAILURE_STATUSES.has(status)) {
            toast({
              type: "error",
              title: "工具更新失败",
              description: snapshot.error || snapshot.message || "更新失败",
            });
          } else {
            toast({
              type: "info",
              title: "更新任务已结束",
              description: snapshot.message || status || "更新已结束",
            });
          }
          break;
        }
        if (!terminal && mountedRef.current) {
          await refreshState();
          toast({
            type: "info",
            title: "更新仍在进行",
            description: `${representativeTool.name || repId} 更新任务尚未结束，可稍后查看版本`,
          });
        }
      } catch (error) {
        if (mountedRef.current) {
          toast({
            type: "error",
            title: "执行更新失败",
            description: describeError(error, "无法执行工具更新"),
          });
        }
      } finally {
        if (mountedRef.current) {
          setExecutingUpdateByRepId((prev) => {
            if (!prev[repId]) return prev;
            const next = { ...prev };
            delete next[repId];
            return next;
          });
        }
      }
    },
    [
      checkingUpdateByRepId,
      executingUpdateByRepId,
      refreshState,
      toast,
    ]
  );

  const handleCheckAllUpdates = useCallback(async () => {
    if (checkingAllUpdates) return;
    if (toolGroups.length === 0) {
      toast({
        type: "info",
        title: "没有可检测更新的工具",
        description: "请先添加工具流程或扫描本地 tools/ 目录",
      });
      return;
    }
    setCheckingAllUpdates(true);
    let checked = 0;
    let updatesAvailable = 0;
    let failed = 0;
    try {
      const seenGroupKeys = new Set<string>();
      for (const group of toolGroups) {
        if (seenGroupKeys.has(group.groupKey)) continue;
        seenGroupKeys.add(group.groupKey);
        try {
          const res = await checkManagedToolUpdate(group.representativeTool.id);
          if (res.success === false || res.error) {
            failed += 1;
            continue;
          }
          checked += 1;
          if (res.has_update) updatesAvailable += 1;
        } catch {
          failed += 1;
        }
      }
      await refreshState();
      const failedHint = failed > 0 ? `，${failed} 个失败` : "";
      if (updatesAvailable > 0) {
        toast({
          type: "info",
          title: `发现 ${updatesAvailable} 个可更新工具`,
          description: `已检测 ${checked} 个工具${failedHint}`,
        });
      } else if (checked > 0) {
        toast({
          type: "success",
          title: "全部工具已是最新版本",
          description: `已检测 ${checked} 个工具${failedHint}`,
        });
      } else {
        toast({
          type: "error",
          title: "检测更新失败",
          description: failed > 0 ? `${failed} 个工具检测失败` : "未能检测任何工具",
        });
      }
    } finally {
      if (mountedRef.current) setCheckingAllUpdates(false);
    }
  }, [checkingAllUpdates, refreshState, toast, toolGroups]);

  const handleToggleAllCollapse = useCallback((expanded: boolean) => {
    setCollapseAllSignal((prev) => ({
      seq: prev.seq + 1,
      expanded,
    }));
  }, []);

  const handleConfirmDeleteGame = useCallback(async () => {
    const target = deleteGameTarget;
    if (!target || deleteGameBusy) return;
    setDeleteGameBusy(true);
    try {
      const res = await deleteGame(target.id, false);
      if (res.success === false) {
        toast({
          type: "error",
          title: "删除游戏失败",
          description: res.error || "服务端未确认删除结果",
        });
        return;
      }
      await refreshState();
      setDeleteGameTarget(null);
      toast({
        type: "success",
        title: "游戏已删除",
        description: `关联流程已移入「未归类脚本」：${target.name || target.id}`,
      });
    } catch (error) {
      toast({
        type: "error",
        title: "删除游戏失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setDeleteGameBusy(false);
    }
  }, [deleteGameBusy, deleteGameTarget, refreshState, toast]);

  const handleOpenToolsDir = useCallback(async () => {
    if (openingToolsDir) return;
    setOpeningToolsDir(true);
    try {
      const res = await callOpenLocalToolsFolder();
      if (res.success === false) {
        toast({
          type: "error",
          title: "打开 tools/ 目录失败",
          description: res.error || res.message || "未能打开本地目录",
        });
        return;
      }
      toast({
        type: "success",
        title: "已打开本地 tools/ 目录",
        description: res.tools_dir || summary?.tools_dir || "tools/",
      });
    } catch (error) {
      toast({
        type: "error",
        title: "打开 tools/ 目录失败",
        description: describeError(error, "无法打开本地目录"),
      });
    } finally {
      setOpeningToolsDir(false);
    }
  }, [openingToolsDir, summary?.tools_dir, toast]);

  const openGameContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, game: GameEntry) => {
      event.preventDefault();
      event.stopPropagation();
      const count = toolCountByGame.get(game.id) ?? 0;
      const items: ContextMenuItem[] = [
        {
          id: "game-switch",
          label: "切换到此游戏",
          icon: <ChevronRight className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => switchTab(game.id),
        },
        {
          id: "game-launch",
          label: "启动游戏客户端",
          icon: <Play className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => {
            void handleLaunchGame(game);
          },
        },
        {
          id: "game-edit",
          label: "编辑游戏配置",
          icon: <Pencil className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => openEditGame(game),
        },
        {
          id: "game-add-tool",
          label: "为此游戏添加流程",
          icon: <Plus className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => {
            void handleCreateToolForGame(game.id, game.name || game.id);
          },
        },
        { id: "game-divider", type: "divider" },
        {
          id: "game-delete",
          label: "删除此游戏",
          icon: <Trash2 className={MENU_ICON_CLASS} aria-hidden="true" />,
          danger: true,
          onSelect: () => setDeleteGameTarget(game),
        },
      ];
      const title = game.name || game.id || "未命名游戏";
      const subtitle = `${getPlatformLabel(game.platform)} · ${count} 个流程`;
      const meta: ContextMenuMeta = {
        key: "game",
        targetId: game.id,
        title,
        subtitle,
        icon: (
          <WorkspaceGameIcon game={game} size={14} revision={iconRevision} />
        ),
      };
      if (contextMenu) {
        contextMenu.openMenu(event, items, meta);
        return;
      }
      setFallbackGameMenu({
        x: event.clientX,
        y: event.clientY,
        title,
        subtitle,
        items,
      });
    },
    [
      contextMenu,
      handleCreateToolForGame,
      handleLaunchGame,
      iconRevision,
      openEditGame,
      switchTab,
      toolCountByGame,
    ]
  );

  const activePathSummary = activeGame ? buildGamePathSummary(activeGame) : "";
  const activeProcessNames = activeGame
    ? normalizeProcessNames(activeGame.game_process_names ?? [])
    : [];
  const activeProcessSummary =
    activeProcessNames.length > 0
      ? `监控进程 (${activeProcessNames.length}): ${activeProcessNames.join("、")}`
      : "未配置游戏监控进程";
  const launchingActive = activeGame ? launchingGameId === activeGame.id : false;

  const handleOpenToolSettingsForGroup = useCallback(
    (representativeTool: ToolConfig, siblingCount: number) => {
      setToolSettingsTarget({ tool: representativeTool, siblingCount });
    },
    []
  );

  const handleSelectProcess = useCallback((toolId: string) => {
    setSelectedProcessId(toolId);
  }, []);

  const handleOpenAdapterEditor = useCallback(
    (adapterId: string) => {
      void adapterId;
      if (typeof openSettingsTab === "function") {
        openSettingsTab("adapters");
      }
    },
    [openSettingsTab]
  );

  return (
    <div className="space-y-4 rounded-opt-xl bg-canvas" data-testid="view-tools">
      {/* Global page header / toolbar: only game & global level actions */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-opt-lg bg-surface-2 p-2.5"
        data-tools-global-toolbar="true"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2 px-1">
          <h1 className="optical-display-cjk text-base font-semibold tracking-tight text-ink-primary">
            游戏与脚本库
          </h1>
          <span className="optical-tabular inline-flex h-5 items-center rounded-opt-sm bg-surface-3 px-1.5 font-mono text-[11px] font-medium text-ink-secondary">
            {`${games.length} 游戏 · ${tools.length} 流程`}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDiscoveryOpen(true)}
            className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium"
            title="扫描 GAB 根目录下的 tools/ 文件夹并批量导入工具"
          >
            <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
            扫描 tools/
            {unmanagedCount > 0 ? (
              <span className="optical-tabular inline-flex h-5 items-center rounded-opt-sm bg-surface-3 px-1.5 font-mono text-[11px] font-medium text-ink-secondary">
                {unmanagedCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => handleOpenAdapterEditor("")}
            className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium"
            title="打开适配器中心查看与编辑工具规则"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            适配器中心
          </button>
          <button
            type="button"
            onClick={openCreateGame}
            className="optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium"
            title="新建游戏条目"
          >
            + 新建游戏
          </button>
        </div>
      </div>

      {/* Game tab bar */}
      <div
        role="tablist"
        aria-label="游戏分组"
        className="flex flex-wrap items-center gap-1 px-1"
      >
        {games.map((game) => {
          const selected = resolvedTabId === game.id;
          const count = toolCountByGame.get(game.id) ?? 0;
          return (
            <button
              key={game.id}
              type="button"
              role="tab"
              aria-selected={selected}
              title={game.name || game.id}
              onClick={() => switchTab(game.id)}
              onContextMenu={(event) => openGameContextMenu(event, game)}
              className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/40 ${
                selected
                  ? "bg-surface-2 font-semibold text-ink-primary"
                  : "font-medium text-ink-secondary hover:bg-surface-1 hover:text-ink-primary"
              }`}
            >
              <WorkspaceGameIcon
                game={game}
                size={18}
                revision={iconRevision}
              />
              <span className="truncate">{game.name || game.id}</span>
              <span
                className={`optical-tabular inline-flex h-5 items-center rounded-opt-sm px-1.5 font-mono text-[11px] font-medium ${
                  selected
                    ? "bg-accent-bg text-accent-fg"
                    : "bg-surface-3 text-ink-secondary"
                }`}
              >
                {count}
              </span>
            </button>
          );
        })}
        {showUncategorizedTab ? (
          <button
            type="button"
            role="tab"
            aria-selected={resolvedTabId === UNCATEGORIZED_TAB_ID}
            onClick={() => switchTab(UNCATEGORIZED_TAB_ID)}
            className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/40 ${
              resolvedTabId === UNCATEGORIZED_TAB_ID
                ? "bg-surface-2 font-semibold text-ink-primary"
                : "font-medium text-ink-secondary hover:bg-surface-1 hover:text-ink-primary"
            }`}
          >
            <span>未归类脚本</span>
            <span
              className={`optical-tabular inline-flex h-5 items-center rounded-opt-sm px-1.5 font-mono text-[11px] font-medium ${
                resolvedTabId === UNCATEGORIZED_TAB_ID
                  ? "bg-accent-bg text-accent-fg"
                  : "bg-surface-3 text-ink-secondary"
              }`}
            >
              {uncategorizedTools.length}
            </span>
          </button>
        ) : null}
      </div>

      {selectedProcess ? (
        <ProcessDetailView
          tool={selectedProcess}
          game={selectedProcessGame}
          games={games}
          adapter={selectedProcessAdapter}
          allTools={tools}
          runningTools={runningTools}
          onBack={() => setSelectedProcessId(null)}
          onOpenToolSettings={() =>
            setToolSettingsTarget({
              tool: selectedProcess,
              siblingCount: selectedProcessGroup?.processes.length ?? 1,
            })
          }
          onOpenAdapterEditor={handleOpenAdapterEditor}
          onDeleted={() => {
            setSelectedProcessId(null);
            setToolSettingsTarget((prev) =>
              prev?.tool.id === selectedProcess.id ? null : prev
            );
          }}
          onGameChanged={(newGameId) => {
            switchTab(newGameId || UNCATEGORIZED_TAB_ID);
          }}
        />
      ) : (
        <>
          {showDiscoveryStrip && summary ? (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2.5 rounded-opt-lg bg-surface-2 px-4 py-3"
            >
              <p className="min-w-0 flex-1 text-xs text-ink-secondary">
                {`在 tools/ 目录发现 ${summary.unmanaged_count} 个未纳管工具`}
                {folderPreview ? (
                  <span className="ml-1.5 text-ink-muted">
                    {`：${folderPreview}${folderPreviewSuffix}`}
                  </span>
                ) : null}
                {summary.tools_dir ? (
                  <span
                    className="ml-2 truncate font-mono text-xs text-ink-muted"
                    title={summary.tools_dir}
                  >
                    {summary.tools_dir}
                  </span>
                ) : null}
              </p>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setDiscoveryOpen(true)}
                  className="optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium"
                >
                  立即批量导入
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void handleOpenToolsDir();
                  }}
                  disabled={openingToolsDir}
                  className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium disabled:cursor-not-allowed"
                  title="在文件管理器中打开 tools/ 目录"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  打开目录
                </button>
                <button
                  type="button"
                  aria-label="忽略本次本地发现提示"
                  title="忽略"
                  onClick={() =>
                    setDismissedDiscoverySignature(discoverySignature)
                  }
                  className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-opt-md"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}

          {activeGame ? (
            <section
              className="rounded-opt-lg bg-surface-2 p-4"
              data-game-id={activeGame.id}
              onContextMenu={(event) => openGameContextMenu(event, activeGame)}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <WorkspaceGameIcon
                    game={activeGame}
                    size={40}
                    revision={iconRevision}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="optical-display-cjk min-w-0 truncate text-base font-semibold tracking-tight text-ink-primary">
                        {activeGame.name || activeGame.id}
                      </h2>
                      <span className="inline-flex h-5 shrink-0 items-center rounded-opt-sm bg-accent-bg px-1.5 text-[11px] font-medium text-accent-fg">
                        {getPlatformLabel(activeGame.platform)}
                      </span>
                    </div>
                    <p
                      className="truncate font-mono text-xs text-ink-secondary"
                      title={activePathSummary || "未配置路径"}
                    >
                      {activePathSummary || "未配置启动路径"}
                    </p>
                    <p
                      className="truncate text-xs text-ink-muted"
                      title={activeProcessSummary}
                    >
                      {activeProcessSummary}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleLaunchGame(activeGame)}
                    disabled={launchingActive}
                    className="optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium disabled:cursor-not-allowed"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                    启动游戏
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditGame(activeGame)}
                    className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium"
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                    编辑游戏
                  </button>
                  <button
                    type="button"
                    aria-label="删除游戏"
                    title="删除游戏"
                    onClick={() => setDeleteGameTarget(activeGame)}
                    className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-opt-md text-ink-secondary hover:bg-status-danger/10 hover:text-status-danger"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <section className="rounded-opt-lg bg-surface-2 p-4">
              <p className="gab-eyebrow">UNCATEGORIZED · 未归类脚本</p>
              <h2 className="optical-display-cjk mt-1 text-base font-semibold tracking-tight text-ink-primary">
                未归类脚本
              </h2>
              <p className="mt-1 text-xs leading-5 text-ink-secondary">
                归属为空或已不在游戏列表中的流程将出现在此处，可进入流程详情重新指定归属游戏。
              </p>
            </section>
          )}

          {/* Tools library subheader + grouped tool cards */}
          <section className="space-y-3" data-tools-library="true">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                <h2 className="optical-display-cjk text-sm font-semibold tracking-tight text-ink-primary">
                  工具库
                </h2>
                <span className="optical-tabular font-mono text-xs text-ink-secondary">
                  {`${toolGroups.length} 个工具 · ${visibleTools.length} 个流程`}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleAddTool()}
                  disabled={creating}
                  className="optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium disabled:cursor-not-allowed"
                  title="在当前游戏下添加工具流程"
                >
                  + 添加工具
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleAllCollapse(false)}
                  className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium"
                  title="收起全部工具"
                >
                  收起全部
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleAllCollapse(true)}
                  className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium"
                  title="展开全部工具"
                >
                  展开全部
                </button>
                <button
                  type="button"
                  onClick={() => void handleCheckAllUpdates()}
                  disabled={checkingAllUpdates}
                  aria-busy={checkingAllUpdates || undefined}
                  className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium disabled:cursor-not-allowed"
                  title="检测全部工具更新"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      checkingAllUpdates ? "animate-spin" : ""
                    }`.trim()}
                    aria-hidden="true"
                  />
                  {checkingAllUpdates ? "检测中…" : "检测更新"}
                </button>
              </div>
            </div>

            {toolGroups.length > 0 ? (
              <div className="flex flex-col gap-3">
                {toolGroups.map((group) => {
                  const repId = group.representativeTool.id;
                  const checking =
                    Boolean(checkingUpdateByRepId[repId]) ||
                    Boolean(executingUpdateByRepId[repId]);
                  return (
                    <ToolGroupCard
                      key={group.groupKey}
                      groupKey={group.groupKey}
                      displayName={group.displayName}
                      representativeTool={group.representativeTool}
                      processes={group.processes}
                      game={activeGame}
                      adapter={group.adapter}
                      runningTools={runningTools}
                      allTools={tools}
                      isInToolsDir={group.isInToolsDir}
                      collapseAllSignal={collapseAllSignal}
                      onSelectProcess={handleSelectProcess}
                      onOpenToolSettings={handleOpenToolSettingsForGroup}
                      onCreateProcess={(rep) => void handleCreateProcess(rep)}
                      onCloneProcess={(proc) => void handleCloneProcess(proc)}
                      onDeleteProcess={handleRequestDeleteProcess}
                      onOpenAdapterEditor={handleOpenAdapterEditor}
                      onCheckToolUpdate={handleCheckToolUpdate}
                      onExecuteToolUpdate={handleExecuteToolUpdate}
                      checkingUpdate={checking}
                      updateProgress={updateProgressByRepId[repId] ?? null}
                    />
                  );
                })}
              </div>
            ) : (
              <div className="rounded-opt-lg bg-surface-2 px-5 py-10 text-center">
                <p className="text-sm font-medium text-ink-primary">
                  {activeGame
                    ? `「${activeGame.name || activeGame.id}」暂无工具流程`
                    : "暂无未归类工具流程"}
                </p>
                <p className="mx-auto mt-1.5 max-w-md text-xs leading-5 text-ink-secondary">
                  {activeGame
                    ? "添加工具流程后即可配置运行参数、任务序列与看门狗，或扫描本地 tools/ 目录批量纳管。"
                    : "在流程详情中清空归属游戏即可回到此处，也可以直接添加未归类工具流程。"}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleAddTool()}
                    disabled={creating}
                    className="optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium disabled:cursor-not-allowed"
                  >
                    + 添加工具
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiscoveryOpen(true)}
                    className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-[13px] font-medium"
                  >
                    <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
                    扫描本地 tools/ 目录
                  </button>
                </div>
              </div>
            )}
          </section>
        </>
      )}

      <FallbackGameContextMenu
        menu={fallbackGameMenu}
        onClose={closeFallbackGameMenu}
      />

      <GameModal
        open={gameModalOpen}
        initialGame={editingGame}
        onSaved={(savedGame) => {
          if (savedGame.id) switchTab(savedGame.id);
          if (typeof bumpGameIconRevision === "function") bumpGameIconRevision();
        }}
        onClose={closeGameModal}
      />
      <ToolDiscoveryModal
        open={discoveryOpen}
        games={games}
        onImported={(importedGameId) => {
          if (importedGameId) {
            switchTab(importedGameId);
          } else {
            switchTab(UNCATEGORIZED_TAB_ID);
          }
          void loadDiscovery();
          if (typeof refreshLocalDiscovery === "function") {
            void refreshLocalDiscovery();
          }
        }}
        onClose={() => setDiscoveryOpen(false)}
      />
      <ToolSettingsModal
        open={Boolean(toolSettingsTarget)}
        representativeTool={toolSettingsTarget?.tool ?? null}
        siblingCount={toolSettingsTarget?.siblingCount ?? 1}
        adapters={adapters}
        onClose={() => setToolSettingsTarget(null)}
        onSaved={() => {
          void refreshState();
        }}
      />
      <ConfirmDialog
        open={deleteGameTarget !== null}
        title="删除游戏条目？"
        description={`确定删除游戏「${
          deleteGameTarget?.name || deleteGameTarget?.id || ""
        }」？该游戏关联的流程将移入「未归类脚本」，不会被删除。`}
        details={
          deleteGameTarget
            ? [
                `平台：${getPlatformLabel(deleteGameTarget.platform)}`,
                `进程策略：${getProcessPolicyLabel(deleteGameTarget.process_policy)}`,
                `关联流程：${toolCountByGame.get(deleteGameTarget.id) ?? 0} 个将保留并移入未归类脚本`,
              ]
            : undefined
        }
        confirmLabel="删除游戏"
        tone="danger"
        busy={deleteGameBusy}
        onConfirm={() => {
          void handleConfirmDeleteGame();
        }}
        onCancel={() => {
          if (!deleteGameBusy) setDeleteGameTarget(null);
        }}
      />
      <ConfirmDialog
        open={deleteProcessTarget !== null}
        title="删除流程？"
        description={`确定删除流程「${
          deleteProcessTarget?.name || deleteProcessTarget?.id || ""
        }」吗？此操作不会删除磁盘上的工具本体文件。`}
        details={
          deleteProcessTarget
            ? [
                `流程 ID：${deleteProcessTarget.id}`,
                `工具目录：${(deleteProcessTarget.root_dir ?? "").trim() || "未绑定"}`,
              ]
            : undefined
        }
        confirmLabel="删除流程"
        tone="danger"
        busy={deleteProcessBusy}
        onConfirm={() => {
          void handleConfirmDeleteProcess();
        }}
        onCancel={() => {
          if (!deleteProcessBusy) setDeleteProcessTarget(null);
        }}
      />
    </div>
  );
}

export default ToolsWorkspaceView;
