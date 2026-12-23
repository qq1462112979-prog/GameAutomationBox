import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Loader2,
  Play,
  RefreshCw,
  Save,
  Square,
  Trash2,
} from "lucide-react";
import {
  deleteTool,
  launchToolGui,
  runTool,
  saveTool,
  stopToolTask,
  stopToolWebService,
} from "../../api/client.js";
import type {
  AdapterSummaryItem,
  CliInspectOption,
  CliInspectResult,
  ExecutionModeOverride,
  GameEntry,
  ProcessControlPolicy,
  RunningToolSnapshot,
  ToolCliPreset,
  ToolConfig,
  WindowControlConfig,
} from "../../api/types.js";
import { inspectToolCliCached, resolveToolEffectiveArgs } from "../../lib/cliCache.js";
import {
  OpticalCollapse,
  OpticalSegmentedControl,
  OpticalSelect,
  type OpticalSegmentedOption,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";
import { GameWindowPanel } from "./GameWindowPanel.js";
import { ToolConfigPanel } from "./ToolConfigModal.js";
import { ToolWatchdogSection } from "./ToolWatchdogSection.js";
import {
  EMU_LOCK_WINDOW_OPTIONS,
  EXECUTION_MODE_OPTIONS,
  PROCESS_POLICY_OPTIONS,
  WINDOW_MODE_OPTIONS,
  WINDOW_SCOPE_OPTIONS,
  createDefaultWatchdog,
  createDefaultWindowControl,
  getExecutionModeLabel,
  getProcessPolicyLabel,
  normalizeDirPath,
  normalizeProcessNames,
} from "./toolsConstants.js";

type AdapterSummary = AdapterSummaryItem;

export interface ProcessDetailViewProps {
  tool: ToolConfig;
  game: GameEntry | null;
  games: GameEntry[];
  adapter?: AdapterSummary | null;
  allTools: ToolConfig[];
  runningTools: Record<string, RunningToolSnapshot>;
  onBack: () => void;
  onOpenToolSettings: () => void;
  onOpenAdapterEditor?: (adapterId: string) => void;
  onDeleted: () => void;
  onGameChanged?: (newGameId: string) => void;
}

type DetailTab = "params" | "tasks" | "watchdog" | "policy";
type PolicyMode = "inherit" | "override";
type WindowModeChoice = "inherit" | "override";
type CustomPolicySuccessAction = "close_all" | "close_game_only" | "keep_alive";
type CustomPolicyFailureAction = "kill_all" | "keep_alive";

interface CustomPolicyForm {
  preStartEmulator: boolean;
  preKillStale: boolean;
  preWaitSec: number;
  preLaunchCmd: string;
  postOnSuccess: CustomPolicySuccessAction;
  postOnFailure: CustomPolicyFailureAction;
  postDelaySec: number;
  extraKillProcesses: string;
}

const DETAIL_TABS: readonly { value: DetailTab; label: string }[] = [
  { value: "params", label: "启动与运行参数" },
  { value: "tasks", label: "内部任务配置" },
  { value: "watchdog", label: "监控与自愈 (Watchdog)" },
  { value: "policy", label: "启停与窗口策略" },
];

const POLICY_MODE_OPTIONS: readonly OpticalSegmentedOption<PolicyMode>[] = [
  { value: "inherit", label: "跟随游戏默认" },
  { value: "override", label: "本流程独立覆写" },
];

const POLICY_SHORT_LABELS: Record<ProcessControlPolicy, string> = {
  standard: "标准闭环",
  pipeline: "流水线",
  keep_alive: "保活调试",
  custom: "自定义",
};

const POLICY_DESCRIPTIONS: Record<ProcessControlPolicy, string> = {
  standard: "启动模拟器/游戏并执行脚本，完成后关闭模拟器与游戏释放内存。",
  pipeline: "启动模拟器/游戏并执行脚本，完成后仅关闭游戏并保持模拟器待命。",
  keep_alive: "不自动拉起或关闭模拟器/游戏，保持前台运行调试。",
  custom: "按下方自定义启动与终态清理条件执行。",
};

const EXECUTION_MODE_SELECT_OPTIONS: readonly OpticalSelectOption<ExecutionModeOverride>[] =
  EXECUTION_MODE_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));

const PROCESS_POLICY_SELECT_OPTIONS: readonly OpticalSelectOption<ProcessControlPolicy>[] =
  PROCESS_POLICY_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));

const POST_SUCCESS_SELECT_OPTIONS: readonly OpticalSelectOption<CustomPolicySuccessAction>[] =
  [
    { value: "close_all", label: "全关" },
    { value: "close_game_only", label: "仅关游戏" },
    { value: "keep_alive", label: "保持运行" },
  ];

const POST_FAILURE_SELECT_OPTIONS: readonly OpticalSelectOption<CustomPolicyFailureAction>[] =
  [
    { value: "kill_all", label: "全杀释放" },
    { value: "keep_alive", label: "保持现场" },
  ];

const INPUT_FRAME_CLASS =
  "optical-prism prism-focus-within rounded-opt-md bg-surface-3 transition-colors duration-150 focus-within:ring-2 focus-within:ring-accent-fg/40";
const INPUT_CLASS =
  "w-full bg-transparent px-2.5 py-1.5 text-[13px] text-ink-primary outline-none placeholder:text-ink-muted disabled:cursor-not-allowed disabled:text-ink-muted";
const INPUT_MONO_CLASS = `${INPUT_CLASS} font-mono`;

const DETAIL_BTN_CLASS =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-xs font-medium disabled:cursor-not-allowed";
const DETAIL_BTN_SM_CLASS =
  "inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-2.5 text-xs font-medium disabled:cursor-not-allowed";
const DETAIL_PILL_CLASS =
  "inline-flex h-5 shrink-0 items-center rounded-opt-sm px-1.5 text-[11px] font-medium";
const SECTION_CLASS = "rounded-opt-lg bg-surface-2 p-4";
const FIELD_LABEL_CLASS = "block text-xs font-medium text-ink-secondary";

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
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

function readNumberValue(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function parseBoundedInt(
  raw: string,
  fallback: number,
  min: number,
  max: number
): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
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

function readCustomPolicyForm(
  config: Record<string, unknown> | null | undefined,
  fallbackProcessNames: readonly string[]
): CustomPolicyForm {
  const source = config ?? {};
  const preStartRaw = source.pre_start_emulator ?? source.start_game_before_run;
  const preStartEmulator =
    typeof preStartRaw === "boolean" ? preStartRaw : true;
  const preKillStale = Boolean(source.pre_kill_stale);
  const preWaitSec = readNumberValue(source.pre_wait_sec, 15);
  const preLaunchCmd =
    typeof source.pre_launch_cmd === "string" ? source.pre_launch_cmd : "";
  const successRaw =
    typeof source.post_on_success === "string"
      ? source.post_on_success
      : typeof source.post_action === "string"
        ? source.post_action
        : "";
  const postOnSuccess: CustomPolicySuccessAction =
    successRaw === "close_game_only" ||
    successRaw === "keep_alive" ||
    successRaw === "close_all"
      ? successRaw
      : source.kill_emulator_on_close === false
        ? "close_game_only"
        : "close_all";
  const failRaw =
    typeof source.post_on_failure === "string" ? source.post_on_failure : "";
  const postOnFailure: CustomPolicyFailureAction =
    failRaw === "keep_alive" || failRaw === "kill_all" ? failRaw : "kill_all";
  const postDelaySec = readNumberValue(source.post_delay_sec, 3);
  const extraRaw = source.extra_kill_processes;
  const extraList = Array.isArray(extraRaw)
    ? extraRaw.filter((item): item is string => typeof item === "string")
    : [];
  const extraNames =
    extraList.length > 0
      ? normalizeProcessNames(extraList)
      : normalizeProcessNames(fallbackProcessNames);
  return {
    preStartEmulator,
    preKillStale,
    preWaitSec,
    preLaunchCmd,
    postOnSuccess,
    postOnFailure,
    postDelaySec,
    extraKillProcesses: extraNames.join(", "),
  };
}

function toCustomPolicyConfig(form: CustomPolicyForm): Record<string, unknown> {
  return {
    pre_start_emulator: form.preStartEmulator,
    pre_kill_stale: form.preKillStale,
    pre_wait_sec: form.preWaitSec,
    pre_launch_cmd: form.preLaunchCmd,
    post_on_success: form.postOnSuccess,
    post_on_failure: form.postOnFailure,
    post_delay_sec: form.postDelaySec,
    extra_kill_processes: normalizeProcessNames(form.extraKillProcesses),
  };
}

function describeWindowControl(
  windowControl: WindowControlConfig | undefined,
  isPc: boolean
): string {
  const cfg = { ...createDefaultWindowControl(), ...(windowControl ?? {}) };
  const scope =
    WINDOW_SCOPE_OPTIONS.find((option) => option.value === cfg.apply_scope)?.label ??
    "仅任务自动拉起时";
  const mode =
    WINDOW_MODE_OPTIONS.find((option) => option.value === cfg.window_mode)?.label ??
    "不干预";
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
    EMU_LOCK_WINDOW_OPTIONS.find((option) => option.value === cfg.emu_lock_window)
      ?.label ?? "不干预";
  return `${scope} · ${mode} · ${resolution} · 宿主窗口：${lock}`;
}

function splitCliTokens(raw: string): string[] {
  const trimmed = raw.trim();
  return trimmed ? trimmed.split(/\s+/) : [];
}

function tokenMatchesAlias(token: string, alias: string): boolean {
  return token === alias || token.startsWith(`${alias}=`);
}

function resolveCliAliases(option: CliInspectOption | { flag?: string; short?: string; long?: string }): string[] {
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
  const remaining = active
    ? tokens.filter(
        (token) => !aliases.some((alias) => tokenMatchesAlias(token, alias))
      )
    : [...tokens, aliases[0] ?? ""].filter(Boolean);
  return remaining.join(" ");
}

export function ProcessDetailView({
  tool,
  game,
  games,
  adapter = null,
  allTools,
  runningTools,
  onBack,
  onOpenToolSettings,
  onOpenAdapterEditor,
  onDeleted,
  onGameChanged,
}: ProcessDetailViewProps) {
  const store = useGabStore();
  const { refreshState, bumpToolIconRevision } = store;
  const toast = useGabToast();
  const baseId = useId();

  const [draft, setDraft] = useState<ToolConfig>(() => tool);
  const [activeTab, setActiveTab] = useState<DetailTab>("params");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [cliInspect, setCliInspect] = useState<CliInspectResult | null>(null);
  const [cliLoading, setCliLoading] = useState(false);
  const [cliError, setCliError] = useState<string | null>(null);

  const prevToolIdRef = useRef(tool.id);
  const lastToolRef = useRef<ToolConfig>(tool);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Re-hydrate cleanly when switching tools; sync draft when the saved tool changes externally while clean.
  useEffect(() => {
    const previousTool = lastToolRef.current;
    lastToolRef.current = tool;
    if (prevToolIdRef.current !== tool.id) {
      prevToolIdRef.current = tool.id;
      setDraft(tool);
      setActiveTab("params");
      setConfirmDelete(false);
      setCliInspect(null);
      setCliError(null);
      setCliLoading(false);
      return;
    }
    setDraft((prev) => {
      if (deepEqual(prev, tool)) return prev;
      if (deepEqual(prev, previousTool)) return tool;
      return prev;
    });
  }, [tool]);

  const isDirty = !deepEqual(draft, tool);

  const updateDraft = useCallback((patch: Partial<ToolConfig>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const resolvedAdapter = useMemo<AdapterSummary | null>(() => {
    if (adapter) return adapter;
    const list = store.state?.adapters;
    if (!Array.isArray(list)) return null;
    const targetId = (tool.adapter_id ?? "").trim() || "generic";
    return (
      (list as AdapterSummaryItem[]).find(
        (item) => item?.adapter_id === targetId
      ) ?? null
    );
  }, [adapter, store.state?.adapters, tool.adapter_id]);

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

  const displayName = (draft.name || tool.name || tool.id || "未命名流程").trim();
  const runningSnapshot = runningTools[tool.id];
  const isServiceRunning = runningSnapshot?.run_kind === "service";
  const isRunning = Boolean(runningSnapshot);

  const siblingRunningName = useMemo<string | null>(() => {
    const ownDir = normalizeDirPath(tool.root_dir);
    if (!ownDir) return null;
    const toolMap = new Map<string, ToolConfig>();
    for (const item of allTools) toolMap.set(item.id, item);
    toolMap.set(tool.id, tool);
    for (const [key, snapshot] of Object.entries(runningTools)) {
      if (snapshot?.run_kind === "service") continue;
      const snapshotToolId = snapshot?.tool_id || key;
      if (key === tool.id || snapshotToolId === tool.id) continue;
      const otherTool = toolMap.get(key) ?? toolMap.get(snapshotToolId);
      const otherDir = normalizeDirPath(otherTool?.root_dir);
      if (!otherDir || otherDir !== ownDir) continue;
      return snapshot?.tool_name || otherTool?.name || snapshotToolId;
    }
    return null;
  }, [allTools, runningTools, tool]);

  const controlsDisabled = busy || saving || deleting;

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
  const effectiveArgsPreview = resolveToolEffectiveArgs(draft);

  const rootDir = (tool.root_dir ?? "").trim();
  const currentVersion =
    (draft.update?.current_version || tool.update?.current_version || "未知").trim() ||
    "未知";
  const latestVersion =
    (draft.update?.latest_version || tool.update?.latest_version || "未知").trim() ||
    "未知";

  const gameOptions = useMemo<readonly OpticalSelectOption[]>(() => {
    const options: OpticalSelectOption[] = [{ value: "", label: "未分类" }];
    for (const item of games) {
      options.push({ value: item.id, label: item.name || item.id });
    }
    const currentId = (draft.game_id ?? "").trim();
    if (currentId && !options.some((option) => option.value === currentId)) {
      options.push({ value: currentId, label: draft.game_name || currentId });
    }
    return options;
  }, [games, draft.game_id, draft.game_name]);

  const adapterPresets = useMemo<readonly ToolCliPreset[]>(() => {
    const raw = (resolvedAdapter as (AdapterSummary & { cli_presets?: ToolCliPreset[] }) | null)
      ?.cli_presets;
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
    if (!cliInspect) return [];
    const merged: CliInspectOption[] = [];
    const seen = new Set<string>();
    const list = [...(cliInspect.options ?? []), ...(cliInspect.subcommands ?? [])];
    for (const item of list) {
      const flag = (item.flag || item.long || item.short || "").trim();
      if (!flag || seen.has(flag)) continue;
      seen.add(flag);
      merged.push({ ...item, flag });
    }
    return merged;
  }, [cliInspect]);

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
      setCliError(errorMessage(err, "探测 CLI 参数失败"));
    } finally {
      if (mountedRef.current) setCliLoading(false);
    }
  };

  const persistDraft = async (
    payload: ToolConfig,
    successTitle: string,
    successDescription: string
  ): Promise<ToolConfig | null> => {
    try {
      const response = await saveTool(payload);
      if (!response || response.success === false) {
        toast({
          type: "error",
          title: "保存配置失败",
          description: (response && response.error) || "无法保存流程配置",
        });
        return null;
      }
      const saved: ToolConfig = response.tool ?? payload;
      setDraft(saved);
      await refreshState();
      if (typeof bumpToolIconRevision === "function") {
        bumpToolIconRevision(saved.id || tool.id);
      }
      const previousGameId = (tool.game_id ?? "").trim();
      const nextGameId = (saved.game_id ?? "").trim();
      if (nextGameId !== previousGameId) {
        onGameChanged?.(nextGameId);
      }
      toast({
        type: "success",
        title: successTitle,
        description: successDescription,
      });
      return saved;
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "保存配置失败",
        description: errorMessage(err, "无法保存流程配置"),
      });
      return null;
    }
  };

  const handleSave = async () => {
    if (saving || busy || deleting || !isDirty) return;
    setSaving(true);
    try {
      await persistDraft(draft, "配置已保存", `已保存「${displayName}」`);
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleRun = async () => {
    if (busy || saving || deleting || isRunning || siblingRunningName) return;
    setBusy(true);
    try {
      if (isDirty) {
        const saved = await persistDraft(
          draft,
          "配置已保存",
          `已保存「${displayName}」并准备启动`
        );
        if (!saved) return;
      }
      const response = await runTool(tool.id, {
        override_args: "",
        use_gui: false,
        force_override_args: false,
      });
      if (!response || response.success === false || response.error) {
        toast({
          type: "error",
          title: "启动脚本失败",
          description: response?.error || response?.message || "无法启动脚本",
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
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleStop = async () => {
    if (busy || saving || deleting) return;
    setBusy(true);
    try {
      const response = isServiceRunning
        ? await stopToolWebService(tool.id)
        : await stopToolTask(tool.id);
      if (!response || response.success === false || response.error) {
        toast({
          type: "error",
          title: isServiceRunning ? "停止 Web 服务失败" : "停止脚本失败",
          description:
            response?.error ||
            response?.message ||
            (isServiceRunning ? "无法停止 Web 服务" : "无法停止脚本"),
        });
        return;
      }
      toast({
        type: "success",
        title: isServiceRunning ? "已停止 Web 服务" : "已请求停止脚本",
        description:
          response.message ||
          (isServiceRunning
            ? `已停止「${displayName}」Web 服务`
            : `正在停止「${displayName}」`),
      });
      await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: isServiceRunning ? "停止 Web 服务失败" : "停止脚本失败",
        description: errorMessage(
          err,
          isServiceRunning ? "无法停止 Web 服务" : "无法停止脚本"
        ),
      });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleLaunchGui = async () => {
    if (busy || saving || deleting) return;
    setBusy(true);
    try {
      const response = await launchToolGui(tool.id);
      if (!response || response.success === false || response.error) {
        toast({
          type: "error",
          title: "启动客户端失败",
          description: response?.error || response?.message || "无法启动原版 GUI",
        });
        return;
      }
      toast({
        type: "success",
        title: "已启动脚本客户端",
        description: response.message || `已无参启动「${displayName}」原版 GUI`,
      });
      await refreshState();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "启动客户端失败",
        description: errorMessage(err, "无法启动原版 GUI"),
      });
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      const response = await deleteTool(tool.id);
      if (!response || response.success === false || response.error) {
        toast({
          type: "error",
          title: "删除流程失败",
          description: response?.error || "无法删除流程",
        });
        setConfirmDelete(false);
        return;
      }
      setConfirmDelete(false);
      await refreshState();
      toast({
        type: "success",
        title: "流程已删除",
        description: `已删除「${displayName}」`,
      });
      onDeleted();
    } catch (err: unknown) {
      toast({
        type: "error",
        title: "删除流程失败",
        description: errorMessage(err, "无法删除流程"),
      });
      setConfirmDelete(false);
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
  };

  const handleGameChange = (nextGameId: string) => {
    const matched = games.find((item) => item.id === nextGameId);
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

  const gameDefaultPolicy: ProcessControlPolicy =
    normalizePolicy(effectiveGame?.process_policy) ?? "standard";
  const policyOverrideActive =
    Boolean((draft.process_policy_override ?? "").trim()) ||
    draft.policy_custom_config_override != null;
  const effectivePolicy: ProcessControlPolicy = policyOverrideActive
    ? normalizePolicy(draft.process_policy_override) ?? gameDefaultPolicy
    : gameDefaultPolicy;

  const customPolicyForm = useMemo<CustomPolicyForm>(
    () =>
      readCustomPolicyForm(
        draft.policy_custom_config_override,
        effectiveGame?.game_process_names ?? []
      ),
    [draft.policy_custom_config_override, effectiveGame?.game_process_names]
  );

  const handlePolicyModeChange = (mode: PolicyMode) => {
    if (mode === "inherit") {
      if (!policyOverrideActive) return;
      updateDraft({
        process_policy_override: null,
        policy_custom_config_override: null,
      });
      return;
    }
    if (policyOverrideActive) return;
    const nextPolicy = gameDefaultPolicy;
    setDraft((prev) => ({
      ...prev,
      process_policy_override: nextPolicy,
      ...(nextPolicy === "custom"
        ? {
            policy_custom_config_override: {
              ...(effectiveGame?.policy_custom_config ?? {}),
            },
          }
        : {}),
    }));
  };

  const handlePolicyPresetChange = (nextPolicy: ProcessControlPolicy) => {
    setDraft((prev) => {
      if (nextPolicy !== "custom") {
        return { ...prev, process_policy_override: nextPolicy };
      }
      const baseSource =
        prev.policy_custom_config_override ??
        effectiveGame?.policy_custom_config ??
        {};
      const baseConfig = toCustomPolicyConfig(
        readCustomPolicyForm(
          baseSource,
          effectiveGame?.game_process_names ?? []
        )
      );
      return {
        ...prev,
        process_policy_override: "custom",
        policy_custom_config_override: {
          ...(prev.policy_custom_config_override ?? {}),
          ...baseConfig,
        },
      };
    });
  };

  const updateCustomPolicy = (patch: Partial<CustomPolicyForm>) => {
    setDraft((prev) => {
      const current = readCustomPolicyForm(
        prev.policy_custom_config_override,
        effectiveGame?.game_process_names ?? []
      );
      const next = { ...current, ...patch };
      const currentPolicy = (prev.process_policy_override ?? "").trim();
      return {
        ...prev,
        process_policy_override: currentPolicy
          ? prev.process_policy_override
          : "custom",
        policy_custom_config_override: {
          ...(prev.policy_custom_config_override ?? {}),
          ...toCustomPolicyConfig(next),
        },
      };
    });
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

  const handleWindowModeChange = (mode: WindowModeChoice) => {
    if (mode === "inherit") {
      if (!windowOverrideActive) return;
      updateDraft({ window_control_override: null });
      return;
    }
    if (!effectiveGame || windowOverrideActive) return;
    updateDraft({
      window_control_override: {
        ...createDefaultWindowControl(),
        ...(effectiveGame.window_control ?? {}),
      },
    });
  };

  const handleRestoreWindowDefault = async () => {
    if (!effectiveGame || saving || busy || deleting) return;
    const nextDraft: ToolConfig = {
      ...draft,
      window_control_override: null,
    };
    if (tool.window_control_override == null) {
      setDraft(nextDraft);
      return;
    }
    setSaving(true);
    try {
      await persistDraft(
        nextDraft,
        "已恢复跟随游戏默认",
        `已清除「${displayName}」的窗口控制覆写`
      );
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleSaveWindowOverride = async (nextWin: WindowControlConfig) => {
    if (!effectiveGame) return;
    setSaving(true);
    try {
      await persistDraft(
        { ...draft, window_control_override: nextWin },
        "流程窗口覆写已保存",
        `已保存「${displayName}」的窗口控制覆写`
      );
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const statusText = isRunning
    ? isServiceRunning
      ? "Web 服务运行中"
      : "运行中"
    : siblingRunningName
      ? `同目录互斥: ${siblingRunningName} 运行中`
      : "空闲";
  const statusBadgeClass = isRunning
    ? "bg-surface-1 text-status-success"
    : siblingRunningName
      ? "bg-surface-1 text-status-warning"
      : "bg-surface-1 text-ink-secondary";

  const tabButtonClass = (active: boolean): string =>
    [
      "relative flex h-9 min-w-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-opt-md px-3 text-[13px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/40",
      active
        ? "bg-surface-2 font-semibold text-ink-primary"
        : "font-medium text-ink-secondary hover:bg-surface-1 hover:text-ink-primary",
    ].join(" ");

  const toolUnitLabel = "流程";
  const gameLabel = effectiveGame?.name ?? "未分类";
  const nameId = `${baseId}-name`;
  const notesId = `${baseId}-notes`;
  const cliArgsId = `${baseId}-cli-args`;
  const guiArgsId = `${baseId}-gui-args`;
  const emuIndexId = `${baseId}-emu-index`;
  const externalLogId = `${baseId}-external-log`;
  const preWaitId = `${baseId}-pre-wait`;
  const preCmdId = `${baseId}-pre-cmd`;
  const postDelayId = `${baseId}-post-delay`;
  const killProcsId = `${baseId}-kill-procs`;

  const renderParamsTab = () => (
    <div className="space-y-3">
      <section className={SECTION_CLASS}>
        <div className="flex items-center justify-between gap-3 rounded-opt-md bg-surface-1 px-3.5 py-2.5">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold tracking-tight text-ink-primary">
                所属工具本体（只读）
              </span>
              <span className={`${DETAIL_PILL_CLASS} bg-accent-bg font-mono text-accent-fg`}>
                {adapterId}
              </span>
            </div>
            <p
              className="truncate font-mono text-xs text-ink-secondary"
              title={rootDir || undefined}
            >
              root_dir：{rootDir || "未绑定"}
            </p>
            <p className="optical-tabular flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-ink-secondary">
              <span>
                adapter_id：
                <span className="font-mono">{adapterId}</span>
              </span>
              <span>本地版本：{currentVersion}</span>
              <span>最新版本：{latestVersion}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenToolSettings}
            className={`${DETAIL_BTN_SM_CLASS} optical-btn-tonal`}
          >
            编辑工具本体 / 检查更新
          </button>
        </div>
      </section>

      <section className={SECTION_CLASS}>
        <h3 className="text-sm font-semibold tracking-tight text-ink-primary">基础属性</h3>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <label
              htmlFor={nameId}
              className="block text-xs font-medium text-ink-muted"
            >
              流程名称 (name)
            </label>
            <div className={`${INPUT_FRAME_CLASS} mt-1.5`}>
              <input
                id={nameId}
                type="text"
                value={draft.name ?? ""}
                disabled={saving || deleting}
                spellCheck={false}
                autoComplete="off"
                placeholder="流程显示名称"
                onChange={(event) => updateDraft({ name: event.target.value })}
                className={INPUT_CLASS}
              />
            </div>
          </div>
          <div className="min-w-0">
            <span className="block text-xs font-medium text-ink-muted">
              所属游戏 (game_id)
            </span>
            <OpticalSelect
              options={gameOptions}
              value={draft.game_id ?? ""}
              onChange={handleGameChange}
              ariaLabel="所属游戏"
              placeholder="选择所属游戏"
              disabled={saving || deleting}
              size="md"
              className="mt-1.5 w-full"
              triggerClassName="w-full"
            />
          </div>
        </div>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex items-center justify-between gap-3 rounded-opt-md bg-surface-1 px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink-primary">
                启用状态 (enabled)
              </p>
              <p className="mt-0.5 text-xs leading-4 text-ink-muted">
                关闭后该流程将从调度与运行入口跳过
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={draft.enabled !== false}
              aria-label="启用状态"
              disabled={saving || deleting}
              onClick={() =>
                updateDraft({ enabled: draft.enabled === false })
              }
              className="optical-switch shrink-0 disabled:cursor-not-allowed"
            />
          </div>
          <div className="min-w-0">
            <label
              htmlFor={notesId}
              className="block text-xs font-medium text-ink-muted"
            >
              备注 (notes)
            </label>
            <div className={`${INPUT_FRAME_CLASS} mt-1.5`}>
              <input
                id={notesId}
                type="text"
                value={draft.notes ?? ""}
                disabled={saving || deleting}
                spellCheck={false}
                autoComplete="off"
                placeholder="可选备注信息"
                onChange={(event) => updateDraft({ notes: event.target.value })}
                className={INPUT_CLASS}
              />
            </div>
          </div>
        </div>
      </section>

      <section className={SECTION_CLASS}>
        <h3 className="text-sm font-semibold tracking-tight text-ink-primary">启动参数与模式</h3>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <span className="block text-xs font-medium text-ink-muted">
              执行模式覆盖 (execution_mode_override)
            </span>
            <OpticalSelect<ExecutionModeOverride>
              options={EXECUTION_MODE_SELECT_OPTIONS}
              value={draft.execution_mode_override ?? ""}
              onChange={(nextMode) =>
                updateDraft({ execution_mode_override: nextMode })
              }
              ariaLabel="执行模式覆盖"
              disabled={saving || deleting}
              size="md"
              className="mt-1.5 w-full"
              triggerClassName="w-full"
            />
            <p className="mt-1.5 text-xs leading-5 text-ink-muted">
              当前生效：{executionModeLabel}
              {draft.execution_mode_override
                ? "（单流程覆盖生效中）"
                : "（跟随适配器默认）"}
            </p>
          </div>
          <div className="min-w-0">
            <label
              htmlFor={guiArgsId}
              className="block text-xs font-medium text-ink-muted"
            >
              GUI 启动参数 (gui_args)
            </label>
            <div className={`${INPUT_FRAME_CLASS} mt-1.5`}>
              <input
                id={guiArgsId}
                type="text"
                value={draft.gui_args ?? ""}
                disabled={saving || deleting}
                spellCheck={false}
                autoComplete="off"
                placeholder="通常留空"
                onChange={(event) =>
                  updateDraft({ gui_args: event.target.value })
                }
                className={INPUT_MONO_CLASS}
              />
            </div>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <label
              htmlFor={cliArgsId}
              className="block text-xs font-medium text-ink-muted"
            >
              CLI 启动参数 (cli_args)
            </label>
            <div className={`${INPUT_FRAME_CLASS} mt-1.5`}>
              <input
                id={cliArgsId}
                type="text"
                value={draft.cli_args ?? ""}
                disabled={saving || deleting}
                spellCheck={false}
                autoComplete="off"
                placeholder="留空或填写脚本启动参数"
                onChange={(event) =>
                  updateDraft({ cli_args: event.target.value })
                }
                className={INPUT_MONO_CLASS}
              />
            </div>
            {cliPresets.length > 0 ? (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-ink-muted">快捷预设</span>
                {cliPresets.map((preset, index) => {
                  const presetArgs = preset.args ?? "";
                  const label =
                    preset.label || preset.name || `预设 ${index + 1}`;
                  const desc =
                    preset.desc || preset.description || presetArgs || label;
                  const active =
                    (draft.cli_args ?? "").trim() === presetArgs.trim();
                  return (
                    <button
                      key={`${label}-${index}`}
                      type="button"
                      title={desc}
                      disabled={saving || deleting}
                      onClick={() => updateDraft({ cli_args: presetArgs })}
                      className={`inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded-opt-md px-2.5 py-1 text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:text-ink-muted ${
                        active
                          ? "bg-accent-bg text-accent-fg"
                          : "bg-surface-3 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary"
                      }`}
                    >
                      <span className="truncate">{label}</span>
                      {presetArgs ? (
                        <span className="optical-tabular max-w-[140px] truncate font-mono text-ink-muted">
                          {presetArgs}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {cliOptions.length > 0 ? (
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-ink-muted">参数声明</span>
                {cliOptions.map((option, index) => {
                  const aliases = resolveCliAliases(option);
                  const flag = (option.flag || option.long || option.short || "").trim();
                  if (aliases.length === 0 || !flag) return null;
                  const active = hasCliOption(draft.cli_args ?? "", aliases);
                  const display =
                    (option.display || flag || option.long || option.short || "").trim();
                  return (
                    <button
                      key={`${flag}-${index}`}
                      type="button"
                      title={option.desc || option.value_hint || flag}
                      disabled={saving || deleting}
                      onClick={() =>
                        updateDraft({
                          cli_args: toggleCliOption(draft.cli_args ?? "", aliases),
                        })
                      }
                      className={`inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded-opt-md px-2.5 py-1 font-mono text-xs font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:text-ink-muted ${
                        active
                          ? "bg-accent-bg text-accent-fg"
                          : "bg-surface-3 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary"
                      }`}
                    >
                      <span className="truncate">{display}</span>
                      {option.kind === "subcommand" ? (
                        <span className="rounded-opt-sm bg-surface-2 px-1.5 py-0.5 font-sans text-xs font-medium text-ink-muted">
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
        <div className="mt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-muted">
              实际生效命令行预览
            </span>
            <button
              type="button"
              onClick={() => void handleInspectCli()}
              disabled={cliLoading || saving || deleting}
              aria-busy={cliLoading || undefined}
              className={`${DETAIL_BTN_SM_CLASS} optical-btn-tonal`}
            >
              {cliLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              探测 CLI 参数
            </button>
          </div>
          <div className="mt-1.5 break-all rounded-opt-md bg-surface-1 px-3 py-2 font-mono text-xs text-ink-secondary">
            {effectiveArgsPreview.trim()
              ? effectiveArgsPreview
              : "（无附加启动参数）"}
          </div>
          {cliError ? (
            <p
              role="alert"
              className="mt-1.5 text-xs leading-5 text-status-danger"
            >
              {cliError}
            </p>
          ) : null}
          {cliInspect?.probe_message ? (
            <p className="mt-1.5 text-xs leading-5 text-ink-muted">
              {cliInspect.probe_message}
            </p>
          ) : null}
        </div>
      </section>

      <section className={SECTION_CLASS}>
        <h3 className="text-sm font-semibold tracking-tight text-ink-primary">环境与日志</h3>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {effectiveGame?.platform === "emulator" ? (
            <div className="min-w-0">
              <label
                htmlFor={emuIndexId}
                className="block text-xs font-medium text-ink-muted"
              >
                模拟器实例索引覆盖 (emulator_index_override)
              </label>
              <div className={`${INPUT_FRAME_CLASS} mt-1.5 max-w-[240px]`}>
                <input
                  id={emuIndexId}
                  type="number"
                  min={0}
                  step={1}
                  value={draft.emulator_index_override ?? ""}
                  disabled={saving || deleting}
                  placeholder={`跟随游戏默认 (${effectiveGame.emulator_index ?? 0})`}
                  onChange={(event) =>
                    handleEmulatorIndexChange(event.target.value)
                  }
                  className={`${INPUT_MONO_CLASS} optical-tabular`}
                />
              </div>
              <p className="mt-1 text-xs leading-5 text-ink-muted">
                留空表示跟随关联游戏的默认模拟器索引；填写数字可单流程切号多开。
              </p>
            </div>
          ) : null}
          <div className="min-w-0">
            <label
              htmlFor={externalLogId}
              className="block text-xs font-medium text-ink-muted"
            >
              外部日志路径 (external_log_path)
            </label>
            <div className={`${INPUT_FRAME_CLASS} mt-1.5`}>
              <input
                id={externalLogId}
                type="text"
                value={draft.external_log_path ?? ""}
                disabled={saving || deleting}
                spellCheck={false}
                autoComplete="off"
                placeholder="选填：留空则纯 stdout 闭环监控"
                onChange={(event) =>
                  updateDraft({ external_log_path: event.target.value })
                }
                className={INPUT_MONO_CLASS}
              />
            </div>
          </div>
        </div>
      </section>
    </div>
  );

  const renderTasksTab = () => (
    <div className={SECTION_CLASS}>
      <ToolConfigPanel
        tool={tool}
        adapter={adapter}
        embedded
        onSaved={() => {
          void refreshState();
        }}
      />
    </div>
  );

  const renderWatchdogTab = () => (
    <div className={SECTION_CLASS}>
      <ToolWatchdogSection
        toolId={tool.id}
        value={mergedWatchdog}
        externalLogPath={draft.external_log_path}
        onChange={(nextWatchdog) => updateDraft({ watchdog: nextWatchdog })}
      />
    </div>
  );

  const renderPolicyTab = () => (
    <div className="space-y-3">
      <section className={SECTION_CLASS}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold tracking-tight text-ink-primary">启停策略</h3>
            <p className="mt-1 text-xs leading-5 text-ink-secondary">
              控制本流程运行前后游戏与模拟器的启停行为；默认跟随所属游戏的起停规则。
            </p>
          </div>
          <span className={`${DETAIL_PILL_CLASS} bg-surface-1 text-ink-secondary`}>
            {policyOverrideActive
              ? `覆写 · ${POLICY_SHORT_LABELS[effectivePolicy]}`
              : `跟随默认 · ${POLICY_SHORT_LABELS[gameDefaultPolicy]}`}
          </span>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <OpticalSegmentedControl<PolicyMode>
            options={POLICY_MODE_OPTIONS}
            value={policyOverrideActive ? "override" : "inherit"}
            onChange={handlePolicyModeChange}
            ariaLabel="流程启停策略模式"
          />
          <span className="text-xs text-ink-secondary">
            {policyOverrideActive
              ? `当前覆写策略：${POLICY_SHORT_LABELS[effectivePolicy]}`
              : `当前跟随游戏默认：${POLICY_SHORT_LABELS[gameDefaultPolicy]}（${getProcessPolicyLabel(
                  gameDefaultPolicy
                )}）`}
          </span>
        </div>

        {!policyOverrideActive ? (
          <div className="mt-3 rounded-opt-md bg-surface-1 px-3 py-2.5">
            <p className="text-xs font-medium text-ink-primary">
              当前游戏默认策略：{POLICY_SHORT_LABELS[gameDefaultPolicy]}（
              {getProcessPolicyLabel(gameDefaultPolicy)}）
            </p>
            <p className="mt-1 text-xs leading-5 text-ink-secondary">
              {POLICY_DESCRIPTIONS[gameDefaultPolicy]}
            </p>
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <div className="max-w-[300px]">
              <span className={FIELD_LABEL_CLASS}>
                流程管控策略 (process_policy_override)
              </span>
              <OpticalSelect<ProcessControlPolicy>
                options={PROCESS_POLICY_SELECT_OPTIONS}
                value={effectivePolicy}
                onChange={handlePolicyPresetChange}
                ariaLabel="流程管控策略"
                disabled={saving || deleting}
                size="md"
                className="mt-1.5 w-full"
                triggerClassName="w-full"
              />
            </div>
            <OpticalCollapse
              open={effectivePolicy === "custom"}
              allowOverflowWhenSettled
            >
              <div className="space-y-3 rounded-opt-md bg-surface-1 p-3">
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={customPolicyForm.preStartEmulator}
                      disabled={saving || deleting}
                      onChange={(event) =>
                        updateCustomPolicy({
                          preStartEmulator: event.target.checked,
                        })
                      }
                      aria-label="拉起模拟器与游戏 (pre_start_emulator)"
                      className="h-3.5 w-3.5 shrink-0 rounded"
                    />
                    拉起模拟器与游戏 (pre_start_emulator)
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-ink-secondary">
                    <input
                      type="checkbox"
                      checked={customPolicyForm.preKillStale}
                      disabled={saving || deleting}
                      onChange={(event) =>
                        updateCustomPolicy({
                          preKillStale: event.target.checked,
                        })
                      }
                      aria-label="启动前清理旧残留进程 (pre_kill_stale)"
                      className="h-3.5 w-3.5 shrink-0 rounded"
                    />
                    启动前清理旧残留进程 (pre_kill_stale)
                  </label>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <label
                      htmlFor={preWaitId}
                      className="block text-xs font-medium text-ink-muted"
                    >
                      就绪缓冲（秒）(pre_wait_sec)
                    </label>
                    <div className={`${INPUT_FRAME_CLASS} mt-1.5`}>
                      <input
                        id={preWaitId}
                        type="number"
                        min={0}
                        max={180}
                        step={1}
                        value={customPolicyForm.preWaitSec}
                        disabled={saving || deleting}
                        onChange={(event) =>
                          updateCustomPolicy({
                            preWaitSec: parseBoundedInt(
                              event.target.value,
                              0,
                              0,
                              180
                            ),
                          })
                        }
                        className={`${INPUT_MONO_CLASS} optical-tabular`}
                      />
                    </div>
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor={preCmdId}
                      className="block text-xs font-medium text-ink-muted"
                    >
                      前置命令（可选）(pre_launch_cmd)
                    </label>
                    <div className={`${INPUT_FRAME_CLASS} mt-1.5`}>
                      <input
                        id={preCmdId}
                        type="text"
                        value={customPolicyForm.preLaunchCmd}
                        disabled={saving || deleting}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder="如前置初始化命令"
                        onChange={(event) =>
                          updateCustomPolicy({
                            preLaunchCmd: event.target.value,
                          })
                        }
                        className={INPUT_MONO_CLASS}
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <span className="block text-xs font-medium text-ink-muted">
                      最终成功 (post_on_success)
                    </span>
                    <OpticalSelect<CustomPolicySuccessAction>
                      options={POST_SUCCESS_SELECT_OPTIONS}
                      value={customPolicyForm.postOnSuccess}
                      onChange={(value) =>
                        updateCustomPolicy({ postOnSuccess: value })
                      }
                      ariaLabel="最终成功 (post_on_success)"
                      disabled={saving || deleting}
                      size="md"
                      className="mt-1.5 w-full"
                      triggerClassName="w-full"
                    />
                  </div>
                  <div className="min-w-0">
                    <span className="block text-xs font-medium text-ink-muted">
                      最终失败 / 卡死 (post_on_failure)
                    </span>
                    <OpticalSelect<CustomPolicyFailureAction>
                      options={POST_FAILURE_SELECT_OPTIONS}
                      value={customPolicyForm.postOnFailure}
                      onChange={(value) =>
                        updateCustomPolicy({ postOnFailure: value })
                      }
                      ariaLabel="最终失败 (post_on_failure)"
                      disabled={saving || deleting}
                      size="md"
                      className="mt-1.5 w-full"
                      triggerClassName="w-full"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <label
                      htmlFor={postDelayId}
                      className="block text-xs font-medium text-ink-muted"
                    >
                      关前等待（秒）(post_delay_sec)
                    </label>
                    <div className={`${INPUT_FRAME_CLASS} mt-1.5`}>
                      <input
                        id={postDelayId}
                        type="number"
                        min={0}
                        max={60}
                        step={1}
                        value={customPolicyForm.postDelaySec}
                        disabled={saving || deleting}
                        onChange={(event) =>
                          updateCustomPolicy({
                            postDelaySec: parseBoundedInt(
                              event.target.value,
                              0,
                              0,
                              60
                            ),
                          })
                        }
                        className={`${INPUT_MONO_CLASS} optical-tabular`}
                      />
                    </div>
                  </div>
                  <div className="min-w-0">
                    <label
                      htmlFor={killProcsId}
                      className="block text-xs font-medium text-ink-muted"
                    >
                      受控进程（逗号分隔）(extra_kill_processes)
                    </label>
                    <div className={`${INPUT_FRAME_CLASS} mt-1.5`}>
                      <input
                        id={killProcsId}
                        type="text"
                        value={customPolicyForm.extraKillProcesses}
                        disabled={saving || deleting}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder="如 dnplayer.exe, ZenlessZoneZero.exe"
                        onChange={(event) =>
                          updateCustomPolicy({
                            extraKillProcesses: event.target.value,
                          })
                        }
                        className={INPUT_MONO_CLASS}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </OpticalCollapse>
            {effectivePolicy !== "custom" ? (
              <p className="text-xs leading-5 text-ink-secondary">
                {POLICY_DESCRIPTIONS[effectivePolicy]}
              </p>
            ) : null}
          </div>
        )}
      </section>

      {effectiveGame ? (
        <section className={SECTION_CLASS}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold tracking-tight text-ink-primary">窗口控制</h3>
              <p className="mt-1 text-xs leading-5 text-ink-secondary">
                为本流程单独覆写游戏窗口定位与启动参数；默认跟随所属游戏的窗口控制预设。
              </p>
            </div>
            <span className={`${DETAIL_PILL_CLASS} bg-surface-1 text-ink-secondary`}>
              {windowOverrideActive ? "本流程独立覆写" : "跟随游戏默认"}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <OpticalSegmentedControl<WindowModeChoice>
              options={POLICY_MODE_OPTIONS}
              value={windowOverrideActive ? "override" : "inherit"}
              onChange={handleWindowModeChange}
              ariaLabel="流程窗口控制模式"
            />
            <span className="text-xs text-ink-secondary">
              {windowOverrideActive
                ? "当前覆写：本流程独立窗口参数"
                : `当前跟随游戏默认：${gameWindowSummary}`}
            </span>
            {windowOverrideActive || tool.window_control_override != null ? (
              <button
                type="button"
                onClick={() => void handleRestoreWindowDefault()}
                disabled={controlsDisabled}
                className={`${DETAIL_BTN_SM_CLASS} optical-btn-tonal`}
              >
                恢复跟随游戏默认
              </button>
            ) : null}
          </div>
          {!windowOverrideActive ? (
            <div className="mt-3 rounded-opt-md bg-surface-1 px-3 py-2.5 text-xs leading-5 text-ink-secondary">
              游戏默认窗口策略：{gameWindowSummary}
            </div>
          ) : (
            <div className="mt-3">
              <GameWindowPanel
                game={effectiveGame}
                open={true}
                embedded
                windowControl={selectedWindowControl}
                saveLabel="保存流程窗口覆写"
                onSave={handleSaveWindowOverride}
              />
            </div>
          )}
        </section>
      ) : null}
    </div>
  );

  const activeTabLabel =
    DETAIL_TABS.find((item) => item.value === activeTab)?.label ?? "";

  return (
    <div className="min-w-0 space-y-4" data-testid="process-detail-view">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-opt-lg bg-surface-2 px-4 py-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className={`${DETAIL_BTN_SM_CLASS} optical-btn-tonal`}
          >
            ← 返回脚本库
          </button>
          <span
            className="min-w-0 truncate text-xs text-ink-secondary"
            title={`${gameLabel} / ${toolUnitLabel} / ${displayName}`}
          >
            {gameLabel} / {toolUnitLabel} / {displayName}
          </span>
          {onOpenAdapterEditor ? (
            <button
              type="button"
              onClick={() => onOpenAdapterEditor?.(adapterId)}
              title="查看或编辑适配器契约"
              className={`${DETAIL_PILL_CLASS} cursor-pointer bg-accent-bg font-mono text-accent-fg`}
            >
              {adapterId}
            </button>
          ) : (
            <span className={`${DETAIL_PILL_CLASS} bg-accent-bg font-mono text-accent-fg`}>
              {adapterId}
            </span>
          )}
          <span
            role="status"
            className={`${DETAIL_PILL_CLASS} gap-1 ${statusBadgeClass}`}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                isRunning
                  ? "animate-pulse bg-status-success"
                  : siblingRunningName
                    ? "bg-status-warning"
                    : "bg-ink-subtle"
              }`}
              aria-hidden="true"
            />
            {statusText}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void (isRunning ? handleStop() : handleRun())}
            disabled={
              isRunning
                ? controlsDisabled
                : controlsDisabled || Boolean(siblingRunningName)
            }
            className={`${DETAIL_BTN_CLASS} ${
              isRunning
                ? "optical-btn-tonal text-status-danger"
                : "optical-btn-primary"
            }`}
          >
            {isRunning ? (
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {isRunning ? "停止运行" : "立即运行"}
          </button>
          {isDirty ? (
            <span
              className="text-xs font-medium text-status-warning"
              title="有未保存修改"
            >
              未保存
            </span>
          ) : null}
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={!isDirty || controlsDisabled}
            aria-busy={saving || undefined}
            className={`${DETAIL_BTN_CLASS} ${
              isDirty ? "optical-btn-primary" : "optical-btn-tonal"
            }`}
          >
            <Save className="h-3.5 w-3.5" aria-hidden="true" />
            保存配置
          </button>
          <button
            type="button"
            onClick={() => void handleLaunchGui()}
            disabled={controlsDisabled}
            className={`${DETAIL_BTN_CLASS} optical-btn-tonal`}
          >
            原版 GUI
          </button>
          <button
            type="button"
            onClick={onOpenToolSettings}
            disabled={controlsDisabled}
            className={`${DETAIL_BTN_CLASS} optical-btn-tonal`}
          >
            工具设置
          </button>
          <button
            type="button"
            onClick={() => {
              if (!controlsDisabled) setConfirmDelete(true);
            }}
            disabled={controlsDisabled}
            className={`${DETAIL_BTN_CLASS} optical-btn-tonal text-status-danger`}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            删除流程
          </button>
        </div>
      </header>

      <div className="space-y-3">
        <div
          role="tablist"
          aria-label="流程配置分区"
          className="flex flex-wrap items-center gap-1 px-1"
        >
          {DETAIL_TABS.map((tab) => {
            const active = activeTab === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(tab.value)}
                className={tabButtonClass(active)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div role="tabpanel" aria-label={activeTabLabel}>
          {activeTab === "params"
            ? renderParamsTab()
            : activeTab === "tasks"
              ? renderTasksTab()
              : activeTab === "watchdog"
                ? renderWatchdogTab()
                : renderPolicyTab()}
        </div>
      </div>

      {confirmDelete ? (
        <ConfirmDialog
          open
          title="删除流程"
          description={
            <>
              确定删除流程{" "}
              <span className="font-medium text-ink-primary">{displayName}</span>{" "}
              吗？此操作不可撤销，不会删除磁盘上的工具本体文件。
            </>
          }
          details={[
            `流程 ID：${tool.id}`,
            `工具目录：${rootDir || "未绑定"}`,
            `关联游戏：${gameLabel}`,
          ]}
          confirmLabel="删除流程"
          cancelLabel="取消"
          tone="danger"
          busy={deleting}
          onConfirm={() => void handleDeleteConfirm()}
          onCancel={() => {
            if (!deleting) setConfirmDelete(false);
          }}
        />
      ) : null}
    </div>
  );
}

export default ProcessDetailView;
