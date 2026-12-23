import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  LayoutGrid,
  List,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  ScanSearch,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import * as clientApi from "../../api/client.js";
import {
  checkToolUpdate,
  deleteGame,
  getLocalDiscoverySummary,
  launchGame,
  saveGame,
  saveTool,
} from "../../api/client.js";
import type {
  GameEntry,
  LocalDiscoverySummary,
  ProcessControlPolicy,
  RunningToolSnapshot,
  ToolConfig,
} from "../../api/types.js";
import { GameIcon } from "../../lib/icons.js";
import {
  setCollapseStatesBatch,
  STORAGE_DISCOVERY_DISMISSED,
  STORAGE_TOOLS_VIEW_MODE,
  useCollapseMemory,
  usePersistedString,
  type ToolsViewMode,
} from "../../lib/uiMemory.js";
import {
  OpticalCollapse,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import {
  useContextMenu,
  type ContextMenuContextValue,
  type ContextMenuItem,
  type ContextMenuMeta,
} from "../common/ContextMenu.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";
import { GameModal } from "./GameModal.js";
import { GameWindowPanel } from "./GameWindowPanel.js";
import { ToolAdapterModal } from "./ToolAdapterModal.js";
import { ToolCard } from "./ToolCard.js";
import { ToolConfigModal } from "./ToolConfigModal.js";
import { ToolDiscoveryModal } from "./ToolDiscoveryModal.js";
import {
  createDefaultWindowControl,
  createEmptyTool,
  EMU_LOCK_WINDOW_OPTIONS,
  getPlatformLabel,
  getProcessPolicyLabel,
  normalizeDirPath,
  normalizeProcessNames,
  WINDOW_MODE_OPTIONS,
  WINDOW_SCOPE_OPTIONS,
} from "./toolsConstants.js";

export const ACTIVE_GAME_STORAGE_KEY = "gab_active_game_id";
export const UNCATEGORIZED_TAB_ID = "__uncategorized__";

const PRIMARY_BTN_CLASS =
  "optical-btn-primary inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const TONAL_BTN_CLASS =
  "optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";
const ACTIVE_TAB_CLASS = "bg-accent-bg text-ink-primary";
const MENU_ICON_CLASS = "h-3.5 w-3.5 shrink-0";
const INPUT_FRAME_CLASS =
  "optical-prism prism-focus-within mt-1.5 rounded-lg bg-surface-2 transition-colors duration-150 focus-within:bg-surface-hover";
const INPUT_CLASS =
  "w-full bg-transparent px-2.5 py-1.5 text-xs text-ink-primary outline-none placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-60";
const INPUT_NUMBER_CLASS = `${INPUT_CLASS} optical-tabular font-mono`;

const TOOL_CARD_COLLAPSE_PREFIXES = [
  "tool_card_",
  "sub_tool_params_",
  "sub_tool_wd_",
  "sub_tool_paths_",
  "sub_tool_meta_",
  "sub_tool_update_",
] as const;

type PostSuccessAction = "close_all" | "close_game_only" | "keep_alive";
type PostFailureAction = "kill_all" | "keep_alive";

interface PolicyPresetMeta {
  name: string;
  tag: string;
  desc: string;
}

const POLICY_PRESET_ORDER: readonly ProcessControlPolicy[] = [
  "standard",
  "pipeline",
  "keep_alive",
  "custom",
];

const POLICY_PRESET_META: Record<ProcessControlPolicy, PolicyPresetMeta> = {
  standard: {
    name: "标准闭环",
    tag: "推荐",
    desc: "启动拉游戏，结束后全关",
  },
  pipeline: {
    name: "流水线",
    tag: "保模拟器",
    desc: "启动拉游戏，完成仅关客户端",
  },
  keep_alive: {
    name: "保活调试",
    tag: "不自动开关",
    desc: "不自动拉起或关闭游戏",
  },
  custom: {
    name: "自定义",
    tag: "自由配置",
    desc: "按下方起停条件执行",
  },
};

const POLICY_PRESET_SELECT_OPTIONS: readonly OpticalSelectOption<ProcessControlPolicy>[] =
  POLICY_PRESET_ORDER.map((value) => ({
    value,
    label: POLICY_PRESET_META[value].name,
  }));

const POST_SUCCESS_OPTIONS: readonly {
  value: PostSuccessAction;
  label: string;
}[] = [
  { value: "close_all", label: "全关" },
  { value: "close_game_only", label: "仅关游戏" },
  { value: "keep_alive", label: "保持运行" },
];

const POST_FAILURE_OPTIONS: readonly {
  value: PostFailureAction;
  label: string;
}[] = [
  { value: "kill_all", label: "全杀释放" },
  { value: "keep_alive", label: "保持现场" },
];

const POST_SUCCESS_LABELS: Record<PostSuccessAction, string> = {
  close_all: "全关",
  close_game_only: "仅关游戏",
  keep_alive: "保持运行",
};

const POST_FAILURE_LABELS: Record<PostFailureAction, string> = {
  kill_all: "全杀",
  keep_alive: "保持现场",
};

interface PolicyFormState {
  preset: ProcessControlPolicy;
  preStart: boolean;
  preKill: boolean;
  preWait: string;
  preCmd: string;
  postSuccess: PostSuccessAction;
  postFail: PostFailureAction;
  postDelay: string;
  killProcs: string;
}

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
    if (snapshot.run_kind === "service") continue;
    const snapshotToolId = snapshot.tool_id || key;
    if (key === tool.id || snapshotToolId === tool.id) continue;
    const otherTool = toolById.get(key) ?? toolById.get(snapshotToolId);
    const otherDir = normalizeDirPath(otherTool?.root_dir);
    if (!otherDir || otherDir !== ownDir) continue;
    return snapshot.tool_name || otherTool?.name || snapshotToolId;
  }
  return null;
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

function buildToolCollapseBatch(
  tools: readonly ToolConfig[],
  collapsed: boolean
): Record<string, boolean> {
  const entries: Record<string, boolean> = {};
  for (const tool of tools) {
    for (const prefix of TOOL_CARD_COLLAPSE_PREFIXES) {
      entries[`${prefix}${tool.id}`] = collapsed;
    }
  }
  return entries;
}

function parseLegacyInt(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function readBooleanValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return undefined;
}

function readNumberValue(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function readTextValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function normalizePostSuccessChoice(
  value: unknown,
  fallback: PostSuccessAction
): PostSuccessAction {
  if (
    value === "close_all" ||
    value === "close_game_only" ||
    value === "keep_alive"
  ) {
    return value;
  }
  return fallback;
}

function normalizePostFailureChoice(
  value: unknown,
  fallback: PostFailureAction
): PostFailureAction {
  if (value === "kill_all" || value === "keep_alive") return value;
  return fallback;
}

function buildPolicyFormState(
  game: GameEntry,
  preset: ProcessControlPolicy
): PolicyFormState {
  const isCustom = preset === "custom";
  const custom: Record<string, unknown> =
    isCustom && game.policy_custom_config && typeof game.policy_custom_config === "object"
      ? game.policy_custom_config
      : {};

  let defPreStart = true;
  let defSuccess: PostSuccessAction = "close_all";
  let defFailure: PostFailureAction = "kill_all";
  if (preset === "pipeline") {
    defSuccess = "close_game_only";
  } else if (preset === "keep_alive") {
    defPreStart = false;
    defSuccess = "keep_alive";
    defFailure = "keep_alive";
  }

  const customProcs = readStringList(custom.extra_kill_processes);
  const procs =
    customProcs.length > 0 ? customProcs : (game.game_process_names ?? []);

  return {
    preset,
    preStart: readBooleanValue(custom.pre_start_emulator) ?? defPreStart,
    preKill: readBooleanValue(custom.pre_kill_stale) ?? false,
    preWait: String(readNumberValue(custom.pre_wait_sec, 15)),
    preCmd: readTextValue(custom.pre_launch_cmd),
    postSuccess: normalizePostSuccessChoice(custom.post_on_success, defSuccess),
    postFail: normalizePostFailureChoice(custom.post_on_failure, defFailure),
    postDelay: String(readNumberValue(custom.post_delay_sec, 3)),
    killProcs: procs.join(", "),
  };
}

interface WindowSummaryMeta {
  resolution: string;
  mode: string;
  lock: string;
  scope: string;
}

function buildWindowSummary(game: GameEntry): WindowSummaryMeta {
  const windowControl = {
    ...createDefaultWindowControl(),
    ...(game.window_control ?? {}),
  };
  const isPc = (game.platform ?? "emulator") === "pc";
  const resolution = isPc
    ? windowControl.target_width > 0 && windowControl.target_height > 0
      ? `${windowControl.target_width} × ${windowControl.target_height}`
      : "不限制"
    : windowControl.emu_sync_resolution &&
        windowControl.emu_android_width > 0 &&
        windowControl.emu_android_height > 0
      ? `${windowControl.emu_android_width} × ${windowControl.emu_android_height} @ ${windowControl.emu_android_dpi} DPI`
      : "不修改";
  const mode =
    WINDOW_MODE_OPTIONS.find((option) => option.value === windowControl.window_mode)
      ?.label ?? "不干预";
  const lock = isPc
    ? windowControl.win32_enforce
      ? "Win32 强制"
      : "Win32 宽松"
    : EMU_LOCK_WINDOW_OPTIONS.find(
          (option) => option.value === windowControl.emu_lock_window
        )?.label ?? "不干预";
  const scope =
    WINDOW_SCOPE_OPTIONS.find(
      (option) => option.value === windowControl.apply_scope
    )?.label ?? "仅任务自动拉起时";
  return { resolution, mode, lock, scope };
}

async function callOpenLocalToolsFolder(): Promise<OpenDirResponse> {
  const clientModule = await import("../../api/client.js");
  const namespace = clientModule as unknown as Record<string, unknown>;
  let opener: unknown;
  try {
    opener = namespace.openLocalToolsFolder;
  } catch {
    opener = undefined;
  }
  if (typeof opener !== "function") {
    try {
      opener = namespace.openLocalToolsDir;
    } catch {
      opener = undefined;
    }
  }
  if (typeof opener !== "function") {
    throw new Error("打开目录接口不可用");
  }
  const result: unknown = await (opener as () => Promise<unknown>)();
  if (result && typeof result === "object") {
    return result as OpenDirResponse;
  }
  return {};
}

function useIsWideViewport(): boolean {
  const query = "(min-width: 1280px)";
  const getMatch = (): boolean => {
    if (typeof window === "undefined") return true;
    if (typeof window.matchMedia !== "function") return true;
    return window.matchMedia(query).matches;
  };
  const [matches, setMatches] = useState<boolean>(getMatch);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mediaQuery = window.matchMedia(query);
    const handleChange = () => setMatches(mediaQuery.matches);
    handleChange();
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", handleChange);
      return () => mediaQuery.removeEventListener("change", handleChange);
    }
    if (typeof mediaQuery.addListener === "function") {
      mediaQuery.addListener(handleChange);
      return () => mediaQuery.removeListener(handleChange);
    }
    return undefined;
  }, [query]);

  return matches;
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
        className="gab-popover-enter fixed max-h-[min(420px,calc(100vh-16px))] min-w-[188px] max-w-[280px] overflow-y-auto rounded-xl border border-border-subtle border-divider bg-surface-2 p-1 text-ink-primary shadow-2xl"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="border-b border-divider/60 px-2.5 py-1.5">
          <div className="truncate text-xs font-semibold text-ink-primary">
            {menu.title}
          </div>
          {menu.subtitle ? (
            <div className="mt-0.5 truncate text-[10px] text-ink-muted">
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
                className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-ink-muted"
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
              className={`flex w-full items-center gap-2 rounded-opt-sm px-2.5 py-1.5 text-left text-xs transition-colors duration-100 select-none disabled:cursor-not-allowed disabled:opacity-50 ${
                item.danger
                  ? "text-status-danger hover:bg-status-danger/10"
                  : "text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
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

/**
 * Game-level ProcessControlPolicy ("起停规则") collapsible editor bar.
 * Summary pills stay visible while collapsed; the expanded body edits all 8
 * custom policy fields and persists them directly through `saveGame`.
 */
function GamePolicyBar({ game }: { game: GameEntry }) {
  const { refreshState, bumpGameIconRevision } = useGabStore();
  const toast = useGabToast();
  const [open, setOpen] = useCollapseMemory(`game_policy_${game.id}`, false);
  const baseId = useId();
  const [form, setForm] = useState<PolicyFormState>(() =>
    buildPolicyFormState(game, game.process_policy ?? "standard")
  );
  const [saving, setSaving] = useState(false);

  const gameSignature = useMemo(
    () =>
      JSON.stringify({
        policy: game.process_policy ?? "standard",
        custom: game.policy_custom_config ?? {},
        procs: game.game_process_names ?? [],
      }),
    [game.process_policy, game.policy_custom_config, game.game_process_names]
  );
  const lastSignatureRef = useRef(gameSignature);
  useEffect(() => {
    if (lastSignatureRef.current === gameSignature) return;
    lastSignatureRef.current = gameSignature;
    setForm(buildPolicyFormState(game, game.process_policy ?? "standard"));
  }, [gameSignature, game]);

  const presetMeta = POLICY_PRESET_META[form.preset];
  const preLabel = form.preStart ? "拉起" : "不拉起";
  const successLabel = POST_SUCCESS_LABELS[form.postSuccess];
  const failureLabel = POST_FAILURE_LABELS[form.postFail];
  const killProcessCount = normalizeProcessNames(form.killProcs).length;

  const patchField = useCallback(
    (patch: Partial<Omit<PolicyFormState, "preset">>) => {
      setForm((prev) => ({
        ...prev,
        ...patch,
        preset: "custom" as ProcessControlPolicy,
      }));
    },
    []
  );

  const handlePresetChange = useCallback(
    (nextPreset: ProcessControlPolicy) => {
      setForm(buildPolicyFormState(game, nextPreset));
    },
    [game]
  );

  const handleSave = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    try {
      const preWait = parseLegacyInt(form.preWait, 15);
      const postDelay = parseLegacyInt(form.postDelay, 3);
      const procsList = normalizeProcessNames(form.killProcs);
      const payload: GameEntry = {
        ...game,
        process_policy: form.preset,
        policy_custom_config: {
          ...(game.policy_custom_config ?? {}),
          pre_start_emulator: form.preStart,
          pre_kill_stale: form.preKill,
          pre_wait_sec: preWait,
          pre_launch_cmd: form.preCmd.trim(),
          post_on_success: form.postSuccess,
          post_on_failure: form.postFail,
          post_delay_sec: postDelay,
          extra_kill_processes: procsList,
        },
        ...(procsList.length > 0 ? { game_process_names: procsList } : {}),
      };
      const response = await saveGame(payload);
      if (response.success === false) {
        toast({
          type: "error",
          title: "保存游戏起停规则失败",
          description: "服务端未确认保存结果",
        });
        return;
      }
      await refreshState();
      if (typeof bumpGameIconRevision === "function") bumpGameIconRevision();
      toast({
        type: "success",
        title: "已保存游戏起停规则",
        description: `已更新「${game.name || game.id}」的进程起停规则`,
      });
    } catch (error) {
      toast({
        type: "error",
        title: "保存游戏起停规则失败",
        description: describeError(error, "请求失败，请稍后重试"),
      });
    } finally {
      setSaving(false);
    }
  }, [
    bumpGameIconRevision,
    form,
    game,
    refreshState,
    saving,
    toast,
  ]);

  const preWaitId = `${baseId}-pre-wait`;
  const preCmdId = `${baseId}-pre-cmd`;
  const postDelayId = `${baseId}-post-delay`;
  const killProcsId = `${baseId}-kill-procs`;

  return (
    <section
      className="mt-3 border-t border-divider/60 pt-3"
      data-policy-bar="true"
      data-policy-preset={form.preset}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={open}
        title={open ? "收起起停规则" : "展开起停规则"}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          setOpen((prev) => !prev);
        }}
        className="flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-xl px-1 py-1 text-left transition-colors duration-150 hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/40"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
              open ? "" : "-rotate-90"
            }`.trim()}
            aria-hidden="true"
          />
          <SlidersHorizontal
            className="h-3.5 w-3.5 shrink-0 text-ink-muted"
            aria-hidden="true"
          />
          <span className="text-xs font-semibold text-ink-primary">起停规则</span>
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-secondary">
            {presetMeta.name}
          </span>
          <span
            className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-muted"
            title={`${preLabel} · ${successLabel} · ${failureLabel}`}
          >
            {preLabel} · {successLabel}
          </span>
          <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-muted">
            失败 {failureLabel}
          </span>
          <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-muted">
            受控进程 {killProcessCount}
          </span>
        </span>
        <span className="text-[10px] text-ink-subtle">
          仅管游戏/模拟器；脚本重试与看门狗在脚本卡配置
        </span>
      </div>

      <OpticalCollapse open={open}>
        <div className="pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-ink-muted">
              游戏环境策略 (process_policy)
            </span>
            <OpticalSelect<ProcessControlPolicy>
              options={POLICY_PRESET_SELECT_OPTIONS}
              value={form.preset}
              onChange={handlePresetChange}
              ariaLabel="起停策略预设 (policy_preset / process_policy)"
              disabled={saving}
              size="sm"
              className="w-[168px]"
              triggerClassName="w-full"
            />
            <span className="text-[11px] text-ink-subtle">
              {presetMeta.tag} · {presetMeta.desc}
            </span>
          </div>

          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <div className="min-w-0 rounded-xl bg-surface-2 p-3">
              <p className="text-[11px] font-semibold text-ink-primary">
                启动前 (Pre-Run)
              </p>
              <div className="mt-2 flex flex-col gap-2">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
                  <input
                    type="checkbox"
                    checked={form.preStart}
                    aria-label="拉起模拟器与游戏"
                    disabled={saving}
                    onChange={(event) =>
                      patchField({ preStart: event.target.checked })
                    }
                    className="h-3.5 w-3.5 shrink-0 rounded"
                  />
                  <span>拉起模拟器与游戏</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-secondary">
                  <input
                    type="checkbox"
                    checked={form.preKill}
                    aria-label="启动前清理旧残留进程"
                    disabled={saving}
                    onChange={(event) =>
                      patchField({ preKill: event.target.checked })
                    }
                    className="h-3.5 w-3.5 shrink-0 rounded"
                  />
                  <span>启动前清理旧残留进程</span>
                </label>
              </div>

              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div className="min-w-0">
                  <label
                    htmlFor={preWaitId}
                    className="block text-[11px] font-medium text-ink-muted"
                  >
                    就绪缓冲 (秒)
                  </label>
                  <div className={INPUT_FRAME_CLASS}>
                    <input
                      id={preWaitId}
                      type="number"
                      min={3}
                      max={180}
                      value={form.preWait}
                      disabled={saving}
                      onChange={(event) =>
                        patchField({ preWait: event.target.value })
                      }
                      className={INPUT_NUMBER_CLASS}
                    />
                  </div>
                </div>
                <div className="min-w-0">
                  <label
                    htmlFor={preCmdId}
                    className="block text-[11px] font-medium text-ink-muted"
                  >
                    前置命令 (可选)
                  </label>
                  <div className={INPUT_FRAME_CLASS}>
                    <input
                      id={preCmdId}
                      type="text"
                      value={form.preCmd}
                      disabled={saving}
                      placeholder="如前置初始化命令"
                      onChange={(event) =>
                        patchField({ preCmd: event.target.value })
                      }
                      className={INPUT_CLASS}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="min-w-0 rounded-xl bg-surface-2 p-3">
              <p className="text-[11px] font-semibold text-ink-primary">
                终态清理 (Post-Run)
              </p>
              <div className="mt-2">
                <p className="text-[11px] font-medium text-ink-muted">
                  最终成功
                </p>
                <div
                  role="group"
                  aria-label="任务成功后的终态清理"
                  className="mt-1.5 flex flex-wrap gap-1.5"
                >
                  {POST_SUCCESS_OPTIONS.map((option) => {
                    const active = form.postSuccess === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        disabled={saving}
                        onClick={() =>
                          patchField({ postSuccess: option.value })
                        }
                        className={`inline-flex h-7 items-center whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                          active ? ACTIVE_TAB_CLASS : "optical-btn-tonal"
                        }`}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div className="min-w-0">
                  <p className="text-[11px] font-medium text-ink-muted">
                    最终失败 / 卡死 (重试耗尽后)
                  </p>
                  <div
                    role="group"
                    aria-label="任务失败后的终态清理"
                    className="mt-1.5 flex flex-wrap gap-1.5"
                  >
                    {POST_FAILURE_OPTIONS.map((option) => {
                      const active = form.postFail === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          aria-pressed={active}
                          disabled={saving}
                          onClick={() =>
                            patchField({ postFail: option.value })
                          }
                          className={`inline-flex h-7 items-center whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                            active ? ACTIVE_TAB_CLASS : "optical-btn-tonal"
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="min-w-0">
                  <label
                    htmlFor={postDelayId}
                    className="block text-[11px] font-medium text-ink-muted"
                  >
                    关前等待 (秒)
                  </label>
                  <div className={INPUT_FRAME_CLASS}>
                    <input
                      id={postDelayId}
                      type="number"
                      min={0}
                      max={60}
                      value={form.postDelay}
                      disabled={saving}
                      onChange={(event) =>
                        patchField({ postDelay: event.target.value })
                      }
                      className={INPUT_NUMBER_CLASS}
                    />
                  </div>
                </div>
              </div>

              <div className="mt-2 min-w-0">
                <label
                  htmlFor={killProcsId}
                  className="block text-[11px] font-medium text-ink-muted"
                >
                  受控进程 (逗号分隔)
                </label>
                <div className={INPUT_FRAME_CLASS}>
                  <input
                    id={killProcsId}
                    type="text"
                    value={form.killProcs}
                    disabled={saving}
                    placeholder="如 dnplayer.exe, ZenlessZoneZero.exe"
                    onChange={(event) =>
                      patchField({ killProcs: event.target.value })
                    }
                    className={`${INPUT_CLASS} font-mono`}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                void handleSave();
              }}
              disabled={saving}
              className={PRIMARY_BTN_CLASS}
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              {saving ? "保存中…" : "保存游戏规则"}
            </button>
          </div>
        </div>
      </OpticalCollapse>
    </section>
  );
}

/**
 * Tools workspace (`Vercel × Optical Lens v3.0`): borderless Z1 game tab strip,
 * local discovery strip, active game environment header, and balanced
 * two-column masonry Z2 tool cards. Game -> Tool two-level model only.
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
  const isWideViewport = useIsWideViewport();

  const games: readonly GameEntry[] = state.config?.games ?? [];
  const tools = (state.config?.tools ?? []) as unknown as readonly ToolConfig[];
  const runningTools = state.running_tools ?? {};

  const [toolsViewMode, setToolsViewMode] = usePersistedString<ToolsViewMode>(
    STORAGE_TOOLS_VIEW_MODE,
    "grid",
    ["grid", "list"]
  );
  const [dismissedDiscoverySignature, setDismissedDiscoverySignature] =
    usePersistedString<string>(STORAGE_DISCOVERY_DISMISSED, "");

  const [activeTabId, setActiveTabId] = useState<string>(readStoredTabId);
  const [tabsMenuOpen, setTabsMenuOpen] = useState(false);
  const tabsMenuRef = useRef<HTMLDivElement | null>(null);
  const [windowPanelOpen, setWindowPanelOpen] = useState(false);
  const [collapseAllSignal, setCollapseAllSignal] = useState<{
    seq: number;
    open: boolean;
  }>({ seq: 0, open: true });

  const [gameModalOpen, setGameModalOpen] = useState(false);
  const [editingGame, setEditingGame] = useState<GameEntry | null>(null);
  const [deleteGameTarget, setDeleteGameTarget] = useState<GameEntry | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [adapterTool, setAdapterTool] = useState<ToolConfig | null>(null);
  const [configTool, setConfigTool] = useState<ToolConfig | null>(null);

  const [summary, setSummary] = useState<LocalDiscoverySummary | null>(null);
  const [openingToolsDir, setOpeningToolsDir] = useState(false);
  const [checkingAllUpdates, setCheckingAllUpdates] = useState(false);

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

  useEffect(() => {
    setTabsMenuOpen(false);
  }, [resolvedTabId]);

  useEffect(() => {
    if (!tabsMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && tabsMenuRef.current?.contains(target)) {
        return;
      }
      setTabsMenuOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTabsMenuOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [tabsMenuOpen]);

  const toolById = useMemo(
    () => new Map(tools.map((tool) => [tool.id, tool])),
    [tools]
  );

  const runningTaskByToolId = useMemo(() => {
    const map = new Map<string, RunningToolSnapshot>();
    for (const [key, snapshot] of Object.entries(runningTools)) {
      if (!snapshot || snapshot.run_kind === "service") continue;
      const targetId = snapshot.tool_id || key;
      if (targetId) map.set(targetId, snapshot);
      if (toolById.has(key)) map.set(key, snapshot);
    }
    return map;
  }, [runningTools, toolById]);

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

  const activeWindowSummary = useMemo(
    () => (activeGame ? buildWindowSummary(activeGame) : null),
    [activeGame]
  );

  const visibleTools = useMemo(() => {
    if (resolvedTabId === UNCATEGORIZED_TAB_ID) return uncategorizedTools;
    return tools.filter((tool) => tool.game_id === resolvedTabId);
  }, [resolvedTabId, tools, uncategorizedTools]);

  const showUncategorizedTab =
    uncategorizedTools.length > 0 || games.length === 0;
  const totalTabCount = games.length + (showUncategorizedTab ? 1 : 0);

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

  const masonryActive = toolsViewMode === "grid" && isWideViewport;
  const leftColumnTools = useMemo(
    () => visibleTools.filter((_, index) => index % 2 === 0),
    [visibleTools]
  );
  const rightColumnTools = useMemo(
    () => visibleTools.filter((_, index) => index % 2 === 1),
    [visibleTools]
  );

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

  const handleAddScript = useCallback(() => {
    if (creating) return;
    void handleCreateTool(
      activeGame?.id ?? "",
      activeGame?.name || activeGame?.id || ""
    );
  }, [activeGame, creating, handleCreateTool]);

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

  const handleCheckAllUpdates = useCallback(async () => {
    if (checkingAllUpdates) return;
    const candidates = tools.filter((tool) => {
      const repo = (tool.update?.github_repo ?? "").trim();
      const builtinCmd = (tool.update?.builtin_updater_cmd ?? "").trim();
      const method = tool.update?.method;
      const hasGitPull = method === "git_pull" && Boolean((tool.root_dir ?? "").trim());
      const adapterId = (tool.adapter_id ?? "").trim();
      const hasAdapterUpdate =
        adapterId.length > 0 && adapterId !== "generic";
      return Boolean(repo || builtinCmd || hasGitPull || hasAdapterUpdate);
    });
    if (candidates.length === 0) {
      toast({
        type: "info",
        title: "没有可检测更新的脚本",
        description: "请先在脚本卡片中配置 GitHub 仓库或更新方式",
      });
      return;
    }

    setCheckingAllUpdates(true);
    let checked = 0;
    let updatesAvailable = 0;
    let failed = 0;
    try {
      for (const tool of candidates) {
        try {
          const res = await checkToolUpdate(tool.id);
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
      try {
        await refreshState();
      } catch {
        // Summary toast still reports the completed check round.
      }
      const failedHint = failed > 0 ? `，${failed} 个失败` : "";
      if (updatesAvailable > 0) {
        toast({
          type: "info",
          title: `发现 ${updatesAvailable} 个可更新脚本`,
          description: `已检测 ${checked} 个脚本${failedHint}`,
        });
      } else if (checked > 0) {
        toast({
          type: "success",
          title: "全部脚本已是最新版本",
          description: `已检测 ${checked} 个脚本${failedHint}`,
        });
      } else {
        toast({
          type: "error",
          title: "检测更新失败",
          description: failed > 0 ? `${failed} 个脚本检测失败` : "未能检测任何脚本",
        });
      }
    } finally {
      setCheckingAllUpdates(false);
    }
  }, [checkingAllUpdates, refreshState, toast, tools]);

  const handleToggleAllCollapse = useCallback(
    (collapsed: boolean) => {
      setCollapseStatesBatch(buildToolCollapseBatch(visibleTools, collapsed));
      setCollapseAllSignal((prev) => ({ seq: prev.seq + 1, open: !collapsed }));
    },
    [visibleTools]
  );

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
          onSelect: () => setActiveTabId(game.id),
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
          label: "为此游戏添加脚本",
          icon: <Plus className={MENU_ICON_CLASS} aria-hidden="true" />,
          onSelect: () => {
            void handleCreateTool(game.id, game.name || game.id);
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
      const subtitle = `${getPlatformLabel(game.platform)} · ${count} 个脚本`;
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
      handleCreateTool,
      handleLaunchGame,
      iconRevision,
      openEditGame,
      toolCountByGame,
    ]
  );

  const activePathParts: string[] = [];
  const activePathTitles: string[] = [];
  if (activeGame) {
    if ((activeGame.platform ?? "emulator") === "emulator" && activeGame.emulator_dir) {
      const emuPath = activeGame.emulator_dir.trim();
      const idxText = `索引 #${activeGame.emulator_index ?? 0}`;
      if (emuPath) {
        activePathParts.push(emuPath, idxText);
        activePathTitles.push(emuPath, idxText);
      }
    }
    const extraExecRaw = (activeGame as GameEntry & { exec_path?: unknown }).exec_path;
    const extraExecPath = typeof extraExecRaw === "string" ? extraExecRaw : "";
    const execPath = (activeGame.game_exec_path || extraExecPath || "").trim();
    if (execPath) {
      activePathParts.push(execPath);
      activePathTitles.push(execPath);
    }
  }
  const activePathSummary = activePathParts.join(" · ");

  const launchingActive = activeGame ? launchingGameId === activeGame.id : false;
  const targetGameName = activeGame?.name || activeGame?.id || "";

  const renderToolCard = (tool: ToolConfig) => (
    <ToolCard
      key={tool.id}
      tool={tool}
      games={games}
      allTools={tools}
      runningSnapshot={runningTaskByToolId.get(tool.id)}
      siblingRunningName={findSiblingRunningName(tool, runningTools, toolById)}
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
      collapseAllSignal={collapseAllSignal}
    />
  );

  return (
    <div className="space-y-4" data-testid="view-tools">
      {/* Workspace toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface-1 p-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2 px-1">
          <h1 className="text-sm font-semibold text-ink-primary">脚本库管理</h1>
          <span
            className="optical-tabular inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-0.5 font-mono text-[10px] font-medium text-ink-secondary"
            title={`共 ${tools.length} 张脚本卡片`}
          >
            共 {tools.length} 个脚本
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setDiscoveryOpen(true)}
            className={TONAL_BTN_CLASS}
            title="扫描 GAB 根目录下的 tools/ 文件夹并批量导入脚本"
          >
            <ScanSearch className="h-3.5 w-3.5" aria-hidden="true" />
            扫描 tools/
            {unmanagedCount > 0 ? (
              <span className="optical-tabular inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-surface-2 px-1.5 font-mono text-[10px] text-ink-secondary">
                {unmanagedCount}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            onClick={() => {
              if (typeof openSettingsTab === "function") {
                openSettingsTab("adapters");
              }
            }}
            className={TONAL_BTN_CLASS}
            title="打开适配器中心查看与编辑脚本规则"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            适配器中心
          </button>
          <button
            type="button"
            onClick={() =>
              setToolsViewMode((prev) => (prev === "grid" ? "list" : "grid"))
            }
            className={TONAL_BTN_CLASS}
            title="切换双列紧凑 / 单列视图排版"
          >
            {toolsViewMode === "grid" ? (
              <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <List className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {toolsViewMode === "grid" ? "双列紧凑" : "单列视图"}
          </button>
          <button
            type="button"
            onClick={() => handleToggleAllCollapse(true)}
            className={TONAL_BTN_CLASS}
            title="收起全部脚本卡片"
          >
            收起全部
          </button>
          <button
            type="button"
            onClick={() => handleToggleAllCollapse(false)}
            className={TONAL_BTN_CLASS}
            title="展开全部脚本卡片"
          >
            展开全部
          </button>
          <button
            type="button"
            onClick={() => {
              void handleCheckAllUpdates();
            }}
            disabled={checkingAllUpdates}
            className={TONAL_BTN_CLASS}
            title="检测更新"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${checkingAllUpdates ? "animate-spin" : ""}`.trim()}
              aria-hidden="true"
            />
            {checkingAllUpdates ? "检测中…" : "检测更新"}
          </button>
          <button
            type="button"
            onClick={handleAddScript}
            disabled={creating}
            className={PRIMARY_BTN_CLASS}
            title="添加自动化脚本"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            添加脚本
          </button>
          <button
            type="button"
            onClick={openCreateGame}
            className={TONAL_BTN_CLASS}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            添加游戏
          </button>
        </div>
      </div>

      {/* Game tabs tray */}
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
                title={game.name || game.id}
                onClick={() => setActiveTabId(game.id)}
                onContextMenu={(event) => openGameContextMenu(event, game)}
                className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-medium transition-colors duration-150 ${
                  selected ? ACTIVE_TAB_CLASS : "optical-btn-tonal"
                }`}
              >
                <WorkspaceGameIcon
                  game={game}
                  size={18}
                  revision={iconRevision}
                />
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

        {totalTabCount > 0 ? (
          <div ref={tabsMenuRef} className="relative shrink-0">
            <button
              type="button"
              aria-label="更多游戏"
              aria-haspopup="menu"
              aria-expanded={tabsMenuOpen}
              title="全部游戏标签"
              onClick={() => setTabsMenuOpen((prev) => !prev)}
              className={TONAL_BTN_CLASS}
            >
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              更多游戏
            </button>
            {tabsMenuOpen ? (
              <div
                role="menu"
                aria-label="切换游戏标签"
                className="gab-popover-enter absolute right-0 top-full z-30 mt-1 w-64 rounded-xl border border-border-subtle border-divider bg-surface-2 p-1 text-ink-primary shadow-2xl"
              >
                <p className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-ink-muted">
                  切换游戏标签 ({totalTabCount})
                </p>
                <div className="max-h-72 overflow-y-auto">
                  {games.map((game) => {
                    const active = resolvedTabId === game.id;
                    const count = toolCountByGame.get(game.id) ?? 0;
                    return (
                      <button
                        key={game.id}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setActiveTabId(game.id);
                          setTabsMenuOpen(false);
                        }}
                        onContextMenu={(event) =>
                          openGameContextMenu(event, game)
                        }
                        className={`flex w-full items-center justify-between gap-2 rounded-opt-sm px-2.5 py-1.5 text-left text-xs transition-colors duration-100 ${
                          active
                            ? "bg-accent-bg text-ink-primary"
                            : "text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <WorkspaceGameIcon
                            game={game}
                            size={18}
                            revision={iconRevision}
                          />
                          <span className="truncate">
                            {game.name || game.id}
                          </span>
                        </span>
                        <span className="optical-tabular inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-surface-2 px-1.5 font-mono text-[10px] text-ink-secondary">
                          {count}
                        </span>
                      </button>
                    );
                  })}
                  {showUncategorizedTab ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setActiveTabId(UNCATEGORIZED_TAB_ID);
                        setTabsMenuOpen(false);
                      }}
                      className={`flex w-full items-center justify-between gap-2 rounded-opt-sm px-2.5 py-1.5 text-left text-xs transition-colors duration-100 ${
                        resolvedTabId === UNCATEGORIZED_TAB_ID
                          ? "bg-accent-bg text-ink-primary"
                          : "text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <FolderOpen
                          className="h-4 w-4 shrink-0 text-ink-muted"
                          aria-hidden="true"
                        />
                        <span className="truncate">未归类脚本</span>
                      </span>
                      <span className="optical-tabular inline-flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-surface-2 px-1.5 font-mono text-[10px] text-ink-secondary">
                        {uncategorizedTools.length}
                      </span>
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {showDiscoveryStrip && summary ? (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl bg-surface-1 px-4 py-3"
        >
          <p className="min-w-0 flex-1 text-xs text-ink-secondary">
            {`在 tools/ 目录发现 ${summary.unmanaged_count} 个未纳管脚本`}
            {folderPreview ? (
              <span className="ml-1.5 text-ink-muted">
                {`：${folderPreview}${folderPreviewSuffix}`}
              </span>
            ) : null}
            {summary.tools_dir ? (
              <span
                className="ml-2 truncate font-mono text-[10px] text-ink-subtle"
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
              className={PRIMARY_BTN_CLASS}
            >
              立即批量导入
            </button>
            <button
              type="button"
              onClick={() => {
                void handleOpenToolsDir();
              }}
              disabled={openingToolsDir}
              className={TONAL_BTN_CLASS}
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
            <div
              className="flex flex-wrap items-start justify-between gap-3"
              data-game-id={activeGame.id}
              onContextMenu={(event) => openGameContextMenu(event, activeGame)}
            >
              <div className="flex min-w-0 flex-1 items-start gap-3">
                <WorkspaceGameIcon
                  game={activeGame}
                  size={34}
                  revision={iconRevision}
                />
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
                    title={activePathTitles.join(" · ") || "未配置路径"}
                  >
                    {activePathSummary || "未配置路径"}
                  </p>
                </div>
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

            <GamePolicyBar key={activeGame.id} game={activeGame} />

            {activeWindowSummary ? (
              <div
                role="button"
                tabIndex={0}
                aria-expanded={windowPanelOpen}
                aria-label={windowPanelOpen ? "收起窗口控制与校准" : "展开窗口控制与校准"}
                title={windowPanelOpen ? "收起窗口控制与校准" : "展开窗口控制与校准"}
                onClick={() => setWindowPanelOpen((prev) => !prev)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  setWindowPanelOpen((prev) => !prev);
                }}
                className="mt-3 flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-xl border-t border-divider/60 px-1 py-1.5 pt-3 transition-colors duration-150 hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/40"
              >
                <span className="inline-flex min-w-0 shrink-0 items-center gap-1.5">
                  <ChevronDown
                    className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
                      windowPanelOpen ? "" : "-rotate-90"
                    }`.trim()}
                    aria-hidden="true"
                  />
                  <SlidersHorizontal
                    className="h-3.5 w-3.5 shrink-0 text-ink-muted"
                    aria-hidden="true"
                  />
                  <span className="text-xs font-semibold text-ink-primary">
                    窗口控制与校准
                  </span>
                </span>
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  <span
                    className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-muted"
                    title={`目标分辨率：${activeWindowSummary.resolution}`}
                  >
                    分辨率 {activeWindowSummary.resolution}
                  </span>
                  <span
                    className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-muted"
                    title={`窗口模式：${activeWindowSummary.mode}`}
                  >
                    模式 {activeWindowSummary.mode}
                  </span>
                  <span
                    className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-muted"
                    title={`锁定状态：${activeWindowSummary.lock}`}
                  >
                    锁定 {activeWindowSummary.lock}
                  </span>
                  <span
                    className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-muted"
                    title={`生效范围：${activeWindowSummary.scope}`}
                  >
                    范围 {activeWindowSummary.scope}
                  </span>
                </span>
              </div>
            ) : null}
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
        masonryActive ? (
          <div
            className="grid grid-cols-2 items-start gap-4"
            data-tools-masonry="true"
          >
            <div
              className="tools-masonry-col flex min-w-0 flex-col gap-4"
              data-tools-masonry-col="0"
            >
              {leftColumnTools.map(renderToolCard)}
            </div>
            <div
              className="tools-masonry-col flex min-w-0 flex-col gap-4"
              data-tools-masonry-col="1"
            >
              {rightColumnTools.map(renderToolCard)}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4" data-tools-single="true">
            {visibleTools.map(renderToolCard)}
          </div>
        )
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

      <FallbackGameContextMenu
        menu={fallbackGameMenu}
        onClose={closeFallbackGameMenu}
      />

      <GameModal
        open={gameModalOpen}
        initialGame={editingGame}
        onSaved={(savedGame) => {
          if (savedGame.id) setActiveTabId(savedGame.id);
          if (typeof bumpGameIconRevision === "function") bumpGameIconRevision();
        }}
        onClose={closeGameModal}
      />
      <ToolDiscoveryModal
        open={discoveryOpen}
        games={games}
        onImported={(importedGameId) => {
          if (importedGameId) {
            setActiveTabId(importedGameId);
          } else {
            setActiveTabId(UNCATEGORIZED_TAB_ID);
          }
          void loadDiscovery();
          if (typeof refreshLocalDiscovery === "function") {
            void refreshLocalDiscovery();
          }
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
