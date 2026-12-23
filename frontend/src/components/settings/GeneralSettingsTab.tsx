import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Check,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  Monitor,
  Palette,
  Power,
  RefreshCw,
  Save,
  Settings,
  TriangleAlert,
} from "lucide-react";
import * as apiClient from "../../api/client.js";
import {
  applySelfUpdate,
  checkSelfUpdate,
  exitApp,
  fetchSelfUpdateStatus,
  getTrayStatus,
  openExternalUrl,
  pickDialogPath,
  saveGlobalSettings,
} from "../../api/client.js";
import type {
  BootAutostartStatus,
  CloseToTrayBehavior,
  GlobalPresetSettings,
  SelfUpdateCheckResponse,
  SelfUpdateStatus,
  TrayStatus,
  TrayStatusResponse,
} from "../../api/types.js";
import * as tauriLib from "../../lib/tauri.js";
import {
  OpticalCollapse,
  OpticalSegmentedControl,
  OpticalSelect,
  useOpticalConfig,
  type OpticalFontPreset,
  type OpticalSegmentedOption,
  type OpticalSelectOption,
  type OpticalTheme,
} from "../../optical/react/index.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { ConfirmDialog } from "../shell/ConfirmDialog.js";

type NormalizedSettings = Required<GlobalPresetSettings>;
type OnOffChoice = "on" | "off";
type UiDensityChoice = "comfortable" | "compact";
type MotionChoice = "standard" | "reduced";

interface ThemePresetOption {
  value: OpticalTheme;
  label: string;
  sublabel: string;
  dots: readonly [string, string, string];
}

interface LifecyclePromptLike {
  title: string;
  message: string;
  cancelText: string;
  confirmText: string;
  altText?: string;
  isDanger?: boolean;
}

interface LifecycleBridgeOptions {
  runningTools?: Record<string, { run_kind?: string } | undefined> | null;
  queueRunning?: boolean;
  hasActiveTasks?: boolean;
  onPrompt?: (prompt: LifecyclePromptLike) => string | Promise<string>;
  onAsk?: () => void | Promise<void>;
  onExit?: (stopRunningTools: boolean) => Promise<unknown>;
  onRestart?: () => Promise<unknown>;
}

interface TauriLifecycleBridge {
  exitGabCompletelyFromUI?: (options: LifecycleBridgeOptions) => Promise<boolean>;
  restartGabBackendFromSettings?: (
    options: LifecycleBridgeOptions
  ) => Promise<boolean>;
}

function getTauriLifecycleBridge(): TauriLifecycleBridge {
  const namespace = tauriLib as unknown as Record<string, unknown>;
  const bridge: TauriLifecycleBridge = {};
  if (typeof namespace.exitGabCompletelyFromUI === "function") {
    bridge.exitGabCompletelyFromUI = namespace.exitGabCompletelyFromUI as TauriLifecycleBridge["exitGabCompletelyFromUI"];
  }
  if (typeof namespace.restartGabBackendFromSettings === "function") {
    bridge.restartGabBackendFromSettings = namespace.restartGabBackendFromSettings as TauriLifecycleBridge["restartGabBackendFromSettings"];
  }
  return bridge;
}

const DEFAULT_SETTINGS: NormalizedSettings = {
  ui_density: "comfortable",
  terminal_font_size: 13,
  max_log_lines: 1500,
  confirm_before_delete: true,
  auto_scroll_terminal: true,
  default_emulator_dir: "",
  check_updates_on_startup: false,
  auto_clear_logs_on_run: false,
  auto_minimize_on_run: true,
  github_proxy_prefix: "https://ghfast.top/",
  http_proxy: "",
  close_to_tray_behavior: "minimize_to_tray",
  start_minimized_to_tray: false,
  silent_schedule_wakeup: true,
  tray_notifications_enabled: true,
  auto_start_on_boot: false,
};

const THEME_PRESETS: readonly ThemePresetOption[] = [
  {
    value: "oled",
    label: "OLED 纯黑",
    sublabel: "纯黑高对比",
    dots: ["#000000", "#121215", "#e4e4e7"],
  },
  {
    value: "deep-cyan",
    label: "Obsidian 暗色",
    sublabel: "Deep Cyan 深青",
    dots: ["#071014", "#0f232b", "#38bdf8"],
  },
  {
    value: "eclipse-red",
    label: "Eclipse Red",
    sublabel: "蚀红低蓝光",
    dots: ["#110709", "#241015", "#fb7185"],
  },
  {
    value: "white",
    label: "Alabaster 亮色",
    sublabel: "柔和浅色",
    dots: ["#f8fafc", "#e2e8f0", "#0f172a"],
  },
];

const MOTION_OPTIONS: readonly OpticalSegmentedOption<MotionChoice>[] = [
  { value: "standard", label: "标准" },
  { value: "reduced", label: "减弱" },
];

const ON_OFF_OPTIONS: readonly OpticalSegmentedOption<OnOffChoice>[] = [
  { value: "on", label: "开启" },
  { value: "off", label: "关闭" },
];

const FONT_OPTIONS: readonly OpticalSegmentedOption<OpticalFontPreset>[] = [
  { value: "geist", label: "Geist" },
  { value: "inter", label: "Inter" },
];

const CLOSE_BEHAVIOR_OPTIONS: readonly OpticalSelectOption<CloseToTrayBehavior>[] =
  [
    { value: "minimize_to_tray", label: "最小化到系统托盘" },
    { value: "ask", label: "每次询问" },
    { value: "exit", label: "直接退出应用" },
  ];

const UI_DENSITY_OPTIONS: readonly OpticalSegmentedOption<UiDensityChoice>[] = [
  { value: "comfortable", label: "舒适" },
  { value: "compact", label: "紧凑" },
];

const TERMINAL_FONT_SIZE_OPTIONS: readonly OpticalSelectOption<string>[] =
  Array.from({ length: 8 }, (_, index) => {
    const px = 11 + index;
    return { value: String(px), label: `${px} px` };
  });

const ACTIVE_TASK_STATUSES = new Set([
  "checking",
  "pending",
  "queued",
  "downloading",
  "extracting",
  "applying",
  "running",
]);

const POLL_INTERVAL_MS = 1500;

const INPUT_FRAME_CLASS =
  "optical-prism prism-focus-within rounded-lg bg-surface-3 transition-colors duration-150 focus-within:bg-surface-hover";

function toText(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function toBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function toNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeUiDensity(value: unknown): UiDensityChoice {
  const raw = typeof value === "string" ? value.trim().toLowerCase() : "";
  return raw === "compact" ? "compact" : "comfortable";
}

function normalizeCloseBehavior(value: unknown): CloseToTrayBehavior {
  if (value === "ask" || value === "exit" || value === "minimize_to_tray") {
    return value;
  }
  return DEFAULT_SETTINGS.close_to_tray_behavior;
}

function clampTerminalFontSize(value: number): number {
  return Math.min(18, Math.max(11, Math.round(value)));
}

function normalizeSettings(
  raw?: GlobalPresetSettings | null
): NormalizedSettings {
  const source: GlobalPresetSettings = raw ?? {};
  return {
    ui_density: normalizeUiDensity(source.ui_density),
    terminal_font_size: clampTerminalFontSize(
      toNumber(source.terminal_font_size, DEFAULT_SETTINGS.terminal_font_size)
    ),
    max_log_lines: Math.max(
      1,
      Math.round(
        toNumber(source.max_log_lines, DEFAULT_SETTINGS.max_log_lines)
      )
    ),
    confirm_before_delete: toBool(
      source.confirm_before_delete,
      DEFAULT_SETTINGS.confirm_before_delete
    ),
    auto_scroll_terminal: toBool(
      source.auto_scroll_terminal,
      DEFAULT_SETTINGS.auto_scroll_terminal
    ),
    default_emulator_dir: toText(
      source.default_emulator_dir,
      DEFAULT_SETTINGS.default_emulator_dir
    ),
    check_updates_on_startup: toBool(
      source.check_updates_on_startup,
      DEFAULT_SETTINGS.check_updates_on_startup
    ),
    auto_clear_logs_on_run: toBool(
      source.auto_clear_logs_on_run,
      DEFAULT_SETTINGS.auto_clear_logs_on_run
    ),
    auto_minimize_on_run: toBool(
      source.auto_minimize_on_run,
      DEFAULT_SETTINGS.auto_minimize_on_run
    ),
    github_proxy_prefix: toText(
      source.github_proxy_prefix,
      DEFAULT_SETTINGS.github_proxy_prefix
    ),
    http_proxy: toText(source.http_proxy, DEFAULT_SETTINGS.http_proxy),
    close_to_tray_behavior: normalizeCloseBehavior(
      source.close_to_tray_behavior
    ),
    start_minimized_to_tray: toBool(
      source.start_minimized_to_tray,
      DEFAULT_SETTINGS.start_minimized_to_tray
    ),
    silent_schedule_wakeup: toBool(
      source.silent_schedule_wakeup,
      DEFAULT_SETTINGS.silent_schedule_wakeup
    ),
    tray_notifications_enabled: toBool(
      source.tray_notifications_enabled,
      DEFAULT_SETTINGS.tray_notifications_enabled
    ),
    auto_start_on_boot: toBool(
      source.auto_start_on_boot,
      DEFAULT_SETTINGS.auto_start_on_boot
    ),
  };
}

function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  return fallback;
}

async function fetchLiveSelfUpdateStatus(): Promise<SelfUpdateStatus> {
  const namespace = apiClient as unknown as Record<string, unknown>;
  const getSelfUpdateStatusFn = namespace.getSelfUpdateStatus;
  if (typeof fetchSelfUpdateStatus === "function") {
    return fetchSelfUpdateStatus();
  }
  if (typeof getSelfUpdateStatusFn === "function") {
    return (getSelfUpdateStatusFn as () => Promise<SelfUpdateStatus>)();
  }
  throw new Error("self-update status API unavailable");
}

function StatusPill({
  dotClass,
  label,
}: {
  dotClass: string;
  label: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-1 text-[11px] text-ink-secondary">
      <span
        className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`}
        aria-hidden="true"
      />
      {label}
    </span>
  );
}

function ReadoutTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-surface-2 px-4 py-3">
      <p className="gab-eyebrow">{label}</p>
      <p className="optical-tabular mt-1 truncate font-mono text-sm text-ink-primary">
        {value}
      </p>
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const labelId = useId();
  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <div className="min-w-0">
        <p id={labelId} className="text-xs font-medium text-ink-primary">
          {label}
        </p>
        {hint ? (
          <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
            {hint}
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

function MaxLogLinesField({
  value,
  onChange,
}: {
  value: number;
  onChange: (next: number) => void;
}) {
  const inputId = useId();
  const [text, setText] = useState(() => String(value));

  useEffect(() => {
    setText(String(value));
  }, [value]);

  const handleChange = (raw: string) => {
    setText(raw);
    if (raw.trim() === "") return;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    onChange(Math.max(1, Math.round(parsed)));
  };

  const handleBlur = () => {
    if (text.trim() === "" || !Number.isFinite(Number(text))) {
      setText(String(value));
    }
  };

  return (
    <div className="flex items-start justify-between gap-3 py-2">
      <div className="min-w-0">
        <label
          htmlFor={inputId}
          className="block text-xs font-medium text-ink-primary"
        >
          最大日志行数 (max_log_lines)
        </label>
        <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
          终端保留的最大日志行数
        </p>
      </div>
      <div className="w-32 shrink-0">
        <div className={INPUT_FRAME_CLASS}>
          <input
            id={inputId}
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={text}
            onChange={(event) => handleChange(event.target.value)}
            onBlur={handleBlur}
            className="optical-tabular w-full bg-transparent px-2.5 py-1.5 text-right font-mono text-xs text-ink-primary outline-none"
          />
        </div>
      </div>
    </div>
  );
}

function MonospaceField({
  label,
  hint,
  value,
  placeholder,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  placeholder?: string;
  onChange: (next: string) => void;
}) {
  const inputId = useId();
  return (
    <div className="min-w-0">
      <label
        htmlFor={inputId}
        className="block text-xs font-medium text-ink-primary"
      >
        {label}
      </label>
      {hint ? (
        <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">{hint}</p>
      ) : null}
      <div className={`mt-1.5 ${INPUT_FRAME_CLASS}`}>
        <input
          id={inputId}
          type="text"
          value={value}
          spellCheck={false}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:text-ink-subtle"
        />
      </div>
    </div>
  );
}

export function GeneralSettingsTab() {
  const { config, updateConfig, refractionMode } = useOpticalConfig();
  const { state, selfUpdate, refreshState } = useGabStore();
  const toast = useGabToast();

  const serverSettings = state?.config?.settings;
  const serverSignature = useMemo(
    () => JSON.stringify(normalizeSettings(serverSettings)),
    [serverSettings]
  );

  const [draft, setDraft] = useState<NormalizedSettings>(() =>
    normalizeSettings(serverSettings)
  );
  const draftSignature = useMemo(() => JSON.stringify(draft), [draft]);
  const dirty = draftSignature !== serverSignature;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => {
    if (dirtyRef.current) return;
    setDraft((prev) => {
      const next = normalizeSettings(serverSettings);
      return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverSignature]);

  const patchDraft = useCallback((patch: Partial<GlobalPresetSettings>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  // Preview ui_density / terminal_font_size to the DOM immediately while editing.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const density = normalizeUiDensity(draft.ui_density);
    root.dataset.uiDensity = density;
    document.body.classList.toggle("density-compact", density === "compact");
    const fontSize = clampTerminalFontSize(draft.terminal_font_size);
    root.style.setProperty("--gab-terminal-font-size", `${fontSize}px`);
    root.style.setProperty("--terminal-font-size", `${fontSize}px`);
  }, [draft.terminal_font_size, draft.ui_density]);

  const [saving, setSaving] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);
  const [autostartWarning, setAutostartWarning] = useState<string | null>(
    null
  );
  const [trayStatus, setTrayStatus] = useState<TrayStatus | null>(null);
  const [autostartStatus, setAutostartStatus] =
    useState<BootAutostartStatus | null>(null);
  const [trayError, setTrayError] = useState<string | null>(null);

  const refreshTrayStatus = useCallback(async () => {
    try {
      const res: TrayStatusResponse = await getTrayStatus();
      if (res?.tray) {
        setTrayStatus(res.tray);
      } else if (res && typeof res.active === "boolean") {
        setTrayStatus({
          supported: Boolean(res.supported),
          active: res.active,
          state: res.state,
          tooltip: res.tooltip,
          is_admin: res.is_admin,
        });
      }
      if (res?.autostart) setAutostartStatus(res.autostart);
      setTrayError(null);
    } catch (error) {
      setTrayError(describeError(error, "无法读取托盘状态"));
    }
  }, []);

  useEffect(() => {
    void refreshTrayStatus();
  }, [refreshTrayStatus]);

  const tray = trayStatus ?? state?.tray_status ?? null;
  const trayActive = Boolean(tray?.active);
  const traySupported = Boolean(tray?.supported);
  const trayLabel = trayActive
    ? "运行中"
    : traySupported
      ? "未激活"
      : "不支持";
  const trayDot = trayActive
    ? "bg-status-success"
    : traySupported
      ? "bg-status-warning"
      : "bg-ink-subtle";

  const autostartLabel = !autostartStatus
    ? "待检测"
    : autostartStatus.available === false
      ? "不支持"
      : autostartStatus.state_label ||
        (autostartStatus.registered
          ? autostartStatus.enabled === false
            ? "已禁用"
            : "已注册"
          : "未注册");
  const autostartDot =
    autostartStatus?.available === false
      ? "bg-ink-subtle"
      : autostartStatus?.registered
        ? autostartStatus.enabled === false
          ? "bg-status-warning"
          : "bg-status-success"
        : "bg-status-warning";

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload = normalizeSettings(draft);
      const res = await saveGlobalSettings(payload);
      if (!res || res.success === false) {
        toast({
          type: "error",
          title: "保存通用设置失败",
          description: res?.error || "后端未确认保存结果",
        });
        return;
      }
      if (res.settings) {
        setDraft(normalizeSettings(res.settings));
      }
      if (typeof refreshState === "function") {
        await refreshState();
      }
      await refreshTrayStatus();
      const autostartSync = res.autostart_sync;
      if (autostartSync && !autostartSync.success) {
        const message =
          autostartSync.error ||
          autostartSync.message ||
          "Windows 计划任务注册未成功";
        setAutostartWarning(message);
        toast({
          type: "warning",
          title: "设置已保存，但开机自启动同步失败",
          description: message,
        });
      } else {
        setAutostartWarning(null);
        toast({
          type: "success",
          title: "通用设置已保存",
          description: "系统托盘、执行偏好与网络配置已同步。",
        });
      }
    } catch (error) {
      toast({
        type: "error",
        title: "保存通用设置失败",
        description: describeError(error, "无法保存全局设置"),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleBrowseDir = async () => {
    setPickingDir(true);
    try {
      const res = await pickDialogPath({
        mode: "folder",
        initial_dir: draft.default_emulator_dir || undefined,
        title: "选择默认模拟器目录",
      });
      if (res?.success && res.path) {
        patchDraft({ default_emulator_dir: res.path });
      } else if (res?.error) {
        toast({
          type: "error",
          title: "选择目录失败",
          description: res.error,
        });
      }
    } catch (error) {
      toast({
        type: "error",
        title: "选择目录失败",
        description: describeError(error, "无法打开目录选择对话框"),
      });
    } finally {
      setPickingDir(false);
    }
  };

  // -------------------------------------------------------------------------
  // Self-update & lifecycle state
  // -------------------------------------------------------------------------
  const [status, setStatus] = useState<SelfUpdateStatus | null>(
    selfUpdate ?? null
  );
  useEffect(() => {
    if (selfUpdate) setStatus(selfUpdate);
  }, [selfUpdate]);

  const [updateCheck, setUpdateCheck] =
    useState<SelfUpdateCheckResponse | null>(null);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false);
  const [confirmExitOpen, setConfirmExitOpen] = useState(false);
  const [confirmRestartOpen, setConfirmRestartOpen] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [restartingBackend, setRestartingBackend] = useState(false);

  const runningTaskCount = Object.values(state?.running_tools ?? {}).filter(
    (item) => item && item.run_kind !== "service"
  ).length;
  const queueRunning = Boolean(state?.queue_state?.running);
  const hasActiveTasks = runningTaskCount > 0 || queueRunning;

  const refreshSelfUpdateStatus = useCallback(async () => {
    try {
      const next = await fetchLiveSelfUpdateStatus();
      if (next && typeof next === "object") {
        setStatus(next);
        return next;
      }
      return null;
    } catch {
      return null;
    }
  }, []);

  const task = status?.task ?? null;
  const taskStatus = task?.status ?? "";
  const taskActive = ACTIVE_TASK_STATUSES.has(taskStatus);
  const rawTaskPercent = Number(task?.percent ?? 0);
  const taskPercent = Number.isFinite(rawTaskPercent)
    ? Math.min(100, Math.max(0, Math.round(rawTaskPercent)))
    : 0;

  useEffect(() => {
    if (!taskActive) return;
    const timer = window.setInterval(() => {
      void refreshSelfUpdateStatus();
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [taskActive, refreshSelfUpdateStatus]);

  const currentVersion =
    status?.current_version || updateCheck?.current_version || "—";
  const latestVersion =
    updateCheck?.latest_version ||
    status?.last_check?.latest_version ||
    "—";
  const rawInstallMode =
    updateCheck?.install_mode ??
    (status?.is_portable
      ? "portable"
      : status?.is_git_source
        ? "git_source"
        : "dev");
  const installMode =
    rawInstallMode === "portable" || rawInstallMode === "git_source"
      ? rawInstallMode
      : "dev";
  const hasUpdate = Boolean(
    updateCheck?.has_update ?? status?.last_check?.has_update
  );
  const canSelfUpdate = Boolean(
    updateCheck?.can_self_update ??
      (status?.is_portable || status?.is_git_source)
  );
  const isPortableInstall =
    updateCheck?.is_portable ??
    status?.is_portable ??
    installMode === "portable";
  const isGitSourceInstall =
    updateCheck?.is_git_source ??
    status?.is_git_source ??
    installMode === "git_source";
  const gitInfoRaw = updateCheck?.git_info;
  const gitInfo =
    gitInfoRaw && typeof gitInfoRaw === "object"
      ? (gitInfoRaw as Record<string, unknown>)
      : {};
  const gitDirty = gitInfo.dirty === true;
  const gitRequirementsChanged = gitInfo.requirements_changed === true;
  const gitDesktopChanged = gitInfo.desktop_changed === true;
  const recommendedAsset = updateCheck?.recommended_asset;
  const recommendedAssetUrl =
    recommendedAsset && typeof recommendedAsset === "object"
      ? toText(
          (recommendedAsset as Record<string, unknown>).url,
          ""
        ).trim()
      : "";
  // Treat an explicitly-missing recommended asset (null / object without url)
  // as blocked, while remaining compatible with older check responses that omit the field.
  const portableAssetMissing =
    isPortableInstall &&
    recommendedAsset !== undefined &&
    recommendedAsset !== null &&
    !recommendedAssetUrl
      ? true
      : isPortableInstall && recommendedAsset === null;
  const applyBlockReason =
    !hasUpdate
      ? "当前已是最新版本，无需更新"
      : !canSelfUpdate
        ? "当前运行形态不支持在线自更新"
        : isGitSourceInstall && gitDirty
          ? "检测到 Git 工作区存在未提交修改，更新前请先提交或清理"
          : taskActive
            ? "当前有 GAB 更新任务正在执行，请等待完成"
            : portableAssetMissing
              ? "远端 Release 缺少可用的便携更新包资产，无法自动更新"
              : "";
  const canApplyUpdate =
    hasUpdate && canSelfUpdate && !(isGitSourceInstall && gitDirty) && !portableAssetMissing;
  const targetVersion =
    updateCheck?.latest_version || latestVersion || "最新版本";
  const applyConfirmDetails: string[] = [];
  if (isGitSourceInstall) {
    if (gitRequirementsChanged) {
      applyConfirmDetails.push(
        "检测到 requirements.txt 有变更，重启时将自动同步 Python 依赖。"
      );
    }
    if (gitDesktopChanged) {
      applyConfirmDetails.push(
        "检测到桌面壳/启动器源码有变更，如需更新原生 exe 请在重启后运行 py scripts/build_desktop.py。"
      );
    }
  }
  const releaseUrl = updateCheck?.release_url ?? "";
  const releaseNotes =
    updateCheck?.release_notes ||
    status?.last_check?.release_notes ||
    "";
  const updateError =
    updateCheck?.error || status?.last_check?.error || "";

  const handleCheckUpdate = async () => {
    setChecking(true);
    try {
      const res = await checkSelfUpdate(true);
      if (!res) {
        toast({
          type: "error",
          title: "检查更新失败",
          description: "更新服务未返回结果",
        });
        return;
      }
      setUpdateCheck(res);
      if (res.error) {
        toast({
          type: "warning",
          title: "检查更新未完成",
          description: res.error,
        });
      } else if (res.has_update) {
        toast({
          type: "success",
          title: "发现新版本",
          description: res.latest_version
            ? `最新版本 ${res.latest_version}`
            : undefined,
        });
      } else {
        toast({
          type: "success",
          title: "当前已是最新版本",
          description: res.latest_version
            ? `最新版本 ${res.latest_version}`
            : undefined,
        });
      }
      await refreshSelfUpdateStatus();
    } catch (error) {
      toast({
        type: "error",
        title: "检查更新失败",
        description: describeError(error, "无法连接 GAB 更新服务"),
      });
    } finally {
      setChecking(false);
    }
  };

  const handleApplyUpdate = async () => {
    if (!canApplyUpdate || applying || taskActive) {
      if (applyBlockReason) {
        toast({
          type: "warning",
          title: "无法启动 GAB 升级",
          description: applyBlockReason,
        });
      }
      setConfirmApplyOpen(false);
      return;
    }
    setApplying(true);
    try {
      const res = await applySelfUpdate();
      if (!res || res.success === false) {
        toast({
          type: "error",
          title: "启动更新失败",
          description:
            res?.error || res?.message || "无法启动 GAB 自更新流程",
        });
        setConfirmApplyOpen(false);
        return;
      }
      toast({
        type: "info",
        title: "已启动 GAB 自更新",
        description:
          res.message ||
          (isGitSourceInstall
            ? "已开始拉取源码更新…"
            : "正在后台下载并校验更新包…"),
      });
      const next = await refreshSelfUpdateStatus();
      if (!next) {
        setStatus((prev) =>
          prev
            ? {
                ...prev,
                task: {
                  status: "downloading",
                  percent: 0,
                  message: res.message || "正在后台下载更新包…",
                },
              }
            : prev
        );
      }
    } catch (error) {
      toast({
        type: "error",
        title: "启动更新失败",
        description: describeError(error, "无法启动 GAB 自更新流程"),
      });
    } finally {
      setApplying(false);
      setConfirmApplyOpen(false);
    }
  };

  const handleRequestApplyUpdate = () => {
    if (!canApplyUpdate || taskActive) {
      if (applyBlockReason) {
        toast({
          type: "warning",
          title: "无法启动 GAB 升级",
          description: applyBlockReason,
        });
      }
      return;
    }
    setConfirmApplyOpen(true);
  };

  const handleRestartBackend = async () => {
    if (restartingBackend) return;
    setRestartingBackend(true);
    try {
      const bridge = getTauriLifecycleBridge();
      let ok = true;
      if (bridge.restartGabBackendFromSettings) {
        ok = await bridge.restartGabBackendFromSettings({
          runningTools: state?.running_tools ?? null,
          queueRunning,
          hasActiveTasks,
          onPrompt: () => "confirm",
        });
      } else {
        const namespace = apiClient as unknown as Record<string, unknown>;
        const restartFn =
          typeof namespace.restartGabBackend === "function"
            ? namespace.restartGabBackend
            : typeof namespace.restartRemoteServer === "function"
              ? namespace.restartRemoteServer
              : null;
        if (restartFn) {
          await (restartFn as () => Promise<unknown>)();
        }
      }
      if (!ok) {
        setConfirmRestartOpen(false);
        return;
      }
      toast({
        type: "info",
        title: "正在平滑重启 GAB 后端",
        description: "服务将在 1~2 秒内自动恢复连接…",
      });
      await refreshState();
      await refreshTrayStatus();
      toast({
        type: "success",
        title: "后台服务已重启并重新连接",
        description: "配置与远程访问监听已重新加载。",
      });
      setConfirmRestartOpen(false);
    } catch (error) {
      toast({
        type: "error",
        title: "平滑重启 GAB 后端失败",
        description: describeError(error, "无法重启 GAB 后台服务"),
      });
      setConfirmRestartOpen(false);
    } finally {
      setRestartingBackend(false);
    }
  };

  const handleOpenRelease = async () => {
    if (!releaseUrl) return;
    try {
      const res = await openExternalUrl(releaseUrl);
      if (res && res.success === false) {
        toast({
          type: "error",
          title: "打开 Release 页面失败",
          description: res.error || "无法唤起系统默认浏览器",
        });
      }
    } catch (error) {
      toast({
        type: "error",
        title: "打开 Release 页面失败",
        description: describeError(error, "无法唤起系统默认浏览器"),
      });
    }
  };

  const handleExit = async () => {
    setExiting(true);
    try {
      const bridge = getTauriLifecycleBridge();
      if (bridge.exitGabCompletelyFromUI) {
        const ok = await bridge.exitGabCompletelyFromUI({
          runningTools: state?.running_tools ?? null,
          queueRunning,
          hasActiveTasks,
          onPrompt: () => "confirm",
        });
        if (!ok) {
          setConfirmExitOpen(false);
          return;
        }
        toast({
          type: "info",
          title: "正在彻底退出 GAB",
          description: "后台服务即将停止，请稍候。",
        });
        setConfirmExitOpen(false);
        return;
      }
      const res = await exitApp(true);
      if (res && res.success === false) {
        toast({
          type: "error",
          title: "彻底退出 GAB 失败",
          description: res.error || res.message || "后端拒绝退出请求",
        });
        setConfirmExitOpen(false);
        return;
      }
      toast({
        type: "info",
        title: "正在彻底退出 GAB",
        description: "后台服务即将停止，请稍候。",
      });
      setConfirmExitOpen(false);
    } catch (error) {
      toast({
        type: "error",
        title: "彻底退出 GAB 失败",
        description: describeError(error, "无法退出 GAB"),
      });
      setConfirmExitOpen(false);
    } finally {
      setExiting(false);
    }
  };

  const showTaskProgress = Boolean(task && taskStatus && taskStatus !== "idle");

  return (
    <div className="space-y-4" data-testid="general-settings-tab">
      {/* ------------------------------------------------------------------ */}
      {/* Section 1 · Appearance & 4D Optical Theme                          */}
      {/* ------------------------------------------------------------------ */}
      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <Palette
              className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="gab-eyebrow">APPEARANCE · 4D OPTICAL LENS V3.0</p>
              <h2 className="mt-1 text-base font-medium text-ink-primary">
                外观与 4D 光学主题
              </h2>
              <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                统一管理主题预设、色散、环境光晕、字体与动效偏好，实时生效并自动持久化
              </p>
            </div>
          </div>
          <span className="shrink-0 whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] text-ink-muted">
            refract: {refractionMode}
          </span>
        </div>

        {/* 4D optical theme presets */}
        <div
          role="radiogroup"
          aria-label="表面阶梯"
          className="mt-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4"
        >
          {THEME_PRESETS.map((opt) => {
            const active = config.theme === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={active}
                aria-label={opt.label}
                onClick={() => updateConfig({ theme: opt.value })}
                className={`relative flex flex-col gap-2.5 rounded-xl p-3 text-left transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-fg/50 ${
                  active
                    ? "bg-surface-3 ring-2 ring-accent-fg"
                    : "bg-surface-2 hover:bg-surface-hover"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1" aria-hidden="true">
                    {opt.dots.map((color) => (
                      <span
                        key={color}
                        className="h-3.5 w-3.5 rounded-full ring-1 ring-inset ring-black/15 dark:ring-white/15"
                        style={{ backgroundColor: color }}
                      />
                    ))}
                  </span>
                  {active ? (
                    <span
                      className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-accent-bg text-accent-fg"
                      aria-hidden="true"
                    >
                      <Check className="h-3 w-3" />
                    </span>
                  ) : null}
                </div>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium text-ink-primary">
                    {opt.label}
                  </span>
                  <span className="mt-0.5 block truncate text-[11px] text-ink-muted">
                    {opt.sublabel}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Optical rendering controls */}
        <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2">
          <div className="rounded-xl bg-surface-1 p-3.5 ring-1 ring-divider/60">
            <p className="text-xs font-medium text-ink-primary">APO 色散</p>
            <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
              APO 单色聚光与色散棱镜
            </p>
            <div className="mt-2.5">
              <OpticalSegmentedControl<OnOffChoice>
                options={ON_OFF_OPTIONS}
                value={config.prism === "apo" ? "on" : "off"}
                onChange={(value: OnOffChoice) =>
                  updateConfig({ prism: value === "on" ? "apo" : "on" })
                }
                ariaLabel="APO 色散"
              />
            </div>
          </div>

          <div className="rounded-xl bg-surface-1 p-3.5 ring-1 ring-divider/60">
            <p className="text-xs font-medium text-ink-primary">环境光晕</p>
            <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
              Ambient 环境光谱呼吸
            </p>
            <div className="mt-2.5">
              <OpticalSegmentedControl<OnOffChoice>
                options={ON_OFF_OPTIONS}
                value={config.ambient}
                onChange={(ambient: OnOffChoice) => updateConfig({ ambient })}
                ariaLabel="环境光晕"
              />
            </div>
          </div>

          <div className="rounded-xl bg-surface-1 p-3.5 ring-1 ring-divider/60">
            <p className="text-xs font-medium text-ink-primary">字体体系</p>
            <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
              Geist / Inter 字体预设
            </p>
            <div className="mt-2.5">
              <OpticalSegmentedControl<OpticalFontPreset>
                options={FONT_OPTIONS}
                value={config.font}
                onChange={(font: OpticalFontPreset) => updateConfig({ font })}
                ariaLabel="字体体系"
              />
            </div>
          </div>

          <div className="rounded-xl bg-surface-1 p-3.5 ring-1 ring-divider/60">
            <p className="text-xs font-medium text-ink-primary">界面动效</p>
            <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
              标准动效或减弱动画与毛玻璃
            </p>
            <div className="mt-2.5">
              <OpticalSegmentedControl<MotionChoice>
                options={MOTION_OPTIONS}
                value={config.reduced ? "reduced" : "standard"}
                onChange={(value: MotionChoice) =>
                  updateConfig({ reduced: value === "reduced" })
                }
                ariaLabel="界面动效"
              />
            </div>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------------ */}
      {/* Section 2 · General Preferences & Tray                            */}
      {/* ------------------------------------------------------------------ */}
      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <Settings
              className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="gab-eyebrow">GENERAL PREFERENCES · POST /api/settings</p>
              <h2 className="mt-1 text-base font-medium text-ink-primary">
                系统托盘、自启动与通用偏好
              </h2>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill
              dotClass={trayDot}
              label={`系统托盘 · ${trayLabel}`}
            />
            <StatusPill
              dotClass={autostartDot}
              label={`开机自启动 · ${autostartLabel}`}
            />
          </div>
        </div>

        {trayError ? (
          <p className="mt-2 flex items-center gap-1.5 text-[11px] text-status-warning">
            <TriangleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {trayError}
          </p>
        ) : null}

        {/* Tray & startup */}
        <div className="mt-4 rounded-xl bg-surface-2 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-medium text-ink-primary">
                <Monitor
                  className="h-3.5 w-3.5 text-ink-muted"
                  aria-hidden="true"
                />
                关闭窗口行为
              </p>
              <p className="mt-0.5 text-[11px] text-ink-muted">
                close_to_tray_behavior · 点击窗口关闭按钮时的默认动作
              </p>
            </div>
            <OpticalSelect<CloseToTrayBehavior>
              options={CLOSE_BEHAVIOR_OPTIONS}
              value={draft.close_to_tray_behavior}
              onChange={(value) =>
                patchDraft({ close_to_tray_behavior: value })
              }
              ariaLabel="关闭窗口行为"
              minMenuWidth={200}
            />
          </div>

          <div className="mt-3 border-t border-divider/60">
            <div className="border-t border-divider/60 first:border-t-0">
              <ToggleRow
                label="启动时自动隐藏至托盘"
                hint="start_minimized_to_tray · 手动启动 GAB 时直接静默驻留托盘"
                checked={draft.start_minimized_to_tray}
                onChange={(next) =>
                  patchDraft({ start_minimized_to_tray: next })
                }
              />
            </div>
            <div className="border-t border-divider/60">
              <ToggleRow
                label="定时任务静默后台唤醒"
                hint="silent_schedule_wakeup · Windows 计划任务定时唤醒时不弹出主窗口"
                checked={draft.silent_schedule_wakeup}
                onChange={(next) =>
                  patchDraft({ silent_schedule_wakeup: next })
                }
              />
            </div>
            <div className="border-t border-divider/60">
              <ToggleRow
                label="允许系统托盘气泡通知"
                hint="tray_notifications_enabled · 收起提示、异常拦截、队列完成与关机倒计时"
                checked={draft.tray_notifications_enabled}
                onChange={(next) =>
                  patchDraft({ tray_notifications_enabled: next })
                }
              />
            </div>
            <div className="border-t border-divider/60">
              <ToggleRow
                label="开机自启动 GAB (计划任务)"
                hint="auto_start_on_boot · 登录 Windows 时自动静默启动并驻留托盘"
                checked={draft.auto_start_on_boot}
                onChange={(next) =>
                  patchDraft({ auto_start_on_boot: next })
                }
              />
            </div>
          </div>
        </div>

        {/* Execution & logging preferences */}
        <div className="mt-3 rounded-xl bg-surface-2 p-4">
          <div>
            <p className="text-xs font-medium text-ink-primary">
              执行与日志偏好
            </p>
            <p className="mt-0.5 text-[11px] text-ink-muted">
              任务调度、日志终端与确认行为
            </p>
          </div>
          <div className="mt-3 border-t border-divider/60">
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-divider/60 py-2 first:border-t-0">
              <div className="min-w-0">
                <p className="text-xs font-medium text-ink-primary">
                  界面排版密度 (ui_density)
                </p>
                <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                  切换舒适或紧凑布局，保存后全局生效
                </p>
              </div>
              <OpticalSegmentedControl<UiDensityChoice>
                options={UI_DENSITY_OPTIONS}
                value={
                  normalizeUiDensity(draft.ui_density) === "compact"
                    ? "compact"
                    : "comfortable"
                }
                onChange={(value) => patchDraft({ ui_density: value })}
                ariaLabel="界面排版密度"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-divider/60 py-2">
              <div className="min-w-0">
                <p className="text-xs font-medium text-ink-primary">
                  终端字号 (terminal_font_size)
                </p>
                <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                  终端日志文字大小（11px–18px），编辑时即时预览
                </p>
              </div>
              <OpticalSelect<string>
                options={TERMINAL_FONT_SIZE_OPTIONS}
                value={String(clampTerminalFontSize(draft.terminal_font_size))}
                onChange={(value) =>
                  patchDraft({ terminal_font_size: Number(value) })
                }
                ariaLabel="终端字号"
                minMenuWidth={110}
              />
            </div>
            <div className="border-t border-divider/60 first:border-t-0">
              <ToggleRow
                label="启动时检查更新"
                hint="check_updates_on_startup · 启动时自动检查工具版本更新"
                checked={draft.check_updates_on_startup}
                onChange={(next) =>
                  patchDraft({ check_updates_on_startup: next })
                }
              />
            </div>
            <div className="border-t border-divider/60">
              <ToggleRow
                label="运行前自动清空日志"
                hint="auto_clear_logs_on_run · 每次运行任务前清空终端日志"
                checked={draft.auto_clear_logs_on_run}
                onChange={(next) =>
                  patchDraft({ auto_clear_logs_on_run: next })
                }
              />
            </div>
            <div className="border-t border-divider/60">
              <ToggleRow
                label="运行时自动最小化"
                hint="auto_minimize_on_run · 任务开始运行时最小化主窗口"
                checked={draft.auto_minimize_on_run}
                onChange={(next) =>
                  patchDraft({ auto_minimize_on_run: next })
                }
              />
            </div>
            <div className="border-t border-divider/60">
              <ToggleRow
                label="删除前二次确认"
                hint="confirm_before_delete · 删除脚本卡片或计划前弹出确认"
                checked={draft.confirm_before_delete}
                onChange={(next) =>
                  patchDraft({ confirm_before_delete: next })
                }
              />
            </div>
            <div className="border-t border-divider/60">
              <ToggleRow
                label="终端日志自动滚动"
                hint="auto_scroll_terminal · 新日志到达时自动滚动到底部"
                checked={draft.auto_scroll_terminal}
                onChange={(next) =>
                  patchDraft({ auto_scroll_terminal: next })
                }
              />
            </div>
            <div className="border-t border-divider/60">
              <MaxLogLinesField
                value={draft.max_log_lines}
                onChange={(next) => patchDraft({ max_log_lines: next })}
              />
            </div>
          </div>
        </div>

        {/* Default emulator directory */}
        <div className="mt-3 rounded-xl bg-surface-2 p-4">
          <label
            htmlFor="general-default-emulator-dir"
            className="block text-xs font-medium text-ink-primary"
          >
            默认模拟器目录 (default_emulator_dir)
          </label>
          <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
            未单独指定模拟器目录的游戏将默认使用该路径
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <div className={`min-w-[200px] flex-1 ${INPUT_FRAME_CLASS}`}>
              <input
                id="general-default-emulator-dir"
                type="text"
                value={draft.default_emulator_dir}
                spellCheck={false}
                placeholder="例如：D:\\Emulators\\MuMu"
                onChange={(event) =>
                  patchDraft({ default_emulator_dir: event.target.value })
                }
                className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-ink-primary outline-none placeholder:text-ink-subtle"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleBrowseDir()}
              disabled={pickingDir}
              className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              {pickingDir ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              浏览目录
            </button>
          </div>
        </div>

        {/* Network & proxy */}
        <div className="mt-3 rounded-xl bg-surface-2 p-4">
          <div>
            <p className="text-xs font-medium text-ink-primary">
              网络加速与代理
            </p>
            <p className="mt-0.5 text-[11px] text-ink-muted">
              GitHub Release 加速镜像前缀与 HTTP/SOCKS5 代理地址
            </p>
          </div>
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
            <MonospaceField
              label="GitHub 加速前缀 (github_proxy_prefix)"
              hint="留空则直连 GitHub，常用如 https://gh-proxy.com/"
              value={draft.github_proxy_prefix}
              placeholder="https://gh-proxy.com/"
              onChange={(next) => patchDraft({ github_proxy_prefix: next })}
            />
            <MonospaceField
              label="HTTP 代理 (http_proxy)"
              hint="留空则自动跟随系统环境代理"
              value={draft.http_proxy}
              placeholder="http://127.0.0.1:7890"
              onChange={(next) => patchDraft({ http_proxy: next })}
            />
          </div>
        </div>

        {autostartWarning ? (
          <p
            className="mt-3 flex items-start gap-1.5 rounded-xl bg-surface-2 px-3 py-2 text-[11px] leading-5 text-status-warning"
            role="status"
          >
            <TriangleAlert
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
            <span className="min-w-0 break-words">
              开机自启动同步失败：{autostartWarning}
            </span>
          </p>
        ) : null}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-divider/60 pt-4">
          <p className="text-[11px] text-ink-muted">
            {dirty
              ? "有未保存的通用设置修改"
              : "当前设置与后端配置一致"}
          </p>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="optical-btn-primary inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {saving ? "保存中…" : "保存通用设置"}
          </button>
        </div>
      </section>

      {/* ------------------------------------------------------------------ */}
      {/* Section 2.5 · Backend Service Control                              */}
      {/* ------------------------------------------------------------------ */}
      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <Power
              className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="gab-eyebrow">BACKEND SERVICE CONTROL</p>
              <h2 className="mt-1 text-base font-medium text-ink-primary">
                后台服务控制
              </h2>
              <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
                可直接平滑重启或彻底停止 GAB 后台常驻服务与托盘进程
              </p>
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-1 text-[11px] text-ink-secondary">
            <span
              className={`h-1.5 w-1.5 rounded-full ${trayDot}`}
              aria-hidden="true"
            />
            {trayActive ? "后台常驻中" : "仅前端模式"}
          </span>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface-2 p-4">
          <div className="min-w-0">
            <p className="text-xs font-medium text-ink-primary">
              平滑重启与彻底退出
            </p>
            <p className="mt-0.5 text-[11px] leading-4 text-ink-muted">
              {hasActiveTasks
                ? `当前有 ${runningTaskCount + (queueRunning ? 1 : 0)} 项后台任务活动，重启或退出前会二次确认`
                : "当前没有运行中的自动化任务，重启/退出将仅作用于后台服务与托盘进程"}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setConfirmRestartOpen(true)}
              disabled={restartingBackend}
              className="optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              {restartingBackend ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              平滑重启 GAB 后端
            </button>
            <button
              type="button"
              onClick={() => setConfirmExitOpen(true)}
              disabled={exiting}
              className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-status-danger px-3.5 text-xs font-medium text-canvas transition-opacity duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Power className="h-3.5 w-3.5" aria-hidden="true" />
              彻底退出 GAB
            </button>
          </div>
        </div>
      </section>

      {/* ------------------------------------------------------------------ */}
      {/* Section 3 · GAB Self-Update & Lifecycle                            */}
      {/* ------------------------------------------------------------------ */}
      <section className="rounded-2xl bg-surface-1 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <Download
              className="mt-0.5 h-4 w-4 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="gab-eyebrow">SELF UPDATE &amp; LIFECYCLE</p>
              <h2 className="mt-1 text-base font-medium text-ink-primary">
                GAB 自身版本更新与生命周期
              </h2>
            </div>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-surface-2 px-2.5 py-1 font-mono text-[10px] text-ink-secondary">
            安装形态
            <span className="optical-tabular font-semibold text-ink-primary">
              {installMode}
            </span>
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <ReadoutTile label="当前版本 current_version" value={currentVersion} />
          <ReadoutTile label="最新版本 latest_version" value={latestVersion} />
          <ReadoutTile
            label="更新状态"
            value={
              !status && !updateCheck
                ? "待检测"
                : hasUpdate
                  ? "发现新版本"
                  : updateCheck
                    ? "已是最新"
                    : status?.last_check
                      ? "已是最新"
                      : "待检测"
            }
          />
        </div>

        {updateError ? (
          <p
            className="mt-3 flex items-start gap-1.5 text-[11px] leading-5 text-status-danger"
            role="status"
          >
            <TriangleAlert
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
            <span className="min-w-0 break-words">{updateError}</span>
          </p>
        ) : null}

        <OpticalCollapse open={Boolean(releaseNotes)}>
          <div className="pt-3">
            {releaseNotes ? (
              <div className="rounded-xl bg-surface-2 p-3">
                <p className="gab-eyebrow">RELEASE NOTES</p>
                <pre className="optical-thin-scroll mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-sans text-[11px] leading-5 text-ink-secondary">
                  {releaseNotes}
                </pre>
              </div>
            ) : null}
          </div>
        </OpticalCollapse>

        <OpticalCollapse open={showTaskProgress}>
          <div className="pt-3">
            {showTaskProgress && task ? (
              <div
                className="rounded-xl bg-surface-2 p-3"
                role="status"
                aria-live="polite"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] leading-4">
                  <span
                    className={`min-w-0 truncate ${
                      taskStatus === "failed"
                        ? "text-status-danger"
                        : "text-ink-muted"
                    }`.trim()}
                  >
                    {task.message ||
                      (taskStatus === "failed"
                        ? "GAB 更新失败"
                        : `GAB 更新中 · ${taskStatus}`)}
                  </span>
                  <span className="optical-tabular shrink-0 font-mono text-ink-secondary">
                    {taskPercent}%
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                  <div
                    className={`h-full rounded-full transition-[width] duration-200 ${
                      taskStatus === "failed" ? "bg-status-danger" : "bg-accent-fg"
                    }`.trim()}
                    style={{ width: `${taskPercent}%` }}
                  />
                </div>
                {task.error ? (
                  <p className="mt-1.5 text-[11px] leading-4 text-status-danger">
                    {task.error}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        </OpticalCollapse>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-divider/60 pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleCheckUpdate()}
              disabled={checking || applying}
              className="optical-btn-tonal inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              {checking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {checking ? "检查中…" : "检查更新"}
            </button>
            <button
              type="button"
              onClick={handleRequestApplyUpdate}
              disabled={!canApplyUpdate || applying || taskActive}
              className="optical-btn-primary inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              {applying ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {applying ? "准备更新…" : "立即更新"}
            </button>
            <button
              type="button"
              onClick={() => void handleOpenRelease()}
              disabled={!releaseUrl}
              className="optical-btn-tonal inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              前往 Release
            </button>
          </div>
        </div>
        {hasUpdate && applyBlockReason ? (
          <p
            className="mt-3 flex items-start gap-1.5 rounded-xl bg-surface-2 px-3 py-2 text-[11px] leading-5 text-status-warning"
            role="status"
          >
            <TriangleAlert
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              aria-hidden="true"
            />
            <span className="min-w-0 break-words">{applyBlockReason}</span>
          </p>
        ) : null}
      </section>

      <ConfirmDialog
        open={confirmApplyOpen}
        tone={isGitSourceInstall ? "warning" : "info"}
        title={
          isGitSourceInstall
            ? `更新 GAB 源码至 ${targetVersion}`
            : `升级 GAB 至 ${targetVersion}`
        }
        description={
          isGitSourceInstall
            ? "将执行 git pull --ff-only 拉取远端最新代码（严格保留 data/ 与 tools/），随后自动平滑重启 GAB。确定继续吗？"
            : "将后台下载便携更新包，随后自动关闭窗口并在退出后覆盖安装（严格保留您的 data/ 配置与适配器），升级完成会自动重启 GAB。确定继续吗？"
        }
        details={applyConfirmDetails.length > 0 ? applyConfirmDetails : undefined}
        confirmLabel={isGitSourceInstall ? "拉取并重启" : "下载并升级"}
        cancelLabel="取消"
        busy={applying}
        onConfirm={() => void handleApplyUpdate()}
        onCancel={() => {
          if (!applying) setConfirmApplyOpen(false);
        }}
      />

      <ConfirmDialog
        open={confirmRestartOpen}
        tone="warning"
        title={hasActiveTasks ? "重启后台服务提醒" : "平滑重启 GAB 后端？"}
        description={
          hasActiveTasks
            ? "当前有自动化任务或队列正在运行，重启后台服务可能导致正在执行的监控中断。确认继续吗？"
            : "将平滑重启 GAB 后台服务与远程访问监听，期间连接会短暂中断并在约 1~2 秒后自动恢复。"
        }
        details={[
          `当前监听：${state?.config?.remote?.enabled ? "局域网 / 远程监听" : "仅本机监听"}`,
          "已保存的配置、脚本卡片与运行历史不会丢失",
        ]}
        confirmLabel={hasActiveTasks ? "仍要重启" : "平滑重启"}
        cancelLabel="取消"
        busy={restartingBackend}
        onConfirm={() => {
          void handleRestartBackend();
        }}
        onCancel={() => {
          if (!restartingBackend) setConfirmRestartOpen(false);
        }}
      />

      <ConfirmDialog
        open={confirmExitOpen}
        tone="danger"
        title="彻底退出 GAB？"
        description="将立即停止正在运行的自动化任务并彻底退出 GAB 后台服务与桌面窗口。"
        details={[
          "后台任务与队列会被强制终止",
          "系统托盘图标将一并移除",
          "下次启动需要重新打开 GAB",
        ]}
        confirmLabel="彻底退出"
        cancelLabel="取消"
        busy={exiting}
        onConfirm={() => void handleExit()}
        onCancel={() => {
          if (!exiting) setConfirmExitOpen(false);
        }}
      />
    </div>
  );
}

export default GeneralSettingsTab;
