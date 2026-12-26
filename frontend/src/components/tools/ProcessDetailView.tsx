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
  Copy,
  Globe,
  GripVertical,
  Loader2,
  Monitor,
  Pencil,
  Play,
  RefreshCw,
  Settings2,
  ShieldAlert,
  Square,
  Trash2,
} from "lucide-react";
import {
  ApiError,
  deleteTool,
  deleteToolBlackboxProfile,
  getToolConfigFile,
  getToolConfigSchema,
  getToolConfigSnapshots,
  launchToolGui,
  restoreToolConfigSnapshot,
  runTool,
  saveTool,
  saveToolBlackboxProfile,
  saveToolPresetSequence,
  stopToolTask,
  stopToolWebService,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  CliInspectOption,
  CliInspectResult,
  ConfigSchemaBlackboxStatus,
  ConfigSchemaSlot,
  ConfigSchemaTask,
  ConfigSnapshotItem,
  ExecutionModeOverride,
  GameEntry,
  ProcessControlPolicy,
  RunningToolSnapshot,
  TaskOverrideItem,
  ToolCliPreset,
  ToolConfig,
  ToolConfigFileResponse,
  ToolConfigSchemaData,
  WindowControlConfig,
} from "../../api/types.js";
import {
  inspectToolCliCached,
  resolveToolEffectiveArgs,
} from "../../lib/cliCache.js";
import { useAutoSave } from "../../hooks/useAutoSave.js";
import { ToolAvatar } from "../../lib/icons.js";
import {
  OpticalScrollArea,
  OpticalSelect,
  OpticalSlideView,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import {
  configStore,
  openWebuiForTool,
  useAdapters,
  useConfigSelector,
  useSettings,
} from "../../store/index.js";
import {
  SortableList,
  type SortableListItemControls,
} from "../common/SortableList.js";
import { DrawerShell, useConfirm, useToast } from "../overlay/index.js";
import {
  describeError,
  Field,
  OpticalCheckbox,
  OpticalToggle,
  SectionGroup,
} from "../ui/FormPrimitives.js";
import { GabBadge, GabButton, GabTabs, OpticalInput, OpticalTextarea, type GabTabItem } from "../ui/index.js";
import {
  POLICY_PRESET_SUMMARY,
  ProcessPolicyPanel,
} from "./CustomPolicyEditor.js";
import { GameWindowPanel } from "./GameWindowPanel.js";
import { ToolWatchdogSection } from "./ToolWatchdogSection.js";
import type { ProcessHeroOriginRect } from "./ToolGroupCard.js";
import {
  EMU_LOCK_WINDOW_OPTIONS,
  EXECUTION_MODE_OPTIONS,
  WINDOW_MODE_OPTIONS,
  WINDOW_SCOPE_OPTIONS,
  createDefaultWatchdog,
  createDefaultWindowControl,
  getExecutionModeLabel,
  getProcessPolicyLabel,
  normalizeDirPath,
} from "./toolsConstants.js";

type AdapterSummary = AdapterSummaryItem;

export interface ProcessDetailViewProps {
  tool: ToolConfig;
  toolName?: string;
  heroOriginRect?: ProcessHeroOriginRect | null;
  game: GameEntry | null;
  games: GameEntry[];
  adapter?: AdapterSummary | null;
  allTools: ToolConfig[];
  runningTools: Record<string, RunningToolSnapshot>;
  onBack: () => void;
  onOpenToolSettings: () => void;
  onOpenWebui?: (toolId: string) => void;
  onOpenAdapterEditor?: (adapterId: string) => void;
  onDeleted: () => void;
  onGameChanged?: (newGameId: string) => void;
}

type DetailTab = "params" | "tasks" | "watchdog" | "policy";
type OverrideChoice = "inherit" | "override";
type OverrideMode = "disk" | "sequence" | "blackbox";

const DETAIL_TABS: readonly { id: DetailTab; label: string }[] = [
  { id: "params", label: "启动与运行参数" },
  { id: "tasks", label: "内部任务配置" },
  { id: "watchdog", label: "监控与自愈 (Watchdog)" },
  { id: "policy", label: "启停与窗口策略" },
];

const DETAIL_TAB_ORDER: readonly DetailTab[] = [
  "params",
  "tasks",
  "watchdog",
  "policy",
];

const OVERRIDE_MODE_OPTIONS: readonly GabTabItem[] = [
  { id: "inherit", label: "跟随游戏默认" },
  { id: "override", label: "本流程独立覆写" },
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
  const scope =
    WINDOW_SCOPE_OPTIONS.find((option) => option.value === cfg.apply_scope)
      ?.label ?? "仅任务自动拉起时";
  const mode =
    WINDOW_MODE_OPTIONS.find((option) => option.value === cfg.window_mode)
      ?.label ?? "不干预";
  if (isPc) {
    const resolution =
      cfg.target_width > 0 && cfg.target_height > 0
        ? `${cfg.target_width} × ${cfg.target_height}`
        : "不限制分辨率";
    return `${scope} · ${mode} · ${resolution} · ${
      cfg.win32_enforce ? "Win32 强制校准" : "Win32 校准关闭"
    }`;
  }
  const resolution =
    cfg.emu_sync_resolution &&
    cfg.emu_android_width > 0 &&
    cfg.emu_android_height > 0
      ? `${cfg.emu_android_width} × ${cfg.emu_android_height} @ ${cfg.emu_android_dpi} DPI`
      : "不修改分辨率";
  const lock =
    EMU_LOCK_WINDOW_OPTIONS.find(
      (option) => option.value === cfg.emu_lock_window
    )?.label ?? "不干预";
  return `${scope} · ${mode} · ${resolution} · 宿主窗口：${lock}`;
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
  const remaining = active
    ? tokens.filter(
        (token) => !aliases.some((alias) => tokenMatchesAlias(token, alias))
      )
    : [...tokens, aliases[0] ?? ""].filter(Boolean);
  return remaining.join(" ");
}

function extractBlackboxPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const item of value) {
    let path = "";
    if (typeof item === "string") {
      path = item.trim();
    } else if (item && typeof item === "object" && "rel_path" in item) {
      const rel = (item as { rel_path?: unknown }).rel_path;
      if (typeof rel === "string") path = rel.trim();
    }
    if (!path || seen.has(path)) continue;
    seen.add(path);
    paths.push(path);
  }
  return paths;
}

function parseBlackboxPaths(text: string): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const chunk of text.split(/[\r\n,;，；]+/)) {
    const trimmed = chunk.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    paths.push(trimmed);
  }
  return paths;
}

function resolveToolExecutionMode(tool: ToolConfig): string {
  const override = (tool.execution_mode_override ?? "").trim().toLowerCase();
  if (
    override === "cli" ||
    override === "config_driven" ||
    override === "gui_observe"
  ) {
    return override;
  }
  const effective = (tool.effective_execution_mode ?? tool.execution_mode ?? "")
    .trim()
    .toLowerCase();
  if (
    effective === "cli" ||
    effective === "config_driven" ||
    effective === "gui_observe"
  ) {
    return effective;
  }
  if ((tool.cli_args ?? "").trim()) return "cli";
  if (!(tool.cli_exec_path ?? "").trim() && (tool.gui_exec_path ?? "").trim()) {
    return "gui_observe";
  }
  return "cli";
}

function applyTaskOverrides(
  diskTasks: readonly ConfigSchemaTask[],
  saved: readonly TaskOverrideItem[]
): ConfigSchemaTask[] {
  const byId = new Map<string, ConfigSchemaTask>();
  for (const task of diskTasks) byId.set(task.id, task);

  const merged: ConfigSchemaTask[] = [];
  const seen = new Set<string>();
  for (const override of saved) {
    const id = (override.id || override.name || "").trim();
    if (!id || seen.has(id)) continue;
    const live = byId.get(id);
    if (!live) continue;
    seen.add(id);
    merged.push({ ...live, enabled: Boolean(override.enabled) });
  }
  for (const task of diskTasks) {
    if (!seen.has(task.id)) merged.push({ ...task });
  }
  return merged.map((task, index) => ({ ...task, order: index }));
}

function formatBytes(bytes: number): string {
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function blackboxStatusBadge(item: ConfigSchemaBlackboxStatus): {
  label: string;
  tone: "success" | "warning" | "danger" | "neutral";
} {
  switch (item.status) {
    case "matched":
      return { label: `已捕获 · ${formatBytes(item.size_bytes)}`, tone: "success" };
    case "modified":
      return { label: "磁盘已变更", tone: "warning" };
    case "missing":
      return { label: "磁盘文件缺失", tone: "danger" };
    case "invalid_path":
      return { label: "路径不合法", tone: "danger" };
    case "no_root":
      return { label: "未绑定根目录", tone: "neutral" };
    case "error":
      return { label: "校验异常", tone: "danger" };
    default:
      return { label: item.status || "未知状态", tone: "neutral" };
  }
}

function formatConfigFileBody(response: ToolConfigFileResponse): string {
  const raw =
    typeof response.raw_text === "string" && response.raw_text.trim().length > 0
      ? response.raw_text
      : "";
  if (raw) return raw;

  const content: unknown = response.content;
  if (content !== undefined && content !== null) {
    if (typeof content === "string") return content;
    try {
      const serialized = JSON.stringify(content, null, 2);
      if (typeof serialized === "string") return serialized;
    } catch {
      // Fall through
    }
    return String(content);
  }
  return "（空文件）";
}

function snapshotKindLabel(kind: string): string {
  if (kind === "override") return "临时覆写";
  if (kind === "manual_backup") return "手动备份";
  return kind || "快照";
}

/* ============================================================================
 * Embedded Non-Destructive Config Section (replaces dead ToolConfigModal.tsx)
 * ============================================================================ */

function resolveOverrideMode(tool: ToolConfig): OverrideMode {
  if (!tool.config_override_enabled) return "disk";
  const mode = (tool.config_override_mode ?? "sequence").trim().toLowerCase();
  return mode === "blackbox" ? "blackbox" : "sequence";
}

function ProcessTaskConfigSection({
  tool,
  adapter,
  onSyncedTool,
}: {
  tool: ToolConfig;
  adapter: AdapterSummary | null;
  onSyncedTool: (updated?: ToolConfig) => void;
}) {
  const blackboxPathsId = useId();
  const toast = useToast();
  const confirm = useConfirm();

  const toolId = tool.id;
  const [overrideMode, setOverrideMode] = useState<OverrideMode>(() =>
    resolveOverrideMode(tool)
  );
  const [modeBusy, setModeBusy] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [showCustomPaths, setShowCustomPaths] = useState(false);

  const [schemaData, setSchemaData] = useState<ToolConfigSchemaData | null>(
    null
  );
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [schemaNonce, setSchemaNonce] = useState(0);

  const [selectedInstance, setSelectedInstance] = useState("");
  const [selectedSequence, setSelectedSequence] = useState("");
  const [tasks, setTasks] = useState<ConfigSchemaTask[]>([]);
  const [diskTasks, setDiskTasks] = useState<ConfigSchemaTask[]>([]);
  const [blackboxPathsText, setBlackboxPathsText] = useState("");

  const [selectedSlotKey, setSelectedSlotKey] = useState("");
  const [fileData, setFileData] = useState<ToolConfigFileResponse | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileNonce, setFileNonce] = useState(0);

  const [snapshots, setSnapshots] = useState<ConfigSnapshotItem[]>([]);
  const [snapshotsLoading, setSnapshotsLoading] = useState(false);
  const [snapshotsError, setSnapshotsError] = useState<string | null>(null);
  const [snapshotsNonce, setSnapshotsNonce] = useState(0);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pendingOverlayRef = useRef(false);
  const preserveTasksRef = useRef(false);
  const schemaRequestSeqRef = useRef(0);
  const sequenceSaveRequestRef = useRef(0);
  const tasksRef = useRef<ConfigSchemaTask[]>([]);
  tasksRef.current = tasks;

  const buildSequencePayload = useCallback(
    (
      overrides?: Partial<{
        configOverrideEnabled: boolean;
        tasks: ConfigSchemaTask[];
        instance: string;
        sequence: string;
      }>
    ) => {
      const nextEnabled =
        overrides?.configOverrideEnabled ?? overrideMode === "sequence";
      const nextTasks = overrides?.tasks ?? tasks;
      const nextInstance = overrides?.instance ?? selectedInstance;
      const nextSequence = overrides?.sequence ?? selectedSequence;
      const cliHint = (
        schemaData?.task_sequence?.cli_instance_hint ?? ""
      ).trim();
      const backfillArgs = cliHint
        ? resolveToolExecutionMode(tool) === "gui_observe"
          ? { gui_args: cliHint }
          : { cli_args: cliHint }
        : {};
      const payloadTasks: TaskOverrideItem[] = nextTasks.map((task) => ({
        id: task.id,
        name: task.name,
        label: task.label,
        enabled: task.enabled,
      }));
      return {
        config_override_enabled: nextEnabled,
        instance_id: nextInstance,
        sequence_key: nextSequence,
        tasks: payloadTasks,
        ...backfillArgs,
      };
    },
    [
      overrideMode,
      schemaData?.task_sequence?.cli_instance_hint,
      selectedInstance,
      selectedSequence,
      tasks,
      tool,
    ]
  );

  const {
    schedule: scheduleSequenceSave,
    flush: flushSequenceSave,
    clearStatus: clearSequenceStatus,
  } = useAutoSave<ReturnType<typeof buildSequencePayload>>({
    save: async (payload) => {
      const requestId = sequenceSaveRequestRef.current + 1;
      sequenceSaveRequestRef.current = requestId;
      const response = await saveToolPresetSequence(tool.id, payload);
      if (!response.success) {
        throw new Error(response.error || "保存序列预设失败");
      }
      // Pure silent save: never force-refresh the whole config store (that
      // flashes the workspace); only patch the saved tool summary in place.
      if (requestId !== sequenceSaveRequestRef.current) return;
      if (response.tool) {
        configStore.patchToolMetadata(tool.id, response.tool);
        onSyncedTool(response.tool);
      }
    },
    debounceMs: 450,
    onRollback: () => {
      pendingOverlayRef.current = false;
      preserveTasksRef.current = false;
      setSchemaNonce((n) => n + 1);
    },
    onError: (err) => {
      const message = describeError(err, "保存序列预设失败");
      toast.push({
        tone: "error",
        title: "保存序列预设失败",
        description: message,
      });
    },
  });

  const commitTasks = useCallback(
    (
      updater: (prev: ConfigSchemaTask[]) => ConfigSchemaTask[],
      immediate = true
    ) => {
      const next = updater(tasksRef.current);
      tasksRef.current = next;
      setTasks(next);
      const payload = buildSequencePayload({ tasks: next });
      if (immediate) {
        void flushSequenceSave(payload);
      } else {
        scheduleSequenceSave(payload);
      }
    },
    [buildSequencePayload, flushSequenceSave, scheduleSequenceSave]
  );

  useEffect(() => {
    if (!toolId) return;
    const overrideModeFromTool = resolveOverrideMode(tool);

    setOverrideMode(overrideModeFromTool);
    setShowCustomPaths(false);
    setFilesOpen(false);
    setSnapshotsOpen(false);
    setSchemaData(null);
    setSchemaLoading(false);
    setSchemaError(null);
    setSelectedInstance((tool.config_instance_id ?? "").trim());
    setSelectedSequence((tool.config_sequence_key ?? "").trim());
    setTasks([]);
    setDiskTasks([]);
    setBlackboxPathsText(
      extractBlackboxPaths(tool.blackbox_profile_files).join("\n")
    );
    setSelectedSlotKey("");
    setFileData(null);
    setFileError(null);
    setFileLoading(false);
    setSnapshots([]);
    setSnapshotsError(null);
    setSnapshotsLoading(false);
    setBusy(false);
    setError(null);
    clearSequenceStatus();
    pendingOverlayRef.current = true;
    preserveTasksRef.current = false;
    // Reset only when switching tools
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolId]);

  useEffect(() => {
    setOverrideMode(resolveOverrideMode(tool));
  }, [tool.id, tool.config_override_enabled, tool.config_override_mode]);

  useEffect(() => {
    if (!toolId) return;
    const requestId = schemaRequestSeqRef.current + 1;
    schemaRequestSeqRef.current = requestId;
    setSchemaLoading(true);
    setSchemaError(null);

    getToolConfigSchema(toolId, {
      instance_id: selectedInstance,
      sequence_key: selectedSequence,
    })
      .then((response) => {
        if (requestId !== schemaRequestSeqRef.current) return;
        if (!response.success || !response.data) {
          setSchemaData(null);
          setSchemaError(response.error || "探测工具配置契约失败");
          return;
        }
        const data = response.data;
        setSchemaData(data);

        const sequence = data.task_sequence;
        const rawTasks: ConfigSchemaTask[] = Array.isArray(sequence?.tasks)
          ? sequence.tasks
          : [];
        const liveDiskTasks = rawTasks.map((task, index) => ({
          ...task,
          order: index,
        }));
        setDiskTasks(liveDiskTasks);

        const overlayPending = pendingOverlayRef.current;
        pendingOverlayRef.current = false;
        const preserveTasks = preserveTasksRef.current;
        preserveTasksRef.current = false;
        if (overlayPending) {
          const savedOverrides = tool.task_overrides ?? [];
          const overlayMode =
            (tool.config_override_mode ?? "sequence").trim().toLowerCase() !==
            "blackbox";
          const savedInstance = (tool.config_instance_id ?? "").trim();
          const useOverlay =
            Boolean(tool.config_override_enabled) &&
            overlayMode &&
            savedOverrides.length > 0 &&
            (!selectedInstance ||
              !savedInstance ||
              savedInstance === selectedInstance);
          setTasks(
            useOverlay
              ? applyTaskOverrides(liveDiskTasks, savedOverrides)
              : liveDiskTasks
          );
        } else if (!preserveTasks) {
          setTasks(liveDiskTasks);
        }

        let syncedSelector = false;
        if (!selectedInstance && sequence?.instance_id) {
          setSelectedInstance(sequence.instance_id);
          syncedSelector = true;
        }
        if (!selectedSequence && sequence?.sequence_key) {
          setSelectedSequence(sequence.sequence_key);
          syncedSelector = true;
        }
        if (syncedSelector) preserveTasksRef.current = true;

        const slots = data.config_files ?? [];
        setSelectedSlotKey((prev) => {
          if (prev && slots.some((slot) => slot.key === prev)) return prev;
          const first = slots.find((slot) => slot.exists) ?? slots[0];
          return first ? first.key : "";
        });
      })
      .catch((err: unknown) => {
        if (requestId !== schemaRequestSeqRef.current) return;
        setSchemaData(null);
        setSchemaError(describeError(err, "探测工具配置契约失败"));
      })
      .finally(() => {
        if (requestId === schemaRequestSeqRef.current) {
          setSchemaLoading(false);
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolId, selectedInstance, selectedSequence, schemaNonce]);

  useEffect(() => {
    if (!toolId || !selectedSlotKey) {
      setFileData(null);
      setFileError(null);
      return;
    }
    let cancelled = false;
    setFileLoading(true);
    setFileError(null);
    getToolConfigFile(toolId, selectedSlotKey)
      .then((response) => {
        if (cancelled) return;
        if (!response.success) {
          setFileData(null);
          setFileError(response.error || "读取配置文件失败");
          return;
        }
        setFileData(response);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFileData(null);
        setFileError(describeError(err, "读取配置文件失败"));
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [toolId, selectedSlotKey, fileNonce]);

  useEffect(() => {
    if (!toolId) return;
    let cancelled = false;
    setSnapshotsLoading(true);
    setSnapshotsError(null);
    getToolConfigSnapshots(toolId)
      .then((response) => {
        if (cancelled) return;
        setSnapshots(
          Array.isArray(response.snapshots) ? response.snapshots : []
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setSnapshotsError(describeError(err, "读取配置快照失败"));
      })
      .finally(() => {
        if (!cancelled) setSnapshotsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [toolId, snapshotsNonce]);

  const instances = useMemo(
    () => schemaData?.task_sequence?.instances ?? [],
    [schemaData]
  );
  const availableSequences = useMemo(
    () => schemaData?.task_sequence?.available_sequences ?? [],
    [schemaData]
  );
  const configSlots = useMemo<readonly ConfigSchemaSlot[]>(
    () => schemaData?.config_files ?? [],
    [schemaData]
  );
  const blackboxStatus = useMemo(
    () => schemaData?.blackbox_status ?? [],
    [schemaData]
  );
  const diskTaskInfo = useMemo(() => {
    const map = new Map<string, { enabled: boolean; order: number }>();
    diskTasks.forEach((task, index) => {
      map.set(task.id, { enabled: Boolean(task.enabled), order: index });
    });
    return map;
  }, [diskTasks]);
  const blackboxPathList = useMemo(
    () => parseBlackboxPaths(blackboxPathsText),
    [blackboxPathsText]
  );

  const instanceOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = instances.map((instance) => ({
      value: instance.id,
      label: `${instance.label || instance.id}${
        instance.active ? " · 当前激活" : ""
      }`,
    }));
    if (
      selectedInstance &&
      !options.some((opt) => opt.value === selectedInstance)
    ) {
      options.push({ value: selectedInstance, label: selectedInstance });
    }
    return options;
  }, [instances, selectedInstance]);

  const sequenceOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = availableSequences.map((item) => ({
      value: item.key,
      label: item.label || item.key,
    }));
    if (
      selectedSequence &&
      !options.some((opt) => opt.value === selectedSequence)
    ) {
      options.push({ value: selectedSequence, label: selectedSequence });
    }
    return options;
  }, [availableSequences, selectedSequence]);

  const sequence = schemaData?.task_sequence;
  const sequenceUnsupported = Boolean(
    (adapter && adapter.has_task_sequence === false) ||
      (schemaData && (!schemaData.has_task_sequence || sequence?.supported === false))
  );
  const sequenceNotFound = Boolean(
    sequence && sequence.supported && !sequence.found
  );
  const enabledTaskCount = tasks.filter((task) => task.enabled).length;
  const selectedSlot =
    configSlots.find((slot) => slot.key === selectedSlotKey) ?? null;

  const overrideModeItems = useMemo<readonly GabTabItem[]>(
    () => [
      { id: "disk", label: "跟随磁盘" },
      {
        id: "sequence",
        label: "任务序列",
        disabled: modeBusy || sequenceUnsupported,
      },
      { id: "blackbox", label: "黑盒模板", disabled: modeBusy },
    ],
    [modeBusy, sequenceUnsupported]
  );

  const blackboxRows = useMemo(() => {
    const seen = new Set<string>();
    const rows: Array<{
      path: string;
      label: string;
      hasLabel: boolean;
      slot: ConfigSchemaSlot | null;
      statusItem: ConfigSchemaBlackboxStatus | null;
      selectable: boolean;
      checked: boolean;
    }> = [];
    const pushRow = (rawPath: string) => {
      const path = rawPath.trim();
      if (!path || seen.has(path)) return;
      seen.add(path);
      const slot = configSlots.find((item) => item.path === path) ?? null;
      const statusItem =
        blackboxStatus.find((item) => item.rel_path === path) ?? null;
      const label = slot?.label || path;
      rows.push({
        path,
        label,
        hasLabel: Boolean(slot?.label) && slot?.label !== path,
        slot,
        statusItem,
        selectable: !slot || slot.exists || Boolean(statusItem),
        checked: blackboxPathList.includes(path),
      });
    };
    configSlots.forEach((slot) => pushRow(slot.path));
    blackboxPathList.forEach((path) => pushRow(path));
    blackboxStatus.forEach((item) => pushRow(item.rel_path));
    return rows;
  }, [configSlots, blackboxPathList, blackboxStatus]);

  const handleModeChange = async (nextId: string) => {
    const next = nextId as OverrideMode;
    if (next === overrideMode || modeBusy) return;
    if (next === "sequence" && sequenceUnsupported) return;
    setModeBusy(true);
    setError(null);
    try {
      const response = await saveTool({
        ...tool,
        config_override_enabled: next !== "disk",
        config_override_mode:
          next === "blackbox"
            ? "blackbox"
            : next === "sequence"
              ? "sequence"
              : (tool.config_override_mode ?? "sequence"),
      });
      if (!response || response.success === false) {
        setError(response?.error || "切换配置覆写模式失败");
        setOverrideMode(resolveOverrideMode(tool));
        return;
      }
      setOverrideMode(next);
      if (next === "sequence") {
        const savedOverrides = response.tool?.task_overrides ?? [];
        if (savedOverrides.length > 0 && diskTasks.length > 0) {
          setTasks(applyTaskOverrides(diskTasks, savedOverrides));
        }
      }
      await configStore.refreshAll({ force: true });
      if (response.tool) onSyncedTool(response.tool);
    } catch (err: unknown) {
      setOverrideMode(resolveOverrideMode(tool));
      setError(describeError(err, "切换配置覆写模式失败"));
    } finally {
      setModeBusy(false);
    }
  };

  const handleToggleBlackboxSlot = (path: string) => {
    const existing = parseBlackboxPaths(blackboxPathsText);
    const next = existing.includes(path)
      ? existing.filter((item) => item !== path)
      : [...existing, path];
    setBlackboxPathsText(next.join("\n"));
    if (error) setError(null);
  };

  const handleSaveBlackbox = async () => {
    if (busy || modeBusy) return;
    const relPaths = parseBlackboxPaths(blackboxPathsText);
    if (relPaths.length === 0) {
      setShowCustomPaths(true);
      setError("请至少选择一个配置文件路径（支持换行、逗号或分号分隔）");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await saveToolBlackboxProfile(tool.id, relPaths);
      if (!response.success) {
        setError(response.error || "保存黑盒模板失败");
        return;
      }
      if (response.blackbox_status) {
        setSchemaData((prev) =>
          prev
            ? { ...prev, blackbox_status: response.blackbox_status ?? [] }
            : prev
        );
      }
      if (response.tool) {
        setOverrideMode(resolveOverrideMode(response.tool));
      }
      setBlackboxPathsText(relPaths.join("\n"));
      await configStore.refreshAll({ force: true });
      onSyncedTool(response.tool);
      toast.push({
        tone: "success",
        title: "黑盒模板已保存",
        description: `已只读采集 ${relPaths.length} 个配置文件（不改动磁盘原文件）`,
      });
    } catch (err: unknown) {
      setError(describeError(err, "保存黑盒模板失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleClearBlackbox = async () => {
    if (busy || modeBusy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await deleteToolBlackboxProfile(tool.id);
      if (!response.success) {
        setError(response.error || "清除黑盒模板失败");
        return;
      }
      setBlackboxPathsText("");
      setSchemaData((prev) => (prev ? { ...prev, blackbox_status: [] } : prev));
      if (response.tool) {
        setOverrideMode(resolveOverrideMode(response.tool));
      } else if (overrideMode === "blackbox") {
        setOverrideMode("disk");
      }
      await configStore.refreshAll({ force: true });
      onSyncedTool(response.tool);
      toast.push({
        tone: "success",
        title: "黑盒模板已清除",
        description: "本流程不再使用黑盒配置模板",
      });
    } catch (err: unknown) {
      setError(describeError(err, "清除黑盒模板失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreSnapshot = async (snapshot: ConfigSnapshotItem) => {
    if (busy) return;
    const confirmed = await confirm({
      title: "还原配置备份快照？",
      description: `确定将工具「${tool.name || tool.id}」的本地配置文件回滚至快照 ${snapshot.snapshot_id} 吗？此操作会覆写磁盘上的源配置文件。`,
      details: [
        `快照时间：${snapshot.created_at || "未知"}`,
        `备注：${snapshot.note || "无"}`,
        `涉及文件：${snapshot.files.length} 个`,
      ],
      confirmLabel: "确认还原",
      tone: "danger",
    });
    if (!confirmed) return;

    setBusy(true);
    try {
      const response = await restoreToolConfigSnapshot(
        tool.id,
        snapshot.snapshot_id
      );
      if (!response.success) {
        toast.push({
          tone: "error",
          title: "快照还原失败",
          description: response.error || "无法还原配置快照",
        });
        return;
      }
      const restored = response.restored_files ?? [];
      await configStore.refreshAll({ force: true });
      pendingOverlayRef.current = false;
      preserveTasksRef.current = false;
      setSchemaNonce((n) => n + 1);
      setFileNonce((n) => n + 1);
      setSnapshotsNonce((n) => n + 1);
      onSyncedTool();
      toast.push({
        tone: "success",
        title: "配置已回滚恢复",
        description:
          restored.length > 0
            ? `已还原 ${restored.length} 个文件：${restored.join("、")}`
            : `已还原快照 ${snapshot.snapshot_id}`,
      });
    } catch (err: unknown) {
      toast.push({
        tone: "error",
        title: "快照还原失败",
        description: describeError(err, "无法还原配置快照"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyFileContent = async () => {
    if (!fileData) return;
    const text = formatConfigFileBody(fileData);
    if (!text || text === "（空文件）") {
      toast.warning("当前配置文件为空");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.push({
        tone: "success",
        title: "已复制配置文件内容到剪贴板",
        description: fileData.path || selectedSlot?.path || undefined,
      });
    } catch {
      toast.warning("复制失败，请手动在预览框中选中复制");
    }
  };

  const renderTaskRow = (
    task: ConfigSchemaTask,
    controls: SortableListItemControls
  ) => {
    const taskLabel = task.label || task.name || task.id;
    const orderLabel = String(controls.index + 1).padStart(2, "0");
    const diskInfo = diskTaskInfo.get(task.id);
    const enabledChanged = Boolean(
      diskInfo && diskInfo.enabled !== Boolean(task.enabled)
    );
    const orderChanged = Boolean(diskInfo && diskInfo.order !== controls.index);
    const showId = Boolean(task.id) && task.id !== taskLabel;
    const dimmed = task.enabled ? "" : "opacity-65";
    const metaDot = (
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full bg-current"
        aria-hidden="true"
      />
    );
    return (
      <div className="gab-panel optical-prism prism-hover flex items-center gap-2 rounded-opt-lg px-3 py-2">
        <div className="flex shrink-0 items-center gap-0.5">
          <GabButton
            variant="ghost"
            size="sm"
            iconOnly
            {...controls.dragHandleProps}
            disabled={controls.disabled}
            title="拖拽排序"
            aria-label={`拖拽排序 任务 ${controls.index + 1}`}
            className="cursor-grab touch-none text-ink-muted active:cursor-grabbing"
          >
            <GripVertical className="h-4 w-4" aria-hidden="true" />
          </GabButton>
          <span className="gab-type-code optical-tabular w-5 shrink-0 text-center text-ink-muted">
            {orderLabel}
          </span>
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <p
            className={`min-w-0 truncate text-[13px] font-medium text-ink-primary ${dimmed}`.trim()}
            title={task.meta || taskLabel}
          >
            {taskLabel}
          </p>
          {showId ? (
            <code
              className={`gab-type-code min-w-0 shrink-0 truncate text-ink-subtle ${dimmed}`.trim()}
            >
              {task.id}
            </code>
          ) : null}
          {!diskInfo ? (
            <span
              className={`inline-flex shrink-0 items-center gap-1.5 gab-type-meta text-[var(--opt-status-warning)] ${dimmed}`.trim()}
            >
              {metaDot}
              磁盘未发现
            </span>
          ) : (
            <>
              {enabledChanged ? (
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 gab-type-meta text-[var(--opt-status-warning)] ${dimmed}`.trim()}
                >
                  {metaDot}
                  已修改
                </span>
              ) : null}
              {orderChanged ? (
                <span
                  className={`inline-flex shrink-0 items-center gap-1.5 gab-type-meta text-ink-muted ${dimmed}`.trim()}
                >
                  {metaDot}
                  顺序变更
                </span>
              ) : null}
            </>
          )}
        </div>

        <OpticalToggle
          checked={task.enabled}
          ariaLabel={`启用任务 ${taskLabel}`}
          className="ml-auto shrink-0"
          disabled={busy || schemaLoading}
          onChange={() =>
            commitTasks((prev) =>
              prev.map((item) =>
                item.id === task.id ? { ...item, enabled: !item.enabled } : item
              )
            )
          }
        />
      </div>
    );
  };

  const slotMetaText = [
    selectedSlot?.path || fileData?.path,
    (fileData?.format || selectedSlot?.format || "").toUpperCase() || null,
    selectedSlot && selectedSlot.size_bytes > 0
      ? formatBytes(selectedSlot.size_bytes)
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <GabTabs
          items={overrideModeItems}
          value={overrideMode}
          onChange={(id) => void handleModeChange(id)}
          variant="segmented"
          size="sm"
          ariaLabel="配置覆写模式"
        />
        <div className="flex shrink-0 items-center gap-1.5">
          <GabButton
            size="sm"
            variant="secondary"
            onClick={() => setFilesOpen(true)}
          >
            配置文件
          </GabButton>
          <GabButton
            size="sm"
            variant="secondary"
            onClick={() => setSnapshotsOpen(true)}
          >
            配置快照{snapshots.length > 0 ? ` ${snapshots.length}` : ""}
          </GabButton>
        </div>
      </div>

      {schemaData?.process_active ? (
        <div
          role="status"
          className="flex w-fit max-w-full items-center gap-1.5 rounded-opt-md bg-surface-1 px-2.5 py-1.5 text-xs leading-4 text-status-warning"
        >
          <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>工具进程运行中：仅可只读查看，禁止直接覆写磁盘文件</span>
        </div>
      ) : null}

      {overrideMode === "disk" ? (
        <p className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-ink-secondary">
          使用工具目录当前磁盘配置运行，不执行临时覆写。
        </p>
      ) : overrideMode === "sequence" ? (
        <div className="space-y-3">
          {schemaError ? (
            <p
              role="alert"
              className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-warning"
            >
              {schemaError}
            </p>
          ) : null}

          {!schemaLoading && !schemaError && schemaData && sequenceUnsupported ? (
            <p className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-ink-muted">
              当前适配器未声明结构化任务序列契约，可改用「黑盒模板」。
            </p>
          ) : null}

          {!schemaLoading && !schemaError && sequenceNotFound ? (
            <p
              role="status"
              className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-warning"
            >
              {sequence?.error ||
                "未在工具磁盘配置中定位到任务序列，请确认脚本根目录与适配器绑定是否正确。"}
            </p>
          ) : null}

          {instances.length > 0 || availableSequences.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {instances.length > 0 ? (
                <Field label="目标实例">
                  <OpticalSelect
                    options={instanceOptions}
                    value={selectedInstance}
                    onChange={(value) => {
                      setSelectedInstance(value);
                      if (error) setError(null);
                    }}
                    ariaLabel="选择目标实例"
                    placeholder="跟随工具默认实例"
                    disabled={busy || schemaLoading || modeBusy}
                    size="md"
                    className="w-full"
                    triggerClassName="w-full"
                  />
                </Field>
              ) : null}
              {availableSequences.length > 0 ? (
                <Field label="任务序列">
                  <OpticalSelect
                    options={sequenceOptions}
                    value={selectedSequence}
                    onChange={(value) => {
                      setSelectedSequence(value);
                      if (error) setError(null);
                    }}
                    ariaLabel="选择任务序列"
                    placeholder="跟随工具默认序列"
                    disabled={busy || schemaLoading || modeBusy}
                    size="md"
                    className="w-full"
                    triggerClassName="w-full"
                  />
                </Field>
              ) : null}
            </div>
          ) : null}

          {sequence?.source_path || sequence?.cli_instance_hint ? (
            <div className="flex flex-wrap items-center gap-2 text-[11px] leading-4 text-ink-subtle">
              {sequence?.source_path ? (
                <span
                  className="min-w-0 truncate font-mono"
                  title={sequence.source_path}
                >
                  {sequence.source_path}
                </span>
              ) : null}
              {sequence?.cli_instance_hint ? (
                <GabBadge
                  tone="neutral"
                  size="sm"
                  mono
                  title="实例启动参数回填"
                >
                  {sequence.cli_instance_hint}
                </GabBadge>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="optical-tabular min-w-0 text-xs text-ink-muted">
              已启用 {enabledTaskCount}/{tasks.length}
              {schemaLoading ? " · 探测中…" : ""}
            </span>
            <div className="flex shrink-0 items-center gap-0.5">
              <GabButton
                size="sm"
                variant="ghost"
                onClick={() =>
                  commitTasks((prev) =>
                    prev.map((task) => ({ ...task, enabled: true }))
                  )
                }
                disabled={busy || schemaLoading || tasks.length === 0}
              >
                全选
              </GabButton>
              <GabButton
                size="sm"
                variant="ghost"
                onClick={() =>
                  commitTasks((prev) =>
                    prev.map((task) => ({ ...task, enabled: false }))
                  )
                }
                disabled={busy || schemaLoading || tasks.length === 0}
              >
                全不选
              </GabButton>
              <GabButton
                size="sm"
                variant="ghost"
                onClick={() => {
                  pendingOverlayRef.current = false;
                  setError(null);
                  setSchemaNonce((n) => n + 1);
                }}
                disabled={busy || schemaLoading}
              >
                <RefreshCw
                  className={`h-3 w-3 ${schemaLoading ? "animate-spin" : ""}`}
                  aria-hidden="true"
                />
                同步磁盘
              </GabButton>
            </div>
          </div>

          <SortableList<ConfigSchemaTask>
            items={tasks}
            getKey={(t) => t.id}
            onReorder={(next) =>
              commitTasks(() =>
                next.map((task, index) => ({ ...task, order: index }))
              )
            }
            renderItem={renderTaskRow}
            ariaLabel="任务执行顺序"
            lumaFocus={false}
            className="flex flex-col gap-2"
            itemClassName="rounded-opt-md"
            allowCardDrag
            disabled={busy || schemaLoading}
            emptyState={
              <div className="gab-panel flex items-center justify-between gap-3 rounded-opt-lg px-3.5 py-3 text-left">
                <span className="gab-type-meta text-ink-muted">
                  {schemaLoading
                    ? "正在探测任务序列…"
                    : sequenceUnsupported
                      ? "当前适配器未声明任务序列契约"
                      : "未探测到可编辑的任务序列条目"}
                </span>
              </div>
            }
          />
        </div>
      ) : (
        <div className="space-y-3">
          {schemaError ? (
            <p
              role="alert"
              className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-warning"
            >
              {schemaError}
            </p>
          ) : null}

          <div className="rounded-opt-lg bg-surface-1">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-ink-secondary">
                  黑盒模板文件
                </span>
                <GabBadge tone="neutral" size="sm" mono>
                  {blackboxStatus.length}
                </GabBadge>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <GabButton
                  size="sm"
                  variant="primary"
                  onClick={() => void handleSaveBlackbox()}
                  disabled={busy || modeBusy}
                >
                  采集模板
                </GabButton>
                <GabButton
                  size="sm"
                  variant="secondary"
                  onClick={() => void handleClearBlackbox()}
                  disabled={
                    busy || modeBusy || blackboxStatus.length === 0
                  }
                >
                  清空
                </GabButton>
              </div>
            </div>

            <div
              role="list"
              aria-label="黑盒模板文件"
              className="divide-y divide-divider border-t border-divider"
            >
              {blackboxRows.length === 0 ? (
                <p className="px-3 py-3 text-xs text-ink-muted">
                  尚未声明配置槽位，可点击「自定义路径」手动填写。
                </p>
              ) : (
                blackboxRows.map((row) => {
                  const meta = row.statusItem
                    ? blackboxStatusBadge(row.statusItem)
                    : row.slot
                      ? {
                          label: row.slot.exists ? "可捕获" : "未找到",
                          tone: row.slot.exists
                            ? ("success" as const)
                            : ("neutral" as const),
                        }
                      : { label: "待采集", tone: "neutral" as const };
                  return (
                    <div
                      key={row.path}
                      role="listitem"
                      className="flex items-center gap-2.5 px-3 py-2"
                    >
                      <OpticalCheckbox
                        checked={row.checked}
                        disabled={busy || !row.selectable}
                        onChange={() => handleToggleBlackboxSlot(row.path)}
                        ariaLabel={`捕获配置文件 ${row.label}`}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-xs font-medium text-ink-primary">
                          {row.label}
                        </p>
                        {row.hasLabel ? (
                          <p className="truncate font-mono text-[11px] leading-4 text-ink-muted">
                            {row.path}
                          </p>
                        ) : null}
                      </div>
                      <GabBadge
                        tone={meta.tone}
                        size="sm"
                        className="shrink-0"
                        title={
                          row.statusItem?.captured_at
                            ? `捕获时间 ${row.statusItem.captured_at}`
                            : undefined
                        }
                      >
                        {meta.label}
                      </GabBadge>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="space-y-2">
            <GabButton
              size="sm"
              variant="ghost"
              onClick={() => setShowCustomPaths((prev) => !prev)}
              aria-expanded={showCustomPaths}
            >
              自定义路径
            </GabButton>
            {showCustomPaths ? (
              <div className="space-y-1.5">
                <label htmlFor={blackboxPathsId} className="sr-only">
                  自定义相对路径
                </label>
                <OpticalTextarea
                  id={blackboxPathsId}
                  value={blackboxPathsText}
                  onChange={(event) => {
                    setBlackboxPathsText(event.target.value);
                    if (error) setError(null);
                  }}
                  disabled={busy}
                  rows={4}
                  spellCheck={false}
                  invalid={Boolean(error)}
                  placeholder={"例如：\nconfig/settings.json\nuser/profile.yaml"}
                  className="font-mono text-xs leading-5"
                />
              </div>
            ) : null}
          </div>
        </div>
      )}

      {error ? (
        <p role="alert" className="optical-field-error text-xs leading-5">
          {error}
        </p>
      ) : null}

      <DrawerShell
        open={filesOpen}
        onClose={() => setFilesOpen(false)}
        title="配置文件"
        ariaLabel="配置文件只读预览"
      >
        <div className="space-y-3">
          {schemaError ? (
            <p
              role="alert"
              className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-warning"
            >
              {schemaError}
            </p>
          ) : null}

          {configSlots.length === 0 ? (
            <p className="rounded-opt-md bg-surface-1 px-3 py-3 text-xs leading-5 text-ink-muted">
              {schemaLoading
                ? "正在探测配置文件槽位…"
                : "当前适配器未声明可直接预览的配置文件槽位。"}
            </p>
          ) : (
            <>
              <GabTabs
                items={configSlots.map((slot) => ({
                  id: slot.key,
                  label: slot.label || slot.key,
                  badgeDot: !(slot.exists && slot.valid),
                }))}
                value={selectedSlotKey}
                onChange={(id) => {
                  setSelectedSlotKey(id);
                  if (error) setError(null);
                }}
                variant="browser"
                size="sm"
                ariaLabel="配置文件槽位"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <span
                  className="min-w-0 flex-1 truncate font-mono text-[11px] text-ink-muted"
                  title={selectedSlot?.path || fileData?.path || undefined}
                >
                  {slotMetaText || "未选择配置文件"}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <GabButton
                    size="sm"
                    variant="secondary"
                    onClick={() => setFileNonce((n) => n + 1)}
                    disabled={fileLoading || !selectedSlotKey}
                  >
                    <RefreshCw
                      className={`h-3 w-3 ${fileLoading ? "animate-spin" : ""}`}
                      aria-hidden="true"
                    />
                    刷新
                  </GabButton>
                  <GabButton
                    size="sm"
                    variant="secondary"
                    onClick={() => void handleCopyFileContent()}
                    disabled={fileLoading || !fileData}
                  >
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    复制
                  </GabButton>
                </div>
              </div>

              {selectedSlot?.error ? (
                <p className="text-xs leading-4 text-status-warning">
                  {selectedSlot.error}
                </p>
              ) : null}

              {fileLoading ? (
                <p className="rounded-opt-md bg-surface-1 px-3 py-3 text-xs text-ink-muted">
                  正在读取配置文件…
                </p>
              ) : fileError ? (
                <p
                  role="alert"
                  className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-warning"
                >
                  {fileError}
                </p>
              ) : fileData ? (
                <OpticalScrollArea
                  meltSurface="surface-1"
                  className="max-h-[420px] rounded-opt-md bg-surface-1"
                  viewportClassName="max-h-[420px]"
                >
                  <pre className="whitespace-pre-wrap break-words p-3 font-mono text-xs leading-5 text-ink-secondary">
                    {formatConfigFileBody(fileData)}
                  </pre>
                </OpticalScrollArea>
              ) : null}
            </>
          )}
        </div>
      </DrawerShell>

      <DrawerShell
        open={snapshotsOpen}
        onClose={() => setSnapshotsOpen(false)}
        title="配置快照"
        ariaLabel="配置快照列表"
        headerActions={
          <GabButton
            size="sm"
            variant="secondary"
            onClick={() => setSnapshotsNonce((n) => n + 1)}
            disabled={snapshotsLoading}
          >
            <RefreshCw
              className={`h-3 w-3 ${snapshotsLoading ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            刷新
          </GabButton>
        }
      >
        <div className="space-y-3">
          {snapshotsError ? (
            <p
              role="alert"
              className="rounded-opt-md bg-surface-1 px-3 py-2 text-xs leading-5 text-status-warning"
            >
              {snapshotsError}
            </p>
          ) : null}

          {snapshotsLoading && snapshots.length === 0 ? (
            <p className="rounded-opt-md bg-surface-1 px-3 py-3 text-xs text-ink-muted">
              正在读取配置快照…
            </p>
          ) : snapshots.length === 0 ? (
            <p className="rounded-opt-md bg-surface-1 px-3 py-3 text-xs text-ink-muted">
              暂无配置快照
            </p>
          ) : (
            <div
              className="flex flex-col gap-1.5"
              role="list"
              aria-label="配置快照列表"
            >
              {snapshots.map((snapshot) => (
                <div
                  key={snapshot.snapshot_id}
                  role="listitem"
                  className="rounded-opt-md bg-surface-1 px-3 py-2"
                >
                  <div className="flex items-center gap-2">
                    <GabBadge tone="neutral" size="sm" className="shrink-0">
                      {snapshotKindLabel(snapshot.kind)}
                    </GabBadge>
                    <span className="optical-tabular min-w-0 flex-1 truncate font-mono text-xs text-ink-secondary">
                      {snapshot.created_at || "未知时间"}
                    </span>
                    <GabBadge
                      tone="neutral"
                      size="sm"
                      mono
                      className="shrink-0"
                    >
                      {snapshot.files.length} 个文件
                    </GabBadge>
                    <GabButton
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleRestoreSnapshot(snapshot)}
                      disabled={busy}
                    >
                      还原
                    </GabButton>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] leading-4 text-ink-muted">
                    <span className="break-words">
                      {snapshot.note || "无备注"}
                    </span>
                    <span className="font-mono text-ink-subtle">
                      {snapshot.snapshot_id}
                    </span>
                  </div>
                  {snapshot.files.length > 0 ? (
                    <p className="mt-0.5 break-all font-mono text-[11px] leading-4 text-ink-subtle">
                      {snapshot.files.join(" · ")}
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </DrawerShell>
    </div>
  );
}

/* ============================================================================
 * Main ProcessDetailView — Unified Atomic Draft State
 * ============================================================================ */

export function ProcessDetailView({
  tool,
  toolName,
  heroOriginRect = null,
  game,
  games,
  adapter = null,
  allTools,
  runningTools,
  onBack,
  onOpenToolSettings,
  onOpenWebui,
  onOpenAdapterEditor,
  onDeleted,
  onGameChanged,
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
  }, [heroOriginRect, tool.id]);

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
  }, [heroOriginRect, tool.id]);

  const [draft, setDraft] = useState<ToolConfig>(() => tool);
  const draftRef = useRef<ToolConfig>(tool);
  const lastSavedRef = useRef<ToolConfig>(tool);
  const draftSaveRequestRef = useRef(0);
  const [activeTab, setActiveTab] = useState<DetailTab>("params");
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
  const [cliError, setCliError] = useState<string | null>(null);

  const prevToolIdRef = useRef(tool.id);
  const lastToolRef = useRef<ToolConfig>(tool);
  const mountedRef = useRef(true);
  const draftSaveOkRef = useRef(true);

  const applyDraft = useCallback((next: ToolConfig) => {
    draftRef.current = next;
    setDraft(next);
  }, []);

  const {
    schedule: scheduleDraftSave,
    flush: flushDraftSave,
    clearStatus: clearDraftSaveStatus,
  } = useAutoSave<ToolConfig>({
    save: async (payload) => {
      const requestId = draftSaveRequestRef.current + 1;
      draftSaveRequestRef.current = requestId;
      const response = await saveTool(payload);
      if (!response || response.success === false) {
        throw new Error(
          (response && response.error) || "无法保存流程配置"
        );
      }
      if (requestId !== draftSaveRequestRef.current) return;
      const saved: ToolConfig = response.tool ?? payload;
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
      configStore.patchToolMetadata(saved.id || tool.id, saved);
      const previousGameId = (lastToolRef.current.game_id ?? "").trim();
      const nextGameId = (saved.game_id ?? "").trim();
      if (nextGameId !== previousGameId) {
        onGameChanged?.(nextGameId);
      }
    },
    debounceMs: 450,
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
    const previousTool = lastToolRef.current;
    lastToolRef.current = tool;
    if (prevToolIdRef.current !== tool.id) {
      prevToolIdRef.current = tool.id;
      draftRef.current = tool;
      lastSavedRef.current = tool;
      setDraft(tool);
      setActiveTab("params");
      setRenaming(false);
      setCliInspect(null);
      setCliError(null);
      setCliLoading(false);
      clearDraftSaveStatus();
      return;
    }
    if (deepEqual(tool, lastSavedRef.current)) return;
    const prev = draftRef.current;
    if (deepEqual(prev, tool)) {
      lastSavedRef.current = tool;
      return;
    }
    if (deepEqual(prev, previousTool)) {
      lastSavedRef.current = tool;
      draftRef.current = tool;
      setDraft(tool);
    }
  }, [tool, clearDraftSaveStatus]);

  const isDirty = !deepEqual(draft, tool);

  const commitDraft = useCallback(
    (updater: (prev: ToolConfig) => ToolConfig, immediate = false) => {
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
    (patch: Partial<ToolConfig>, immediate = false) => {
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
      draft.adapter_id ||
      tool.adapter_id ||
      "generic"
    ).trim();
    return raw || "generic";
  }, [resolvedAdapter, draft.adapter_id, tool.adapter_id]);

  const effectiveGame = useMemo<GameEntry | null>(() => {
    const draftGameId = (draft.game_id ?? "").trim();
    const savedGameId = (tool.game_id ?? "").trim();
    if (draftGameId === savedGameId) return game;
    return games.find((item) => item.id === draftGameId) ?? null;
  }, [draft.game_id, tool.game_id, game, games]);

  const displayName = (
    draft.name ||
    tool.name ||
    tool.id ||
    "未命名流程"
  ).trim();
  const runningSnapshot = runningTools[tool.id];
  const isServiceRunning =
    String(runningSnapshot?.run_kind ?? "").toLowerCase() === "service";
  const isRunning = Boolean(runningSnapshot);

  const siblingRunningName = useMemo<string | null>(() => {
    const ownDir = normalizeDirPath(tool.root_dir);
    if (!ownDir) return null;
    const toolMap = new Map<string, ToolConfig>();
    for (const item of allTools) toolMap.set(item.id, item);
    toolMap.set(tool.id, tool);
    for (const [key, snapshot] of Object.entries(runningTools)) {
      if (String(snapshot?.run_kind ?? "").toLowerCase() === "service") {
        continue;
      }
      const snapshotToolId = snapshot?.tool_id || key;
      if (key === tool.id || snapshotToolId === tool.id) continue;
      const otherTool = toolMap.get(key) ?? toolMap.get(snapshotToolId);
      const otherDir = normalizeDirPath(otherTool?.root_dir);
      if (!otherDir || otherDir !== ownDir) continue;
      return snapshot?.tool_name || otherTool?.name || snapshotToolId;
    }
    return null;
  }, [allTools, runningTools, tool]);

  const controlsDisabled = busy || deleting;

  const mergedWatchdog = useMemo(
    () => ({ ...createDefaultWatchdog(), ...(draft.watchdog ?? {}) }),
    [draft.watchdog]
  );

  const effectiveMode = (
    draft.execution_mode_override ||
    tool.effective_execution_mode ||
    tool.execution_mode ||
    resolvedAdapter?.execution_mode ||
    ""
  ).trim();
  const executionModeLabel = getExecutionModeLabel(effectiveMode || undefined);
  const executionModeOptions: readonly OpticalSelectOption<ExecutionModeOverride>[] =
    EXECUTION_MODE_OPTIONS.map((option) => ({
      value: option.value,
      label:
        option.value === ""
          ? `跟随适配器默认（${executionModeLabel}）`
          : option.label,
    }));
  const effectiveArgsPreview = resolveToolEffectiveArgs(draft);

  const rootDir = (tool.root_dir ?? "").trim();
  const currentVersion =
    (
      draft.update?.current_version ||
      tool.update?.current_version ||
      "未知"
    ).trim() || "未知";
  const latestVersion =
    (
      draft.update?.latest_version ||
      tool.update?.latest_version ||
      "未知"
    ).trim() || "未知";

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
    if (draft.cli_presets && draft.cli_presets.length > 0) {
      return draft.cli_presets;
    }
    return adapterPresets;
  }, [cliInspect, draft.cli_presets, adapterPresets]);

  const cliOptions = useMemo<readonly CliInspectOption[]>(() => {
    const adapterIndex = new Map<string, CliInspectOption>();
    for (const item of adapterCliOptions) {
      for (const alias of resolveCliAliases(item)) {
        adapterIndex.set(alias, item);
      }
    }

    const baseList: readonly CliInspectOption[] = cliInspect
      ? [...(cliInspect.options ?? []), ...(cliInspect.subcommands ?? [])]
      : draft.cli_options && draft.cli_options.length > 0
        ? draft.cli_options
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
  }, [cliInspect, draft.cli_options, adapterCliOptions]);

  const handleInspectCli = async () => {
    if (cliLoading) return;
    setCliLoading(true);
    setCliError(null);
    try {
      const response = await inspectToolCliCached({
        toolId: tool.id,
        exec_path: (draft.cli_exec_path ?? "").trim(),
        adapter_id: (draft.adapter_id ?? "").trim() || "generic",
        root_dir: (draft.root_dir ?? "").trim(),
        force: true,
      });
      if (!mountedRef.current) return;
      if (response.success === false) {
        setCliInspect(null);
        setCliError(response.error || "探测 CLI 参数失败");
        return;
      }
      setCliInspect(response);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setCliInspect(null);
      setCliError(describeError(err, "探测 CLI 参数失败"));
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
      const response = await runTool(tool.id, {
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
        ? await stopToolWebService(tool.id)
        : await stopToolTask(tool.id);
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
      const response = await launchToolGui(tool.id);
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
          `流程 ID：${tool.id}`,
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
      const response = await deleteTool(tool.id);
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

  const heroToolTitle = (toolName ?? "").trim() || displayName;
  const hasNewerVersion =
    latestVersion !== "未知" && latestVersion !== currentVersion;
  const cliArgsId = `${baseId}-cli-args`;
  const guiArgsId = `${baseId}-gui-args`;
  const emuIndexId = `${baseId}-emu-index`;
  const externalLogId = `${baseId}-external-log`;

  const hasWebUrl = Boolean((draft.web_ui_url ?? tool.web_ui_url ?? "").trim());
  const showWebuiButton =
    isRunning &&
    (isServiceRunning || hasWebUrl || resolvedAdapter?.web_enabled === true);

  const openWebui = () => {
    if (onOpenWebui) {
      onOpenWebui(tool.id);
    } else {
      openWebuiForTool(tool.id);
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

  return (
    <div className="min-w-0 space-y-4" data-testid="process-detail-view">
      <header className="px-1 py-1.5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <GabButton
              size="sm"
              variant="ghost"
              iconOnly
              onClick={onBack}
              title="返回脚本库"
              aria-label="返回脚本库"
              className="mt-1 shrink-0"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </GabButton>

            <div
              ref={heroRef}
              data-hero-morph="true"
              className="flex min-w-0 flex-1 items-start gap-3"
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
                        {heroToolTitle}
                      </h2>
                      {displayName && displayName !== heroToolTitle ? (
                        <>
                          <span
                            className="h-3.5 w-px shrink-0 bg-divider"
                            aria-hidden="true"
                          />
                          <span className="gab-type-body min-w-0 truncate text-ink-secondary">
                            {displayName}
                          </span>
                        </>
                      ) : null}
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
                  <span className="text-ink-subtle" aria-hidden="true">
                    ·
                  </span>
                  <span className="optical-tabular">{currentVersion}</span>
                  {hasNewerVersion ? (
                    <span className="optical-tabular text-status-warning">
                      → {latestVersion}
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

          <div className="flex shrink-0 flex-wrap items-center gap-1 pt-0.5">
          <GabButton
            size="sm"
            variant={isRunning ? "danger" : "ghost"}
            iconOnly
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
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </GabButton>

          {showWebuiButton ? (
            <GabButton
              size="sm"
              variant="ghost"
              iconOnly
              onClick={openWebui}
              title="打开 WebUI 接管面板"
              aria-label="WebUI"
            >
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            </GabButton>
          ) : null}

          <GabButton
            size="sm"
            variant="ghost"
            iconOnly
            onClick={() => void handleLaunchGui()}
            disabled={controlsDisabled}
            title="无参启动原版 GUI 客户端"
            aria-label="原版 GUI"
          >
            <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
          </GabButton>

          <GabButton
            size="sm"
            variant="ghost"
            iconOnly
            onClick={onOpenToolSettings}
            disabled={controlsDisabled}
            title="工具设置"
            aria-label="工具设置"
          >
            <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
          </GabButton>

          <GabButton
            size="sm"
            variant="ghost"
            iconOnly
            onClick={() => void handleDelete()}
            disabled={controlsDisabled}
            title={deleting ? "删除中…" : "删除流程"}
            aria-label={deleting ? "删除中…" : "删除流程"}
            className="hover:text-status-danger"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </GabButton>
          </div>
        </div>
      </header>

      <div
        key={`body-${tool.id}`}
        data-slide-dir={bodySliding ? "forward" : undefined}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget && bodySliding) {
            setBodySliding(false);
          }
        }}
        className={
          bodySliding ? "optical-slide-pane space-y-3" : "space-y-3"
        }
      >
        <GabTabs
          items={DETAIL_TABS}
          value={activeTab}
          onChange={(id) => setActiveTab(id as DetailTab)}
          variant="segmented"
          ariaLabel="流程配置分区"
        />

        <OpticalSlideView
          activeKey={activeTab}
          order={DETAIL_TAB_ORDER}
          className="min-w-0"
        >
        <div
          role="tabpanel"
          aria-label={
            DETAIL_TABS.find((item) => item.id === activeTab)?.label ?? ""
          }
        >
          {activeTab === "params" ? (
            <div className="space-y-6 pt-1">
              <SectionGroup
                index="01"
                title="启动参数与模式"
                bodyClassName="space-y-4"
              >
                <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2">
                  <Field label="执行模式覆盖">
                    <OpticalSelect<ExecutionModeOverride>
                      options={executionModeOptions}
                      value={draft.execution_mode_override ?? ""}
                      onChange={(nextMode) =>
                        updateDraft({ execution_mode_override: nextMode })
                      }
                      ariaLabel="执行模式覆盖"
                      disabled={deleting}
                      size="md"
                      className="w-full"
                      triggerClassName="w-full"
                    />
                  </Field>

                  <Field label="GUI 启动参数" htmlFor={guiArgsId}>
                    <OpticalInput
                      id={guiArgsId}
                      type="text"
                      value={draft.gui_args ?? ""}
                      disabled={deleting}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="通常留空"
                      onChange={(event) =>
                        updateDraft({ gui_args: event.target.value })
                      }
                      className="font-mono"
                    />
                  </Field>

                  <div className="space-y-3 md:col-span-2">
                    <Field label="CLI 启动参数" htmlFor={cliArgsId}>
                      <div className="flex items-center gap-2">
                        <OpticalInput
                          id={cliArgsId}
                          type="text"
                          value={draft.cli_args ?? ""}
                          disabled={deleting}
                          spellCheck={false}
                          autoComplete="off"
                          placeholder="留空或填写脚本启动参数"
                          onChange={(event) =>
                            updateDraft({ cli_args: event.target.value })
                          }
                          wrapperClassName="min-w-0 flex-1"
                          className="font-mono"
                        />
                        <GabButton
                          size="md"
                          variant="secondary"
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
                          探测参数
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

                    {cliPresets.length > 0 ? (
                      <div className="space-y-1.5">
                        <span className="text-xs text-ink-muted">快捷预设</span>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          {cliPresets.map((preset, index) => {
                            const presetArgs = preset.args ?? "";
                            const label =
                              preset.label ||
                              preset.name ||
                              `预设 ${index + 1}`;
                            const desc =
                              preset.desc ||
                              preset.description ||
                              presetArgs ||
                              label;
                            const active =
                              (draft.cli_args ?? "").trim() ===
                              presetArgs.trim();
                            return (
                              <button
                                key={`${label}-${index}`}
                                type="button"
                                title={desc}
                                aria-pressed={active}
                                disabled={deleting}
                                onClick={() =>
                                  updateDraft({ cli_args: presetArgs })
                                }
                                className={`flex min-w-0 cursor-pointer flex-col gap-1 rounded-opt-md px-3 py-2 text-left transition-colors duration-150 focus-visible:outline-[1.5px] focus-visible:outline-offset-2 focus-visible:outline-[var(--opt-focus-outline)] disabled:cursor-not-allowed disabled:opacity-50 ${
                                  active
                                    ? "bg-surface-3 text-ink-primary shadow-[inset_0_0_0_1px_var(--opt-border-strong)]"
                                    : "bg-surface-2 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary"
                                }`}
                              >
                                <span className="flex min-w-0 items-center gap-1.5">
                                  {active ? (
                                    <span
                                      className="h-1.5 w-1.5 shrink-0 rounded-full bg-ink-primary"
                                      aria-hidden="true"
                                    />
                                  ) : null}
                                  <span className="min-w-0 truncate text-xs font-medium">
                                    {label}
                                  </span>
                                </span>
                                <span className="break-all font-mono text-[11px] leading-4 text-ink-muted">
                                  {presetArgs || "（无参数）"}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : null}

                    {cliOptions.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="mr-0.5 text-xs text-ink-muted">
                          参数声明
                        </span>
                        {cliOptions.map((option, index) => {
                          const aliases = resolveCliAliases(option);
                          const flag = (
                            option.flag ||
                            option.long ||
                            option.short ||
                            ""
                          ).trim();
                          if (aliases.length === 0 || !flag) return null;
                          const active = hasCliOption(
                            draft.cli_args ?? "",
                            aliases
                          );
                          const display = resolveCliDisplay(option) || flag;
                          const optionLabel = (option.label ?? "").trim();
                          const tooltip = formatCliOptionTooltip(
                            option,
                            display
                          );
                          return (
                            <button
                              key={`${flag}-${index}`}
                              type="button"
                              title={tooltip}
                              aria-pressed={active}
                              disabled={deleting}
                              onClick={() =>
                                updateDraft({
                                  cli_args: toggleCliOption(
                                    draft.cli_args ?? "",
                                    aliases
                                  ),
                                })
                              }
                              className="gab-chip h-7 max-w-full cursor-pointer px-2.5 text-xs font-medium"
                            >
                              {active ? (
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-ink-primary"
                                  aria-hidden="true"
                                />
                              ) : null}
                              <span className="shrink-0 truncate font-mono">
                                {flag}
                              </span>
                              {optionLabel ? (
                                <span className="truncate">{optionLabel}</span>
                              ) : null}
                              {option.kind === "subcommand" ? (
                                <span className="text-[11px] text-ink-muted">
                                  子命令
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                </div>

                <div className="space-y-1.5">
                  {cliError ? (
                    <p
                      role="alert"
                      className="text-xs leading-5 text-status-danger"
                    >
                      {cliError}
                    </p>
                  ) : null}
                  {cliInspect?.probe_message ? (
                    <p className="text-xs leading-5 text-ink-muted">
                      {cliInspect.probe_message}
                    </p>
                  ) : null}
                </div>
              </SectionGroup>

              <SectionGroup
                index="02"
                title="环境与日志"
                divider
                bodyClassName="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-2"
              >
                  {effectiveGame?.platform === "emulator" ? (
                    <Field label="模拟器实例索引覆盖" htmlFor={emuIndexId}>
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
                      placeholder="选填，相对路径"
                      onChange={(event) =>
                        updateDraft({ external_log_path: event.target.value })
                      }
                      className="font-mono"
                    />
                  </Field>
              </SectionGroup>
            </div>
          ) : activeTab === "tasks" ? (
            <div className="pt-1">
              <ProcessTaskConfigSection
                tool={tool}
                adapter={resolvedAdapter}
                onSyncedTool={(updated) => {
                  if (updated) {
                    const prev = draftRef.current;
                    applyDraft({
                      ...prev,
                      config_override_enabled: updated.config_override_enabled,
                      config_override_mode: updated.config_override_mode,
                      config_instance_id: updated.config_instance_id,
                      config_sequence_key: updated.config_sequence_key,
                      task_overrides: updated.task_overrides,
                      blackbox_profile_files: updated.blackbox_profile_files,
                      cli_args: updated.cli_args ?? prev.cli_args,
                      gui_args: updated.gui_args ?? prev.gui_args,
                    });
                  }
                }}
              />
            </div>
          ) : activeTab === "watchdog" ? (
            <div className="pt-1">
              <ToolWatchdogSection
                toolId={tool.id}
                value={mergedWatchdog}
                externalLogPath={draft.external_log_path}
                disabled={deleting}
                onChange={(nextWatchdog) =>
                  updateDraft({ watchdog: nextWatchdog })
                }
              />
            </div>
          ) : (
            <div className="space-y-6 pt-1">
              <SectionGroup
                index="01"
                title="启停策略"
                bodyClassName="space-y-3"
              >
                <GabTabs
                  items={OVERRIDE_MODE_OPTIONS}
                  value={policyOverrideActive ? "override" : "inherit"}
                  onChange={(id) =>
                    handlePolicyModeChange(id as OverrideChoice)
                  }
                  variant="segmented"
                  size="sm"
                  ariaLabel="流程启停策略模式"
                />

                {!policyOverrideActive ? (
                  <div className="flex items-center justify-between gap-3 rounded-opt-lg bg-surface-1 px-4 py-3">
                    <div className="min-w-0">
                      <p className="gab-type-meta text-ink-muted">
                        当前游戏默认策略
                      </p>
                      <p className="truncate text-[13px] font-medium text-ink-primary">
                        {getProcessPolicyLabel(gameDefaultPolicy)}
                      </p>
                    </div>
                    <p className="gab-type-meta min-w-0 max-w-[60%] text-right text-ink-secondary">
                      {POLICY_PRESET_SUMMARY[gameDefaultPolicy]}
                    </p>
                  </div>
                ) : (
                  <ProcessPolicyPanel
                    policy={effectivePolicy}
                    customConfig={draft.policy_custom_config_override}
                    fallbackProcessNames={
                      effectiveGame?.game_process_names ?? []
                    }
                    platform={effectiveGame?.platform ?? "emulator"}
                    onChange={handleProcessPolicyChange}
                    disabled={deleting}
                    ariaLabel="流程管控策略"
                  />
                )}
              </SectionGroup>

              {effectiveGame ? (
                <SectionGroup
                  index="02"
                  title="窗口控制"
                  divider
                  bodyClassName="space-y-3"
                >
                  <GabTabs
                    items={OVERRIDE_MODE_OPTIONS}
                    value={windowOverrideActive ? "override" : "inherit"}
                    onChange={(id) =>
                      handleWindowModeChange(id as OverrideChoice)
                    }
                    variant="segmented"
                    size="sm"
                    ariaLabel="流程窗口控制模式"
                  />

                  {!windowOverrideActive ? (
                    <div className="rounded-opt-lg bg-surface-1 px-3.5 py-2.5 text-xs leading-5 text-ink-secondary">
                      游戏默认窗口策略：{gameWindowSummary}
                    </div>
                  ) : (
                    <GameWindowPanel
                      value={selectedWindowControl}
                      platform={effectiveGame.platform ?? "emulator"}
                      gameName={effectiveGame.name}
                      execPath={effectiveGame.game_exec_path}
                      emulatorDir={effectiveGame.emulator_dir}
                      emulatorIndex={
                        draft.emulator_index_override ??
                        effectiveGame.emulator_index ??
                        0
                      }
                      processNames={effectiveGame.game_process_names ?? []}
                      disabled={deleting}
                      active={activeTab === "policy" && windowOverrideActive}
                      onChange={(nextWin) =>
                        updateDraft({ window_control_override: nextWin })
                      }
                    />
                  )}
                </SectionGroup>
              ) : null}
            </div>
          )}
        </div>
        </OpticalSlideView>
      </div>
    </div>
  );
}

export default ProcessDetailView;
