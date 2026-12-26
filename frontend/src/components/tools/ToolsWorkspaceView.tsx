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
import {
  ApiError,
  deleteGame,
  deleteManagedTool,
  deleteTool,
  launchGame,
  openLocalToolsFolder,
  saveTool,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  GameEntry,
  ToolConfig,
} from "../../api/types.js";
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
  useManagedTools,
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
import {
  ToolGroupCard,
  type ProcessHeroOriginRect,
} from "./ToolGroupCard.js";
import { ToolSettingsModal } from "./ToolSettingsModal.js";
import {
  cloneSiblingTool,
  computeToolGroupKey,
  createEmptyTool,
  getPlatformLabel,
  getProcessPolicyLabel,
  isToolsDirPath,
  rootDirBasename,
} from "./toolsConstants.js";

export const ACTIVE_GAME_STORAGE_KEY = "gab_active_game_id";
export const UNCATEGORIZED_TAB_ID = "__uncategorized__";

const MENU_ICON_CLASS = "h-3.5 w-3.5 shrink-0";

export interface ToolsWorkspaceViewProps {
  onOpenWebui?: (toolId: string) => void;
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
 * Three-tier `Games -> Tools -> Processes` architecture using `configStore`,
 * `runtimeStore`, `uiStore`, `useConfirm()`, `useToast()`, `ContextMenu`,
 * and shared `useToolUpdateRunner`.
 */
export function ToolsWorkspaceView(props?: ToolsWorkspaceViewProps) {
  const onOpenWebui = props?.onOpenWebui;

  const games = useGames();
  const tools = useTools() as ToolConfig[];
  const managedUnits = useManagedTools();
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
  const [toolSettingsTarget, setToolSettingsTarget] = useState<{
    tool: ToolConfig;
    siblingCount: number;
  } | null>(null);
  const [heroOriginRect, setHeroOriginRect] =
    useState<ProcessHeroOriginRect | null>(null);
  const [exitingProcessDetail, setExitingProcessDetail] = useState(false);

  const [openingToolsDir, setOpeningToolsDir] = useState(false);
  const [creating, setCreating] = useState(false);
  const [launchingGameId, setLaunchingGameId] = useState<string | null>(null);

  // Refresh local discovery & managed tools when tool count changes.
  useEffect(() => {
    void configStore.refreshLocalDiscovery().catch(() => undefined);
    void configStore.refreshManagedTools().catch(() => undefined);
  }, [tools.length]);

  const adapterById = useMemo(() => {
    const map = new Map<string, AdapterSummaryItem>();
    for (const adapter of adapters) map.set(adapter.adapter_id, adapter);
    return map;
  }, [adapters]);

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
    (toolId: string, originRect?: ProcessHeroOriginRect | null) => {
      setInlineEditOpen(false);
      setHeroOriginRect(originRect ?? null);
      setExitingProcessDetail(false);
      setSelectedProcessId(toolId);
    },
    []
  );

  const handleBackFromProcess = useCallback(() => {
    setHeroOriginRect(null);
    setExitingProcessDetail(true);
    setSelectedProcessId(null);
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
        (
          managedUnit?.adapter_id ||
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

  const handleCreateToolForGame = useCallback(
    async (gameId: string, gameName: string) => {
      if (creating) return;
      setCreating(true);
      try {
        const draft = createEmptyTool(gameId, gameName);
        const res = await saveTool(draft);
        if (res.success === false) {
          toast.push({
            tone: "error",
            title: "创建工具流程失败",
            description: res.error || "服务端未确认保存结果",
          });
          return;
        }
        const created = res.tool ?? draft;
        await configStore.refreshAll({ force: true });
        toast.push({
          tone: "success",
          title: "已创建工具流程",
          description: created.name || created.id,
        });
        if (gameId) setSelectedGameId(gameId);
        if (created.id) setSelectedProcessId(created.id);
      } catch (error) {
        toast.push({
          tone: "error",
          title: "创建工具流程失败",
          description: describeError(error, "请求失败，请稍后重试"),
        });
      } finally {
        setCreating(false);
      }
    },
    [creating, toast]
  );

  const handleAddTool = useCallback(() => {
    const gameId = activeGame?.id ?? "";
    const gameName = activeGame?.name || activeGame?.id || "";
    void handleCreateToolForGame(gameId, gameName);
  }, [activeGame?.id, activeGame?.name, handleCreateToolForGame]);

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
          toast.push({
            tone: "error",
            title: "新建流程失败",
            description: res.error || "服务端未确认保存结果",
          });
          return;
        }
        const created = res.tool ?? draft;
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
    [activeGame?.id, activeGame?.name, creating, toast, toolGroups]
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
    [creating, toast, tools]
  );

  // P0: Process deletion with `settings.confirm_before_delete` + `useConfirm()` + 409 handling.
  const handleDeleteProcess = useCallback(
    async (proc: ToolConfig) => {
      const procName = (proc.name || proc.id || "未命名流程").trim();
      const needConfirm = settings.confirm_before_delete !== false;
      if (needConfirm) {
        const confirmed = await confirm({
          title: "删除流程？",
          description: `确定删除流程「${procName}」吗？此操作不会删除磁盘上的工具本体文件。`,
          details: [
            `流程 ID：${proc.id}`,
            `工具目录：${(proc.root_dir ?? "").trim() || "未绑定"}`,
          ],
          confirmLabel: "删除流程",
          tone: "danger",
        });
        if (!confirmed) return;
      }

      try {
        const res = await deleteTool(proc.id);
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
        setToolSettingsTarget((prev) =>
          prev?.tool.id === proc.id ? null : prev
        );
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

  // P0: Tool Group deletion via `DELETE /api/tools/managed` + `useConfirm()` + 409 handling.
  const handleDeleteToolGroup = useCallback(
    async (
      representativeTool: ToolConfig,
      displayName: string,
      processCount: number
    ) => {
      const groupName = (
        displayName ||
        representativeTool.name ||
        representativeTool.id ||
        "未命名工具"
      ).trim();
      const needConfirm = settings.confirm_before_delete !== false;
      if (needConfirm) {
        const confirmed = await confirm({
          title: "删除整个工具组？",
          description: `确定删除工具「${groupName}」及其全部 ${processCount} 个流程配置吗？此操作不会删除磁盘上的工具本体文件，但会移除关联的流水线步骤与定时引用。`,
          details: [
            `工具目录：${(representativeTool.root_dir ?? "").trim() || "未绑定"}`,
            `适配器：${(representativeTool.adapter_id ?? "").trim() || "generic"}`,
            `包含流程：${processCount} 个`,
          ],
          confirmLabel: "删除工具组",
          tone: "danger",
        });
        if (!confirmed) return;
      }

      try {
        const res = await deleteManagedTool(representativeTool.id);
        if (res.success === false || res.error) {
          toast.push({
            tone: "error",
            title: "删除工具组失败",
            description: res.error || "服务端未确认删除工具组",
          });
          return;
        }
        const deletedIds = new Set(res.deleted_tool_ids ?? [representativeTool.id]);
        if (selectedProcessId && deletedIds.has(selectedProcessId)) {
          setSelectedProcessId(null);
        }
        setToolSettingsTarget((prev) =>
          prev && deletedIds.has(prev.tool.id) ? null : prev
        );
        await configStore.refreshAll({ force: true });
        toast.push({
          tone: "success",
          title: "工具组已删除",
          description: `已删除「${groupName}」（共移除 ${res.deleted_count || processCount} 个流程）`,
        });
      } catch (error) {
        const isConflict = error instanceof ApiError && error.status === 409;
        toast.push({
          tone: "error",
          title: isConflict ? "无法删除：存在运行中的流程" : "删除工具组失败",
          description: isConflict
            ? error.message || "该工具组下仍有正在运行的流程，请先停止后再删除"
            : describeError(error, "请求失败，请稍后重试"),
        });
      }
    },
    [confirm, selectedProcessId, settings.confirm_before_delete, toast]
  );

  // P0: Game deletion with `settings.confirm_before_delete` + `useConfirm()` + 409 handling.
  const handleDeleteGame = useCallback(
    async (game: GameEntry) => {
      const gameName = game.name || game.id;
      const count = toolCountByGame.get(game.id) ?? 0;
      const needConfirm = settings.confirm_before_delete !== false;
      if (needConfirm) {
        const confirmed = await confirm({
          title: "删除游戏条目？",
          description: `确定删除游戏「${gameName}」？该游戏关联的流程将保留并移入「未归类脚本」。`,
          details: [
            `平台：${getPlatformLabel(game.platform)}`,
            `进程策略：${getProcessPolicyLabel(game.process_policy)}`,
            `关联流程：${count} 个将保留并移入未归类脚本`,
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
          description: `关联流程已移入「未归类脚本」：${gameName}`,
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
          icon: <Pencil className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => openEditGame(game),
        },
        {
          id: "game-add-tool",
          label: "为此游戏添加流程",
          icon: <Plus className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () =>
            void handleCreateToolForGame(game.id, game.name || game.id),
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
        subtitle: `${getPlatformLabel(game.platform)} · ${count} 个流程`,
        icon: <GameIcon game={game} size={14} revision={iconRevision} />,
      };
      contextMenu.openMenu(event, items, meta);
    },
    [
      contextMenu,
      handleCreateToolForGame,
      handleDeleteGame,
      handleLaunchGame,
      iconRevision,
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
    async (representativeTool: ToolConfig) => {
      await updateRunner.checkUpdate(representativeTool);
    },
    [updateRunner]
  );

  const handleExecuteToolUpdate = useCallback(
    async (representativeTool: ToolConfig) => {
      await updateRunner.executeUpdate(representativeTool);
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
        meta={`${games.length} 游戏 · ${tools.length} 流程`}
        actions={
          <>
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
      {selectedProcess ? (
        <ProcessDetailView
          tool={selectedProcess}
          toolName={selectedProcessGroup?.displayName}
          heroOriginRect={heroOriginRect}
          game={selectedProcessGame}
          games={games}
          adapter={selectedProcessAdapter}
          allTools={tools}
          runningTools={runningTools}
          onBack={handleBackFromProcess}
          onOpenToolSettings={() =>
            setToolSettingsTarget({
              tool: selectedProcess,
              siblingCount: selectedProcessGroup?.processes.length ?? 1,
            })
          }
          onOpenWebui={onOpenWebui}
          onOpenAdapterEditor={handleOpenAdapterEditor}
          onDeleted={() => {
            setHeroOriginRect(null);
            setExitingProcessDetail(true);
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
              className="px-1 py-1.5"
              data-game-id={activeGame.id}
              onContextMenu={(event) => openGameContextMenu(event, activeGame)}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-start gap-3">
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

                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  <GabButton
                    size="sm"
                    variant="ghost"
                    iconOnly
                    onClick={() => void handleLaunchGame(activeGame)}
                    disabled={launchingActive}
                    title="启动游戏"
                    aria-label="启动游戏"
                  >
                    <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  </GabButton>
                  <GabButton
                    size="sm"
                    variant={
                      inlineEditOpen && editingGame?.id === activeGame.id
                        ? "tonal"
                        : "ghost"
                    }
                    iconOnly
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
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  </GabButton>
                  <GabButton
                    size="sm"
                    variant="ghost"
                    iconOnly
                    aria-label="删除游戏"
                    title="删除游戏"
                    className="hover:text-status-danger"
                    onClick={() => void handleDeleteGame(activeGame)}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </GabButton>
                </div>
              </div>
            </section>
          ) : (
            <section className="px-1 py-1.5">
              <p className="gab-eyebrow">UNCATEGORIZED · 未归类脚本</p>
              <h2 className="gab-type-section mt-1 text-ink-primary">
                未归类脚本
              </h2>
              <p className="gab-type-meta mt-1 text-ink-secondary">
                无归属流程将显示在此处。
              </p>
            </section>
          )}

          {/* Tools library + inline expand-down Game Editor sharing a single CSS Grid cell so the editor smoothly covers lower content */}
          <div className="grid grid-cols-1">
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
                  {`${toolGroups.length} 个工具 · ${visibleTools.length} 个流程`}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <GabButton
                  size="sm"
                  variant="ghost"
                  iconOnly
                  onClick={handleAddTool}
                  disabled={creating}
                  title="在当前游戏下添加工具流程"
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
                  onClick={() => void updateRunner.checkAllUpdates(toolGroups)}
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
              <div className="divide-y divide-divider">
                {toolGroups.map((group) => {
                  const repId = group.representativeTool.id;
                  return (
                    <div
                      key={group.groupKey}
                      className="py-2.5 first:pt-0 last:pb-0"
                    >
                      <ToolGroupCard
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
                        onOpenToolSettings={(rep, count) =>
                          setToolSettingsTarget({ tool: rep, siblingCount: count })
                        }
                        onCreateProcess={(rep) => void handleCreateProcess(rep)}
                        onCloneProcess={(proc) => void handleCloneProcess(proc)}
                        onDeleteProcess={(proc) => void handleDeleteProcess(proc)}
                        onDeleteToolGroup={(rep, name, count) =>
                          void handleDeleteToolGroup(rep, name, count)
                        }
                        onOpenWebui={onOpenWebui}
                        onOpenAdapterEditor={handleOpenAdapterEditor}
                        onCheckToolUpdate={handleCheckToolUpdate}
                        onExecuteToolUpdate={handleExecuteToolUpdate}
                        checkingUpdate={updateRunner.isChecking(repId)}
                        updatingTool={updateRunner.isUpdating(repId)}
                        updateProgress={updateRunner.getProgress(repId)}
                      />
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="gab-panel px-5 py-10 text-center">
                <p className="gab-type-card text-ink-primary">
                  {activeGame
                    ? `「${activeGame.name || activeGame.id}」暂无工具流程`
                    : "暂无未归类工具流程"}
                </p>
                <p className="gab-type-meta mt-1.5 text-ink-secondary">
                  {activeGame
                    ? "添加流程或扫描本地 tools/ 目录开始使用。"
                    : "可直接添加未归类流程。"}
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

      <ToolSettingsModal
        open={Boolean(toolSettingsTarget)}
        representativeTool={toolSettingsTarget?.tool ?? null}
        siblingCount={toolSettingsTarget?.siblingCount ?? 1}
        adapters={adapters}
        onClose={() => setToolSettingsTarget(null)}
        onSaved={() => {
          void configStore.refreshAll({ force: true });
        }}
        onDeleted={(repToolId) => {
          if (
            selectedProcess &&
            computeToolGroupKey(selectedProcess) ===
              computeToolGroupKey(
                toolById.get(repToolId) ?? { id: repToolId, root_dir: "" }
              )
          ) {
            setSelectedProcessId(null);
          }
          setToolSettingsTarget(null);
        }}
      />
    </div>
  );
}

export default ToolsWorkspaceView;
