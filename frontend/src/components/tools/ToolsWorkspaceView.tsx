import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import {
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CloudDownload,
  FolderOpen,
  Play,
  Plus,
  RefreshCw,
  ScanSearch,
  Settings2,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import {
  ApiError,
  deleteGame,
  deleteProcess,
  deleteTool,
  launchGame,
  openLocalToolsFolder,
  saveProcess,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  GameEntry,
  ProcessConfig,
  ResolvedProcess,
  ToolEntry,
} from "../../api/types.js";
import { resolveProcessView } from "../../api/types.js";
import { useToolUpdateRunner } from "../../hooks/useToolUpdateRunner.js";
import { GameIcon } from "../../lib/icons.js";
import { OpticalSlideView } from "../../optical/react/index.js";
import {
  STORAGE_DISCOVERY_DISMISSED,
  usePersistedString,
} from "../../lib/uiMemory.js";
import {
  configStore,
  openSettingsTab,
  setSelectedGameId,
  setSelectedProcessId,
  useAdapters,
  useConfigSelector,
  useGames,
  useProcesses,
  useSettings,
  useTools,
  useToolsNavigation,
  useToolStates,
  type LocalDiscoverySummaryState,
} from "../../store/index.js";
import {
  useContextMenu,
  type ContextMenuContextValue,
  type ContextMenuItem,
  type ContextMenuMeta,
} from "../common/ContextMenu.js";
import { useConfirm, useToast } from "../overlay/index.js";
import { describeError } from "../ui/FormPrimitives.js";
import { GabButton, GabTabs, PageHeader, type GabTabItem } from "../ui/index.js";
import { GameModal } from "./GameModal.js";
import { ProcessDetailView } from "./ProcessDetailView.js";
import { ToolDiscoveryModal } from "./ToolDiscoveryModal.js";
import { ToolInstallModal } from "./ToolInstallModal.js";
import {
  ToolGroupCard,
  type ProcessHeroOriginRect,
} from "./ToolGroupCard.js";
import { ToolSettingsModal } from "./ToolSettingsModal.js";
import {
  cloneSiblingProcess,
  createEmptyProcess,
  getPlatformLabel,
  getProcessPolicyLabel,
  isToolsDirPath,
} from "./toolsConstants.js";

export const ACTIVE_GAME_STORAGE_KEY = "gab_active_game_id";
export const UNCATEGORIZED_TAB_ID = "__uncategorized__";

const MENU_ICON_CLASS = "h-3.5 w-3.5 shrink-0";

export interface ToolsWorkspaceViewProps {
  onOpenWebui?: (processId: string) => void;
}

interface OpenDirResponse {
  success?: boolean;
  tools_dir?: string;
  message?: string;
  error?: string;
}

interface ToolGroup {
  groupKey: string;
  tool: ToolEntry;
  processes: ResolvedProcess[];
  adapter: AdapterSummaryItem | null;
  isInToolsDir: boolean;
}

type ToolSettingsTarget =
  | { mode: "edit"; tool: ToolEntry; processCount: number }
  | { mode: "create"; gameId: string };

function buildDiscoverySignature(
  summary: LocalDiscoverySummaryState | null
): string {
  if (!summary) return "";
  const folders = Array.isArray(summary.unmanaged_names)
    ? summary.unmanaged_names
        .filter((folder): folder is string => typeof folder === "string")
        .map((folder) => folder.trim())
        .filter((folder) => folder.length > 0)
        .sort((a, b) => a.localeCompare(b))
    : [];
  if (folders.length > 0) return folders.join("|");
  return `${summary.tools_dir ?? ""}::${summary.total_count}::${summary.unmanaged_count}`;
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
    return null;
  }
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
  const extraExecPath =
    typeof extraExecRaw === "string" ? extraExecRaw.trim() : "";
  const execPath = (game.game_exec_path || extraExecPath || "").trim();
  if (execPath) parts.push(execPath);
  return parts.join(" · ");
}

/**
 * Tools workspace (`Vercel × Optical Lens v3.0`):
 * Three-tier `Games -> Tools (ToolEntry) -> Processes (ProcessConfig)`.
 */
export function ToolsWorkspaceView(props?: ToolsWorkspaceViewProps) {
  const onOpenWebui = props?.onOpenWebui;

  const games = useGames();
  const tools = useTools();
  const processes = useProcesses();
  const adapters = useAdapters();
  const settings = useSettings();
  const runningTools = useToolStates();
  const { selectedGameId, selectedProcessId } = useToolsNavigation();

  const stateLoaded = useConfigSelector((s) => s.loaded);
  const iconRevision = useConfigSelector((s) => s.gameIconRevision);
  const discoverySummary = useConfigSelector((s) => s.localDiscovery);

  const toast = useToast();
  const confirm = useConfirm();
  const contextMenu = useOptionalContextMenu();
  const updateRunner = useToolUpdateRunner();

  const [dismissedDiscoverySignature, setDismissedDiscoverySignature] =
    usePersistedString<string>(STORAGE_DISCOVERY_DISMISSED, "");

  const [collapseAllSignal, setCollapseAllSignal] = useState<{
    seq: number;
    expanded: boolean;
  }>({ seq: 0, expanded: true });

  const [gameModalOpen, setGameModalOpen] = useState(false);
  const [inlineEditOpen, setInlineEditOpen] = useState(false);
  const [editingGame, setEditingGame] = useState<GameEntry | null>(null);
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [toolSettingsTarget, setToolSettingsTarget] =
    useState<ToolSettingsTarget | null>(null);
  const [heroOriginRect, setHeroOriginRect] =
    useState<ProcessHeroOriginRect | null>(null);
  const [exitingProcessDetail, setExitingProcessDetail] = useState(false);

  const [openingToolsDir, setOpeningToolsDir] = useState(false);
  const [creating, setCreating] = useState(false);
  const [launchingGameId, setLaunchingGameId] = useState<string | null>(null);

  // Refresh local discovery when tool count changes.
  useEffect(() => {
    void configStore.refreshLocalDiscovery().catch(() => undefined);
  }, [tools.length]);

  const adapterById = useMemo(() => {
    const map = new Map<string, AdapterSummaryItem>();
    for (const adapter of adapters) map.set(adapter.adapter_id, adapter);
    return map;
  }, [adapters]);

  const gameById = useMemo(
    () => new Map(games.map((game) => [game.id, game])),
    [games]
  );

  const toolById = useMemo(
    () => new Map(tools.map((tool) => [tool.id, tool])),
    [tools]
  );

  const allResolvedProcesses = useMemo<ResolvedProcess[]>(() => {
    const result: ResolvedProcess[] = [];
    for (const process of processes) {
      const tool = toolById.get(process.tool_id) ?? null;
      const game = tool?.game_id ? gameById.get(tool.game_id) ?? null : null;
      result.push(resolveProcessView(process, tool, game));
    }
    return result;
  }, [processes, toolById, gameById]);

  const resolvedProcessById = useMemo(
    () => new Map(allResolvedProcesses.map((proc) => [proc.id, proc])),
    [allResolvedProcesses]
  );

  const processesByToolId = useMemo(() => {
    const map = new Map<string, ResolvedProcess[]>();
    for (const proc of allResolvedProcesses) {
      const bucket = map.get(proc.tool_id);
      if (bucket) bucket.push(proc);
      else map.set(proc.tool_id, [proc]);
    }
    return map;
  }, [allResolvedProcesses]);

  const resolvedTabId = useMemo(() => {
    const raw = selectedGameId ?? "";
    if (raw === UNCATEGORIZED_TAB_ID) return UNCATEGORIZED_TAB_ID;
    if (raw && games.some((game) => game.id === raw)) {
      return raw;
    }
    return games[0]?.id ?? UNCATEGORIZED_TAB_ID;
  }, [selectedGameId, games]);

  useEffect(() => {
    if (!stateLoaded) return;
    if ((selectedGameId ?? "") !== resolvedTabId) {
      setSelectedGameId(resolvedTabId);
    }
  }, [stateLoaded, resolvedTabId, selectedGameId]);

  const switchTab = useCallback((nextTabId: string) => {
    setHeroOriginRect(null);
    setExitingProcessDetail(false);
    setInlineEditOpen(false);
    setSelectedGameId(nextTabId);
  }, []);

  const handleSelectProcess = useCallback(
    (processId: string, originRect?: ProcessHeroOriginRect | null) => {
      setInlineEditOpen(false);
      setHeroOriginRect(originRect ?? null);
      setExitingProcessDetail(false);
      setSelectedProcessId(processId);
    },
    []
  );

  const handleBackFromProcess = useCallback(() => {
    setHeroOriginRect(null);
    setExitingProcessDetail(true);
    setSelectedProcessId(null);
  }, []);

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

  const visibleProcessCount = useMemo(
    () =>
      visibleTools.reduce(
        (count, tool) => count + (processesByToolId.get(tool.id)?.length ?? 0),
        0
      ),
    [visibleTools, processesByToolId]
  );

  const showUncategorizedTab =
    uncategorizedTools.length > 0 || games.length === 0;

  const discoverySignature = useMemo(
    () => buildDiscoverySignature(discoverySummary),
    [discoverySummary]
  );
  const showDiscoveryStrip = Boolean(
    discoverySummary &&
      discoverySummary.unmanaged_count > 0 &&
      dismissedDiscoverySignature !== discoverySignature
  );
  const unmanagedCount = discoverySummary?.unmanaged_count ?? 0;
  const unmanagedFolders = discoverySummary?.unmanaged_names ?? [];
  const folderPreview = unmanagedFolders.slice(0, 3).join("、");
  const folderPreviewSuffix =
    unmanagedFolders.length > 3 ? ` 等 ${unmanagedFolders.length} 个目录` : "";

  const toolGroups = useMemo<ToolGroup[]>(
    () =>
      visibleTools.map((tool) => {
        const adapterId = (tool.adapter_id || "generic").trim() || "generic";
        return {
          groupKey: tool.id,
          tool,
          processes: processesByToolId.get(tool.id) ?? [],
          adapter: adapterById.get(adapterId) ?? null,
          isInToolsDir:
            tool.is_in_tools_dir === true || isToolsDirPath(tool.root_dir),
        };
      }),
    [visibleTools, processesByToolId, adapterById]
  );

  const selectedProcess = useMemo(
    () =>
      selectedProcessId
        ? resolvedProcessById.get(selectedProcessId) ?? null
        : null,
    [selectedProcessId, resolvedProcessById]
  );

  const selectedTool = useMemo(
    () =>
      selectedProcess
        ? toolById.get(selectedProcess.tool_id) ?? null
        : null,
    [selectedProcess, toolById]
  );

  const selectedProcessGame = useMemo(() => {
    if (!selectedProcess) return null;
    const gameId = (selectedProcess.game_id ?? "").trim();
    if (!gameId) return null;
    return games.find((game) => game.id === gameId) ?? null;
  }, [selectedProcess, games]);

  const selectedProcessAdapter = useMemo(() => {
    if (!selectedProcess) return null;
    const adapterId = (selectedProcess.adapter_id ?? "").trim() || "generic";
    return adapterById.get(adapterId) ?? null;
  }, [selectedProcess, adapterById]);

  const openCreateGame = useCallback(() => {
    setInlineEditOpen(false);
    setEditingGame(null);
    setGameModalOpen(true);
  }, []);

  const openEditGame = useCallback(
    (game: GameEntry) => {
      setGameModalOpen(false);
      if (inlineEditOpen && editingGame?.id === game.id) {
        setInlineEditOpen(false);
        return;
      }
      if (selectedGameId !== game.id) {
        setSelectedGameId(game.id);
      }
      setEditingGame(game);
      setInlineEditOpen(true);
    },
    [editingGame?.id, inlineEditOpen, selectedGameId]
  );

  const closeGameModal = useCallback(() => {
    setGameModalOpen(false);
  }, []);

  const closeInlineGameEditor = useCallback(() => {
    setInlineEditOpen(false);
  }, []);

  const handleLaunchGame = useCallback(
    async (game: GameEntry) => {
      if (launchingGameId) return;
      setLaunchingGameId(game.id);
      try {
        const res = await launchGame(game.id);
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "启动游戏失败",
            description: res.error || res.message || "未能启动游戏",
          });
          return;
        }
        toast.push({
          tone: "success",
          title: res.already_running ? "游戏已在运行" : "已启动游戏",
          description: res.message || game.name || game.id,
        });
      } catch (error) {
        toast.push({
          tone: "error",
          title: "启动游戏失败",
          description: describeError(error, "请求失败，请稍后重试"),
        });
      } finally {
        setLaunchingGameId(null);
      }
    },
    [launchingGameId, toast]
  );

  const openCreateTool = useCallback((gameId: string) => {
    setInlineEditOpen(false);
    setToolSettingsTarget({ mode: "create", gameId });
  }, []);

  const handleAddTool = useCallback(() => {
    openCreateTool(activeGame?.id ?? "");
  }, [activeGame?.id, openCreateTool]);

  const handleCreateProcess = useCallback(
    async (tool: ToolEntry) => {
      if (creating) return;
      setCreating(true);
      try {
        const draft: ProcessConfig = createEmptyProcess(
          tool.id,
          `${tool.name || tool.id || "未命名工具"} (新流程)`
        );
        const res = await saveProcess(draft);
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "新建流程失败",
            description: res.error || "服务端未确认保存结果",
          });
          return;
        }
        const created = res.process ?? draft;
        await configStore.refreshAll({ force: true });
        toast.push({
          tone: "success",
          title: "已新建流程",
          description: created.name || created.id,
        });
        if (created.id) setSelectedProcessId(created.id);
      } catch (error) {
        toast.push({
          tone: "error",
          title: "新建流程失败",
          description: describeError(error, "请求失败，请稍后重试"),
        });
      } finally {
        setCreating(false);
      }
    },
    [creating, toast]
  );

  const handleCloneProcess = useCallback(
    async (proc: ResolvedProcess) => {
      if (creating) return;
      setCreating(true);
      try {
        const existingNames = processes.map((item) => item.name || "");
        const cloned = cloneSiblingProcess(proc, existingNames);
        const draft: ProcessConfig = {
          ...cloned,
          tool_id: proc.tool_id,
        };
        const res = await saveProcess(draft);
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "克隆流程失败",
            description: res.error || "服务端未确认保存结果",
          });
          return;
        }
        await configStore.refreshAll({ force: true });
        toast.push({
          tone: "success",
          title: "已克隆流程",
          description: draft.name || draft.id,
        });
      } catch (error) {
        toast.push({
          tone: "error",
          title: "克隆流程失败",
          description: describeError(error, "请求失败，请稍后重试"),
        });
      } finally {
        setCreating(false);
      }
    },
    [creating, processes, toast]
  );

  const handleDeleteProcess = useCallback(
    async (proc: ResolvedProcess) => {
      const procName = (proc.name || proc.id || "未命名流程").trim();
      const needConfirm = settings.confirm_before_delete !== false;
      if (needConfirm) {
        const confirmed = await confirm({
          title: "删除流程？",
          description: `确定删除流程「${procName}」吗？此操作不会删除磁盘上的工具本体文件。`,
          details: [
            `流程 ID：${proc.id}`,
            `所属工具：${proc.tool_name || proc.tool_id}`,
            `工具目录：${(proc.root_dir ?? "").trim() || "未绑定"}`,
          ],
          confirmLabel: "删除流程",
          tone: "danger",
        });
        if (!confirmed) return;
      }

      try {
        const res = await deleteProcess(proc.id);
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "删除流程失败",
            description: res.error || "服务端未确认删除结果",
          });
          return;
        }
        await configStore.refreshAll({ force: true });
        if (selectedProcessId === proc.id) setSelectedProcessId(null);
        toast.push({
          tone: "success",
          title: "流程已删除",
          description: procName,
        });
      } catch (error) {
        const isConflict = error instanceof ApiError && error.status === 409;
        toast.push({
          tone: "error",
          title: isConflict ? "无法删除：流程正在运行" : "删除流程失败",
          description: isConflict
            ? error.message || "该流程正在运行中，请先停止后再删除"
            : describeError(error, "请求失败，请稍后重试"),
        });
      }
    },
    [confirm, selectedProcessId, settings.confirm_before_delete, toast]
  );

  const handleDeleteTool = useCallback(
    async (tool: ToolEntry, displayName: string, processCount: number) => {
      const toolName = (
        displayName ||
        tool.name ||
        tool.id ||
        "未命名工具"
      ).trim();
      const needConfirm = settings.confirm_before_delete !== false;
      if (needConfirm) {
        const confirmed = await confirm({
          title: "删除工具？",
          description:
            processCount > 0
              ? `确定删除工具「${toolName}」及其全部 ${processCount} 个流程配置吗？此操作不会删除磁盘上的工具本体文件，但会移除关联的流水线步骤与定时引用。`
              : `确定删除工具「${toolName}」吗？此操作不会删除磁盘上的工具本体文件，但会移除关联的流水线步骤与定时引用。`,
          details: [
            `工具目录：${(tool.root_dir ?? "").trim() || "未绑定"}`,
            `适配器：${(tool.adapter_id ?? "").trim() || "generic"}`,
            `包含流程：${processCount} 个`,
          ],
          confirmLabel: "删除工具",
          tone: "danger",
        });
        if (!confirmed) return;
      }

      try {
        const res = await deleteTool(tool.id);
        if (res.success === false || res.error) {
          toast.push({
            tone: "error",
            title: "删除工具失败",
            description: res.error || "服务端未确认删除工具",
          });
          return;
        }
        const deletedProcessIds = new Set(res.deleted_process_ids ?? []);
        if (
          selectedProcessId &&
          (selectedProcess?.tool_id === tool.id ||
            deletedProcessIds.has(selectedProcessId))
        ) {
          setSelectedProcessId(null);
        }
        setToolSettingsTarget((prev) =>
          prev && prev.mode === "edit" && prev.tool.id === tool.id ? null : prev
        );
        await configStore.refreshAll({ force: true });
        toast.push({
          tone: "success",
          title: "工具已删除",
          description: `已删除「${toolName}」${
            processCount > 0 ? `（共移除 ${processCount} 个流程）` : ""
          }`,
        });
      } catch (error) {
        const isConflict = error instanceof ApiError && error.status === 409;
        toast.push({
          tone: "error",
          title: isConflict ? "无法删除：存在运行中的流程" : "删除工具失败",
          description: isConflict
            ? error.message || "该工具下仍有正在运行的流程，请先停止后再删除"
            : describeError(error, "请求失败，请稍后重试"),
        });
      }
    },
    [
      confirm,
      selectedProcess?.tool_id,
      selectedProcessId,
      settings.confirm_before_delete,
      toast,
    ]
  );

  const handleDeleteGame = useCallback(
    async (game: GameEntry) => {
      const gameName = game.name || game.id;
      const count = toolCountByGame.get(game.id) ?? 0;
      const needConfirm = settings.confirm_before_delete !== false;
      if (needConfirm) {
        const confirmed = await confirm({
          title: "删除游戏条目？",
          description: `确定删除游戏「${gameName}」？该游戏关联的工具将保留并移入「未归类脚本」。`,
          details: [
            `平台：${getPlatformLabel(game.platform)}`,
            `进程策略：${getProcessPolicyLabel(game.process_policy)}`,
            `关联工具：${count} 个将保留并移入未归类脚本`,
          ],
          confirmLabel: "删除游戏",
          tone: "danger",
        });
        if (!confirmed) return;
      }

      try {
        const res = await deleteGame(game.id, false);
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "删除游戏失败",
            description: res.error || "服务端未确认删除结果",
          });
          return;
        }
        await configStore.refreshAll({ force: true });
        toast.push({
          tone: "success",
          title: "游戏已删除",
          description: `关联工具已移入「未归类脚本」：${gameName}`,
        });
      } catch (error) {
        const isConflict = error instanceof ApiError && error.status === 409;
        toast.push({
          tone: "error",
          title: isConflict ? "无法删除：存在运行中的流程" : "删除游戏失败",
          description: isConflict
            ? error.message || "该游戏下仍有正在运行的流程，请先停止后再删除"
            : describeError(error, "请求失败，请稍后重试"),
        });
      }
    },
    [confirm, settings.confirm_before_delete, toast, toolCountByGame]
  );

  const handleOpenToolsDir = useCallback(async () => {
    if (openingToolsDir) return;
    setOpeningToolsDir(true);
    try {
      const res = await callOpenLocalToolsFolder();
      if (res.success === false) {
        toast.push({
          tone: "error",
          title: "打开 tools/ 目录失败",
          description: res.error || res.message || "未能打开本地目录",
        });
        return;
      }
      toast.push({
        tone: "success",
        title: "已打开本地 tools/ 目录",
        description: res.tools_dir || discoverySummary?.tools_dir || "tools/",
      });
    } catch (error) {
      toast.push({
        tone: "error",
        title: "打开 tools/ 目录失败",
        description: describeError(error, "无法打开本地目录"),
      });
    } finally {
      setOpeningToolsDir(false);
    }
  }, [openingToolsDir, discoverySummary?.tools_dir, toast]);

  const openGameContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, game: GameEntry) => {
      if (!contextMenu) return;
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
          onSelect: () => void handleLaunchGame(game),
        },
        {
          id: "game-edit",
          label: "编辑游戏配置",
          icon: <Settings2 className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => openEditGame(game),
        },
        {
          id: "game-add-tool",
          label: "为此游戏添加工具",
          icon: <Plus className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => openCreateTool(game.id),
        },
        { id: "game-divider", type: "divider" },
        {
          id: "game-delete",
          label: "删除此游戏",
          icon: <Trash2 className={MENU_ICON_CLASS} aria-hidden="true" />,
          danger: true,
          onSelect: () => void handleDeleteGame(game),
        },
      ];
      const meta: ContextMenuMeta = {
        key: "game",
        targetId: game.id,
        title: game.name || game.id || "未命名游戏",
        subtitle: `${getPlatformLabel(game.platform)} · ${count} 个工具`,
        icon: <GameIcon game={game} size={14} revision={iconRevision} />,
      };
      contextMenu.openMenu(event, items, meta);
    },
    [
      contextMenu,
      handleDeleteGame,
      handleLaunchGame,
      iconRevision,
      openCreateTool,
      openEditGame,
      switchTab,
      toolCountByGame,
    ]
  );

  const handleOpenAdapterEditor = useCallback((adapterId: string) => {
    void adapterId;
    openSettingsTab("adapters");
  }, []);

  const handleCheckToolUpdate = useCallback(
    async (tool: ToolEntry) => {
      await updateRunner.checkUpdate(tool);
    },
    [updateRunner]
  );

  const handleExecuteToolUpdate = useCallback(
    async (tool: ToolEntry) => {
      await updateRunner.executeUpdate(tool);
    },
    [updateRunner]
  );

  const handleCancelToolUpdate = useCallback(
    async (tool: ToolEntry) => {
      await updateRunner.requestCancelUpdate(tool);
    },
    [updateRunner]
  );

  const handleToggleAllCollapse = useCallback((expanded: boolean) => {
    setCollapseAllSignal((prev) => ({
      seq: prev.seq + 1,
      expanded,
    }));
  }, []);

  const activePathSummary = activeGame ? buildGamePathSummary(activeGame) : "";
  const launchingActive = activeGame ? launchingGameId === activeGame.id : false;

  const gameTabItems = useMemo<GabTabItem[]>(() => {
    const items: GabTabItem[] = games.map((game) => ({
      id: game.id,
      label: game.name || game.id,
      icon: <GameIcon game={game} size={16} revision={iconRevision} />,
      count: toolCountByGame.get(game.id) ?? 0,
    }));
    if (showUncategorizedTab) {
      items.push({
        id: UNCATEGORIZED_TAB_ID,
        label: "未归类脚本",
        count: uncategorizedTools.length,
      });
    }
    return items;
  }, [
    games,
    showUncategorizedTab,
    toolCountByGame,
    uncategorizedTools.length,
    iconRevision,
  ]);

  const handleGameTabContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      const tab = target?.closest('[role="tab"]');
      if (!tab) return;
      const tabs = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')
      );
      const index = tabs.indexOf(tab as HTMLElement);
      const game = index >= 0 ? games[index] : undefined;
      if (game) openGameContextMenu(event, game);
    },
    [games, openGameContextMenu]
  );

  return (
    <div className="space-y-4 bg-canvas" data-testid="view-tools">
      <PageHeader
        dataToolbarAttr
        title="游戏与脚本库"
        meta={
          <span className="inline-flex items-center gap-1.5 text-xs">
            <span className="inline-flex items-baseline gap-0.5">
              <span className="gab-num">{games.length}</span>
              <span className="gab-unit">游戏</span>
            </span>
            <span className="text-ink-subtle" aria-hidden="true">
              ·
            </span>
            <span className="inline-flex items-baseline gap-0.5">
              <span className="gab-num">{tools.length}</span>
              <span className="gab-unit">工具</span>
            </span>
            <span className="text-ink-subtle" aria-hidden="true">
              ·
            </span>
            <span className="inline-flex items-baseline gap-0.5">
              <span className="gab-num">{processes.length}</span>
              <span className="gab-unit">流程</span>
            </span>
          </span>
        }
        actions={
          <>
            <GabButton
              size="md"
              variant="ghost"
              iconOnly
              onClick={() => setInstallModalOpen(true)}
              title="从已加载适配器的上游 GitHub Release 拉取安装工具"
              aria-label="从上游安装工具"
            >
              <CloudDownload className="h-4 w-4" aria-hidden="true" />
            </GabButton>
            <GabButton
              size="md"
              variant="ghost"
              iconOnly
              onClick={() => setDiscoveryOpen(true)}
              title={
                unmanagedCount > 0
                  ? `扫描 tools/ 目录（${unmanagedCount} 项待纳管）`
                  : "扫描 GAB 根目录下的 tools/ 文件夹并批量导入工具"
              }
              aria-label="扫描 tools/"
            >
              <ScanSearch className="h-4 w-4" aria-hidden="true" />
            </GabButton>
            <GabButton
              size="md"
              variant="ghost"
              iconOnly
              onClick={() => handleOpenAdapterEditor("")}
              title="打开适配器中心查看与编辑工具规则"
              aria-label="适配器中心"
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            </GabButton>
            <GabButton
              size="md"
              variant="primary"
              iconOnly
              onClick={openCreateGame}
              title="新建游戏条目"
              aria-label="新建游戏"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </GabButton>
          </>
        }
      />

      {/* Game tab strip (unified browser folder tabs + full-width bottom hairline) */}
      <div onContextMenu={handleGameTabContextMenu}>
        <GabTabs
          items={gameTabItems}
          value={resolvedTabId}
          onChange={switchTab}
          variant="browser"
          ariaLabel="游戏分组"
        />
      </div>

      <OpticalSlideView
        activeKey={
          selectedProcess
            ? `process:${selectedProcess.id}`
            : `game:${resolvedTabId}`
        }
        order={gameTabItems.map((item) => `game:${item.id}`)}
        direction={
          selectedProcess
            ? 1
            : exitingProcessDetail
              ? -1
              : undefined
        }
        skipAnimation={Boolean(selectedProcess && heroOriginRect)}
        className="min-w-0"
        paneClassName="min-w-0 space-y-4"
      >
      {selectedProcess && selectedTool ? (
        <ProcessDetailView
          process={selectedProcess}
          tool={selectedTool}
          heroOriginRect={heroOriginRect}
          game={selectedProcessGame}
          games={games}
          adapter={selectedProcessAdapter}
          allProcesses={allResolvedProcesses}
          runningTools={runningTools}
          onBack={handleBackFromProcess}
          onOpenToolSettings={() =>
            setToolSettingsTarget({
              mode: "edit",
              tool: selectedTool,
              processCount:
                processesByToolId.get(selectedTool.id)?.length ?? 0,
            })
          }
          onOpenWebui={onOpenWebui}
          onOpenAdapterEditor={handleOpenAdapterEditor}
          onDeleted={() => {
            setHeroOriginRect(null);
            setExitingProcessDetail(true);
            setSelectedProcessId(null);
          }}
          onGameChanged={(newGameId) => {
            switchTab(newGameId || UNCATEGORIZED_TAB_ID);
          }}
        />
      ) : (
        <>
          {showDiscoveryStrip && discoverySummary ? (
            <div
              role="status"
              className="gab-panel flex flex-wrap items-center justify-between gap-2.5 px-4 py-3"
            >
              <p className="gab-type-body min-w-0 flex-1 text-ink-secondary">
                {`在 tools/ 目录发现 ${discoverySummary.unmanaged_count} 个未纳管工具`}
                {folderPreview ? (
                  <span className="ml-1.5 text-ink-muted">
                    {`：${folderPreview}${folderPreviewSuffix}`}
                  </span>
                ) : null}
                {discoverySummary.tools_dir ? (
                  <span
                    className="gab-type-code ml-2 truncate text-ink-muted"
                    title={discoverySummary.tools_dir}
                  >
                    {discoverySummary.tools_dir}
                  </span>
                ) : null}
              </p>
              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <GabButton
                  size="md"
                  variant="primary"
                  onClick={() => setDiscoveryOpen(true)}
                >
                  立即批量导入
                </GabButton>
                <GabButton
                  size="md"
                  variant="secondary"
                  onClick={() => void handleOpenToolsDir()}
                  disabled={openingToolsDir}
                  title="在文件管理器中打开 tools/ 目录"
                >
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  打开目录
                </GabButton>
                <GabButton
                  size="md"
                  variant="ghost"
                  iconOnly
                  aria-label="忽略本次本地发现提示"
                  title="忽略"
                  onClick={() =>
                    setDismissedDiscoverySignature(discoverySignature)
                  }
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </GabButton>
              </div>
            </div>
          ) : null}

          {activeGame ? (
            <section
              className="shrink-0 cursor-pointer rounded-opt-lg px-2 py-1.5 transition-colors hover:bg-surface-1/50"
              data-game-id={activeGame.id}
              title={
                inlineEditOpen && editingGame?.id === activeGame.id
                  ? "点击收起游戏编辑"
                  : "点击编辑游戏"
              }
              onClick={(event) => {
                const target = event.target as HTMLElement | null;
                if (
                  target?.closest(
                    "button, input, textarea, select, a, [role='button']"
                  )
                ) {
                  return;
                }
                openEditGame(activeGame);
              }}
              onContextMenu={(event) => openGameContextMenu(event, activeGame)}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <GameIcon game={activeGame} size={40} revision={iconRevision} />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <h2 className="gab-type-section min-w-0 truncate text-ink-primary">
                        {activeGame.name || activeGame.id}
                      </h2>
                      <span className="gab-type-meta shrink-0 text-ink-muted">
                        {getPlatformLabel(activeGame.platform)}
                      </span>
                    </div>
                    <p
                      className="gab-type-code truncate text-ink-secondary"
                      title={activePathSummary || "未配置路径"}
                    >
                      {activePathSummary || "未配置启动路径"}
                    </p>
                  </div>
                </div>

                <div
                  className="flex shrink-0 flex-wrap items-center gap-1"
                  onClick={(event) => event.stopPropagation()}
                >
                  <GabButton
                    size="lg"
                    variant="ghost"
                    iconOnly
                    className="h-10 w-10"
                    onClick={() => void handleLaunchGame(activeGame)}
                    disabled={launchingActive}
                    title="启动游戏"
                    aria-label="启动游戏"
                  >
                    <Play
                      className="h-5 w-5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </GabButton>
                  <GabButton
                    size="lg"
                    variant={
                      inlineEditOpen && editingGame?.id === activeGame.id
                        ? "tonal"
                        : "ghost"
                    }
                    iconOnly
                    className="h-10 w-10"
                    onClick={() => openEditGame(activeGame)}
                    aria-expanded={
                      inlineEditOpen && editingGame?.id === activeGame.id
                    }
                    title={
                      inlineEditOpen && editingGame?.id === activeGame.id
                        ? "收起游戏编辑"
                        : "编辑游戏"
                    }
                    aria-label="编辑游戏"
                  >
                    <Settings2
                      className="h-5 w-5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </GabButton>
                  <GabButton
                    size="lg"
                    variant="ghost"
                    iconOnly
                    aria-label="删除游戏"
                    title="删除游戏"
                    className="h-10 w-10 hover:text-status-danger"
                    onClick={() => void handleDeleteGame(activeGame)}
                  >
                    <Trash2
                      className="h-5 w-5"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                  </GabButton>
                </div>
              </div>
            </section>
          ) : (
            <section className="shrink-0 px-1 py-1.5">
              <p className="gab-eyebrow">UNCATEGORIZED · 未归类脚本</p>
              <h2 className="gab-type-section mt-1 text-ink-primary">
                未归类脚本
              </h2>
              <p className="gab-type-meta mt-1 text-ink-secondary">
                无归属工具将显示在此处。
              </p>
            </section>
          )}

          {/* Tools library + inline expand-down Game Editor sharing a single CSS Grid cell so the editor smoothly covers lower content */}
          <div
            className={
              inlineEditOpen && activeGame
                ? "grid min-h-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] overflow-hidden"
                : "grid grid-cols-1"
            }
          >
          <section
            className={`col-start-1 row-start-1 min-w-0 space-y-3 transition-[opacity,transform] duration-300 ease-[var(--opt-ease)] ${
              inlineEditOpen && activeGame
                ? "pointer-events-none scale-[0.99] opacity-15"
                : "scale-100 opacity-100"
            }`}
            aria-hidden={inlineEditOpen && Boolean(activeGame) ? true : undefined}
            {...(inlineEditOpen && activeGame ? { inert: true } : {})}
            data-tools-library="true"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                <h2 className="gab-type-section text-ink-primary">工具库</h2>
                <span className="gab-type-meta optical-tabular text-ink-muted">
                  {`${toolGroups.length} 个工具 · ${visibleProcessCount} 个流程`}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <GabButton
                  size="sm"
                  variant="ghost"
                  iconOnly
                  onClick={handleAddTool}
                  disabled={creating}
                  title="在当前游戏下添加工具"
                  aria-label="添加工具"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                </GabButton>
                <GabButton
                  size="sm"
                  variant="ghost"
                  iconOnly
                  onClick={() => handleToggleAllCollapse(false)}
                  title="收起全部工具"
                  aria-label="收起全部"
                >
                  <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                </GabButton>
                <GabButton
                  size="sm"
                  variant="ghost"
                  iconOnly
                  onClick={() => handleToggleAllCollapse(true)}
                  title="展开全部工具"
                  aria-label="展开全部"
                >
                  <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
                </GabButton>
                <GabButton
                  size="sm"
                  variant="ghost"
                  iconOnly
                  onClick={() => void updateRunner.checkAllUpdates(tools)}
                  disabled={updateRunner.checkingAll}
                  aria-busy={updateRunner.checkingAll || undefined}
                  title="检测全部工具更新"
                  aria-label="检测全部工具更新"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${
                      updateRunner.checkingAll ? "animate-spin" : ""
                    }`.trim()}
                    aria-hidden="true"
                  />
                </GabButton>
              </div>
            </div>

            {toolGroups.length > 0 ? (
              <div className="flex flex-col gap-2">
                {toolGroups.map((group) => {
                  const toolId = group.tool.id;
                  return (
                    <ToolGroupCard
                      key={group.groupKey}
                      groupKey={group.groupKey}
                      tool={group.tool}
                      processes={group.processes}
                      game={activeGame}
                      adapter={group.adapter}
                      runningTools={runningTools}
                      allProcesses={allResolvedProcesses}
                      isInToolsDir={group.isInToolsDir}
                      collapseAllSignal={collapseAllSignal}
                      onSelectProcess={handleSelectProcess}
                      onOpenToolSettings={(tool, count) =>
                        setToolSettingsTarget({
                          mode: "edit",
                          tool,
                          processCount: count,
                        })
                      }
                      onCreateProcess={(tool) => void handleCreateProcess(tool)}
                      onCloneProcess={(proc) => void handleCloneProcess(proc)}
                      onDeleteProcess={(proc) => void handleDeleteProcess(proc)}
                      onDeleteToolGroup={(tool, name, count) =>
                        void handleDeleteTool(tool, name, count)
                      }
                      onOpenWebui={onOpenWebui}
                      onOpenAdapterEditor={handleOpenAdapterEditor}
                      onCheckToolUpdate={handleCheckToolUpdate}
                      onExecuteToolUpdate={handleExecuteToolUpdate}
                      onCancelToolUpdate={handleCancelToolUpdate}
                      checkingUpdate={updateRunner.isChecking(toolId)}
                      updatingTool={updateRunner.isUpdating(toolId)}
                      updateProgress={updateRunner.getProgress(toolId)}
                    />
                  );
                })}
              </div>
            ) : (
              <div className="gab-panel px-5 py-10 text-center">
                <p className="gab-type-card text-ink-primary">
                  {activeGame
                    ? `「${activeGame.name || activeGame.id}」暂无工具`
                    : "暂无未归类工具"}
                </p>
                <p className="gab-type-meta mt-1.5 text-ink-secondary">
                  {activeGame
                    ? "添加工具或扫描本地 tools/ 目录开始使用。"
                    : "可直接添加未归类工具。"}
                </p>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <GabButton
                    size="md"
                    variant="primary"
                    onClick={handleAddTool}
                    disabled={creating}
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    添加工具
                  </GabButton>
                  <GabButton
                    size="md"
                    variant="secondary"
                    onClick={() => setDiscoveryOpen(true)}
                  >
                    <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
                    扫描本地 tools/ 目录
                  </GabButton>
                </div>
              </div>
            )}
          </section>

          {activeGame ? (
            <GameModal
              presentation="inline"
              open={inlineEditOpen}
              initialGame={editingGame ?? activeGame}
              onDeleted={(deletedId) => {
                setInlineEditOpen(false);
                setEditingGame(null);
                if (selectedGameId === deletedId) {
                  setSelectedGameId(null);
                }
              }}
              onClose={closeInlineGameEditor}
            />
          ) : null}
          </div>
        </>
      )}
      </OpticalSlideView>

      <GameModal
        presentation="modal"
        open={gameModalOpen}
        initialGame={null}
        onSaved={(savedGame) => {
          if (savedGame.id) switchTab(savedGame.id);
        }}
        onDeleted={(deletedId) => {
          if (selectedGameId === deletedId) {
            setSelectedGameId(null);
          }
        }}
        onClose={closeGameModal}
      />

      <ToolDiscoveryModal
        open={discoveryOpen}
        games={games}
        onImported={(importedGameId) => {
          switchTab(importedGameId || UNCATEGORIZED_TAB_ID);
          void configStore.refreshLocalDiscovery({ force: true });
        }}
        onClose={() => setDiscoveryOpen(false)}
      />

      <ToolInstallModal
        open={installModalOpen}
        games={games}
        initialGameId={
          resolvedTabId && resolvedTabId !== UNCATEGORIZED_TAB_ID
            ? resolvedTabId
            : ""
        }
        onInstalled={(installedGameId) => {
          switchTab(installedGameId || UNCATEGORIZED_TAB_ID);
        }}
        onClose={() => setInstallModalOpen(false)}
      />

      <ToolSettingsModal
        open={Boolean(toolSettingsTarget)}
        mode={toolSettingsTarget?.mode ?? "edit"}
        tool={
          toolSettingsTarget?.mode === "edit"
            ? toolSettingsTarget.tool
            : null
        }
        initialGameId={
          toolSettingsTarget?.mode === "create"
            ? toolSettingsTarget.gameId
            : ""
        }
        processCount={
          toolSettingsTarget?.mode === "edit"
            ? toolSettingsTarget.processCount
            : 0
        }
        adapters={adapters}
        onClose={() => setToolSettingsTarget(null)}
        onSaved={(savedTool) => {
          if (toolSettingsTarget?.mode === "create") {
            if (savedTool?.game_id) {
              switchTab(savedTool.game_id);
            }
            void configStore.refreshAll({ force: true });
          }
        }}
        onDeleted={(toolId) => {
          if (selectedProcess?.tool_id === toolId) {
            setSelectedProcessId(null);
          }
          setToolSettingsTarget(null);
        }}
      />
    </div>
  );
}

export default ToolsWorkspaceView;
