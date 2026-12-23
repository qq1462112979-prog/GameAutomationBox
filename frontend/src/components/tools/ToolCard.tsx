import {
  Component,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  Globe,
  ListChecks,
  Minimize2,
  Monitor,
  Play,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Square,
  Trash2,
} from "lucide-react";
import {
  checkToolUpdate,
  deleteTool,
  deleteToolBlackboxProfile,
  executeToolUpdate,
  getAdapters,
  getToolUpdateProgress,
  launchToolGui,
  openExternalUrl,
  pickDialogPath,
  runTool,
  saveTool,
  saveToolPresetSequence,
  stopToolTask,
  stopToolWebService,
  takeoverToolWeb,
  takeoverToolWindow,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  CliInspectOption,
  ExecutionModeOverride,
  GameEntry,
  RunningToolSnapshot,
  ToolCliOption,
  ToolCliPreset,
  ToolConfig,
  ToolInspectCliResponse,
  ToolUpdateCheckResponse,
  ToolUpdateConfig,
  ToolUpdateProgressResponse,
  UpdateMethod,
  WatchdogConfig,
} from "../../api/types.js";
import { inspectToolCliCached, resolveToolEffectiveArgs } from "../../lib/cliCache.js";
import { ToolAvatar } from "../../lib/icons.js";
import { useCollapseMemory } from "../../lib/uiMemory.js";
import {
  OpticalCollapse,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import {
  useContextMenu,
  isEditableContextTarget,
  type ContextMenuContextValue,
  type ContextMenuItem,
} from "../common/ContextMenu.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";
import { ToolWatchdogSection } from "./ToolWatchdogSection.js";
import {
  EXECUTION_MODE_OPTIONS,
  UPDATE_METHOD_OPTIONS,
  cloneSiblingTool,
  createDefaultToolUpdate,
  createDefaultWatchdog,
  getExecutionModeLabel,
} from "./toolsConstants.js";

export interface ToolCardProps {
  tool: ToolConfig;
  games: readonly GameEntry[];
  allTools: readonly ToolConfig[];
  runningSnapshot?: RunningToolSnapshot;
  siblingRunningName?: string | null;
  onOpenConfig: (tool: ToolConfig) => void;
  onOpenAdapter: (tool: ToolConfig) => void;
  onCloned?: (clonedTool: ToolConfig) => void;
  onDeleted?: (toolId: string) => void;
  onGameChanged?: (savedTool: ToolConfig) => void;
  collapseAllSignal?: { seq: number; open: boolean };
}

type PathFieldKey =
  | "root_dir"
  | "cli_exec_path"
  | "gui_exec_path"
  | "external_log_path";

type TakeoverMode = "webui" | "native_window" | "none" | "auto";

const UPDATE_POLL_INTERVAL_MS = 1200;
const ACTIVE_GAME_STORAGE_KEY = "gab_active_game_id";
const UNCATEGORIZED_TAB_ID = "__uncategorized__";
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

const UPDATE_STATUS_LABELS: Record<string, string> = {
  preparing: "正在准备更新…",
  downloading: "正在下载更新包…",
  extracting: "正在解压并覆盖安装…",
  completed: "更新已完成",
  failed: "更新失败",
  idle: "无更新任务进行中",
};

const UPDATE_METHOD_SELECT_OPTIONS: readonly OpticalSelectOption<UpdateMethod>[] =
  UPDATE_METHOD_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));

const EXECUTION_MODE_SELECT_OPTIONS: readonly OpticalSelectOption<ExecutionModeOverride>[] =
  EXECUTION_MODE_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));

const INPUT_FRAME_CLASS =
  "optical-prism prism-focus-within rounded-lg bg-surface-2 transition-colors duration-150 focus-within:ring-2 focus-within:ring-accent-fg/40";

const SMALL_TONAL_BUTTON_CLASS =
  "optical-btn-tonal inline-flex h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50";

const ICON_ACTION_BUTTON_CLASS =
  "optical-btn-ghost inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-ink-secondary disabled:cursor-not-allowed disabled:opacity-40";

const ICON_TONAL_ACTION_BUTTON_CLASS =
  "optical-btn-tonal inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg disabled:cursor-not-allowed disabled:opacity-40";

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const aObj = a as Record<string, unknown>;
    const bObj = b as Record<string, unknown>;
    const aKeys = Object.keys(aObj).filter((key) => aObj[key] !== undefined);
    const bKeys = Object.keys(bObj).filter((key) => bObj[key] !== undefined);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!Object.prototype.hasOwnProperty.call(bObj, key)) return false;
      if (!deepEqual(aObj[key], bObj[key])) return false;
    }
    return true;
  }
  return false;
}

function splitCliTokens(raw: string): string[] {
  const trimmed = raw.trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}

function tokenMatchesAlias(token: string, alias: string): boolean {
  return token === alias || token.startsWith(`${alias}=`);
}

function resolveCliAliases(option: ToolCliOption): string[] {
  const aliases: string[] = [];
  for (const raw of [option.flag, option.short, option.long]) {
    const alias = (raw ?? "").trim();
    if (alias && !aliases.includes(alias)) aliases.push(alias);
  }
  return aliases;
}

function hasCliOption(raw: string, aliases: readonly string[]): boolean {
  if (aliases.length === 0) return false;
  return splitCliTokens(raw).some((token) =>
    aliases.some((alias) => tokenMatchesAlias(token, alias))
  );
}

function toggleCliOption(raw: string, aliases: readonly string[]): string {
  if (aliases.length === 0) return raw;
  const tokens = splitCliTokens(raw);
  const active = tokens.some((token) =>
    aliases.some((alias) => tokenMatchesAlias(token, alias))
  );
  if (active) {
    const remaining = tokens.filter(
      (token) =>
        !aliases.some((alias) => tokenMatchesAlias(token, alias))
    );
    return remaining.join(" ");
  }
  const primary = aliases[0];
  const next = [...tokens, primary];
  return next.filter(Boolean).join(" ");
}

function resolveCliFlag(option: ToolCliOption): string {
  return (option.flag || option.long || option.short || "").trim();
}

function resolveCliOptionLabel(option: ToolCliOption): string {
  const flag = resolveCliFlag(option);
  return (option.display || flag || option.long || option.short || "").trim();
}

function resolveCliOptionTitle(option: ToolCliOption): string {
  const parts = [option.desc, option.value_hint ? `值: ${option.value_hint}` : ""]
    .map((part) => (part ?? "").trim())
    .filter((part) => part.length > 0);
  return parts.length > 0 ? parts.join(" · ") : resolveCliFlag(option);
}

function normalizeGithubOwnerRepo(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length < 2) return "";
  const ownerRepo = `${parts[0]}/${parts[1]}`;
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(ownerRepo)) return "";
  return ownerRepo;
}

function buildToolGithubVersionUrl(
  githubRepo: string,
  latestVersion: string
): string {
  const ownerRepo = normalizeGithubOwnerRepo(githubRepo);
  if (!ownerRepo) return "";
  const latest = latestVersion.trim();
  if (!latest || latest === "未检测" || latest === "未知") {
    return `https://github.com/${ownerRepo}/releases`;
  }
  if (latest.startsWith("git@")) {
    const sha = latest.slice(4).split(/\s+/)[0]?.trim() ?? "";
    if (/^[0-9a-fA-F]{7,40}$/.test(sha)) {
      return `https://github.com/${ownerRepo}/commit/${sha}`;
    }
    return `https://github.com/${ownerRepo}/commits`;
  }
  return `https://github.com/${ownerRepo}/releases/tag/${encodeURIComponent(
    latest
  )}`;
}

function resolveTakeoverMode(
  tool: ToolConfig,
  adapter: AdapterSummaryItem | null
): TakeoverMode {
  const declared = String(adapter?.takeover_mode || "auto").trim().toLowerCase();
  if (
    declared === "webui" ||
    declared === "native_window" ||
    declared === "none"
  ) {
    return declared;
  }
  if ((tool.web_ui_url ?? "").trim() || adapter?.web_enabled) {
    return "webui";
  }
  if ((tool.gui_exec_path ?? "").trim() || (tool.cli_exec_path ?? "").trim()) {
    return "native_window";
  }
  return "none";
}

function useOptionalContextMenu(): ContextMenuContextValue | null {
  try {
    return useContextMenu();
  } catch {
    // ContextMenuProvider is optional for isolated renders of this card.
    return null;
  }
}

interface ToolAvatarBoundaryProps {
  resetKey: string;
  fallback: ReactNode;
  children: ReactNode;
}

interface ToolAvatarBoundaryState {
  failed: boolean;
  resetKey: string;
}

class ToolAvatarBoundary extends Component<
  ToolAvatarBoundaryProps,
  ToolAvatarBoundaryState
> {
  state: ToolAvatarBoundaryState = {
    failed: false,
    resetKey: this.props.resetKey,
  };

  static getDerivedStateFromError(): Partial<ToolAvatarBoundaryState> {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: ToolAvatarBoundaryProps,
    state: ToolAvatarBoundaryState
  ): Partial<ToolAvatarBoundaryState> | null {
    if (props.resetKey !== state.resetKey) {
      return { failed: false, resetKey: props.resetKey };
    }
    return null;
  }

  render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

interface CollapsibleSectionProps {
  open: boolean;
  onToggle: () => void;
  index: string;
  title: string;
  subtitle: string;
  badge?: ReactNode;
  children: ReactNode;
}

function CollapsibleSection({
  open,
  onToggle,
  index,
  title,
  subtitle,
  badge,
  children,
}: CollapsibleSectionProps) {
  return (
    <section className="min-w-0 rounded-xl border-t border-divider/60 pt-2 first:border-t-0 first:pt-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-1 py-1.5 text-left transition-colors duration-150 hover:bg-surface-2/80"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
              open ? "" : "-rotate-90"
            }`.trim()}
            aria-hidden="true"
          />
          <span className="optical-tabular shrink-0 font-mono text-[10px] font-semibold tracking-wider text-ink-muted">
            {index}
          </span>
          <span className="min-w-0 truncate text-xs font-semibold text-ink-primary">
            {title}
            <span className="ml-1.5 text-[10px] font-medium uppercase tracking-wider text-ink-muted">
              {subtitle}
            </span>
          </span>
        </span>
        {badge ? (
          <span className="shrink-0 text-[10px] font-medium text-ink-muted">
            {badge}
          </span>
        ) : null}
      </button>
      <OpticalCollapse open={open} allowOverflowWhenSettled>
        <div className="px-1 pb-3 pt-1">{children}</div>
      </OpticalCollapse>
    </section>
  );
}

interface MetaPillProps {
  children: ReactNode;
  title?: string;
  mono?: boolean;
}

function MetaPill({ children, title, mono = false }: MetaPillProps) {
  return (
    <span
      title={title}
      className={`inline-flex max-w-full items-center gap-1 truncate rounded-full bg-surface-2 px-2.5 py-0.5 text-[10px] font-medium text-ink-muted ${
        mono ? "font-mono" : ""
      }`.trim()}
    >
      {children}
    </span>
  );
}

interface ToggleRowProps {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}

function ToggleRow({
  label,
  description,
  checked,
  disabled = false,
  onChange,
}: ToggleRowProps) {
  const labelId = useId();
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <div className="min-w-0">
        <p id={labelId} className="text-xs font-medium text-ink-primary">
          {label}
        </p>
        {description ? (
          <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
            {description}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={labelId}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="optical-switch mt-0.5 shrink-0 disabled:cursor-not-allowed disabled:opacity-50"
      />
    </div>
  );
}

interface TextFieldProps {
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  mono?: boolean;
  disabled?: boolean;
  type?: "text" | "url";
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
  mono = false,
  disabled = false,
  type = "text",
}: TextFieldProps) {
  const inputId = useId();
  return (
    <div className="min-w-0">
      <label
        htmlFor={inputId}
        className="block text-[11px] font-medium text-ink-muted"
      >
        {label}
      </label>
      <div className={`${INPUT_FRAME_CLASS} mt-1.5`}>
        <input
          id={inputId}
          type={type}
          value={value}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          className={`w-full bg-transparent px-2.5 py-1.5 text-xs text-ink-primary outline-none placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-60 ${
            mono ? "font-mono" : ""
          }`.trim()}
        />
      </div>
    </div>
  );
}

interface PathFieldProps {
  label: string;
  value: string;
  onChange: (next: string) => void;
  onBrowse: () => void;
  browsing?: boolean;
  disabled?: boolean;
  placeholder?: string;
}

function PathField({
  label,
  value,
  onChange,
  onBrowse,
  browsing = false,
  disabled = false,
  placeholder,
}: PathFieldProps) {
  const inputId = useId();
  return (
    <div className="min-w-0">
      <label
        htmlFor={inputId}
        className="block text-[11px] font-medium text-ink-muted"
      >
        {label}
      </label>
      <div className="mt-1.5 flex items-center gap-1.5">
        <div className={`${INPUT_FRAME_CLASS} min-w-0 flex-1`}>
          <input
            id={inputId}
            type="text"
            value={value}
            disabled={disabled}
            spellCheck={false}
            autoComplete="off"
            placeholder={placeholder}
            onChange={(event) => onChange(event.target.value)}
            className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:font-sans placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-60"
          />
        </div>
        <button
          type="button"
          onClick={onBrowse}
          disabled={disabled || browsing}
          aria-busy={browsing || undefined}
          className="optical-btn-tonal inline-flex h-8 min-w-[52px] shrink-0 items-center justify-center whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50"
        >
          浏览
        </button>
      </div>
    </div>
  );
}

/**
 * Redesigned Script Card (Optical Lens v3.0):
 * borderless Z2 surface, avatar + live runtime badges, single-row compact
 * action bar, layered independent persisted accordions, context menu parity,
 * cached CLI reference, and sandbox preset status strip.
 */
export function ToolCard({
  tool,
  games,
  allTools,
  runningSnapshot,
  siblingRunningName,
  onOpenConfig,
  onOpenAdapter,
  onCloned,
  onDeleted,
  onGameChanged,
  collapseAllSignal,
}: ToolCardProps) {
  const store = useGabStore();
  const { refreshState } = store;
  const toast = useGabToast();
  const contextMenu = useOptionalContextMenu();

  const bumpToolIconRevision =
    typeof store.bumpToolIconRevision === "function"
      ? store.bumpToolIconRevision
      : undefined;
  const openWebuiForTool =
    typeof store.openWebuiForTool === "function"
      ? store.openWebuiForTool
      : undefined;
  const toolIconRevisions = store.toolIconRevisions ?? {};
  const iconRevision = toolIconRevisions[tool.id];
  const confirmBeforeDelete =
    store.state?.config?.settings?.confirm_before_delete !== false;

  const siblingRunning = (siblingRunningName ?? "").trim();
  const hasSiblingRunning = siblingRunning.length > 0;
  const displayName = (tool.name || tool.id || "未命名脚本").trim();

  const [draft, setDraft] = useState<ToolConfig>(() => tool);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [clearingOverride, setClearingOverride] = useState(false);

  const [pickingField, setPickingField] = useState<PathFieldKey | null>(null);
  const [cliLoading, setCliLoading] = useState(false);
  const [cliError, setCliError] = useState<string | null>(null);
  const [cliInspect, setCliInspect] = useState<ToolInspectCliResponse | null>(
    null
  );
  const [adapters, setAdapters] = useState<AdapterSummaryItem[]>([]);

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [updateCheckResult, setUpdateCheckResult] =
    useState<ToolUpdateCheckResponse | null>(null);
  const [updateProgress, setUpdateProgress] =
    useState<ToolUpdateProgressResponse | null>(null);
  const updatePollRef = useRef<number | null>(null);

  const mountedRef = useRef(true);
  const currentToolIdRef = useRef(tool.id);
  currentToolIdRef.current = tool.id;
  const prevToolIdRef = useRef(tool.id);
  const cliRequestSeqRef = useRef(0);
  const emuIndexId = useId();

  const [cardOpen, setCardOpen] = useCollapseMemory(
    `tool_card_${tool.id}`,
    true
  );
  const [rawHelpOpen, setRawHelpOpen] = useState(false);
  const lastCollapseSignalSeqRef = useRef(collapseAllSignal?.seq ?? 0);
  const [argsOpen, setArgsOpen] = useCollapseMemory(`tool_args_${tool.id}`, true);
  const [watchdogOpen, setWatchdogOpen] = useCollapseMemory(
    `tool_watchdog_${tool.id}`,
    false
  );
  const [pathsOpen, setPathsOpen] = useCollapseMemory(
    `tool_paths_${tool.id}`,
    false
  );
  const [basicOpen, setBasicOpen] = useCollapseMemory(
    `tool_basic_${tool.id}`,
    false
  );
  const [updateOpen, setUpdateOpen] = useCollapseMemory(
    `tool_update_${tool.id}`,
    false
  );
  const isDirty = !deepEqual(draft, tool);
  const controlsDisabled = busy || saving || deleting || clearingOverride;

  useEffect(() => {
    if (!collapseAllSignal) return;
    if (collapseAllSignal.seq === lastCollapseSignalSeqRef.current) return;
    lastCollapseSignalSeqRef.current = collapseAllSignal.seq;
    setCardOpen(collapseAllSignal.open);
  }, [collapseAllSignal, setCardOpen]);

  // Sync draft from saved tool when clean; hard-reset on card switch.
  useEffect(() => {
    if (prevToolIdRef.current !== tool.id) {
      prevToolIdRef.current = tool.id;
      setDraft(tool);
      return;
    }
    if (!isDirty) {
      setDraft((prev) => (deepEqual(prev, tool) ? prev : tool));
    }
  }, [tool, isDirty]);

  const stopUpdatePolling = useCallback(() => {
    if (updatePollRef.current !== null) {
      window.clearTimeout(updatePollRef.current);
      updatePollRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cliRequestSeqRef.current += 1;
      stopUpdatePolling();
    };
  }, [stopUpdatePolling]);

  // Reset transient tool-scoped UI state whenever the card switches.
  useEffect(() => {
    cliRequestSeqRef.current += 1;
    stopUpdatePolling();
    setUpdating(false);
    setUpdateProgress(null);
    setUpdateCheckResult(null);
    setCliInspect(null);
    setCliError(null);
    setCliLoading(false);
    setConfirmDelete(false);
    setPickingField(null);
    setClearingOverride(false);
  }, [tool.id, stopUpdatePolling]);

  // Resolve adapter capabilities from live state, falling back to the adapters API.
  const stateAdapters = store.state?.adapters;
  const adaptersFromState = useMemo<AdapterSummaryItem[]>(() => {
    if (!Array.isArray(stateAdapters)) return [];
    return stateAdapters as AdapterSummaryItem[];
  }, [stateAdapters]);

  useEffect(() => {
    if (adaptersFromState.length > 0) {
      setAdapters(adaptersFromState);
      return;
    }
    let cancelled = false;
    void getAdapters()
      .then((response) => {
        if (cancelled) return;
        const list = Array.isArray(response?.adapters) ? response.adapters : [];
        setAdapters(list);
      })
      .catch(() => {
        // Adapter metadata is an enhancement; card remains fully usable without it.
      });
    return () => {
      cancelled = true;
    };
  }, [adaptersFromState]);

  const updateDraft = useCallback((patch: Partial<ToolConfig>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const mergedWatchdog = useMemo<WatchdogConfig>(
    () => ({ ...createDefaultWatchdog(), ...(draft.watchdog ?? {}) }),
    [draft.watchdog]
  );

  const mergedUpdate = useMemo(
    () => ({ ...createDefaultToolUpdate(), ...(draft.update ?? {}) }),
    [draft.update]
  );

  const associatedGame = useMemo(
    () => games.find((game) => game.id === draft.game_id) ?? null,
    [games, draft.game_id]
  );
  const showEmulatorOverride =
    !associatedGame || (associatedGame.platform ?? "emulator") === "emulator";

  const gameOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = [
      { value: "", label: "未归类脚本" },
    ];
    for (const game of games) {
      options.push({ value: game.id, label: game.name || game.id });
    }
    const currentId = (draft.game_id ?? "").trim();
    if (currentId && !options.some((option) => option.value === currentId)) {
      options.push({ value: currentId, label: draft.game_name || currentId });
    }
    return options;
  }, [games, draft.game_id, draft.game_name]);

  const adapterId = (draft.adapter_id ?? "").trim() || "generic";
  const adapterSummary = useMemo<AdapterSummaryItem | null>(
    () => adapters.find((item) => item.adapter_id === adapterId) ?? null,
    [adapters, adapterId]
  );
  const takeoverMode = useMemo<TakeoverMode>(
    () => resolveTakeoverMode(draft, adapterSummary),
    [draft, adapterSummary]
  );
  const adapterLabel = adapterSummary?.name || adapterId;

  const effectiveMode = (
    draft.execution_mode_override ||
    tool.effective_execution_mode ||
    tool.execution_mode ||
    ""
  ).trim();
  const executionModeLabel = getExecutionModeLabel(effectiveMode || undefined);
  const isGuiMode =
    effectiveMode === "gui_observe" ||
    Boolean(draft.use_gui_mode) ||
    String(draft.takeover_mode ?? "").trim().toLowerCase() === "gui_observe";
  const rootDirBound = Boolean((draft.root_dir ?? "").trim());

  const overrideMode = (draft.config_override_mode || "sequence").toLowerCase();
  const taskOverrides = draft.task_overrides ?? [];
  const blackboxFiles = draft.blackbox_profile_files ?? [];
  const enabledTaskCount = taskOverrides.filter((item) => item.enabled).length;
  const hasBlackboxProfile = Boolean(
    draft.config_override_enabled &&
      overrideMode === "blackbox" &&
      blackboxFiles.length > 0
  );
  const hasCardSeqPreset = Boolean(
    draft.config_override_enabled &&
      overrideMode !== "blackbox" &&
      taskOverrides.length > 0
  );
  const presetActive = hasBlackboxProfile || hasCardSeqPreset;

  const cliArgsValue = draft.cli_args ?? "";
  const guiArgsValue = draft.gui_args ?? "";

  const cliOptions = useMemo<readonly CliInspectOption[]>(() => {
    if (!cliInspect) return [];
    const merged: CliInspectOption[] = [];
    const seen = new Set<string>();
    const options = (cliInspect.options ?? []).map((item) => ({
      ...item,
      kind: item.kind || "option",
    }));
    const subcommands = (cliInspect.subcommands ?? []).map((item) => ({
      ...item,
      kind: item.kind || "subcommand",
    }));
    for (const item of [...options, ...subcommands]) {
      const flag = resolveCliFlag(item);
      if (!flag || seen.has(flag)) continue;
      seen.add(flag);
      merged.push(item);
    }
    return merged;
  }, [cliInspect]);

  const cliPresets = useMemo<readonly ToolCliPreset[]>(() => {
    const loaded = cliInspect?.presets;
    if (loaded && loaded.length > 0) return loaded;
    return draft.cli_presets ?? [];
  }, [cliInspect, draft.cli_presets]);

  const effectiveArgsPreview = resolveToolEffectiveArgs(draft);

  const runCliInspect = useCallback(
    async (force: boolean): Promise<void> => {
      const seq = ++cliRequestSeqRef.current;
      setCliLoading(true);
      setCliError(null);
      try {
        const response = await inspectToolCliCached({
          toolId: tool.id,
          exec_path: (draft.cli_exec_path ?? "").trim(),
          adapter_id: (draft.adapter_id ?? "").trim() || "generic",
          root_dir: (draft.root_dir ?? "").trim(),
          force,
        });
        if (seq !== cliRequestSeqRef.current) return;
        if (response.success === false) {
          setCliInspect(null);
          setCliError(response.error || "加载 CLI 参数声明失败");
          return;
        }
        setCliInspect(response);
      } catch (err: unknown) {
        if (seq !== cliRequestSeqRef.current) return;
        setCliError(errorMessage(err, "加载 CLI 参数声明失败"));
      } finally {
        if (seq === cliRequestSeqRef.current) setCliLoading(false);
      }
    },
    [tool.id, draft.cli_exec_path, draft.adapter_id, draft.root_dir]
  );

  // Auto-prefetch CLI options/presets through localStorage cache when the args editor is visible.
  useEffect(() => {
    if (!argsOpen) return;
    void runCliInspect(false);
  }, [argsOpen, runCliInspect]);

  const isServiceContext = runningSnapshot?.run_kind === "service";
  const isTaskRunning = Boolean(runningSnapshot) && !isServiceContext;
  const isWebRunning = isServiceContext;
  const isGuiRunning = Boolean(
    runningSnapshot &&
      String(runningSnapshot.run_kind ?? "").trim().toLowerCase() === "gui"
  );
  const webPort =
    isWebRunning && typeof runningSnapshot?.web_port === "number"
      ? runningSnapshot.web_port
      : null;

  const snapshotExtra = runningSnapshot as
    | (RunningToolSnapshot & { phase_label?: string })
    | undefined;
  const explicitPhaseLabel = (snapshotExtra?.phase_label ?? "").trim();
  const sourceLabel = (runningSnapshot?.source_label ?? "").trim();
  const phaseText =
    runningSnapshot?.phase === "preparing"
      ? "准备中"
      : runningSnapshot?.phase === "finishing"
        ? "收尾中"
        : "运行中";
  const taskBadgeLabel =
    sourceLabel && runningSnapshot?.trigger_source !== "manual"
      ? `${sourceLabel} · ${explicitPhaseLabel || phaseText}`
      : explicitPhaseLabel || phaseText;

  const statusDotClass = isTaskRunning || isWebRunning || isGuiRunning
    ? "bg-status-success animate-pulse"
    : hasSiblingRunning
      ? "bg-status-warning"
      : "bg-ink-subtle";
  const statusLabel = isTaskRunning
    ? "运行中"
    : isWebRunning
      ? "Web 服务运行中"
      : isGuiRunning
        ? "客户端运行中"
        : hasSiblingRunning
          ? "同目录其他流程运行中"
          : "空闲";

  const headerVersion = (mergedUpdate.current_version ?? "").trim() || "未知";

  const currentVersionLabel =
    (updateCheckResult?.current_version || mergedUpdate.current_version || "未知").trim() ||
    "未知";
  const latestVersionLabel =
    (updateCheckResult?.latest_version || mergedUpdate.latest_version || "未知").trim() ||
    "未知";
  const hasUpdateFlag = updateCheckResult?.has_update === true;
  const githubVersionUrl = buildToolGithubVersionUrl(
    mergedUpdate.github_repo,
    latestVersionLabel
  );
  const progressStatus = (updateProgress?.status ?? "").toLowerCase();
  const progressPercent =
    updateProgress && Number.isFinite(updateProgress.percent)
      ? Math.max(0, Math.min(100, updateProgress.percent))
      : 0;
  const progressIsError =
    UPDATE_FAILURE_STATUSES.has(progressStatus) ||
    Boolean(updateProgress?.error);
  const progressMessage = updateProgress
    ? updateProgress.error ||
      updateProgress.message ||
      UPDATE_STATUS_LABELS[progressStatus] ||
      (updating ? "正在更新…" : "更新任务已结束")
    : "";
  const progressSpeed = (updateProgress?.speed_str ?? "").trim();

  const supportsNativeWindow =
    takeoverMode === "native_window" ||
    effectiveMode === "gui_observe" ||
    isGuiRunning ||
    adapterSummary?.execution_mode === "gui_observe";
  const supportsWebUi =
    takeoverMode === "webui" ||
    Boolean((draft.web_ui_url ?? "").trim()) ||
    adapterSummary?.web_enabled === true ||
    isWebRunning;

  const commitDraft = async (): Promise<ToolConfig | null> => {
    try {
      const response = await saveTool(draft);
      if (!response.success) {
        toast({
          type: "error",
          title: "保存配置失败",
          description: response.error || "无法保存脚本卡片配置",
        });
        return null;
      }
      const saved: ToolConfig = response.tool ?? draft;
      const previousGameId = (tool.game_id ?? "").trim();
      const nextGameId = (saved.game_id ?? "").trim();
      setDraft(saved);
      await refreshState();
      bumpToolIconRevision?.(saved.id || tool.id);
      if (nextGameId !== previousGameId) {
        onGameChanged?.(saved);
        try {
          window.localStorage.setItem(
            ACTIVE_GAME_STORAGE_KEY,
            nextGameId || UNCATEGORIZED_TAB_ID
          );
        } catch {
          // localStorage may be unavailable; parent callback still receives the change.
        }
      }
      return saved;
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "保存配置失败",
        description: errorMessage(err, "无法保存脚本卡片配置"),
      });
      return null;
    }
  };

  const handleSave = async () => {
    if (saving || busy || deleting) return;
    setSaving(true);
    try {
      const saved = await commitDraft();
      if (!saved) return;
      toast({
        type: "success",
        title: "配置已保存",
        description: `已保存「${saved.name || tool.id}」`,
      });
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = () => {
    if (saving || busy || deleting) return;
    setDraft(tool);
  };

  const handleRun = async () => {
    if (busy || saving || deleting || isTaskRunning || hasSiblingRunning) return;
    setBusy(true);
    try {
      if (isDirty) {
        const saved = await commitDraft();
        if (!saved) return;
      }
      const response = await runTool(tool.id, {
        override_args: "",
        use_gui: false,
        force_override_args: false,
      });
      if (response.success === false || response.error) {
        toast({
          type: "error",
          title: "启动脚本失败",
          description: response.error || response.message || "无法启动脚本",
        });
        return;
      }
      toast({
        type: "success",
        title: "已启动脚本",
        description: response.message || `已启动「${displayName}」`,
      });
      await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "启动脚本失败",
        description: errorMessage(err, "无法启动脚本"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (busy || saving || deleting) return;
    setBusy(true);
    try {
      const response = await stopToolTask(tool.id);
      if (response.success === false || response.error) {
        toast({
          type: "error",
          title: "停止脚本失败",
          description: response.error || response.message || "无法停止脚本",
        });
        return;
      }
      toast({
        type: "success",
        title: "已请求停止脚本",
        description: response.message || `正在停止「${displayName}」`,
      });
      await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "停止脚本失败",
        description: errorMessage(err, "无法停止脚本"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleLaunchClient = async () => {
    if (busy || saving || deleting) return;
    setBusy(true);
    try {
      const response = await launchToolGui(tool.id, false);
      if (response.success === false || response.error) {
        toast({
          type: "error",
          title: "启动客户端失败",
          description: response.error || response.message || "无法启动脚本客户端",
        });
        return;
      }
      toast({
        type: "success",
        title: "已启动脚本客户端",
        description: response.message || `已无参启动「${displayName}」客户端`,
      });
      await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "启动客户端失败",
        description: errorMessage(err, "无法启动脚本客户端"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTakeoverWindow = async (
    action: "focus" | "minimize",
    autoStart: boolean
  ) => {
    if (busy || saving || deleting) return;
    setBusy(true);
    try {
      const response = await takeoverToolWindow(tool.id, action, autoStart);
      if (response.success === false || response.error) {
        toast({
          type: "error",
          title: "窗口接管失败",
          description: response.error || response.message || "无法接管脚本窗口",
        });
        return;
      }
      toast({
        type: "success",
        title: action === "minimize" ? "已最小化脚本窗口" : "窗口接管已执行",
        description:
          response.message ||
          (action === "minimize"
            ? `已最小化「${displayName}」窗口`
            : `已接管「${displayName}」窗口`),
      });
      await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "窗口接管失败",
        description: errorMessage(err, "无法接管脚本窗口"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleWebTakeover = async () => {
    if (busy || saving || deleting) return;
    setBusy(true);
    try {
      const response = await takeoverToolWeb(tool.id, true);
      if (response.success === false || response.error) {
        toast({
          type: "error",
          title: "WebUI 接管失败",
          description: response.error || response.message || "无法接管 WebUI",
        });
        return;
      }
      toast({
        type: "success",
        title: "WebUI 接管已就绪",
        description:
          response.message || response.url || `已接管「${displayName}」WebUI`,
      });
      await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "WebUI 接管失败",
        description: errorMessage(err, "无法接管 WebUI"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleOpenWebUi = async () => {
    openWebuiForTool?.(tool.id);
    await handleWebTakeover();
  };

  const handleStopWebService = async () => {
    if (busy || saving || deleting) return;
    setBusy(true);
    try {
      const response = await stopToolWebService(tool.id);
      if (response.success === false || response.error) {
        toast({
          type: "error",
          title: "停止 Web 服务失败",
          description: response.error || response.message || "无法停止 Web 服务",
        });
        return;
      }
      toast({
        type: "success",
        title: "已停止 Web 服务",
        description: response.message || `已停止「${displayName}」Web 服务`,
      });
      await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "停止 Web 服务失败",
        description: errorMessage(err, "无法停止 Web 服务"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleClearPreset = async () => {
    if (clearingOverride || controlsDisabled) return;
    setClearingOverride(true);
    try {
      const response = await saveToolPresetSequence(tool.id, {
        config_override_enabled: false,
        instance_id: "",
        sequence_key: "",
        tasks: [],
      });
      if (!response.success) {
        toast({
          type: "error",
          title: "清除预设失败",
          description: response.error || "无法清除本卡序列预设",
        });
        return;
      }
      await refreshState();
      toast({
        type: "success",
        title: "已清除本卡序列预设",
        description: "恢复跟随工具本地配置，运行前不再临时覆写",
      });
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "清除预设失败",
        description: errorMessage(err, "无法清除本卡序列预设"),
      });
    } finally {
      setClearingOverride(false);
    }
  };

  const handleClearBlackbox = async () => {
    if (clearingOverride || controlsDisabled) return;
    setClearingOverride(true);
    try {
      const response = await deleteToolBlackboxProfile(tool.id);
      if (!response.success) {
        toast({
          type: "error",
          title: "清除黑盒失败",
          description: response.error || "无法清除本卡黑盒配置模板",
        });
        return;
      }
      await refreshState();
      toast({
        type: "success",
        title: "已清除本卡黑盒配置模板",
        description: "恢复跟随工具本地配置",
      });
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "清除黑盒失败",
        description: errorMessage(err, "无法清除本卡黑盒配置模板"),
      });
    } finally {
      setClearingOverride(false);
    }
  };

  const handleClone = async () => {
    if (busy || saving || deleting) return;
    setBusy(true);
    try {
      const allToolNames = allTools.map((item) => item.name);
      const cloned = cloneSiblingTool(draft, allToolNames);
      const response = await saveTool(cloned);
      if (!response.success) {
        toast({
          type: "error",
          title: "克隆流程失败",
          description: response.error || "无法创建同目录流程卡",
        });
        return;
      }
      const saved: ToolConfig = response.tool ?? cloned;
      await refreshState();
      toast({
        type: "success",
        title: "已克隆同目录流程",
        description: `已创建「${saved.name || cloned.name}」并共享同一脚本目录`,
      });
      onCloned?.(saved);
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "克隆流程失败",
        description: errorMessage(err, "无法创建同目录流程卡"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      const response = await deleteTool(tool.id);
      if (response.success === false || response.error) {
        toast({
          type: "error",
          title: "删除脚本失败",
          description: response.error || "无法删除脚本卡片",
        });
        setConfirmDelete(false);
        return;
      }
      setConfirmDelete(false);
      await refreshState();
      toast({
        type: "success",
        title: "脚本已删除",
        description: `已删除「${displayName}」`,
      });
      onDeleted?.(tool.id);
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "删除脚本失败",
        description: errorMessage(err, "无法删除脚本卡片"),
      });
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  const requestDelete = () => {
    if (controlsDisabled || deleting) return;
    if (confirmBeforeDelete) {
      setConfirmDelete(true);
      return;
    }
    void handleDeleteConfirm();
  };

  const handleGameChange = (nextGameId: string) => {
    const matched = games.find((game) => game.id === nextGameId);
    updateDraft({
      game_id: nextGameId,
      game_name: matched?.name ?? "",
    });
  };

  const handleEmulatorIndexChange = (raw: string) => {
    if (raw.trim() === "") {
      updateDraft({ emulator_index_override: null });
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    updateDraft({ emulator_index_override: Math.max(0, Math.trunc(parsed)) });
  };

  const setPathField = (field: PathFieldKey, value: string) => {
    switch (field) {
      case "root_dir":
        updateDraft({ root_dir: value });
        break;
      case "cli_exec_path":
        updateDraft({ cli_exec_path: value });
        break;
      case "gui_exec_path":
        updateDraft({ gui_exec_path: value });
        break;
      case "external_log_path":
        updateDraft({ external_log_path: value });
        break;
    }
  };

  const handleBrowsePath = async (field: PathFieldKey) => {
    if (pickingField) return;
    const current = (draft[field] ?? "").trim();
    const config: {
      mode: "folder" | "file";
      title: string;
      filetypes?: Array<[string, string]>;
    } =
      field === "root_dir"
        ? { mode: "folder", title: "选择脚本根目录" }
        : field === "cli_exec_path"
          ? {
              mode: "file",
              title: "选择 CLI 可执行程序",
              filetypes: [
                ["可执行程序", "*.exe"],
                ["所有文件", "*.*"],
              ],
            }
          : field === "gui_exec_path"
            ? {
                mode: "file",
                title: "选择 GUI 客户端程序",
                filetypes: [
                  ["可执行程序", "*.exe"],
                  ["所有文件", "*.*"],
                ],
              }
            : {
                mode: "file",
                title: "选择外部日志文件",
                filetypes: [
                  ["日志文件", "*.log *.txt"],
                  ["所有文件", "*.*"],
                ],
              };
    setPickingField(field);
    try {
      const response = await pickDialogPath({
        mode: config.mode,
        initial_dir: current || undefined,
        title: config.title,
        ...(config.filetypes ? { filetypes: config.filetypes } : {}),
      });
      if (response.success && response.path) {
        setPathField(field, response.path);
      } else if (response.error) {
        toast({
          type: "warning",
          title: "未选择路径",
          description: response.error,
        });
      }
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "打开路径选择失败",
        description: errorMessage(err, "无法打开路径选择对话框"),
      });
    } finally {
      setPickingField(null);
    }
  };

  const updateUpdateConfig = (patch: Partial<ToolUpdateConfig>) => {
    updateDraft({ update: { ...mergedUpdate, ...patch } });
  };

  const handleCheckUpdate = async () => {
    if (checkingUpdate || updating) return;
    setCheckingUpdate(true);
    try {
      const response = await checkToolUpdate(tool.id);
      if (!response.success) {
        toast({
          type: "error",
          title: "检查更新失败",
          description: response.error || "无法检查工具更新",
        });
        return;
      }
      setUpdateCheckResult(response);
      await refreshState();
      if (response.has_update) {
        toast({
          type: "info",
          title: "发现新版本",
          description: `${response.current_version || "未知"} → ${
            response.latest_version || "未知"
          }`,
        });
      } else {
        toast({
          type: "success",
          title: "已是最新版本",
          description: `当前版本 ${response.current_version || "未知"}`,
        });
      }
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "检查更新失败",
        description: errorMessage(err, "无法检查工具更新"),
      });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleExecuteUpdate = async () => {
    if (updating || checkingUpdate) return;
    const toolIdAtStart = tool.id;
    setUpdating(true);
    setUpdateProgress({
      status: "preparing",
      percent: 0,
      message: "正在初始化更新任务…",
    });
    try {
      const response = await executeToolUpdate(tool.id);
      if (!mountedRef.current || currentToolIdRef.current !== toolIdAtStart) {
        return;
      }
      if (!response.success) {
        setUpdating(false);
        setUpdateProgress(null);
        toast({
          type: "error",
          title: "无法启动更新",
          description: response.error || response.message || "启动更新失败",
        });
        return;
      }
      toast({
        type: "info",
        title: "已启动更新",
        description: response.message || "正在后台执行更新",
      });
      stopUpdatePolling();
      let pollFailures = 0;
      const poll = async (): Promise<void> => {
        if (!mountedRef.current || currentToolIdRef.current !== toolIdAtStart) {
          return;
        }
        try {
          const progress = await getToolUpdateProgress(toolIdAtStart);
          if (
            !mountedRef.current ||
            currentToolIdRef.current !== toolIdAtStart
          ) {
            return;
          }
          pollFailures = 0;
          setUpdateProgress(progress);
          const status = (progress.status || "").toLowerCase();
          if (UPDATE_TERMINAL_STATUSES.has(status)) {
            setUpdating(false);
            stopUpdatePolling();
            if (UPDATE_SUCCESS_STATUSES.has(status)) {
              await refreshState();
              toast({
                type: "success",
                title: "工具更新完成",
                description: progress.message || "更新已完成",
              });
            } else if (UPDATE_FAILURE_STATUSES.has(status)) {
              toast({
                type: "error",
                title: "工具更新失败",
                description: progress.error || progress.message || "更新失败",
              });
            }
            return;
          }
          updatePollRef.current = window.setTimeout(() => {
            void poll();
          }, UPDATE_POLL_INTERVAL_MS);
        } catch (err: unknown) {
          if (
            !mountedRef.current ||
            currentToolIdRef.current !== toolIdAtStart
          ) {
            return;
          }
          pollFailures += 1;
          if (pollFailures >= 5) {
            setUpdating(false);
            const message = errorMessage(err, "查询更新进度失败");
            setUpdateProgress((prev) =>
              prev
                ? { ...prev, status: "error", error: message }
                : { status: "error", percent: 0, error: message }
            );
            toast({
              type: "error",
              title: "查询更新进度失败",
              description: message,
            });
            return;
          }
          updatePollRef.current = window.setTimeout(() => {
            void poll();
          }, UPDATE_POLL_INTERVAL_MS);
        }
      };
      updatePollRef.current = window.setTimeout(() => {
        void poll();
      }, UPDATE_POLL_INTERVAL_MS);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setUpdating(false);
      setUpdateProgress(null);
      toast({
        type: "error",
        title: "无法启动更新",
        description: errorMessage(err, "启动更新失败"),
      });
    }
  };

  const handleOpenGithubVersion = async (
    event: ReactMouseEvent<HTMLAnchorElement>
  ) => {
    event.preventDefault();
    if (!githubVersionUrl) return;
    try {
      const response = await openExternalUrl(githubVersionUrl);
      if (response.success === false) {
        window.open(githubVersionUrl, "_blank", "noopener,noreferrer");
      }
    } catch {
      window.open(githubVersionUrl, "_blank", "noopener,noreferrer");
    }
  };

  const handleContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    if (!contextMenu) return;
    if (isEditableContextTarget(event.target)) return;
    event.preventDefault();
    event.stopPropagation();

    const items: ContextMenuItem[] = [
      {
        id: "clone",
        label: "复制脚本卡片 (1:N 派生)",
        hint: "副本",
        icon: <Copy className="h-3.5 w-3.5" aria-hidden="true" />,
        disabled: controlsDisabled,
        onSelect: () => void handleClone(),
      },
      { type: "divider" },
    ];

    if (isTaskRunning) {
      items.push({
        id: "stop-task",
        label: "终止任务",
        danger: true,
        icon: <Square className="h-3.5 w-3.5" aria-hidden="true" />,
        disabled: controlsDisabled,
        onSelect: () => void handleStop(),
      });
    } else {
      items.push({
        id: "run-now",
        label: "立即运行",
        icon: <Play className="h-3.5 w-3.5" aria-hidden="true" />,
        disabled: controlsDisabled || hasSiblingRunning,
        onSelect: () => void handleRun(),
      });
    }

    items.push({
      id: "launch-client",
      label: isGuiRunning ? "前置唤起客户端 (无参)" : "启动客户端 (无参)",
      icon: <Monitor className="h-3.5 w-3.5" aria-hidden="true" />,
      disabled: controlsDisabled,
      onSelect: () => void handleLaunchClient(),
    });

    if (supportsNativeWindow) {
      items.push({
        id: "window-focus",
        label: isGuiRunning ? "前置脚本窗口" : "启动并接管窗口",
        icon: <Monitor className="h-3.5 w-3.5" aria-hidden="true" />,
        disabled: controlsDisabled,
        onSelect: () => void handleTakeoverWindow("focus", true),
      });
      if (isGuiRunning) {
        items.push({
          id: "window-minimize",
          label: "最小化脚本窗口",
          icon: <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />,
          disabled: controlsDisabled,
          onSelect: () => void handleTakeoverWindow("minimize", false),
        });
      }
    }

    if (supportsWebUi) {
      items.push({
        id: "web-open",
        label: isWebRunning ? "打开 WebUI 接管面板" : "拉起并接管 WebUI",
        icon: <Globe className="h-3.5 w-3.5" aria-hidden="true" />,
        disabled: controlsDisabled,
        onSelect: () => void handleOpenWebUi(),
      });
      if (isWebRunning) {
        items.push({
          id: "web-stop",
          label: "停止 Web 后台服务",
          danger: true,
          icon: <Square className="h-3.5 w-3.5" aria-hidden="true" />,
          disabled: controlsDisabled,
          onSelect: () => void handleStopWebService(),
        });
      }
    }

    items.push(
      { type: "divider" },
      {
        id: "sandbox-config",
        label: "沙盒运行预设与配置",
        icon: <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />,
        disabled: controlsDisabled,
        onSelect: () => onOpenConfig(tool),
      },
      {
        id: "adapter-settings",
        label: "适配器与路径设置",
        icon: <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />,
        disabled: controlsDisabled,
        onSelect: () => onOpenAdapter(tool),
      },
      { type: "divider" },
      {
        id: "delete",
        label: "移除脚本卡片",
        danger: true,
        icon: <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />,
        disabled: controlsDisabled,
        onSelect: () => requestDelete(),
      }
    );

    const gameName =
      games.find((game) => game.id === tool.game_id)?.name ||
      tool.game_name ||
      "未归类游戏";
    contextMenu.openMenu(
      { x: event.clientX, y: event.clientY },
      items,
      {
        key: "tool",
        targetId: tool.id,
        title: displayName,
        subtitle: `${gameName} · ${adapterLabel}`,
        icon: <Monitor className="h-3.5 w-3.5" aria-hidden="true" />,
      }
    );
  };

  const sandboxHint = hasBlackboxProfile
    ? "运行前临时替换为黑盒模板，结束后自动还原"
    : hasCardSeqPreset
      ? `运行前临时覆写任务序列${
          draft.config_instance_id ? ` (实例: ${draft.config_instance_id})` : ""
        }，结束后自动还原`
      : adapterSummary?.has_task_sequence
        ? "配置本卡独立任务序列或黑盒模板（不改动原文件）"
        : "捕获当前配置文件为运行模板，结束后自动还原";

  const sandboxStatusLabel = hasBlackboxProfile
    ? `黑盒模板 ${blackboxFiles.length} 个文件`
    : hasCardSeqPreset
      ? `本卡序列 ${enabledTaskCount}/${taskOverrides.length}`
      : "跟随工具配置";

  const sandboxActionLabel = hasBlackboxProfile
    ? "管理黑盒模板"
    : hasCardSeqPreset
      ? "编辑沙盒预设"
      : "配置任务序列";

  const avatarFallback = (
    <span
      aria-hidden="true"
      className="inline-flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-lg border border-divider bg-surface-3 text-[11px] font-semibold text-ink-secondary"
    >
      {Array.from(displayName).slice(0, 2).join("")}
    </span>
  );

  return (
    <article
      className="rounded-2xl bg-surface-1 p-4"
      aria-label={`脚本卡片 ${displayName}`}
      onContextMenu={handleContextMenu}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={cardOpen}
        aria-label={cardOpen ? "收起配置" : "展开配置"}
        onClick={() => setCardOpen((prev) => !prev)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          setCardOpen((prev) => !prev);
        }}
        className="min-w-0 cursor-pointer rounded-xl transition-colors duration-150 hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/40"
      >
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-0 flex items-center gap-2.5">
            <ChevronDown
              className={`h-4 w-4 shrink-0 text-ink-muted transition-transform duration-200 ${
                cardOpen ? "" : "-rotate-90"
              }`.trim()}
              aria-hidden="true"
            />
            <ToolAvatarBoundary
              resetKey={`${tool.id}:${iconRevision ?? 0}`}
              fallback={avatarFallback}
            >
              <ToolAvatar tool={tool} size={28} revision={iconRevision} />
            </ToolAvatarBoundary>

            <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span
                className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`}
                title={statusLabel}
                aria-hidden="true"
              />
              <span className="sr-only">{statusLabel}</span>
              <h3 className="min-w-0 max-w-full truncate text-sm font-semibold text-ink-primary">
                {displayName}
              </h3>
              <span className="optical-tabular shrink-0 font-mono text-[10px] text-ink-muted">
                {headerVersion}
              </span>
            </div>

            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <MetaPill title="适配器" mono>
                {adapterId}
              </MetaPill>
              <MetaPill title="生效执行模式">
                {executionModeLabel}
                {draft.execution_mode_override ? " · 覆盖" : ""}
              </MetaPill>
              <MetaPill title={draft.root_dir || "未绑定根目录"}>
                {rootDirBound ? "已绑定目录" : "未绑定目录"}
              </MetaPill>

              {isTaskRunning ? (
                <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full bg-accent-bg px-2.5 py-0.5 text-[10px] font-medium text-ink-primary">
                  <span
                    className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-status-success"
                    aria-hidden="true"
                  />
                  {taskBadgeLabel}
                </span>
              ) : null}

              {isGuiRunning ? (
                <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full bg-surface-2 px-2.5 py-0.5 text-[10px] font-medium text-status-success">
                  <span
                    className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-status-success"
                    aria-hidden="true"
                  />
                  客户端运行中
                </span>
              ) : null}

              {isWebRunning ? (
                <span className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full bg-surface-2 px-2.5 py-0.5 text-[10px] font-medium text-status-info">
                  <span
                    className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-status-info"
                    aria-hidden="true"
                  />
                  {`Web服务${webPort !== null ? ` :${webPort}` : ""}`}
                </span>
              ) : null}
            </div>

            {hasSiblingRunning && !isTaskRunning ? (
              <div className="mt-2">
                <span
                  role="status"
                  className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-status-warning"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-warning"
                    aria-hidden="true"
                  />
                  同目录互斥: {siblingRunning} 运行中
                </span>
              </div>
            ) : null}
            </div>
          </div>

          {/* Row-1 action toolbar (right-aligned sibling of title stack) */}
          <div
            className="flex shrink-0 items-center gap-1.5"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
          {isTaskRunning ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void handleStop();
              }}
              onKeyDown={(event) => event.stopPropagation()}
              disabled={controlsDisabled}
              className="inline-flex h-8 min-w-[72px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-status-danger px-3.5 text-xs font-medium text-canvas transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              停止
            </button>
          ) : (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void handleRun();
              }}
              onKeyDown={(event) => event.stopPropagation()}
              disabled={hasSiblingRunning || controlsDisabled}
              className="optical-btn-primary inline-flex h-8 min-w-[72px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              运行
            </button>
          )}

          {isWebRunning ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void handleStopWebService();
              }}
              onKeyDown={(event) => event.stopPropagation()}
              disabled={controlsDisabled}
              title="停止 Web 后台服务"
              className="inline-flex h-8 shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-lg bg-status-danger/15 px-2.5 text-[11px] font-medium text-status-danger transition-colors duration-150 hover:bg-status-danger/25 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Square className="h-3 w-3" aria-hidden="true" />
              停止服务
            </button>
          ) : null}

          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              void handleLaunchClient();
            }}
            onKeyDown={(event) => event.stopPropagation()}
            disabled={controlsDisabled}
            title={isGuiRunning ? "客户端运行中（无参前置启动）" : "无参启动脚本客户端"}
            aria-label="启动客户端"
            className={`${
              isGuiRunning
                ? "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-accent-bg text-ink-primary"
                : "optical-btn-tonal inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
            } disabled:cursor-not-allowed disabled:opacity-50`}
          >
            <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          {supportsNativeWindow ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void handleTakeoverWindow("focus", true);
              }}
              onKeyDown={(event) => event.stopPropagation()}
              disabled={controlsDisabled}
              title={
                isGuiRunning ? "窗口运行中（点击前置唤起）" : "启动并接管原生窗口"
              }
              aria-label="接管脚本窗口"
              className={ICON_TONAL_ACTION_BUTTON_CLASS}
            >
              <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}

          {supportsNativeWindow && isGuiRunning ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void handleTakeoverWindow("minimize", false);
              }}
              onKeyDown={(event) => event.stopPropagation()}
              disabled={controlsDisabled}
              title="最小化脚本窗口"
              aria-label="最小化脚本窗口"
              className={ICON_TONAL_ACTION_BUTTON_CLASS}
            >
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}

          {supportsWebUi ? (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                void handleOpenWebUi();
              }}
              onKeyDown={(event) => event.stopPropagation()}
              disabled={controlsDisabled}
              title={
                isWebRunning
                  ? "Web 服务在线（点击进入 WebUI 接管面板）"
                  : "打开 WebUI 并拉起服务"
              }
              aria-label="接管 WebUI"
              className={`${
                isWebRunning
                  ? "inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent-bg text-ink-primary"
                  : ICON_TONAL_ACTION_BUTTON_CLASS
              } disabled:cursor-not-allowed disabled:opacity-40`}
            >
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}

          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenConfig(tool);
            }}
            onKeyDown={(event) => event.stopPropagation()}
            disabled={controlsDisabled}
            title="沙盒运行预设 / 黑盒配置模板 / 任务序列"
            aria-label="运行预设"
            className={ICON_TONAL_ACTION_BUTTON_CLASS}
          >
            <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenAdapter(tool);
            }}
            onKeyDown={(event) => event.stopPropagation()}
            disabled={controlsDisabled}
            title="适配器与路径设置"
            aria-label="适配器"
            className={ICON_TONAL_ACTION_BUTTON_CLASS}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <span
            className="mx-0.5 h-4 w-px shrink-0 bg-divider"
            aria-hidden="true"
          />

          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              void handleClone();
            }}
            onKeyDown={(event) => event.stopPropagation()}
            disabled={controlsDisabled}
            title="复制派生卡片 (克隆流程)"
            aria-label="克隆流程"
            className={ICON_ACTION_BUTTON_CLASS}
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              requestDelete();
            }}
            onKeyDown={(event) => event.stopPropagation()}
            disabled={controlsDisabled}
            title="移除脚本卡片"
            aria-label="删除"
            className={`${ICON_ACTION_BUTTON_CLASS} hover:text-status-danger`}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          </div>
        </div>
      </div>

      <OpticalCollapse open={cardOpen} allowOverflowWhenSettled>
        <div className="pt-3">
      <div className="space-y-1">
        {/* 01 · Launch args & CLI reference */}
        <CollapsibleSection
          open={argsOpen}
          onToggle={() => setArgsOpen((prev) => !prev)}
          index="01"
          title="启动参数"
          subtitle="Args & CLI"
          badge={isGuiMode ? "GUI 观测" : executionModeLabel}
        >
          <div className="space-y-3">
            {isGuiMode ? (
              <div className="rounded-xl bg-surface-2 px-3 py-2">
                <p className="text-[11px] font-medium text-ink-primary">
                  纯 GUI 观测模式 · 无需填写 CLI 参数
                </p>
                <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                  以桌面客户端窗口启动，通过进程存活与日志追踪执行状态。
                </p>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3">
              <TextField
                label="CLI 参数 (cli_args)"
                value={cliArgsValue}
                onChange={(next) => updateDraft({ cli_args: next })}
                placeholder={
                  effectiveMode === "config_driven"
                    ? "可选：通常留空，由工具配置文件控制任务"
                    : "留空或填写脚本启动参数"
                }
                mono
                disabled={controlsDisabled}
              />
              {isGuiMode ? (
                <TextField
                  label="GUI 附加启动参数 (gui_args)"
                  value={guiArgsValue}
                  onChange={(next) => updateDraft({ gui_args: next })}
                  placeholder="通常留空"
                  mono
                  disabled={controlsDisabled}
                />
              ) : null}
            </div>

            {effectiveArgsPreview.trim() ? (
              <p
                className="truncate font-mono text-[10px] text-ink-muted"
                title={effectiveArgsPreview}
              >
                生效参数：{effectiveArgsPreview}
              </p>
            ) : null}

            {cliPresets.length > 0 ? (
              <div>
                <p className="text-[11px] font-medium text-ink-muted">
                  参数预设（点击套用）
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {cliPresets.map((preset, index) => {
                    const presetArgs = preset.args ?? "";
                    const label =
                      preset.label || preset.name || `预设 ${index + 1}`;
                    const desc =
                      preset.desc || preset.description || presetArgs || label;
                    const active =
                      cliArgsValue.trim() === presetArgs.trim();
                    return (
                      <button
                        key={`${label}-${index}`}
                        type="button"
                        title={desc}
                        disabled={controlsDisabled}
                        onClick={() =>
                          updateDraft({ cli_args: presetArgs })
                        }
                        className={`inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded-full px-2.5 py-1 text-[10px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                          active
                            ? "bg-accent-bg text-ink-primary"
                            : "bg-surface-3 text-ink-secondary hover:ring-1 hover:ring-divider"
                        }`.trim()}
                      >
                        <span className="truncate">{label}</span>
                        {presetArgs ? (
                          <span className="optical-tabular max-w-[120px] truncate font-mono opacity-70">
                            {presetArgs}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div>
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <p className="text-[11px] font-medium text-ink-muted">
                  参数对照表
                  {cliInspect?.probe_status ? (
                    <span className="ml-1.5 text-[10px] text-ink-muted">
                      {cliInspect.probe_status}
                    </span>
                  ) : null}
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void runCliInspect(false)}
                    disabled={cliLoading || controlsDisabled}
                    className={SMALL_TONAL_BUTTON_CLASS}
                  >
                    {cliLoading ? "加载中…" : "加载参数声明"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void runCliInspect(true)}
                    disabled={cliLoading || controlsDisabled}
                    className={SMALL_TONAL_BUTTON_CLASS}
                  >
                    探测 --help
                  </button>
                </div>
              </div>

              {cliError ? (
                <p
                  role="alert"
                  className="mt-1.5 text-[11px] leading-4 text-status-danger"
                >
                  {cliError}
                </p>
              ) : null}
              {cliInspect?.probe_message ? (
                <p className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                  {cliInspect.probe_message}
                </p>
              ) : null}

              {cliOptions.length > 0 ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {cliOptions.map((option, index) => {
                    const aliases = resolveCliAliases(option);
                    const flag = resolveCliFlag(option);
                    if (aliases.length === 0 || !flag) return null;
                    const active = hasCliOption(cliArgsValue, aliases);
                    return (
                      <button
                        key={`${flag}-${index}`}
                        type="button"
                        title={resolveCliOptionTitle(option)}
                        disabled={controlsDisabled}
                        onClick={() =>
                          updateDraft({
                            cli_args: toggleCliOption(cliArgsValue, aliases),
                          })
                        }
                        className={`inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded-full px-2.5 py-1 font-mono text-[10px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                          active
                            ? "bg-accent-bg text-ink-primary"
                            : "bg-surface-3 text-ink-secondary hover:ring-1 hover:ring-divider"
                        }`.trim()}
                      >
                        <span className="truncate">
                          {resolveCliOptionLabel(option)}
                        </span>
                        {option.kind === "subcommand" ? (
                          <span className="rounded-full bg-surface-2 px-1.5 py-0.5 font-sans text-[9px] font-medium text-ink-muted">
                            子命令
                          </span>
                        ) : null}
                        {option.recommended ? (
                          <span className="rounded-full bg-accent-bg px-1.5 py-0.5 font-sans text-[9px] font-medium text-ink-primary">
                            推荐
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ) : cliInspect && !cliLoading && !cliError ? (
                <p className="mt-1.5 text-[11px] leading-4 text-ink-muted">
                  {cliInspect.raw_help
                    ? "参数声明为空，可展开下方原始 --help 输出查看。"
                    : "该程序无需额外命令行参数或为纯图形客户端。"}
                </p>
              ) : null}

              {cliInspect?.raw_help ? (
                <div className="mt-2 rounded-xl bg-surface-2 px-2.5 py-1.5">
                  <button
                    type="button"
                    aria-expanded={rawHelpOpen}
                    onClick={() => setRawHelpOpen((prev) => !prev)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg py-1 text-left text-[11px] font-medium text-ink-muted transition-colors duration-150 hover:text-ink-primary"
                  >
                    <span>查看原始 --help 输出</span>
                    <ChevronDown
                      className={`h-3.5 w-3.5 shrink-0 text-ink-muted transition-transform duration-200 ${
                        rawHelpOpen ? "" : "-rotate-90"
                      }`.trim()}
                      aria-hidden="true"
                    />
                  </button>
                  <OpticalCollapse open={rawHelpOpen} allowOverflowWhenSettled>
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all border-t border-divider/60 pt-1.5 font-mono text-[10px] leading-4 text-ink-secondary">
                      {cliInspect.raw_help}
                    </pre>
                  </OpticalCollapse>
                </div>
              ) : null}
            </div>

            {/* Card-level sandbox preset / blackbox status strip */}
            <div
              className={`rounded-xl px-3 py-2.5 ${
                presetActive ? "bg-accent-bg/60" : "bg-surface-2"
              }`.trim()}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-ink-secondary">
                      运行配置沙盒预设
                    </span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        presetActive
                          ? "bg-accent-bg text-ink-primary"
                          : "bg-surface-3 text-ink-muted"
                      }`.trim()}
                    >
                      {sandboxStatusLabel}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-4 text-ink-muted">
                    {sandboxHint}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {hasBlackboxProfile ? (
                    <button
                      type="button"
                      onClick={() => void handleClearBlackbox()}
                      disabled={controlsDisabled}
                      title="清除本卡黑盒模板，恢复跟随工具本地配置"
                      className={SMALL_TONAL_BUTTON_CLASS}
                    >
                      清除黑盒
                    </button>
                  ) : null}
                  {hasCardSeqPreset ? (
                    <button
                      type="button"
                      onClick={() => void handleClearPreset()}
                      disabled={controlsDisabled}
                      title="清除本卡预设，恢复跟随工具本地配置"
                      className={SMALL_TONAL_BUTTON_CLASS}
                    >
                      清除预设
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => onOpenConfig(tool)}
                    disabled={controlsDisabled}
                    className={SMALL_TONAL_BUTTON_CLASS}
                  >
                    {sandboxActionLabel}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </CollapsibleSection>

        {/* 02 · Watchdog */}
        <CollapsibleSection
          open={watchdogOpen}
          onToggle={() => setWatchdogOpen((prev) => !prev)}
          index="02"
          title="看门狗看护"
          subtitle="Watchdog"
          badge={mergedWatchdog.enabled ? "已启用" : "未启用"}
        >
          <ToolWatchdogSection
            toolId={tool.id}
            value={mergedWatchdog}
            externalLogPath={draft.external_log_path}
            disabled={controlsDisabled}
            onChange={(nextW) => updateDraft({ watchdog: nextW })}
          />
        </CollapsibleSection>

        {/* 03 · Paths & execution mode */}
        <CollapsibleSection
          open={pathsOpen}
          onToggle={() => setPathsOpen((prev) => !prev)}
          index="03"
          title="路径与执行模式"
          subtitle="Paths & Mode"
          badge={rootDirBound ? "已绑定" : "未绑定"}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <PathField
                label="脚本根目录 (root_dir)"
                value={draft.root_dir ?? ""}
                onChange={(next) => updateDraft({ root_dir: next })}
                onBrowse={() => void handleBrowsePath("root_dir")}
                browsing={pickingField === "root_dir"}
                disabled={controlsDisabled}
                placeholder="例如 tools/MyTool 或绝对目录路径"
              />
            </div>

            <div className="min-w-0">
              <p className="text-[11px] font-medium text-ink-muted">
                执行模式覆盖 (execution_mode)
              </p>
              <OpticalSelect
                options={EXECUTION_MODE_SELECT_OPTIONS}
                value={draft.execution_mode_override ?? ""}
                onChange={(nextMode) =>
                  updateDraft({ execution_mode_override: nextMode })
                }
                ariaLabel="选择执行模式覆盖"
                disabled={controlsDisabled}
                size="md"
                className="mt-1.5 w-full"
                triggerClassName="w-full"
              />
            </div>

            <div className="min-w-0 sm:col-span-2">
              <p className="text-[11px] font-medium text-ink-muted">
                当前生效模式
              </p>
              <p className="mt-1.5 text-xs text-ink-secondary">
                {executionModeLabel}
                {draft.execution_mode_override ? "（单卡覆盖生效中）" : "（跟随适配器默认）"}
              </p>
            </div>

            <PathField
              label="CLI 可执行路径 (cli_exec_path)"
              value={draft.cli_exec_path ?? ""}
              onChange={(next) => updateDraft({ cli_exec_path: next })}
              onBrowse={() => void handleBrowsePath("cli_exec_path")}
              browsing={pickingField === "cli_exec_path"}
              disabled={controlsDisabled}
              placeholder="例如 tools/MyTool/run.exe"
            />
            <PathField
              label="GUI 客户端路径 (gui_exec_path)"
              value={draft.gui_exec_path ?? ""}
              onChange={(next) => updateDraft({ gui_exec_path: next })}
              onBrowse={() => void handleBrowsePath("gui_exec_path")}
              browsing={pickingField === "gui_exec_path"}
              disabled={controlsDisabled}
              placeholder="例如 tools/MyTool/client.exe"
            />
            <div className="sm:col-span-2">
              <PathField
                label="外部日志路径 (external_log_path)"
                value={draft.external_log_path ?? ""}
                onChange={(next) => updateDraft({ external_log_path: next })}
                onBrowse={() => void handleBrowsePath("external_log_path")}
                browsing={pickingField === "external_log_path"}
                disabled={controlsDisabled}
                placeholder="选填：留空则纯 stdout 闭环监控"
              />
            </div>

            {showEmulatorOverride ? (
              <div className="min-w-0 sm:col-span-2">
                <label
                  htmlFor={emuIndexId}
                  className="block text-[11px] font-medium text-ink-muted"
                >
                  模拟器实例索引覆盖 (emulator_index_override)
                </label>
                <div className={`${INPUT_FRAME_CLASS} mt-1.5 max-w-[220px]`}>
                  <input
                    id={emuIndexId}
                    type="number"
                    min={0}
                    step={1}
                    value={draft.emulator_index_override ?? ""}
                    disabled={controlsDisabled}
                    placeholder={`跟随游戏默认 (${
                      associatedGame?.emulator_index ?? 0
                    })`}
                    onChange={(event) =>
                      handleEmulatorIndexChange(event.target.value)
                    }
                    className="optical-tabular w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:font-sans placeholder:text-ink-muted disabled:cursor-not-allowed disabled:opacity-60"
                  />
                </div>
                <p className="mt-1 text-[11px] leading-4 text-ink-muted">
                  留空表示跟随关联游戏的默认模拟器索引；填写数字可单卡切号多开。
                </p>
                <div className="mt-1">
                  <ToggleRow
                    label="自动启动模拟器 (auto_start_emulator)"
                    description="运行脚本前自动拉起关联游戏的模拟器实例"
                    checked={Boolean(draft.auto_start_emulator)}
                    disabled={controlsDisabled}
                    onChange={(next) =>
                      updateDraft({ auto_start_emulator: next })
                    }
                  />
                  <ToggleRow
                    label="运行结束后关闭模拟器 (close_emulator_after)"
                    description="脚本结束后关闭本次启动的模拟器释放内存"
                    checked={Boolean(draft.close_emulator_after)}
                    disabled={controlsDisabled}
                    onChange={(next) =>
                      updateDraft({ close_emulator_after: next })
                    }
                  />
                </div>
              </div>
            ) : null}

            <div className="min-w-0 sm:col-span-2">
              <ToggleRow
                label="需要管理员权限 (require_admin)"
                description="运行或启动客户端时请求 UAC 提权"
                checked={Boolean(draft.require_admin)}
                disabled={controlsDisabled}
                onChange={(next) => updateDraft({ require_admin: next })}
              />
            </div>
          </div>
        </CollapsibleSection>

        {/* 04 · Basic attributes */}
        <CollapsibleSection
          open={basicOpen}
          onToggle={() => setBasicOpen((prev) => !prev)}
          index="04"
          title="基础属性"
          subtitle="Attributes"
          badge="属性"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TextField
              label="脚本名称 (name)"
              value={draft.name ?? ""}
              onChange={(next) => updateDraft({ name: next })}
              placeholder="例如：日常任务脚本"
              disabled={controlsDisabled}
            />
            <div className="min-w-0">
              <p className="text-[11px] font-medium text-ink-muted">
                归属游戏 (game_id)
              </p>
              <OpticalSelect
                options={gameOptions}
                value={draft.game_id ?? ""}
                onChange={handleGameChange}
                ariaLabel="选择归属游戏"
                placeholder="未归类脚本"
                disabled={controlsDisabled}
                size="md"
                className="mt-1.5 w-full"
                triggerClassName="w-full"
              />
            </div>
            <div className="sm:col-span-2">
              <TextField
                label="WebUI 地址 (web_ui_url)"
                value={draft.web_ui_url ?? ""}
                onChange={(next) => updateDraft({ web_ui_url: next })}
                placeholder="例如：http://127.0.0.1:8080"
                mono
                disabled={controlsDisabled}
                type="url"
              />
            </div>
            <div className="sm:col-span-2">
              <TextField
                label="备注 (notes)"
                value={draft.notes ?? ""}
                onChange={(next) => updateDraft({ notes: next })}
                placeholder="记录脚本用途、注意事项或账号说明"
                disabled={controlsDisabled}
              />
            </div>
          </div>
        </CollapsibleSection>

        {/* 05 · Version & update */}
        <CollapsibleSection
          open={updateOpen}
          onToggle={() => setUpdateOpen((prev) => !prev)}
          index="05"
          title="版本更新"
          subtitle="Version"
          badge={headerVersion}
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="optical-tabular rounded-full bg-surface-3 px-2.5 py-1 font-mono text-[11px] text-ink-secondary">
                本地：{currentVersionLabel}
              </span>
              <span className="text-xs text-ink-muted" aria-hidden="true">
                →
              </span>
              {githubVersionUrl ? (
                <a
                  href={githubVersionUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(event) => void handleOpenGithubVersion(event)}
                  title="用默认浏览器打开对应的 GitHub 版本页面"
                  className="optical-tabular inline-flex max-w-full items-center gap-1 truncate rounded-full bg-surface-3 px-2.5 py-1 font-mono text-[11px] text-ink-secondary transition-colors duration-150 hover:ring-1 hover:ring-divider hover:text-ink-primary"
                >
                  <span className="truncate">最新：{latestVersionLabel}</span>
                  <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                </a>
              ) : (
                <span
                  title="请先在更新设置中填写 GitHub 仓库 (owner/repo)"
                  className="optical-tabular inline-flex max-w-full items-center gap-1 truncate rounded-full bg-surface-3 px-2.5 py-1 font-mono text-[11px] text-ink-muted"
                >
                  最新：{latestVersionLabel}
                </span>
              )}
              {hasUpdateFlag ? (
                <span className="rounded-full bg-surface-3 px-2 py-0.5 text-[10px] font-medium text-status-warning">
                  有可用更新
                </span>
              ) : null}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <p className="text-[11px] font-medium text-ink-muted">
                  更新方式 (update.method)
                </p>
                <OpticalSelect
                  options={UPDATE_METHOD_SELECT_OPTIONS}
                  value={mergedUpdate.method}
                  onChange={(nextMethod) =>
                    updateUpdateConfig({ method: nextMethod })
                  }
                  ariaLabel="选择更新方式"
                  disabled={controlsDisabled}
                  size="md"
                  className="mt-1.5 w-full"
                  triggerClassName="w-full"
                />
              </div>
              <div className="min-w-0">
                {mergedUpdate.method === "builtin" ? (
                  <TextField
                    label="内置更新命令 (builtin_updater_cmd)"
                    value={mergedUpdate.builtin_updater_cmd}
                    onChange={(next) =>
                      updateUpdateConfig({ builtin_updater_cmd: next })
                    }
                    placeholder="例如：updater.exe --silent"
                    mono
                    disabled={controlsDisabled}
                  />
                ) : (
                  <TextField
                    label="GitHub 仓库 (github_repo)"
                    value={mergedUpdate.github_repo}
                    onChange={(next) =>
                      updateUpdateConfig({ github_repo: next })
                    }
                    placeholder="owner/repo"
                    mono
                    disabled={controlsDisabled}
                  />
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCheckUpdate()}
                disabled={checkingUpdate || updating || controlsDisabled}
                className={SMALL_TONAL_BUTTON_CLASS}
              >
                <RefreshCw
                  className={`h-3 w-3 ${checkingUpdate ? "animate-spin" : ""}`.trim()}
                  aria-hidden="true"
                />
                {checkingUpdate ? "检查中…" : "检查更新"}
              </button>
              <button
                type="button"
                onClick={() => void handleExecuteUpdate()}
                disabled={
                  updating ||
                  checkingUpdate ||
                  controlsDisabled ||
                  isTaskRunning ||
                  hasSiblingRunning
                }
                className={SMALL_TONAL_BUTTON_CLASS}
              >
                <Download className="h-3 w-3" aria-hidden="true" />
                {updating ? "更新中…" : "执行更新"}
              </button>
            </div>

            {updateProgress ? (
              <div role="status" aria-live="polite">
                <div className="flex items-center justify-between gap-2 text-[11px] leading-4">
                  <span
                    className={`min-w-0 truncate ${
                      progressIsError
                        ? "text-status-danger"
                        : "text-ink-muted"
                    }`.trim()}
                  >
                    {progressMessage}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    {progressSpeed ? (
                      <span className="optical-tabular font-mono text-[10px] text-ink-muted">
                        {progressSpeed}
                      </span>
                    ) : null}
                    <span className="optical-tabular font-mono text-ink-secondary">
                      {Math.round(progressPercent)}%
                    </span>
                  </span>
                </div>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className={`h-full rounded-full transition-[width] duration-200 ${
                      progressIsError ? "bg-status-danger" : "bg-accent-fg"
                    }`.trim()}
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            ) : null}
          </div>
        </CollapsibleSection>
      </div>

      {/* Compact footer save bar */}
      <footer className="mt-4 rounded-xl bg-surface-2 px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            {isDirty ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-status-warning">
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-warning"
                  aria-hidden="true"
                />
                有未保存修改
              </span>
            ) : (
              <span className="text-[11px] text-ink-muted">配置与已保存一致</span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {isDirty ? (
              <button
                type="button"
                onClick={handleDiscard}
                disabled={controlsDisabled}
                className="optical-btn-ghost inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                放弃修改
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={controlsDisabled || (!isDirty && !saving)}
              className="optical-btn-primary inline-flex h-8 min-w-[92px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
              {saving ? "保存中…" : "保存配置"}
            </button>
          </div>
        </div>
      </footer>
        </div>
      </OpticalCollapse>

      {confirmDelete ? (
        <ConfirmDialog
          open
          title="删除脚本卡片"
          description={
            <>
              确定删除脚本卡片{" "}
              <span className="font-medium text-ink-primary">
                {displayName}
              </span>{" "}
              吗？此操作不可撤销，不会删除磁盘上的脚本文件。
            </>
          }
          details={[
            `脚本 ID：${tool.id}`,
            `脚本目录：${tool.root_dir || "未绑定"}`,
          ]}
          confirmLabel="删除脚本"
          cancelLabel="取消"
          tone="danger"
          busy={deleting}
          onConfirm={() => void handleDeleteConfirm()}
          onCancel={() => {
            if (!deleting) setConfirmDelete(false);
          }}
        />
      ) : null}
    </article>
  );
}

export default ToolCard;
