import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ChevronDown,
  Copy,
  Globe,
  Monitor,
  Play,
  Square,
  Trash2,
} from "lucide-react";
import {
  checkToolUpdate,
  deleteTool,
  executeToolUpdate,
  getToolUpdateProgress,
  inspectToolCli,
  launchToolGui,
  pickDialogPath,
  runTool,
  saveTool,
  stopToolTask,
  takeoverToolWeb,
} from "../../api/client.js";
import type {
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
import {
  OpticalCollapse,
  OpticalSelect,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";
import { ToolWatchdogSection } from "./ToolWatchdogSection.js";
import {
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
}

type PathFieldKey =
  | "root_dir"
  | "cli_exec_path"
  | "gui_exec_path"
  | "external_log_path";

const UPDATE_POLL_INTERVAL_MS = 1200;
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

const INPUT_FRAME_CLASS =
  "optical-prism prism-focus-within rounded-opt-md bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover";

const TONAL_BUTTON_CLASS =
  "optical-btn-tonal inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50";

const SMALL_TONAL_BUTTON_CLASS =
  "optical-btn-tonal inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50";

const GHOST_ICON_BUTTON_CLASS =
  "optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-40";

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

function hasCliFlag(raw: string, flag: string): boolean {
  return splitCliTokens(raw).some(
    (token) => token === flag || token.startsWith(`${flag}=`)
  );
}

function toggleCliFlag(raw: string, flag: string): string {
  const tokens = splitCliTokens(raw);
  const existingIndex = tokens.findIndex(
    (token) => token === flag || token.startsWith(`${flag}=`)
  );
  if (existingIndex >= 0) {
    tokens.splice(existingIndex, 1);
  } else {
    tokens.push(flag);
  }
  return tokens.join(" ");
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

interface SectionHeaderProps {
  index: string;
  title: string;
  subtitle: string;
}

function SectionHeader({ index, title, subtitle }: SectionHeaderProps) {
  return (
    <div className="mb-2 flex items-baseline gap-2">
      <span className="optical-tabular font-mono text-[10px] font-semibold tracking-wider text-ink-subtle">
        {index}
      </span>
      <h4 className="text-xs font-semibold text-ink-primary">
        {title}
        <span className="ml-1.5 text-[10px] font-medium uppercase tracking-wider text-ink-muted">
          {subtitle}
        </span>
      </h4>
    </div>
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
      className={`inline-flex max-w-full items-center gap-1 truncate rounded-full bg-surface-1 px-2.5 py-0.5 text-[10px] font-medium text-ink-muted ${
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
          className={`w-full bg-transparent px-2.5 py-1.5 text-xs text-ink-primary outline-none placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-60 ${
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
            className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:font-sans placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-60"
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
 * borderless Z2 surface, demoted metadata strip, 3-tier action hierarchy and a
 * measured-height `OpticalCollapse` editor body separated by hairlines only.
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
}: ToolCardProps) {
  const { refreshState } = useGabStore();
  const toast = useGabToast();

  const isRunning = Boolean(runningSnapshot);
  const siblingRunning = (siblingRunningName ?? "").trim();
  const hasSiblingRunning = siblingRunning.length > 0;
  const displayName = (tool.name || tool.id || "未命名脚本").trim();

  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<ToolConfig>(() => tool);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const [pickingField, setPickingField] = useState<PathFieldKey | null>(null);
  const [cliLoading, setCliLoading] = useState(false);
  const [cliError, setCliError] = useState<string | null>(null);
  const [cliInspect, setCliInspect] = useState<ToolInspectCliResponse | null>(
    null
  );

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
  const emuIndexId = useId();

  const isDirty = !deepEqual(draft, tool);
  const controlsDisabled = busy || saving || deleting;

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
      stopUpdatePolling();
    };
  }, [stopUpdatePolling]);

  // Reset transient tool-scoped UI state whenever the card switches.
  useEffect(() => {
    stopUpdatePolling();
    setUpdating(false);
    setUpdateProgress(null);
    setUpdateCheckResult(null);
    setCliInspect(null);
    setCliError(null);
    setCliLoading(false);
    setConfirmDelete(false);
    setPickingField(null);
  }, [tool.id, stopUpdatePolling]);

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
  const isEmulatorGame = associatedGame
    ? (associatedGame.platform ?? "emulator") === "emulator"
    : false;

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

  const cliOptions = useMemo<readonly ToolCliOption[]>(() => {
    if (!cliInspect) return [];
    const merged: ToolCliOption[] = [];
    const seen = new Set<string>();
    const items = [...(cliInspect.options ?? []), ...(cliInspect.subcommands ?? [])];
    for (const item of items) {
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

  const effectiveMode = (
    tool.effective_execution_mode ||
    tool.execution_mode ||
    tool.execution_mode_override ||
    ""
  ).trim();
  const executionModeLabel = getExecutionModeLabel(effectiveMode || undefined);
  const adapterId = (tool.adapter_id || "").trim() || "generic";
  const rootDirBound = Boolean((tool.root_dir ?? "").trim());
  const enabledTaskCount = (tool.task_overrides ?? []).filter(
    (item) => item.enabled
  ).length;
  const presetPillLabel = tool.config_override_enabled
    ? tool.config_override_mode === "blackbox"
      ? "黑盒模板"
      : `沙盒预设 (${enabledTaskCount} 项)`
    : "";
  const headerVersion = (tool.update?.current_version ?? "").trim() || "未知";

  const statusDotClass = isRunning
    ? "bg-status-success animate-pulse"
    : hasSiblingRunning
      ? "bg-status-warning"
      : "bg-ink-subtle";
  const statusLabel = isRunning
    ? "运行中"
    : hasSiblingRunning
      ? "同目录其他流程运行中"
      : "空闲";

  const currentVersionLabel =
    (updateCheckResult?.current_version || mergedUpdate.current_version || "未知").trim() ||
    "未知";
  const latestVersionLabel =
    (updateCheckResult?.latest_version || mergedUpdate.latest_version || "未知").trim() ||
    "未知";
  const hasUpdateFlag = updateCheckResult?.has_update === true;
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
      setDraft(saved);
      await refreshState();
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
    if (busy || saving || deleting || isRunning || hasSiblingRunning) return;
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

  const handleInspectCli = async (runProbe: boolean) => {
    if (cliLoading) return;
    setCliLoading(true);
    setCliError(null);
    try {
      const response = await inspectToolCli({
        exec_path: (draft.cli_exec_path ?? "").trim(),
        adapter_id: (draft.adapter_id ?? "").trim(),
        root_dir: (draft.root_dir ?? "").trim(),
        run_probe: runProbe,
        execution_mode_override: (draft.execution_mode_override ?? "").trim(),
      });
      if (!response.success) {
        setCliInspect(null);
        setCliError(response.error || "加载 CLI 参数声明失败");
        return;
      }
      setCliInspect(response);
    } catch (err: unknown) {
      setCliError(errorMessage(err, "加载 CLI 参数声明失败"));
    } finally {
      setCliLoading(false);
    }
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

  const cliArgsValue = draft.cli_args ?? "";
  const hasWebUi = (tool.web_ui_url ?? "").trim().length > 0;

  return (
    <article
      className="rounded-2xl bg-surface-2 p-4"
      aria-label={`脚本卡片 ${displayName}`}
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${statusDotClass}`}
              title={statusLabel}
              aria-hidden="true"
            />
            <span className="sr-only">{statusLabel}</span>
            <h3 className="min-w-0 truncate text-sm font-semibold text-ink-primary">
              {displayName}
            </h3>
            <span className="optical-tabular shrink-0 font-mono text-xs text-ink-muted">
              {headerVersion}
            </span>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <MetaPill title="适配器" mono>
              {adapterId}
            </MetaPill>
            <MetaPill title="生效执行模式">{executionModeLabel}</MetaPill>
            <MetaPill title={tool.root_dir || "未绑定根目录"}>
              {rootDirBound ? "已绑定目录" : "未绑定目录"}
            </MetaPill>
            {presetPillLabel ? (
              <MetaPill title="非破坏性运行预设">{presetPillLabel}</MetaPill>
            ) : null}
            {hasSiblingRunning && !isRunning ? (
              <span
                role="status"
                className="inline-flex max-w-full items-center gap-1.5 truncate rounded-full bg-surface-1 px-2.5 py-1 text-[11px] font-medium text-status-warning"
              >
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-warning"
                  aria-hidden="true"
                />
                同目录互斥: {siblingRunning} 运行中
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {/* Primary action */}
          {isRunning ? (
            <button
              type="button"
              onClick={() => void handleStop()}
              disabled={controlsDisabled}
              className="inline-flex h-8 min-w-[72px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-status-danger px-3.5 text-xs font-medium text-canvas transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
              停止
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleRun()}
              disabled={hasSiblingRunning || controlsDisabled}
              className="optical-btn-primary inline-flex h-8 min-w-[72px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
              运行
            </button>
          )}

          {/* Tonal secondary actions */}
          <button
            type="button"
            onClick={() => void handleLaunchClient()}
            disabled={controlsDisabled}
            title="无参启动脚本客户端"
            aria-label="启动客户端"
            className="optical-btn-tonal inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Monitor className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => onOpenConfig(tool)}
            disabled={controlsDisabled}
            className={`${TONAL_BUTTON_CLASS} min-w-[76px]`}
          >
            运行预设
          </button>
          <button
            type="button"
            onClick={() => onOpenAdapter(tool)}
            disabled={controlsDisabled}
            className={`${TONAL_BUTTON_CLASS} min-w-[64px]`}
          >
            适配器
          </button>
          {hasWebUi ? (
            <button
              type="button"
              onClick={() => void handleWebTakeover()}
              disabled={controlsDisabled}
              title="接管 WebUI"
              aria-label="接管 WebUI"
              className="optical-btn-tonal inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}

          {/* Ghost utility actions */}
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={expanded ? "收起配置" : "展开配置"}
            title={expanded ? "收起配置" : "展开配置"}
            onClick={() => setExpanded((prev) => !prev)}
            className="optical-btn-ghost inline-flex h-8 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2.5 text-xs font-medium"
          >
            <ChevronDown
              className={`h-3.5 w-3.5 transition-transform duration-200 ${
                expanded ? "rotate-180" : ""
              }`.trim()}
              aria-hidden="true"
            />
            {expanded ? "收起配置" : "展开配置"}
          </button>
          <button
            type="button"
            onClick={() => void handleClone()}
            disabled={controlsDisabled}
            title="克隆流程"
            aria-label="克隆流程"
            className={GHOST_ICON_BUTTON_CLASS}
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            disabled={controlsDisabled}
            title="删除"
            aria-label="删除"
            className={`${GHOST_ICON_BUTTON_CLASS} hover:text-status-danger`}
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      </header>

      <OpticalCollapse open={expanded}>
        <div className="pt-4">
          {/* Section A · Runtime & CLI */}
          <section className="min-w-0">
            <SectionHeader
              index="01"
              title="运行参数与 CLI 对照"
              subtitle="Runtime & CLI"
            />
            <div className="grid grid-cols-1 gap-3">
              <div className="min-w-0">
                <TextField
                  label="CLI 参数 (cli_args)"
                  value={cliArgsValue}
                  onChange={(next) => updateDraft({ cli_args: next })}
                  placeholder="例如：--task daily --auto"
                  mono
                  disabled={controlsDisabled}
                />
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleInspectCli(false)}
                    disabled={cliLoading || controlsDisabled}
                    className={SMALL_TONAL_BUTTON_CLASS}
                  >
                    加载参数声明
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleInspectCli(true)}
                    disabled={cliLoading || controlsDisabled}
                    className={SMALL_TONAL_BUTTON_CLASS}
                  >
                    探测 --help
                  </button>
                  {cliInspect?.probe_status ? (
                    <span className="text-[11px] text-ink-muted">
                      {cliInspect.probe_status}
                    </span>
                  ) : null}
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
                  <div className="mt-3">
                    <p className="text-[11px] font-medium text-ink-muted">
                      可用参数（点击追加或移除）
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {cliOptions.map((option, index) => {
                        const flag = resolveCliFlag(option);
                        if (!flag) return null;
                        const active = hasCliFlag(cliArgsValue, flag);
                        return (
                          <button
                            key={`${flag}-${index}`}
                            type="button"
                            title={resolveCliOptionTitle(option)}
                            disabled={controlsDisabled}
                            onClick={() =>
                              updateDraft({
                                cli_args: toggleCliFlag(cliArgsValue, flag),
                              })
                            }
                            className={`inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded-full px-2.5 py-1 font-mono text-[10px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                              active
                                ? "bg-accent-bg text-ink-primary"
                                : "bg-surface-1 text-ink-secondary hover:bg-surface-3"
                            }`.trim()}
                          >
                            <span className="truncate">
                              {resolveCliOptionLabel(option)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {cliPresets.length > 0 ? (
                  <div className="mt-3">
                    <p className="text-[11px] font-medium text-ink-muted">
                      参数预设（点击套用）
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {cliPresets.map((preset, index) => {
                        const presetArgs = preset.args ?? "";
                        const label =
                          preset.label || preset.name || `预设 ${index + 1}`;
                        const active =
                          cliArgsValue.trim() === presetArgs.trim();
                        return (
                          <button
                            key={`${label}-${index}`}
                            type="button"
                            title={
                              preset.desc ||
                              preset.description ||
                              presetArgs ||
                              label
                            }
                            disabled={controlsDisabled}
                            onClick={() =>
                              updateDraft({ cli_args: presetArgs })
                            }
                            className={`inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded-full px-2.5 py-1 text-[10px] font-medium transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
                              active
                                ? "bg-accent-bg text-ink-primary"
                                : "bg-surface-1 text-ink-secondary hover:bg-surface-3"
                            }`.trim()}
                          >
                            <span className="truncate">{label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>

              {isEmulatorGame ? (
                <div className="min-w-0">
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
                      className="optical-tabular w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:font-sans placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:opacity-60"
                    />
                  </div>
                  <p className="mt-1 text-[11px] leading-4 text-ink-muted">
                    留空表示跟随关联游戏的默认模拟器索引。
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

              <div className="min-w-0">
                <ToggleRow
                  label="需要管理员权限 (require_admin)"
                  description="运行或启动客户端时请求 UAC 提权"
                  checked={Boolean(draft.require_admin)}
                  disabled={controlsDisabled}
                  onChange={(next) => updateDraft({ require_admin: next })}
                />
              </div>
            </div>
          </section>

          {/* Section B · Paths & Ownership */}
          <section className="mt-4 min-w-0 border-t border-divider/60 pt-4">
            <SectionHeader
              index="02"
              title="路径、归属与外部日志"
              subtitle="Paths & Ownership"
            />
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
                <PathField
                  label="外部日志路径 (external_log_path)"
                  value={draft.external_log_path ?? ""}
                  onChange={(next) =>
                    updateDraft({ external_log_path: next })
                  }
                  onBrowse={() => void handleBrowsePath("external_log_path")}
                  browsing={pickingField === "external_log_path"}
                  disabled={controlsDisabled}
                  placeholder="选填：留空则纯 stdout 闭环监控"
                />
              </div>
            </div>
          </section>

          {/* Section C · 3-stage Watchdog */}
          <section className="mt-4 min-w-0 border-t border-divider/60 pt-4">
            <SectionHeader
              index="03"
              title="三阶段看门狗"
              subtitle="Watchdog"
            />
            <ToolWatchdogSection
              value={mergedWatchdog}
              externalLogPath={draft.external_log_path}
              onChange={(nextW) => updateDraft({ watchdog: nextW })}
            />
          </section>

          {/* Section D · Version & Update */}
          <section className="mt-4 min-w-0 border-t border-divider/60 pt-4">
            <SectionHeader
              index="04"
              title="版本检测与更新"
              subtitle="Version & Update"
            />
            <div className="flex flex-wrap items-center gap-2">
              <span className="optical-tabular rounded-full bg-surface-1 px-2.5 py-1 font-mono text-[11px] text-ink-secondary">
                {currentVersionLabel}
              </span>
              <span className="text-xs text-ink-subtle" aria-hidden="true">
                →
              </span>
              <span className="optical-tabular rounded-full bg-surface-1 px-2.5 py-1 font-mono text-[11px] text-ink-secondary">
                {latestVersionLabel}
              </span>
              {hasUpdateFlag ? (
                <span className="rounded-full bg-surface-1 px-2 py-0.5 text-[10px] font-medium text-status-warning">
                  有可用更新
                </span>
              ) : null}
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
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

            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCheckUpdate()}
                disabled={
                  checkingUpdate ||
                  updating ||
                  controlsDisabled
                }
                className={TONAL_BUTTON_CLASS}
              >
                {checkingUpdate ? "检查中…" : "检查更新"}
              </button>
              <button
                type="button"
                onClick={() => void handleExecuteUpdate()}
                disabled={
                  updating ||
                  checkingUpdate ||
                  controlsDisabled ||
                  isRunning ||
                  hasSiblingRunning
                }
                className={TONAL_BUTTON_CLASS}
              >
                {updating ? "更新中…" : "执行更新"}
              </button>
            </div>

            {updateProgress ? (
              <div className="mt-3" role="status" aria-live="polite">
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
                  <span className="optical-tabular shrink-0 font-mono text-ink-secondary">
                    {Math.round(progressPercent)}%
                  </span>
                </div>
                <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-1">
                  <div
                    className={`h-full rounded-full transition-[width] duration-200 ${
                      progressIsError ? "bg-status-danger" : "bg-accent-fg"
                    }`.trim()}
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            ) : null}
          </section>
        </div>
      </OpticalCollapse>

      {/* Save strip (Zero-Gap: spacing lives inside the collapse child) */}
      <OpticalCollapse open={isDirty}>
        <div className="pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-divider/60 pt-4">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-status-warning">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-warning"
                aria-hidden="true"
              />
              有未保存修改
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={handleDiscard}
                disabled={controlsDisabled}
                className="optical-btn-ghost inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-3 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                放弃修改
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={controlsDisabled}
                className="optical-btn-primary inline-flex h-8 min-w-[92px] items-center justify-center whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? "保存中…" : "保存配置"}
              </button>
            </div>
          </div>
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
