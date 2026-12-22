import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Pencil,
  Play,
  Plus,
  ScanSearch,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import {
  deleteGame,
  getLocalDiscoverySummary,
  launchGame,
  saveTool,
} from "../../api/client.js";
import type {
  GameEntry,
  LocalDiscoverySummary,
  RunningToolSnapshot,
  ToolConfig,
} from "../../api/types.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";
import { GameModal } from "./GameModal.js";
import { GameWindowPanel } from "./GameWindowPanel.js";
import { ToolAdapterModal } from "./ToolAdapterModal.js";
import { ToolCard } from "./ToolCard.js";
import { ToolConfigModal } from "./ToolConfigModal.js";
import { ToolDiscoveryModal } from "./ToolDiscoveryModal.js";
import {
  createEmptyTool,
  getPlatformLabel,
  getProcessPolicyLabel,
  normalizeDirPath,
} from "./toolsConstants.js";

export const ACTIVE_GAME_STORAGE_KEY = "gab_active_game_id";
export const UNCATEGORIZED_TAB_ID = "__uncategorized__";

const PRIMARY_BTN_CLASS =
  "optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const TONAL_BTN_CLASS =
  "optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const ACTIVE_TAB_CLASS = "bg-accent-bg text-ink-primary";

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

function findSiblingRunningName(
  tool: ToolConfig,
  runningTools: Record<string, RunningToolSnapshot>,
  toolById: ReadonlyMap<string, ToolConfig>
): string | null {
  const ownDir = normalizeDirPath(tool.root_dir);
  if (!ownDir) return null;
  for (const [key, snapshot] of Object.entries(runningTools)) {
    const snapshotToolId = snapshot.tool_id || key;
    if (key === tool.id || snapshotToolId === tool.id) continue;
    const otherTool = toolById.get(key) ?? toolById.get(snapshotToolId);
    const otherDir = normalizeDirPath(otherTool?.root_dir);
    if (!otherDir || otherDir !== ownDir) continue;
    return snapshot.tool_name || otherTool?.name || snapshotToolId;
  }
  return null;
}

/**
 * Tools workspace (`Vercel × Optical Lens v3.0`): borderless Z1 game tab strip,
 * local discovery strip, active game environment header, and a borderless
 * Z2 tool card grid. Game -> Tool two-level model only.
 */
export function ToolsWorkspaceView() {
  const { state, stateLoaded, refreshState } = useGabStore();
  const toast = useGabToast();

  const games: readonly GameEntry[] = state.config?.games ?? [];
  const tools = (state.config?.tools ?? []) as unknown as readonly ToolConfig[];
  const runningTools = state.running_tools ?? {};

  const [activeTabId, setActiveTabId] = useState<string>(readStoredTabId);
  const [windowPanelOpen, setWindowPanelOpen] = useState(false);

  const [gameModalOpen, setGameModalOpen] = useState(false);
  const [editingGame, setEditingGame] = useState<GameEntry | null>(null);
  const [deleteGameTarget, setDeleteGameTarget] = useState<GameEntry | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [adapterTool, setAdapterTool] = useState<ToolConfig | null>(null);
  const [configTool, setConfigTool] = useState<ToolConfig | null>(null);

  const [summary, setSummary] = useState<LocalDiscoverySummary | null>(null);
  const [dismissedSignature, setDismissedSignature] = useState("");

  const [creating, setCreating] = useState(false);
  const [launchingGameId, setLaunchingGameId] = useState<string | null>(null);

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
    }
  }, [stateLoaded, resolvedTabId, activeTabId]);

  useEffect(() => {
    setWindowPanelOpen(false);
  }, [resolvedTabId]);

  const toolById = useMemo(
    () => new Map(tools.map((tool) => [tool.id, tool])),
    [tools]
  );

  const runningByToolId = useMemo(() => {
    const map = new Map<string, RunningToolSnapshot>();
    for (const [key, snapshot] of Object.entries(runningTools)) {
      map.set(key, snapshot);
      if (snapshot.tool_id) map.set(snapshot.tool_id, snapshot);
    }
    return map;
  }, [runningTools]);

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

  const discoverySignature = summary
    ? `${summary.tools_dir}::${summary.unmanaged_count}`
    : "";
  const showDiscoveryStrip = Boolean(
    summary &&
      summary.unmanaged_count > 0 &&
      dismissedSignature !== discoverySignature
  );
  const unmanagedCount = summary?.unmanaged_count ?? 0;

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

  const handleCreateTool = useCallback(
    async (gameId: string, gameName: string) => {
      if (creating) return;
      setCreating(true);
      try {
        const draft = createEmptyTool(gameId, gameName);
        const res = await saveTool(draft);
        if (res.success === false) {
          toast({
            type: "error",
            title: "创建脚本卡片失败",
            description: res.error || "服务端未确认保存结果",
          });
          return;
        }
        await refreshState();
        const created = res.tool ?? draft;
        toast({
          type: "success",
          title: "已创建脚本卡片",
          description: created.name || created.id,
        });
      } catch (error) {
        toast({
          type: "error",
          title: "创建脚本卡片失败",
          description: describeError(error, "请求失败，请稍后重试"),
        });
      } finally {
        setCreating(false);
      }
    },
    [creating, refreshState, toast]
  );

  const handleConfirmDeleteGame = useCallback(async () => {
    const target = deleteGameTarget;
    if (!target || deleteBusy) return;
    setDeleteBusy(true);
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
        description: `关联脚本已移入「未归类脚本」：${target.name || target.id}`,
      });
    } catch (error) {
      toast({
        type: "error",
        title: "删除游戏失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteBusy, deleteGameTarget, refreshState, toast]);

  const activeGamePath = activeGame
    ? activeGame.platform === "pc"
      ? activeGame.game_exec_path ?? ""
      : activeGame.emulator_dir ?? ""
    : "";
  const launchingActive = activeGame ? launchingGameId === activeGame.id : false;
  const targetGameName = activeGame?.name || activeGame?.id || "";

  return (
    <div className="space-y-4" data-testid="view-tools">
      <div className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-surface-1 p-2">
        <div
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
          role="tablist"
          aria-label="游戏脚本分组"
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
                onClick={() => setActiveTabId(game.id)}
                className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-medium transition-colors duration-150 ${
                  selected ? ACTIVE_TAB_CLASS : "optical-btn-tonal"
                }`}
              >
                <span className="truncate">{game.name || game.id}</span>
                <span className="optical-tabular inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-surface-2 px-1.5 font-mono text-[10px] text-ink-secondary">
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
              onClick={() => setActiveTabId(UNCATEGORIZED_TAB_ID)}
              className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-medium transition-colors duration-150 ${
                resolvedTabId === UNCATEGORIZED_TAB_ID
                  ? ACTIVE_TAB_CLASS
                  : "optical-btn-tonal"
              }`}
            >
              <span>未归类脚本</span>
              <span className="optical-tabular inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-surface-2 px-1.5 font-mono text-[10px] text-ink-secondary">
                {uncategorizedTools.length}
              </span>
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={openCreateGame}
            className={TONAL_BTN_CLASS}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            添加游戏
          </button>
          <button
            type="button"
            onClick={() => setDiscoveryOpen(true)}
            className={TONAL_BTN_CLASS}
          >
            <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
            扫描 tools/
            {unmanagedCount > 0 ? (
              <span className="optical-tabular inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-surface-2 px-1.5 font-mono text-[10px] text-ink-secondary">
                {unmanagedCount}
              </span>
            ) : null}
          </button>
        </div>
      </div>

      {showDiscoveryStrip && summary ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl bg-surface-1 px-4 py-3"
        >
          <p className="min-w-0 flex-1 text-xs text-ink-secondary">
            {`在 tools/ 目录发现 ${summary.unmanaged_count} 个未纳管脚本`}
            {summary.tools_dir ? (
              <span
                className="ml-2 truncate font-mono text-[10px] text-ink-subtle"
                title={summary.tools_dir}
              >
                {summary.tools_dir}
              </span>
            ) : null}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setDiscoveryOpen(true)}
              className={PRIMARY_BTN_CLASS}
            >
              立即批量导入
            </button>
            <button
              type="button"
              aria-label="忽略本次本地发现提示"
              title="忽略"
              onClick={() => setDismissedSignature(discoverySignature)}
              className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : null}

      {activeGame ? (
        <div>
          <section className="rounded-2xl bg-surface-1 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="truncate text-base font-medium text-ink-primary">
                    {activeGame.name || activeGame.id}
                  </h1>
                  <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                    {getPlatformLabel(activeGame.platform)}
                  </span>
                  <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                    {getProcessPolicyLabel(activeGame.process_policy)}
                  </span>
                </div>
                <p
                  className="mt-1.5 truncate font-mono text-[11px] text-ink-muted"
                  title={activeGamePath || "未配置路径"}
                >
                  {activeGamePath || "未配置路径"}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleLaunchGame(activeGame)}
                  disabled={launchingActive}
                  className={`${TONAL_BTN_CLASS} min-w-[84px]`}
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  启动游戏
                </button>
                <button
                  type="button"
                  aria-pressed={windowPanelOpen}
                  onClick={() => setWindowPanelOpen((prev) => !prev)}
                  className={`inline-flex h-8 min-w-[84px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                    windowPanelOpen ? ACTIVE_TAB_CLASS : "optical-btn-tonal"
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                  窗口校准
                </button>
                <button
                  type="button"
                  onClick={() => openEditGame(activeGame)}
                  className={TONAL_BTN_CLASS}
                >
                  <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                  编辑游戏
                </button>
                <button
                  type="button"
                  onClick={() => setDeleteGameTarget(activeGame)}
                  className={TONAL_BTN_CLASS}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  删除游戏
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void handleCreateTool(
                      activeGame.id,
                      activeGame.name || activeGame.id
                    )
                  }
                  disabled={creating}
                  className={PRIMARY_BTN_CLASS}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  新建脚本卡
                </button>
              </div>
            </div>
          </section>
          <GameWindowPanel
            game={activeGame}
            open={windowPanelOpen}
            onClose={() => setWindowPanelOpen(false)}
          />
        </div>
      ) : (
        <section className="rounded-2xl bg-surface-1 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="gab-eyebrow">UNCATEGORIZED · 未归类脚本</p>
              <h1 className="mt-1 text-base font-medium text-ink-primary">
                未归类脚本
              </h1>
              <p className="mt-1 text-[11px] leading-4 text-ink-muted">
                归属为空或已不在游戏列表中的脚本卡片将出现在此处，可继续编辑或重新指定归属游戏。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setDiscoveryOpen(true)}
                className={TONAL_BTN_CLASS}
              >
                <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
                扫描 tools/
              </button>
              <button
                type="button"
                onClick={() => void handleCreateTool("", "")}
                disabled={creating}
                className={PRIMARY_BTN_CLASS}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                新建脚本卡
              </button>
            </div>
          </div>
        </section>
      )}

      {visibleTools.length > 0 ? (
        <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
          {visibleTools.map((tool) => (
            <ToolCard
              key={tool.id}
              tool={tool}
              games={games}
              allTools={tools}
              runningSnapshot={runningByToolId.get(tool.id)}
              siblingRunningName={findSiblingRunningName(
                tool,
                runningTools,
                toolById
              )}
              onOpenConfig={(nextTool) => setConfigTool(nextTool)}
              onOpenAdapter={(nextTool) => setAdapterTool(nextTool)}
              onCloned={(clonedTool) => {
                if (
                  clonedTool.game_id &&
                  games.some((game) => game.id === clonedTool.game_id)
                ) {
                  setActiveTabId(clonedTool.game_id);
                }
              }}
              onDeleted={(toolId) => {
                setConfigTool((prev) => (prev?.id === toolId ? null : prev));
                setAdapterTool((prev) => (prev?.id === toolId ? null : prev));
              }}
            />
          ))}
        </div>
      ) : (
        <div className="rounded-2xl bg-surface-1 px-5 py-10 text-center">
          <p className="text-sm font-medium text-ink-primary">
            {activeGame
              ? `「${targetGameName}」暂无脚本卡片`
              : "暂无未归类脚本"}
          </p>
          <p className="mx-auto mt-1.5 max-w-md text-xs leading-5 text-ink-muted">
            {activeGame
              ? "创建一张脚本卡片来配置运行参数、执行模式与看门狗，或扫描本地 tools/ 目录批量纳管已有脚本。"
              : "将脚本卡片的归属游戏设为空即可回到此处，也可以直接新建一张未归类脚本卡片。"}
          </p>
          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() =>
                void handleCreateTool(
                  activeGame?.id ?? "",
                  activeGame?.name || activeGame?.id || ""
                )
              }
              disabled={creating}
              className={PRIMARY_BTN_CLASS}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              新建脚本卡
            </button>
            <button
              type="button"
              onClick={() => setDiscoveryOpen(true)}
              className={TONAL_BTN_CLASS}
            >
              <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
              扫描本地 tools/ 目录
            </button>
          </div>
        </div>
      )}

      <GameModal
        open={gameModalOpen}
        initialGame={editingGame}
        onSaved={(savedGame) => {
          if (savedGame.id) setActiveTabId(savedGame.id);
        }}
        onClose={closeGameModal}
      />
      <ToolDiscoveryModal
        open={discoveryOpen}
        games={games}
        onImported={(importedGameId) => {
          if (importedGameId) setActiveTabId(importedGameId);
          void loadDiscovery();
        }}
        onClose={() => setDiscoveryOpen(false)}
      />
      <ToolAdapterModal
        open={Boolean(adapterTool)}
        tool={adapterTool}
        onClose={() => setAdapterTool(null)}
      />
      <ToolConfigModal
        open={Boolean(configTool)}
        tool={configTool}
        onClose={() => setConfigTool(null)}
      />
      <ConfirmDialog
        open={deleteGameTarget !== null}
        title="删除游戏条目？"
        description={`确定删除游戏「${
          deleteGameTarget?.name || deleteGameTarget?.id || ""
        }」？该游戏关联的脚本卡片将移入「未归类脚本」，不会被删除。`}
        details={
          deleteGameTarget
            ? [
                `平台：${getPlatformLabel(deleteGameTarget.platform)}`,
                `进程策略：${getProcessPolicyLabel(deleteGameTarget.process_policy)}`,
                `关联脚本：${toolCountByGame.get(deleteGameTarget.id) ?? 0} 张卡片将保留并移入未归类脚本`,
              ]
            : undefined
        }
        confirmLabel="删除游戏"
        tone="danger"
        busy={deleteBusy}
        onConfirm={() => {
          void handleConfirmDeleteGame();
        }}
        onCancel={() => {
          if (!deleteBusy) setDeleteGameTarget(null);
        }}
      />
    </div>
  );
}

export default ToolsWorkspaceView;
