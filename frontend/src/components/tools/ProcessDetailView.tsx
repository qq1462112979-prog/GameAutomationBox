import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowLeft,
  Globe,
  Loader2,
  Monitor,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Settings2,
  Square,
  Trash2,
} from "lucide-react";
import {
  ApiError,
  deleteProcess,
  launchProcessGui,
  runProcess,
  saveProcess,
  stopProcess,
  stopProcessWebService,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  CliInspectOption,
  CliInspectResult,
  ExecutionModeOverride,
  GameEntry,
  ProcessControlPolicy,
  RunningToolSnapshot,
  ProcessConfig,
  ResolvedProcess,
  ToolCliPreset,
  ToolEntry,
  WindowControlConfig,
} from "../../api/types.js";
import {
  inspectToolCliCached,
  resolveToolEffectiveArgs,
} from "../../lib/cliCache.js";
import {
  CliArgsCombobox,
  type CliArgsRecommendation,
} from "./CliArgsCombobox.js";
import { ProcessTaskConfigSection } from "./ProcessTaskConfigSection.js";
import {
  useAutoSave,
  type AutoSaveStatus,
} from "../../hooks/useAutoSave.js";
import { ToolAvatar } from "../../lib/icons.js";
import {
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import {
  configStore,
  openWebuiForTool,
  useAdapters,
  useConfigSelector,
  useSettings,
} from "../../store/index.js";
import { useConfirm, useToast } from "../overlay/index.js";
import {
  describeError,
  Field,
  InlinePairGrid,
  OpticalToggle,
  SectionGroup,
} from "../ui/FormPrimitives.js";
import {
  GabBadge,
  GabButton,
  OpticalInput,
  ScrollEdgeFade,
  VerticalAnchorNav,
  type VerticalAnchorNavItem,
} from "../ui/index.js";
import { AutoSaveStatusIndicator } from "./AutoSaveStatus.js";
import { POLICY_PRESET_SUMMARY } from "./CustomPolicyEditor.js";
import {
  PolicySectionBlock,
  WindowSectionBlock,
} from "./PolicyAndWindowSection.js";
import {
  isWatchdogDefaultConfig,
  ToolWatchdogSection,
} from "./ToolWatchdogSection.js";
import type { ProcessHeroOriginRect } from "./ToolGroupCard.js";
import {
  EMU_LOCK_WINDOW_OPTIONS,
  EXECUTION_MODE_OPTIONS,
  POST_LAUNCH_STATE_OPTIONS,
  WINDOW_MODE_OPTIONS,
  createDefaultWatchdog,
  createDefaultWindowControl,
  formatVersionDisplay,
  formatVersionLabel,
  getExecutionModeLabel,
  getProcessPolicyLabel,
  isNewerVersion,
  normalizeDirPath,
} from "./toolsConstants.js";

type AdapterSummary = AdapterSummaryItem;

export interface ProcessDetailViewProps {
  process: ProcessConfig;
  tool: ToolEntry;
  heroOriginRect?: ProcessHeroOriginRect | null;
  game: GameEntry | null;
  games: GameEntry[];
  adapter?: AdapterSummary | null;
  allProcesses: ResolvedProcess[];
  runningTools: Record<string, RunningToolSnapshot>;
  onBack: () => void;
  onOpenToolSettings: () => void;
  onOpenWebui?: (toolId: string) => void;
  onOpenAdapterEditor?: (adapterId: string) => void;
  onDeleted: () => void;
  onGameChanged?: (newGameId: string) => void;
}

type DetailSection = "params" | "tasks" | "watchdog" | "policy" | "window";
type OverrideChoice = "inherit" | "override";

const ALL_DETAIL_SECTIONS: readonly (VerticalAnchorNavItem & {
  id: DetailSection;
  sectionTitle: string;
})[] = [
  {
    id: "params",
    label: "启动与运行参数",
    sectionTitle: "启动与运行参数",
  },
  {
    id: "tasks",
    label: "内部任务配置",
    sectionTitle: "内部任务配置",
  },
  {
    id: "watchdog",
    label: "监控与自愈",
    sectionTitle: "监控与自愈 (Watchdog)",
  },
  {
    id: "policy",
    label: "启停策略",
    sectionTitle: "启停策略",
  },
  {
    id: "window",
    label: "窗口控制",
    sectionTitle: "窗口控制",
  },
];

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

function normalizePolicy(value: unknown): ProcessControlPolicy | null {
  const raw = (typeof value === "string" ? value : "").trim().toLowerCase();
  if (
    raw === "standard" ||
    raw === "pipeline" ||
    raw === "keep_alive" ||
    raw === "custom"
  ) {
    return raw;
  }
  return null;
}

function describeWindowControl(
  windowControl: WindowControlConfig | undefined,
  isPc: boolean
): string {
  const cfg = { ...createDefaultWindowControl(), ...(windowControl ?? {}) };
  if (cfg.apply_scope === "off") {
    return "窗口控制已关闭";
  }
  const monitorLabel =
    cfg.target_monitor > 0 ? `显示器 #${cfg.target_monitor}` : "默认主屏";
  const postStateLabel =
    cfg.post_launch_state !== "normal"
      ? (POST_LAUNCH_STATE_OPTIONS.find(
          (option) => option.value === cfg.post_launch_state
        )?.label ?? null)
      : null;

  if (isPc) {
    const mode =
      WINDOW_MODE_OPTIONS.find((option) => option.value === cfg.window_mode)
        ?.label ?? "不干预";
    const resolution =
      cfg.target_width > 0 && cfg.target_height > 0
        ? `${cfg.target_width} × ${cfg.target_height}`
        : "不限制分辨率";
    return [
      monitorLabel,
      mode,
      resolution,
      cfg.win32_enforce ? "Win32 校准" : null,
      postStateLabel,
    ]
      .filter(Boolean)
      .join(" · ");
  }

  const androidRes =
    cfg.emu_sync_resolution &&
    cfg.emu_android_width > 0 &&
    cfg.emu_android_height > 0
      ? `Android ${cfg.emu_android_width}×${cfg.emu_android_height}${
          cfg.emu_android_dpi > 0 ? ` @ ${cfg.emu_android_dpi} DPI` : ""
        }`
      : "不改分辨率";
  const lock =
    EMU_LOCK_WINDOW_OPTIONS.find(
      (option) => option.value === cfg.emu_lock_window
    )?.label ?? "不干预";
  const hostCal = cfg.win32_enforce
    ? cfg.target_width > 0 && cfg.target_height > 0
      ? `宿主校准 ${cfg.target_width}×${cfg.target_height}`
      : "宿主 Win32 校准"
    : null;
  return [
    monitorLabel,
    androidRes,
    lock !== "不干预" ? `宿主${lock}` : null,
    hostCal,
    postStateLabel,
  ]
    .filter(Boolean)
    .join(" · ");
}

function splitCliTokens(raw: string): string[] {
  const trimmed = raw.trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}

function tokenMatchesAlias(token: string, alias: string): boolean {
  return token === alias || token.startsWith(`${alias}=`);
}

function resolveCliAliases(
  option: CliInspectOption | { flag?: string; short?: string; long?: string }
): string[] {
  const aliases: string[] = [];
  for (const raw of [option.flag, option.short, option.long]) {
    const alias = (raw ?? "").trim();
    if (alias && !aliases.includes(alias)) aliases.push(alias);
  }
  return aliases;
}

function resolveCliDisplay(option: CliInspectOption): string {
  const aliases = resolveCliAliases(option);
  const hint = (option.value_hint ?? "").trim();
  if (aliases.length > 0) {
    const joined = aliases.join(", ");
    return option.takes_value && hint ? `${joined} ${hint}` : joined;
  }
  const raw = (option.display ?? "").trim();
  if (!raw) return "";
  const parts = raw
    .split(/\s*,\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 2 && parts[0] === parts[1]) return parts[0];
  return raw;
}

function formatCliOptionTooltip(
  option: CliInspectOption,
  display: string
): string {
  const parts: string[] = [];
  const label = (option.label ?? "").trim();
  const desc = (option.desc ?? "").trim();
  if (label) parts.push(label);
  if (desc && desc !== label) parts.push(desc);
  if (parts.length === 0) {
    parts.push((option.value_hint ?? "").trim() || display);
  }
  const tags: string[] = [];
  if (option.recommended) tags.push("推荐");
  if (option.default) tags.push("默认");
  if (option.takes_value && option.value_hint) {
    tags.push(`参数值 ${option.value_hint}`);
  }
  if (tags.length > 0) {
    parts.push(`[${tags.join(" · ")}]`);
  }
  return parts.join(" — ");
}

const DIAGNOSTIC_CLI_FLAGS = new Set([
  "-v",
  "--version",
  "-V",
  "-h",
  "--help",
  "-?",
]);

function isDiagnosticCliOption(option: CliInspectOption): boolean {
  const aliases = resolveCliAliases(option);
  if (aliases.length > 0 && aliases.every((a) => DIAGNOSTIC_CLI_FLAGS.has(a))) {
    return true;
  }
  const kind = (option.kind ?? "").trim().toLowerCase();
  if (kind === "info" || kind === "diagnostic" || kind === "version") {
    return true;
  }
  return false;
}

function hasCliOption(raw: string, aliases: readonly string[]): boolean {
  if (aliases.length === 0) return false;
  return splitCliTokens(raw).some((token) =>
    aliases.some((alias) => tokenMatchesAlias(token, alias))
  );
}

function toggleCliOption(
  raw: string,
  aliases: readonly string[],
  takesValue = false,
  defaultValue = ""
): { next: string; addedNeedsValue: boolean } {
  if (aliases.length === 0) return { next: raw, addedNeedsValue: false };
  const tokens = splitCliTokens(raw);
  const active = tokens.some((token) =>
    aliases.some((alias) => tokenMatchesAlias(token, alias))
  );

  if (active) {
    const remaining: string[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i] ?? "";
      const matchedAlias = aliases.find((alias) =>
        tokenMatchesAlias(token, alias)
      );
      if (matchedAlias) {
        // When removing a bare value-taking flag (e.g. `-i 1`), also drop its
        // paired value token so no orphan argument remains behind.
        if (takesValue && token === matchedAlias) {
          const nextToken = tokens[i + 1];
          if (nextToken && !nextToken.startsWith("-")) {
            i += 1;
          }
        }
        continue;
      }
      remaining.push(token);
    }
    return { next: remaining.join(" "), addedNeedsValue: false };
  }

  const primary = aliases[0] ?? "";
  if (!primary) return { next: raw, addedNeedsValue: false };
  if (takesValue) {
    const cleanedDefault = defaultValue.trim();
    if (cleanedDefault) {
      return {
        next: [...tokens, primary, cleanedDefault].join(" "),
        addedNeedsValue: false,
      };
    }
    return {
      next: [...tokens, primary].join(" "),
      addedNeedsValue: true,
    };
  }
  return {
    next: [...tokens, primary].join(" "),
    addedNeedsValue: false,
  };
}

function applyCliPresetPreservingValues(
  currentRaw: string,
  presetArgs: string,
  options: readonly CliInspectOption[]
): { next: string; preserved: string[] } {
  const currentTokens = splitCliTokens(currentRaw);
  const presetTokens = splitCliTokens(presetArgs);
  const preserved: string[] = [];
  const appended: string[] = [];

  for (const option of options) {
    if (!option.takes_value) continue;
    const aliases = resolveCliAliases(option);
    if (aliases.length === 0) continue;
    // Skip if preset already explicitly specifies this flag.
    if (
      presetTokens.some((tok) =>
        aliases.some((alias) => tokenMatchesAlias(tok, alias))
      )
    ) {
      continue;
    }
    for (let i = 0; i < currentTokens.length; i += 1) {
      const tok = currentTokens[i] ?? "";
      const matchedAlias = aliases.find((alias) =>
        tokenMatchesAlias(tok, alias)
      );
      if (!matchedAlias) continue;
      if (tok.startsWith(`${matchedAlias}=`)) {
        appended.push(tok);
        preserved.push(tok);
      } else {
        const val = currentTokens[i + 1];
        if (val && !val.startsWith("-")) {
          appended.push(tok, val);
          preserved.push(`${tok} ${val}`);
        }
      }
      break;
    }
  }

  const next = [...presetTokens, ...appended].join(" ").trim();
  return { next, preserved };
}

function pickProcessConfig(
  process: ProcessConfig | ResolvedProcess
): Partial<ProcessConfig> & Pick<ProcessConfig, "tool_id" | "name"> {
  return {
    id: process.id,
    tool_id: process.tool_id,
    name: process.name,
    enabled: process.enabled,
    execution_mode_override: process.execution_mode_override,
    cli_args: process.cli_args,
    gui_args: process.gui_args,
    external_log_path: process.external_log_path,
    emulator_index_override: process.emulator_index_override,
    process_policy_override: process.process_policy_override,
    policy_custom_config_override: process.policy_custom_config_override,
    window_control_override: process.window_control_override,
    config_override_enabled: process.config_override_enabled,
    config_override_mode: process.config_override_mode,
    config_sequence_key: process.config_sequence_key,
    config_instance_id: process.config_instance_id,
    task_overrides: process.task_overrides,
    blackbox_profile_files: process.blackbox_profile_files,
    watchdog: process.watchdog,
    notes: process.notes,
    last_run_time: process.last_run_time,
    last_status: process.last_status,
  };
}


/* ============================================================================
 * Main ProcessDetailView — Unified Atomic Draft State
 * ============================================================================ */

export function ProcessDetailView({
  process,
  tool,
  heroOriginRect = null,
  game,
  games,
  adapter = null,
  allProcesses,
  runningTools,
  onBack,
  onOpenToolSettings,
  onOpenWebui,
  onOpenAdapterEditor,
  onDeleted,
  onGameChanged: _onGameChanged,
}: ProcessDetailViewProps) {
  const toast = useToast();
  const confirm = useConfirm();
  const settings = useSettings();
  const storeAdapters = useAdapters();
  const iconRevision = useConfigSelector((s) => s.toolIconRevisions[tool.id]);
  const baseId = useId();
  const heroRef = useRef<HTMLDivElement | null>(null);
  const [bodySliding, setBodySliding] = useState<boolean>(() =>
    Boolean(heroOriginRect)
  );
  const [recommendedCliArg, setRecommendedCliArg] =
    useState<CliArgsRecommendation | null>(null);

  useEffect(() => {
    if (!heroOriginRect) {
      setBodySliding(false);
      return;
    }
    if (
      typeof window === "undefined" ||
      document.documentElement.getAttribute("data-optical-reduced") === "true" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      setBodySliding(false);
      return;
    }
    setBodySliding(true);
    const timer = window.setTimeout(() => {
      setBodySliding(false);
    }, 340);
    return () => {
      window.clearTimeout(timer);
    };
  }, [heroOriginRect, process.id]);

  useLayoutEffect(() => {
    const node = heroRef.current;
    if (!node || !heroOriginRect) return;
    if (
      typeof window === "undefined" ||
      document.documentElement.getAttribute("data-optical-reduced") === "true" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const target = node.getBoundingClientRect();
    if (target.width <= 0 || target.height <= 0) return;

    const dx = heroOriginRect.left - target.left;
    const dy = heroOriginRect.top - target.top;
    const scale = Math.min(
      1.05,
      Math.max(0.72, heroOriginRect.height / target.height)
    );
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(scale - 1) < 0.02) {
      return;
    }

    node.style.transition = "none";
    node.style.transformOrigin = "top left";
    node.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`;
    node.style.opacity = "0.86";
    void node.offsetWidth;

    const raf = window.requestAnimationFrame(() => {
      if (!heroRef.current) return;
      heroRef.current.style.transition =
        "transform 0.34s var(--opt-ease), opacity 0.24s var(--opt-ease)";
      heroRef.current.style.transform = "translate3d(0, 0, 0) scale(1)";
      heroRef.current.style.opacity = "1";
    });

    const timer = window.setTimeout(() => {
      if (!heroRef.current) return;
      heroRef.current.style.transition = "";
      heroRef.current.style.transform = "";
      heroRef.current.style.transformOrigin = "";
      heroRef.current.style.opacity = "";
    }, 380);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [heroOriginRect, process.id]);

  const [draft, setDraft] = useState<ProcessConfig>(() => process);
  const draftRef = useRef<ProcessConfig>(process);
  const lastSavedRef = useRef<ProcessConfig>(process);
  const draftSaveRequestRef = useRef(0);
  const [activeSection, setActiveSection] = useState<DetailSection>("params");
  const [arrivedSection, setArrivedSection] = useState<DetailSection | null>(
    null
  );
  const sectionRefs = useRef<Record<DetailSection, HTMLDivElement | null>>({
    params: null,
    tasks: null,
    watchdog: null,
    policy: null,
    window: null,
  });
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const scrollSpyLockUntilRef = useRef(0);
  const arriveTimerRef = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameCommittedRef = useRef(false);

  useEffect(() => {
    if (!renaming) return;
    const node = renameInputRef.current;
    if (!node) return;
    node.focus();
    node.select();
  }, [renaming]);

  const [cliInspect, setCliInspect] = useState<CliInspectResult | null>(null);
  const [cliLoading, setCliLoading] = useState(false);

  const prevProcessIdRef = useRef(process.id);
  const lastProcessRef = useRef<ProcessConfig>(process);
  const mountedRef = useRef(true);
  const draftSaveOkRef = useRef(true);

  const applyDraft = useCallback((next: ProcessConfig) => {
    draftRef.current = next;
    setDraft(next);
  }, []);

  const [sequenceSaveState, setSequenceSaveState] = useState<{
    status: AutoSaveStatus;
    error: string | null;
  }>({ status: "idle", error: null });

  const handleSequenceSaveStatusChange = useCallback(
    (status: AutoSaveStatus, error: string | null) => {
      setSequenceSaveState((prev) =>
        prev.status === status && prev.error === error
          ? prev
          : { status, error }
      );
    },
    []
  );

  const {
    schedule: scheduleDraftSave,
    flush: flushDraftSave,
    flushPending: flushPendingDraftSave,
    status: draftSaveStatus,
    errorMessage: draftSaveError,
    clearStatus: clearDraftSaveStatus,
  } = useAutoSave<ProcessConfig>({
    save: async (payload) => {
      const requestId = draftSaveRequestRef.current + 1;
      draftSaveRequestRef.current = requestId;
      const response = await saveProcess(pickProcessConfig(payload));
      if (!response || response.success === false) {
        throw new Error(
          (response && response.error) || "无法保存流程配置"
        );
      }
      if (requestId !== draftSaveRequestRef.current) return;
      const saved: ProcessConfig = response.process ?? payload;
      draftSaveOkRef.current = true;
      lastSavedRef.current = saved;
      // Never overwrite newer local edits with an older save ack.
      const draftStillMatchesPayload = deepEqual(draftRef.current, payload);
      if (draftStillMatchesPayload && !deepEqual(payload, saved)) {
        draftRef.current = saved;
        setDraft(saved);
      }
      // Pure silent save: patch the store summary in place; no full refresh,
      // no icon revision bump (which would flash the avatar on every edit).
      configStore.patchProcessMetadata(saved.id || process.id, saved);
    },
    debounceMs: 450,
    rollbackOnValidationError: false,
    validate: (payload) => {
      if (!(payload.name ?? "").trim()) return "流程名称不能为空";
      return null;
    },
    onRollback: () => {
      const rollback = lastSavedRef.current;
      draftRef.current = rollback;
      setDraft(rollback);
    },
    onError: (err) => {
      draftSaveOkRef.current = false;
      toast.push({
        tone: "error",
        title: "保存配置失败",
        description: describeError(err, "无法保存流程配置"),
      });
    },
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      draftSaveRequestRef.current += 1;
    };
  }, []);

  // Re-hydrate on tool switch; adopt external updates only while the draft is
  // clean relative to the previous prop. Our own save ack (already equal to
  // lastSavedRef) is ignored so it never resets the draft or newer keystrokes.
  useEffect(() => {
    const previousProcess = lastProcessRef.current;
    lastProcessRef.current = process;
    if (prevProcessIdRef.current !== process.id) {
      void flushPendingDraftSave();
      prevProcessIdRef.current = process.id;
      draftRef.current = process;
      lastSavedRef.current = process;
      setDraft(process);
      setActiveSection("params");
      setArrivedSection(null);
      setRenaming(false);
      setCliInspect(null);
      setCliLoading(false);
      setSequenceSaveState({ status: "idle", error: null });
      clearDraftSaveStatus();
      return;
    }
    const incomingConfig = pickProcessConfig(process);
    if (deepEqual(incomingConfig, pickProcessConfig(lastSavedRef.current))) return;
    const prevConfig = pickProcessConfig(draftRef.current);
    if (deepEqual(prevConfig, incomingConfig)) {
      lastSavedRef.current = process;
      return;
    }
    if (deepEqual(prevConfig, pickProcessConfig(previousProcess))) {
      lastSavedRef.current = process;
      draftRef.current = process;
      setDraft(process);
    }
  }, [process, clearDraftSaveStatus, flushPendingDraftSave]);

  const isDirty = !deepEqual(
    pickProcessConfig(draft),
    pickProcessConfig(process)
  );

  const commitDraft = useCallback(
    (updater: (prev: ProcessConfig) => ProcessConfig, immediate = false) => {
      const next = updater(draftRef.current);
      draftRef.current = next;
      setDraft(next);
      if (immediate) {
        void flushDraftSave(next);
      } else {
        scheduleDraftSave(next);
      }
    },
    [flushDraftSave, scheduleDraftSave]
  );

  const updateDraft = useCallback(
    (patch: Partial<ProcessConfig>, immediate = false) => {
      commitDraft((prev) => ({ ...prev, ...patch }), immediate);
    },
    [commitDraft]
  );

  const resolvedAdapter = useMemo<AdapterSummary | null>(() => {
    if (adapter) return adapter;
    const targetId = (tool.adapter_id ?? "").trim() || "generic";
    return (
      storeAdapters.find((item) => item?.adapter_id === targetId) ?? null
    );
  }, [adapter, storeAdapters, tool.adapter_id]);

  const adapterId = useMemo(() => {
    const raw = (
      resolvedAdapter?.adapter_id ||
      tool.adapter_id ||
      "generic"
    ).trim();
    return raw || "generic";
  }, [resolvedAdapter, tool.adapter_id]);

  const effectiveGame = useMemo<GameEntry | null>(() => {
    const savedGameId = (tool.game_id ?? "").trim();
    const matched = savedGameId
      ? games.find((item) => item.id === savedGameId) ?? null
      : null;
    return matched ?? game;
  }, [tool.game_id, game, games]);

  const displayName = (
    draft.name ||
    process.name ||
    process.id ||
    "未命名流程"
  ).trim();
  const runningSnapshot = runningTools[process.id];
  const isServiceRunning =
    String(runningSnapshot?.run_kind ?? "").toLowerCase() === "service";
  const isRunning = Boolean(runningSnapshot);

  const siblingRunningName = useMemo<string | null>(() => {
    const ownDir = normalizeDirPath(tool.root_dir);
    if (!ownDir) return null;
    const processMap = new Map<string, ResolvedProcess>();
    for (const item of allProcesses) processMap.set(item.id, item);
    for (const [key, snapshot] of Object.entries(runningTools)) {
      if (String(snapshot?.run_kind ?? "").toLowerCase() === "service") {
        continue;
      }
      const snapshotProcessId = snapshot?.tool_id || key;
      if (key === process.id || snapshotProcessId === process.id) continue;
      const other = processMap.get(key) ?? processMap.get(snapshotProcessId);
      const otherDir = normalizeDirPath(other?.root_dir ?? tool.root_dir);
      if (!otherDir || otherDir !== ownDir) continue;
      return (
        snapshot?.tool_name ||
        other?.name ||
        other?.tool_name ||
        snapshotProcessId
      );
    }
    return null;
  }, [allProcesses, runningTools, process.id, tool.root_dir]);

  const controlsDisabled = busy || deleting;

  const mergedWatchdog = useMemo(
    () => ({ ...createDefaultWatchdog(), ...(draft.watchdog ?? {}) }),
    [draft.watchdog]
  );

  const draftResolved = useMemo<ResolvedProcess>(
    () => ({
      ...draft,
      tool_name: tool.name ?? "",
      game_id: tool.game_id ?? "",
      game_name: effectiveGame?.name ?? "",
      adapter_id: tool.adapter_id || "generic",
      root_dir: tool.root_dir ?? "",
      cli_exec_path: tool.cli_exec_path ?? "",
      gui_exec_path: tool.gui_exec_path ?? "",
      web_ui_url: tool.web_ui_url ?? "",
      require_admin: Boolean(tool.require_admin),
      update: tool.update,
    }),
    [draft, tool, effectiveGame?.name]
  );

  const effectiveMode = (
    draft.execution_mode_override ||
    process.effective_execution_mode ||
    resolvedAdapter?.execution_mode ||
    ""
  ).trim();
  const executionModeLabel = getExecutionModeLabel(effectiveMode || undefined);
  const executionModeOptions: readonly OpticalSelectOption<ExecutionModeOverride>[] =
    EXECUTION_MODE_OPTIONS.map((option) => ({
      value: option.value,
      label:
        option.value === ""
          ? `默认（${executionModeLabel}）`
          : option.label,
    }));
  const effectiveArgsPreview = resolveToolEffectiveArgs({
    cli_args: draft.cli_args,
    gui_args: draft.gui_args,
    execution_mode_override: draft.execution_mode_override,
    effective_execution_mode: process.effective_execution_mode,
    takeover_mode: resolvedAdapter?.takeover_mode,
  });

  const rootDir = (tool.root_dir ?? "").trim();
  const currentVersion = (tool.update?.current_version || "未知").trim() || "未知";
  const latestVersion = (tool.update?.latest_version || "未知").trim() || "未知";

  const adapterPresets = useMemo<readonly ToolCliPreset[]>(() => {
    const raw = resolvedAdapter?.cli_presets;
    return Array.isArray(raw) ? raw : [];
  }, [resolvedAdapter]);

  const adapterCliOptions = useMemo<readonly CliInspectOption[]>(() => {
    const raw = resolvedAdapter?.cli_options;
    return Array.isArray(raw) ? raw : [];
  }, [resolvedAdapter]);

  const cliPresets = useMemo<readonly ToolCliPreset[]>(() => {
    if (cliInspect?.presets && cliInspect.presets.length > 0) {
      return cliInspect.presets;
    }
    return adapterPresets;
  }, [cliInspect, adapterPresets]);

  const cliOptions = useMemo<readonly CliInspectOption[]>(() => {
    const adapterIndex = new Map<string, CliInspectOption>();
    for (const item of adapterCliOptions) {
      for (const alias of resolveCliAliases(item)) {
        adapterIndex.set(alias, item);
      }
    }

    const baseList: readonly CliInspectOption[] = cliInspect
      ? [...(cliInspect.options ?? []), ...(cliInspect.subcommands ?? [])]
      : adapterCliOptions;

    const merged: CliInspectOption[] = [];
    const seen = new Set<string>();
    for (const rawItem of baseList) {
      const flag = (rawItem.flag || rawItem.long || rawItem.short || "").trim();
      if (!flag) continue;
      const aliases = resolveCliAliases(rawItem);
      const dedupeKey = `${rawItem.kind || "option"}:${aliases[0] || flag}`;
      if (seen.has(dedupeKey)) continue;
      for (const alias of aliases) {
        seen.add(`${rawItem.kind || "option"}:${alias}`);
      }
      seen.add(dedupeKey);

      const adapterMatch = aliases
        .map((alias) => adapterIndex.get(alias))
        .find((found): found is CliInspectOption => Boolean(found));

      merged.push({
        ...adapterMatch,
        ...rawItem,
        flag,
        label: rawItem.label || adapterMatch?.label,
        desc: rawItem.desc || adapterMatch?.desc,
        recommended: rawItem.recommended ?? adapterMatch?.recommended,
        default: rawItem.default ?? adapterMatch?.default,
      });
    }
    return merged;
  }, [cliInspect, adapterCliOptions]);

  const handleInspectCli = async () => {
    if (cliLoading) return;
    setCliLoading(true);
    try {
      const response = await inspectToolCliCached({
        toolId: tool.id,
        exec_path: (tool.cli_exec_path ?? "").trim(),
        adapter_id: (tool.adapter_id ?? "").trim() || "generic",
        root_dir: (tool.root_dir ?? "").trim(),
        force: true,
      });
      if (!mountedRef.current) return;
      if (response.success === false) {
        setCliInspect(null);
        toast.push({
          tone: "error",
          title: "刷新参数表失败",
          description: response.error || "探测 CLI 参数失败",
        });
        return;
      }
      setCliInspect(response);
      toast.push({
        tone: "success",
        title: "已刷新参数表",
        description: response.probe_message || "参数列表已更新",
      });
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setCliInspect(null);
      toast.push({
        tone: "error",
        title: "刷新参数表失败",
        description: describeError(err, "探测 CLI 参数失败"),
      });
    } finally {
      if (mountedRef.current) setCliLoading(false);
    }
  };

  const handleRun = async () => {
    if (busy || deleting || isRunning || siblingRunningName) return;
    setBusy(true);
    try {
      if (isDirty) {
        draftSaveOkRef.current = true;
        await flushDraftSave(draftRef.current);
        if (!draftSaveOkRef.current) return;
      }
      const response = await runProcess(process.id, {
        override_args: "",
        use_gui: false,
        force_override_args: false,
      });
      if (!response || response.success === false || response.error) {
        toast.push({
          tone: "error",
          title: "启动脚本失败",
          description: response?.error || response?.message || "无法启动脚本",
        });
        return;
      }
      toast.push({
        tone: "success",
        title: "已启动脚本",
        description: response.message || `已启动「${displayName}」`,
      });
      await configStore.refreshConfig({ force: true });
    } catch (err: unknown) {
      toast.push({
        tone: "error",
        title: "启动脚本失败",
        description: describeError(err, "无法启动脚本"),
      });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleStop = async () => {
    if (busy || deleting) return;
    setBusy(true);
    try {
      const response = isServiceRunning
        ? await stopProcessWebService(process.id)
        : await stopProcess(process.id);
      if (!response || response.success === false || response.error) {
        toast.push({
          tone: "error",
          title: isServiceRunning ? "停止 Web 服务失败" : "停止脚本失败",
          description:
            response?.error ||
            response?.message ||
            (isServiceRunning ? "无法停止 Web 服务" : "无法停止脚本"),
        });
        return;
      }
      toast.push({
        tone: "success",
        title: isServiceRunning ? "已停止 Web 服务" : "已请求停止脚本",
        description:
          response.message ||
          (isServiceRunning
            ? `已停止「${displayName}」Web 服务`
            : `正在停止「${displayName}」`),
      });
      await configStore.refreshConfig({ force: true });
    } catch (err: unknown) {
      toast.push({
        tone: "error",
        title: isServiceRunning ? "停止 Web 服务失败" : "停止脚本失败",
        description: describeError(
          err,
          isServiceRunning ? "无法停止 Web 服务" : "无法停止脚本"
        ),
      });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleLaunchGui = async () => {
    if (busy || deleting) return;
    setBusy(true);
    try {
      // AGENTS.md §2: client launch invokes native entry with args="".
      const response = await launchProcessGui(process.id);
      if (!response || response.success === false || response.error) {
        toast.push({
          tone: "error",
          title: "启动客户端失败",
          description: response?.error || response?.message || "无法启动原版 GUI",
        });
        return;
      }
      toast.push({
        tone: "success",
        title: "已启动脚本客户端",
        description: response.message || `已无参启动「${displayName}」原版 GUI`,
      });
      await configStore.refreshConfig({ force: true });
    } catch (err: unknown) {
      toast.push({
        tone: "error",
        title: "启动客户端失败",
        description: describeError(err, "无法启动原版 GUI"),
      });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (controlsDisabled) return;
    const needConfirm = settings.confirm_before_delete !== false;
    if (needConfirm) {
      const confirmed = await confirm({
        title: "删除流程？",
        description: `确定删除流程「${displayName}」吗？此操作不可撤销，不会删除磁盘上的工具本体文件。`,
        details: [
          `流程 ID：${process.id}`,
          `所属工具：${tool.name || tool.id}`,
          `工具目录：${rootDir || "未绑定"}`,
          `关联游戏：${effectiveGame?.name ?? "未分类"}`,
        ],
        confirmLabel: "删除流程",
        tone: "danger",
      });
      if (!confirmed) return;
    }

    setDeleting(true);
    try {
      const response = await deleteProcess(process.id);
      if (!response || response.success === false || response.error) {
        toast.push({
          tone: "error",
          title: "删除流程失败",
          description: response?.error || "无法删除流程",
        });
        return;
      }
      await configStore.refreshAll({ force: true });
      toast.push({
        tone: "success",
        title: "流程已删除",
        description: `已删除「${displayName}」`,
      });
      onDeleted();
    } catch (err: unknown) {
      const isConflict = err instanceof ApiError && err.status === 409;
      toast.push({
        tone: "error",
        title: isConflict ? "无法删除：流程正在运行" : "删除流程失败",
        description: isConflict
          ? err.message || "该流程正在运行中，请先停止后再删除"
          : describeError(err, "无法删除流程"),
      });
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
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

  const gameDefaultPolicy: ProcessControlPolicy =
    normalizePolicy(effectiveGame?.process_policy) ?? "standard";
  const policyOverrideActive =
    Boolean((draft.process_policy_override ?? "").trim()) ||
    draft.policy_custom_config_override != null;
  const effectivePolicy: ProcessControlPolicy = policyOverrideActive
    ? normalizePolicy(draft.process_policy_override) ?? gameDefaultPolicy
    : gameDefaultPolicy;

  const handlePolicyModeChange = (mode: OverrideChoice) => {
    if (mode === "inherit") {
      if (!policyOverrideActive) return;
      updateDraft(
        {
          process_policy_override: null,
          policy_custom_config_override: null,
        },
        true
      );
      return;
    }
    if (policyOverrideActive) return;
    const nextPolicy = gameDefaultPolicy;
    commitDraft(
      (prev) => ({
        ...prev,
        process_policy_override: nextPolicy,
        ...(nextPolicy === "custom"
          ? {
              policy_custom_config_override: {
                ...(effectiveGame?.policy_custom_config ?? {}),
              },
            }
          : {}),
      }),
      true
    );
  };

  // Unified ProcessPolicyPanel update: preset + custom config saved atomically.
  const handleProcessPolicyChange = (
    nextPolicy: ProcessControlPolicy,
    nextCustomConfig: Record<string, unknown>
  ) => {
    commitDraft((prev) => ({
      ...prev,
      process_policy_override: nextPolicy,
      policy_custom_config_override: nextCustomConfig,
    }));
  };

  const windowOverrideActive = draft.window_control_override != null;
  const selectedWindowControl = useMemo<WindowControlConfig>(
    () => ({
      ...createDefaultWindowControl(),
      ...(draft.window_control_override ??
        effectiveGame?.window_control ??
        {}),
    }),
    [draft.window_control_override, effectiveGame?.window_control]
  );
  const gameWindowSummary = useMemo(
    () =>
      describeWindowControl(
        effectiveGame?.window_control,
        (effectiveGame?.platform ?? "emulator") === "pc"
      ),
    [effectiveGame?.window_control, effectiveGame?.platform]
  );

  const handleWindowModeChange = (mode: OverrideChoice) => {
    if (mode === "inherit") {
      if (!windowOverrideActive) return;
      updateDraft({ window_control_override: null }, true);
      return;
    }
    if (!effectiveGame || windowOverrideActive) return;
    updateDraft(
      {
        window_control_override: {
          ...createDefaultWindowControl(),
          ...(effectiveGame.window_control ?? {}),
        },
      },
      true
    );
  };

  const statusText = isRunning
    ? isServiceRunning
      ? "Web 服务运行中"
      : "运行中"
    : siblingRunningName
      ? `同目录互斥: ${siblingRunningName} 运行中`
      : "空闲";
  const statusTone = isRunning
    ? "running"
    : siblingRunningName
      ? "warning"
      : "neutral";

  const hasNewerVersion = isNewerVersion(currentVersion, latestVersion);
  const currentVersionDisplay =
    formatVersionDisplay(currentVersion) || currentVersion;
  const latestVersionDisplay =
    formatVersionLabel(latestVersion) || latestVersion;
  const showAdapterIdChip =
    !tool.name ||
    tool.name.trim().toLowerCase() !== adapterId.trim().toLowerCase();

  const combinedSaveStatus: AutoSaveStatus =
    draftSaveStatus === "error" || sequenceSaveState.status === "error"
      ? "error"
      : draftSaveStatus === "saving" || sequenceSaveState.status === "saving"
        ? "saving"
        : draftSaveStatus === "saved" || sequenceSaveState.status === "saved"
          ? "saved"
          : "idle";
  const combinedSaveError =
    draftSaveStatus === "error"
      ? draftSaveError
      : sequenceSaveState.status === "error"
        ? sequenceSaveState.error
        : null;

  const cliArgsId = `${baseId}-cli-args`;
  const guiArgsId = `${baseId}-gui-args`;
  const emuIndexId = `${baseId}-emu-index`;
  const externalLogId = `${baseId}-external-log`;
  const cliArgsInputRef = useRef<HTMLInputElement | null>(null);

  const hasWebUrl = Boolean((tool.web_ui_url ?? "").trim());
  const showWebuiButton =
    isRunning &&
    (isServiceRunning || hasWebUrl || resolvedAdapter?.web_enabled === true);

  const openWebui = () => {
    if (onOpenWebui) {
      onOpenWebui(process.id);
    } else {
      openWebuiForTool(process.id);
    }
  };

  const startRename = () => {
    if (deleting) return;
    renameCommittedRef.current = false;
    setRenameValue(draftRef.current.name ?? "");
    setRenaming(true);
  };

  const commitRename = () => {
    if (renameCommittedRef.current) return;
    renameCommittedRef.current = true;
    const next = renameValue.trim();
    const prev = (draftRef.current.name ?? "").trim();
    if (next && next !== prev) {
      updateDraft({ name: next }, true);
    }
    setRenaming(false);
  };

  const cancelRename = () => {
    renameCommittedRef.current = true;
    setRenaming(false);
  };

  const visibleDetailSections = useMemo(
    () =>
      effectiveGame
        ? ALL_DETAIL_SECTIONS
        : ALL_DETAIL_SECTIONS.filter((item) => item.id !== "window"),
    [effectiveGame]
  );

  useEffect(() => {
    const bodyEl = bodyScrollRef.current;
    const mainEl =
      bodyEl?.closest<HTMLElement>(".gab-workspace-main") ??
      sectionRefs.current.params?.closest<HTMLElement>(".gab-workspace-main") ??
      null;

    if (bodyEl) bodyEl.scrollTop = 0;
    if (mainEl) mainEl.scrollTop = 0;

    const containers: HTMLElement[] = [];
    if (bodyEl) containers.push(bodyEl);
    if (mainEl && mainEl !== bodyEl) containers.push(mainEl);
    if (containers.length === 0) return;

    let rafId: number | null = null;
    let activeContainer: HTMLElement | null = null;

    const evaluateActive = () => {
      rafId = null;
      const container = activeContainer;
      if (!container) return;
      if (performance.now() < scrollSpyLockUntilRef.current) return;

      const lastSection =
        visibleDetailSections[visibleDetailSections.length - 1]?.id ?? "policy";
      const nearBottom =
        container.scrollHeight > container.clientHeight + 24 &&
        container.scrollTop + container.clientHeight >=
          container.scrollHeight - 24;
      if (nearBottom) {
        setActiveSection(lastSection);
        return;
      }

      const containerTop = container.getBoundingClientRect().top;
      const isDedicatedBody = container === bodyEl;
      const threshold = containerTop + (isDedicatedBody ? 48 : 120);
      let current: DetailSection = "params";
      for (const item of visibleDetailSections) {
        const el = sectionRefs.current[item.id];
        if (!el) continue;
        if (el.getBoundingClientRect().top <= threshold) {
          current = item.id;
        }
      }
      setActiveSection((prev) => (prev === current ? prev : current));
    };

    const handleScroll = (event: Event) => {
      activeContainer = event.currentTarget as HTMLElement;
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(evaluateActive);
    };

    for (const container of containers) {
      container.addEventListener("scroll", handleScroll, { passive: true });
    }
    return () => {
      for (const container of containers) {
        container.removeEventListener("scroll", handleScroll);
      }
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [process.id, visibleDetailSections]);

  useEffect(() => {
    return () => {
      if (arriveTimerRef.current !== null) {
        window.clearTimeout(arriveTimerRef.current);
      }
    };
  }, []);

  const handleSelectSection = useCallback((id: string) => {
    const sectionId = id as DetailSection;
    setActiveSection(sectionId);
    setArrivedSection(sectionId);
    if (arriveTimerRef.current !== null) {
      window.clearTimeout(arriveTimerRef.current);
    }
    arriveTimerRef.current = window.setTimeout(() => {
      setArrivedSection(null);
    }, 680);

    const target = sectionRefs.current[sectionId];
    if (!target) return;

    const reduced =
      typeof window !== "undefined" &&
      (document.documentElement.getAttribute("data-optical-reduced") ===
        "true" ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

    scrollSpyLockUntilRef.current = performance.now() + (reduced ? 120 : 580);

    const bodyEl = bodyScrollRef.current;
    const useDedicatedBody =
      bodyEl !== null &&
      bodyEl.scrollHeight > bodyEl.clientHeight + 2 &&
      typeof window !== "undefined" &&
      window.getComputedStyle(bodyEl).overflowY !== "visible";
    const container = useDedicatedBody
      ? bodyEl
      : target.closest<HTMLElement>(".gab-workspace-main");

    if (container && typeof container.scrollTo === "function") {
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const topClearance = useDedicatedBody ? 8 : 64;
      const nextTop = Math.max(
        0,
        container.scrollTop +
          (targetRect.top - containerRect.top) -
          topClearance
      );
      container.scrollTo({
        top: nextTop,
        behavior: reduced ? "auto" : "smooth",
      });
    } else if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({
        behavior: reduced ? "auto" : "smooth",
        block: "start",
      });
    }
  }, []);

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
      data-testid="process-detail-view"
      data-process-detail-scroll-lock="true"
    >
      <header
        className="shrink-0 cursor-pointer rounded-opt-lg px-2 py-1.5 transition-colors hover:bg-surface-1/50"
        title="点击返回脚本库"
        onClick={(event) => {
          if (renaming) return;
          const target = event.target as HTMLElement | null;
          if (
            target?.closest(
              "button, input, textarea, select, a, [role='button']"
            )
          ) {
            return;
          }
          onBack();
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <GabButton
              size="lg"
              variant="ghost"
              iconOnly
              onClick={onBack}
              title="返回脚本库"
              aria-label="返回脚本库"
              className="h-10 w-10 shrink-0"
            >
              <ArrowLeft
                className="h-5 w-5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </GabButton>

            <div
              ref={heroRef}
              data-hero-morph="true"
              className="flex min-w-0 flex-1 items-center gap-3"
            >
              <ToolAvatar tool={tool} size={40} revision={iconRevision} />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex min-h-7 flex-wrap items-center gap-2">
                  {renaming ? (
                    <OpticalInput
                      ref={renameInputRef}
                      type="text"
                      value={renameValue}
                      disabled={deleting}
                      spellCheck={false}
                      autoComplete="off"
                      aria-label="流程名称"
                      size="sm"
                      wrapperClassName="w-56 shrink-0"
                      className="font-medium"
                      onChange={(event) => setRenameValue(event.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          commitRename();
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          cancelRename();
                        }
                      }}
                    />
                  ) : (
                    <>
                      <h2 className="gab-type-section min-w-0 truncate text-ink-primary">
                        {displayName}
                      </h2>
                      <GabButton
                        size="sm"
                        variant="ghost"
                        iconOnly
                        onClick={startRename}
                        disabled={deleting}
                        title="重命名流程"
                        aria-label="重命名流程"
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </GabButton>
                    </>
                  )}
                  <GabBadge tone={statusTone} size="sm" dot>
                    {statusText}
                  </GabBadge>
                </div>
                <p className="gab-type-code flex flex-wrap items-center gap-x-2 gap-y-0.5 text-ink-secondary">
                  {tool.name ? (
                    <span
                      className="min-w-0 truncate font-sans font-medium text-ink-primary"
                      title={`所属工具：${tool.name}（适配器：${adapterId}）`}
                    >
                      {tool.name}
                    </span>
                  ) : null}
                  {showAdapterIdChip ? (
                    <>
                      {tool.name ? (
                        <span className="text-ink-subtle" aria-hidden="true">
                          ·
                        </span>
                      ) : null}
                      {onOpenAdapterEditor ? (
                        <button
                          type="button"
                          onClick={() => onOpenAdapterEditor(adapterId)}
                          title="查看或编辑适配器契约"
                          className="gab-focus-text cursor-pointer"
                        >
                          {adapterId}
                        </button>
                      ) : (
                        <span>{adapterId}</span>
                      )}
                    </>
                  ) : null}
                  <span className="text-ink-subtle" aria-hidden="true">
                    ·
                  </span>
                  <span
                    className="optical-tabular"
                    title={
                      currentVersion !== currentVersionDisplay
                        ? `本地版本：${currentVersion}`
                        : undefined
                    }
                  >
                    {currentVersionDisplay}
                  </span>
                  {hasNewerVersion ? (
                    <span
                      className="optical-tabular text-status-warning"
                      title={`检测到新版本 ${latestVersionDisplay}`}
                    >
                      → {latestVersionDisplay}
                    </span>
                  ) : null}
                  {rootDir ? (
                    <>
                      <span className="text-ink-subtle" aria-hidden="true">
                        ·
                      </span>
                      <span
                        className="min-w-0 truncate text-ink-muted"
                        title={rootDir}
                      >
                        {rootDir}
                      </span>
                    </>
                  ) : null}
                </p>
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1">
            <AutoSaveStatusIndicator
              status={combinedSaveStatus}
              errorMessage={combinedSaveError}
              className="mr-1"
            />
            <GabButton
              size="lg"
              variant={isRunning ? "danger" : "ghost"}
              iconOnly
              className="h-10 w-10"
              onClick={() => void (isRunning ? handleStop() : handleRun())}
              disabled={
                isRunning
                  ? controlsDisabled
                  : controlsDisabled || Boolean(siblingRunningName)
              }
              title={
                isRunning
                  ? isServiceRunning
                    ? "停止服务"
                    : "停止运行"
                  : "立即运行"
              }
              aria-label={
                isRunning
                  ? isServiceRunning
                    ? "停止服务"
                    : "停止运行"
                  : "立即运行"
              }
            >
              {isRunning ? (
                <Square
                  className="h-5 w-5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ) : (
                <Play
                  className="h-5 w-5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              )}
            </GabButton>

            {showWebuiButton ? (
              <GabButton
                size="lg"
                variant="ghost"
                iconOnly
                className="h-10 w-10"
                onClick={openWebui}
                title="打开 WebUI 接管面板"
                aria-label="WebUI"
              >
                <Globe
                  className="h-5 w-5"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              </GabButton>
            ) : null}

            <GabButton
              size="lg"
              variant="ghost"
              iconOnly
              className="h-10 w-10"
              onClick={() => void handleLaunchGui()}
              disabled={controlsDisabled}
              title="无参启动原版 GUI 客户端"
              aria-label="原版 GUI"
            >
              <Monitor
                className="h-5 w-5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </GabButton>

            <GabButton
              size="lg"
              variant="ghost"
              iconOnly
              className="h-10 w-10"
              onClick={onOpenToolSettings}
              disabled={controlsDisabled}
              title="工具设置"
              aria-label="工具设置"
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
              onClick={() => void handleDelete()}
              disabled={controlsDisabled}
              title={deleting ? "删除中…" : "删除流程"}
              aria-label={deleting ? "删除中…" : "删除流程"}
              className="h-10 w-10 hover:text-status-danger"
            >
              <Trash2
                className="h-5 w-5"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            </GabButton>
          </div>
        </div>
      </header>

      <div
        key={`body-${process.id}`}
        data-slide-dir={bodySliding ? "forward" : undefined}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && bodySliding) {
            setBodySliding(false);
          }
        }}
        className={
          bodySliding
            ? "optical-slide-pane flex min-h-0 flex-1 flex-col gap-5 md:flex-row md:items-stretch md:gap-7"
            : "flex min-h-0 flex-1 flex-col gap-5 md:flex-row md:items-stretch md:gap-7"
        }
      >
        <aside className="gab-scroll-thin shrink-0 md:w-44 md:overflow-y-auto md:pb-6 xl:w-48">
          <VerticalAnchorNav
            items={visibleDetailSections}
            activeId={activeSection}
            onSelect={handleSelectSection}
            ariaLabel="流程配置分区"
          />
        </aside>

        <div className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden">
          <div
            ref={bodyScrollRef}
            data-testid="process-detail-scroll-body"
            className="optical-section-scope gab-scroll-thin gab-scroll-stable min-h-0 min-w-0 flex-1 space-y-9 pb-10 md:overflow-y-auto md:pr-2"
          >
          {/* 01 / 启动与运行参数 */}
          <div
            ref={(node) => {
              sectionRefs.current.params = node;
            }}
            id={`process-sec-params-${process.id}`}
            data-waterfall-section="params"
            data-arrived={arrivedSection === "params" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <SectionGroup
              indexed
              title="启动与运行参数"
              bodyClassName="space-y-4"
            >
              <div className="space-y-4">
                <InlinePairGrid>
                  <Field
                    label="运行方式"
                    layout="inline"
                    labelClassName="sm:w-24 whitespace-nowrap"
                  >
                    <OpticalSelect<ExecutionModeOverride>
                      options={executionModeOptions}
                      value={draft.execution_mode_override ?? ""}
                      onChange={(nextMode) =>
                        updateDraft({ execution_mode_override: nextMode })
                      }
                      ariaLabel="运行方式"
                      disabled={deleting}
                      size="md"
                      className="w-full"
                      triggerClassName="w-full"
                    />
                  </Field>

                  <Field
                    label="窗口启动参数"
                    htmlFor={guiArgsId}
                    layout="inline"
                    labelClassName="sm:w-24 whitespace-nowrap"
                    className={
                      effectiveMode === "gui_observe" ? "" : "opacity-80"
                    }
                  >
                    <OpticalInput
                      id={guiArgsId}
                      type="text"
                      value={draft.gui_args ?? ""}
                      disabled={deleting}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="仅窗口模式使用，通常留空"
                      onChange={(event) =>
                        updateDraft({ gui_args: event.target.value })
                      }
                      className="font-mono"
                    />
                  </Field>

                  <div className="space-y-2 md:col-span-2">
                    <Field
                      label="命令行参数"
                      htmlFor={cliArgsId}
                      layout="inline"
                      labelClassName="sm:w-24 whitespace-nowrap"
                    >
                      <div className="flex items-center gap-2">
                        <CliArgsCombobox
                          id={cliArgsId}
                          inputRef={cliArgsInputRef}
                          value={draft.cli_args ?? ""}
                          disabled={deleting}
                          placeholder="留空或填写脚本命令行参数"
                          presets={cliPresets}
                          options={cliOptions}
                          recommendedArg={recommendedCliArg}
                          onSelectRecommended={(args) => {
                            const cleaned = args.trim();
                            if (!cleaned) return;
                            updateDraft({ cli_args: cleaned }, true);
                            toast.push({
                              tone: "success",
                              title: "已填入实例推荐命令行参数",
                              description: cleaned,
                            });
                          }}
                          isDiagnosticOption={isDiagnosticCliOption}
                          resolveAliases={resolveCliAliases}
                          hasOption={hasCliOption}
                          resolveDisplay={resolveCliDisplay}
                          formatTooltip={formatCliOptionTooltip}
                          computePresetPreview={(currentRaw, presetArgs) =>
                            applyCliPresetPreservingValues(
                              currentRaw,
                              presetArgs,
                              cliOptions
                            )
                          }
                          onChange={(next) => updateDraft({ cli_args: next })}
                          onToggleOption={(option) => {
                            const aliases = resolveCliAliases(option);
                            const result = toggleCliOption(
                              draft.cli_args ?? "",
                              aliases,
                              Boolean(option.takes_value),
                              (draft.config_instance_id ?? "").trim()
                            );
                            updateDraft({ cli_args: result.next });
                            if (result.addedNeedsValue) {
                              const input = cliArgsInputRef.current;
                              if (input) {
                                window.requestAnimationFrame(() => {
                                  input.focus();
                                  const len = input.value.length;
                                  input.setSelectionRange(len, len);
                                });
                              }
                            }
                          }}
                          onSelectPreset={(preset, label) => {
                            const { next, preserved } =
                              applyCliPresetPreservingValues(
                                draft.cli_args ?? "",
                                preset.args ?? "",
                                cliOptions
                              );
                            updateDraft({ cli_args: next });
                            if (preserved.length > 0) {
                              toast.push({
                                tone: "info",
                                title: `已应用预设「${label}」`,
                                description: `已自动保留现有实例参数：${preserved.join(" ")}`,
                              });
                            }
                          }}
                        />
                        <GabButton
                          size="md"
                          variant="secondary"
                          title="扫描脚本支持的参数列表，不会修改当前输入内容"
                          onClick={() => void handleInspectCli()}
                          disabled={cliLoading || deleting}
                          aria-busy={cliLoading || undefined}
                        >
                          {cliLoading ? (
                            <Loader2
                              className="h-3.5 w-3.5 animate-spin"
                              aria-hidden="true"
                            />
                          ) : (
                            <RefreshCw
                              className="h-3.5 w-3.5"
                              aria-hidden="true"
                            />
                          )}
                          刷新参数表
                        </GabButton>
                      </div>
                    </Field>

                    {effectiveArgsPreview.trim() !==
                    (draft.cli_args ?? "").trim() ? (
                      <p className="break-all font-mono text-[11px] leading-4 text-ink-muted">
                        生效参数:{" "}
                        <span className="text-ink-secondary">
                          {effectiveArgsPreview}
                        </span>
                      </p>
                    ) : null}
                  </div>
                </InlinePairGrid>
              </div>

              <InlinePairGrid>
                {effectiveGame?.platform === "emulator" ? (
                  <Field
                    label="模拟器实例索引覆盖"
                    htmlFor={emuIndexId}
                    layout="inline"
                    labelClassName="sm:w-32 whitespace-nowrap"
                  >
                    <OpticalInput
                      id={emuIndexId}
                      type="number"
                      min={0}
                      step={1}
                      value={draft.emulator_index_override ?? ""}
                      disabled={deleting}
                      placeholder="留空跟随游戏默认"
                      onChange={(event) =>
                        handleEmulatorIndexChange(event.target.value)
                      }
                      className="optical-tabular font-mono"
                    />
                  </Field>
                ) : null}
                <Field
                  label="外部日志路径"
                  htmlFor={externalLogId}
                  layout="inline"
                  labelClassName="sm:w-24 whitespace-nowrap"
                  className={
                    effectiveGame?.platform === "emulator"
                      ? ""
                      : "md:col-span-2"
                  }
                >
                  <OpticalInput
                    id={externalLogId}
                    type="text"
                    value={draft.external_log_path ?? ""}
                    disabled={deleting}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="选填，相对脚本目录（如 logs/app.log）"
                    onChange={(event) =>
                      updateDraft({ external_log_path: event.target.value })
                    }
                    className="font-mono"
                  />
                </Field>
              </InlinePairGrid>
            </SectionGroup>
          </div>

          {/* 02 / 内部任务配置 */}
          <div
            ref={(node) => {
              sectionRefs.current.tasks = node;
            }}
            id={`process-sec-tasks-${process.id}`}
            data-waterfall-section="tasks"
            data-arrived={arrivedSection === "tasks" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <ProcessTaskConfigSection
              tool={draftResolved}
              adapter={resolvedAdapter}
              currentCliArgs={draft.cli_args ?? ""}
              disabled={deleting}
              onRecommendedCliChange={setRecommendedCliArg}
              onApplyCliHint={(hint) => {
                const cleaned = hint.trim();
                if (!cleaned) return;
                updateDraft({ cli_args: cleaned }, true);
                toast.push({
                  tone: "success",
                  title: "已填入推荐命令行参数",
                  description: cleaned,
                });
              }}
              onSaveStatusChange={handleSequenceSaveStatusChange}
              onSyncedTool={(updated) => {
                if (updated) {
                  const prev = draftRef.current;
                  const syncedPatch = {
                    config_override_enabled: updated.config_override_enabled,
                    config_override_mode: updated.config_override_mode,
                    config_instance_id: updated.config_instance_id,
                    config_sequence_key: updated.config_sequence_key,
                    task_overrides: updated.task_overrides,
                    blackbox_profile_files: updated.blackbox_profile_files,
                    cli_args: updated.cli_args ?? prev.cli_args,
                    gui_args: updated.gui_args ?? prev.gui_args,
                  };
                  lastSavedRef.current = {
                    ...lastSavedRef.current,
                    ...syncedPatch,
                  };
                  applyDraft({
                    ...prev,
                    ...syncedPatch,
                  });
                }
              }}
            />
          </div>

          {/* 03 / 监控与自愈 (Watchdog) */}
          <div
            ref={(node) => {
              sectionRefs.current.watchdog = node;
            }}
            id={`process-sec-watchdog-${process.id}`}
            data-waterfall-section="watchdog"
            data-arrived={arrivedSection === "watchdog" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <SectionGroup
              indexed
              title="监控与自愈 (Watchdog)"
              divider
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  <GabButton
                    size="sm"
                    variant="ghost"
                    disabled={deleting || isWatchdogDefaultConfig(mergedWatchdog)}
                    title="将 Watchdog 参数恢复为通用默认值"
                    onClick={() => {
                      updateDraft(
                        {
                          watchdog: {
                            ...createDefaultWatchdog(),
                            enabled: mergedWatchdog.enabled,
                          },
                        },
                        true
                      );
                      toast.push({
                        tone: "success",
                        title: "已恢复 Watchdog 默认设置",
                        description: "监控采集、超时判定与异常响应参数已还原为通用默认值",
                      });
                    }}
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    恢复默认
                  </GabButton>
                  <OpticalToggle
                    checked={mergedWatchdog.enabled}
                    disabled={deleting}
                    ariaLabel="看门狗监控"
                    onChange={(checked) =>
                      updateDraft({
                        watchdog: { ...mergedWatchdog, enabled: checked },
                      })
                    }
                  />
                </div>
              }
            >
              <ToolWatchdogSection
                toolId={process.id}
                value={mergedWatchdog}
                externalLogPath={draft.external_log_path}
                disabled={deleting}
                onChange={(nextWatchdog) =>
                  updateDraft({ watchdog: nextWatchdog })
                }
              />
            </SectionGroup>
          </div>

          {/* 04 / 启停策略 */}
          <div
            ref={(node) => {
              sectionRefs.current.policy = node;
            }}
            id={`process-sec-policy-${process.id}`}
            data-waterfall-section="policy"
            data-arrived={arrivedSection === "policy" ? "true" : undefined}
            className="gab-waterfall-section scroll-mt-2"
          >
            <PolicySectionBlock
              title="启停策略"
              platform={effectiveGame?.platform ?? "emulator"}
              fallbackProcessNames={effectiveGame?.game_process_names ?? []}
              disabled={deleting}
              policy={effectivePolicy}
              customConfig={draft.policy_custom_config_override}
              onPolicyChange={handleProcessPolicyChange}
              policyAriaLabel="流程管控策略"
              headerActions={
                <div className="inline-flex items-center gap-2">
                  <span className="gab-type-desc text-ink-muted">独立覆写</span>
                  <OpticalToggle
                    checked={policyOverrideActive}
                    disabled={deleting}
                    ariaLabel="流程独立覆写启停策略"
                    onChange={(checked) =>
                      handlePolicyModeChange(checked ? "override" : "inherit")
                    }
                  />
                </div>
              }
              inheritedSummary={
                !policyOverrideActive ? (
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1 text-xs">
                    <span className="text-ink-muted">
                      游戏默认策略：
                      <span className="font-medium text-ink-primary">
                        {getProcessPolicyLabel(gameDefaultPolicy)}
                      </span>
                    </span>
                    <span className="gab-type-meta text-ink-secondary">
                      {POLICY_PRESET_SUMMARY[gameDefaultPolicy]}
                    </span>
                  </div>
                ) : undefined
              }
            />
          </div>

          {/* 05 / 窗口控制 */}
          {effectiveGame ? (
            <div
              ref={(node) => {
                sectionRefs.current.window = node;
              }}
              id={`process-sec-window-${process.id}`}
              data-waterfall-section="window"
              data-arrived={arrivedSection === "window" ? "true" : undefined}
              className="gab-waterfall-section scroll-mt-2"
            >
              <WindowSectionBlock
                title="窗口控制"
                platform={effectiveGame.platform ?? "emulator"}
                fallbackProcessNames={effectiveGame.game_process_names ?? []}
                disabled={deleting}
                windowControl={selectedWindowControl}
                onWindowControlChange={(nextWin) =>
                  updateDraft({ window_control_override: nextWin })
                }
                headerActions={
                  <div className="inline-flex items-center gap-2">
                    <span className="gab-type-desc text-ink-muted">
                      独立覆写
                    </span>
                    <OpticalToggle
                      checked={windowOverrideActive}
                      disabled={deleting}
                      ariaLabel="流程独立覆写窗口控制"
                      onChange={(checked) =>
                        handleWindowModeChange(checked ? "override" : "inherit")
                      }
                    />
                  </div>
                }
                inheritedSummary={
                  !windowOverrideActive ? (
                    <p className="py-1 text-xs leading-5 text-ink-secondary">
                      游戏默认窗口策略：{gameWindowSummary}
                    </p>
                  ) : undefined
                }
                windowActive={windowOverrideActive}
                gameName={effectiveGame.name}
                execPath={effectiveGame.game_exec_path}
                emulatorDir={effectiveGame.emulator_dir}
                emulatorIndex={
                  draft.emulator_index_override ??
                  effectiveGame.emulator_index ??
                  0
                }
              />
            </div>
          ) : null}
          </div>
          <ScrollEdgeFade
            targetRef={bodyScrollRef}
            topHeight={24}
            bottomHeight={36}
          />
        </div>
      </div>
    </div>
  );
}

export default ProcessDetailView;
