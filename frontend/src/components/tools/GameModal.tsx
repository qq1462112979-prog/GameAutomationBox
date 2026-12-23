import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { ChevronDown, FolderOpen, RefreshCw, Search, Smartphone, X } from "lucide-react";
import * as apiClient from "../../api/client.js";
import {
  ApiError,
  getEmulatorPackages,
  pickDialogPath,
  probeGameProcesses,
  saveGame,
} from "../../api/client.js";
import type {
  EmulatorPackagesResponse,
  GameEntry,
  GamePlatform,
  ProbeProcessesResponse,
  ProcessControlPolicy,
  WindowControlConfig,
} from "../../api/types.js";
import { GameIcon, type GameIconLoadStatus } from "../../lib/icons.js";
import { setViewportOverlayState } from "../../optical/core/optical-engine.js";
import {
  OpticalCollapse,
  OpticalScrollArea,
  OpticalSegmentedControl,
  OpticalSelect,
  type OpticalSegmentedOption,
  type OpticalSelectOption,
} from "../../optical/react/index.js";
import { useOpticalContext } from "../../optical/react/OpticalProvider.js";
import { useGabStore, useGabToast } from "../../store/realtimeStore.js";
import { GameWindowPanel } from "./GameWindowPanel.js";
import {
  PROCESS_POLICY_OPTIONS,
  createDefaultWindowControl,
  createEmptyGame,
  normalizeProcessNames,
} from "./toolsConstants.js";

export interface GameModalProps {
  open: boolean;
  initialGame: GameEntry | null;
  onSaved?: (savedGame: GameEntry) => void;
  onClose: () => void;
}

const PLATFORM_SEGMENT_OPTIONS: readonly OpticalSegmentedOption<GamePlatform>[] = [
  { value: "emulator", label: "安卓模拟器" },
  { value: "pc", label: "PC 客户端" },
];

const POLICY_SELECT_OPTIONS: readonly OpticalSelectOption<ProcessControlPolicy>[] =
  PROCESS_POLICY_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }));

const INPUT_WRAPPER_CLASS = "min-w-0 flex-1";
const INPUT_CLASS =
  "optical-input h-8 w-full rounded-opt-md px-2.5 text-xs text-ink-primary outline-none transition-colors duration-150 placeholder:text-ink-muted disabled:cursor-not-allowed disabled:text-ink-muted";
const INPUT_MONO_CLASS = `${INPUT_CLASS} font-mono`;
const NEUTRAL_BTN_CLASS =
  "optical-btn-tonal inline-flex h-8 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-opt-md px-3 text-xs font-medium disabled:cursor-not-allowed";

function ModalDisclosure({
  title,
  hint,
  open,
  onToggle,
  children,
}: {
  title: string;
  hint: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section className="min-w-0 pt-3">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-label={title}
        className="flex w-full items-center justify-between gap-3 rounded-opt-md px-1 py-1.5 text-left transition-colors duration-150 hover:bg-surface-hover focus-visible:outline-none focus-visible:shadow-[var(--gab-focus-ring)]"
      >
        <span className="min-w-0">
          <span className="block text-[13px] font-semibold text-ink-primary">
            {title}
          </span>
          <span className="mt-0.5 block text-xs leading-5 text-ink-muted">{hint}</span>
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-ink-muted transition-transform duration-200 ${
            open ? "" : "-rotate-90"
          }`.trim()}
          aria-hidden="true"
        />
      </button>
      <OpticalCollapse open={open} allowOverflowWhenSettled>
        <div className="mt-3 rounded-opt-md bg-surface-3 p-3">{children}</div>
      </OpticalCollapse>
    </section>
  );
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) return error.message || fallback;
  if (error instanceof Error) return error.message || fallback;
  if (typeof error === "string" && error.trim()) return error.trim();
  return fallback;
}

function parseEmulatorIndex(raw: string): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

type CustomSuccessAction = "close_all" | "close_game_only" | "keep_alive";
type CustomFailureAction = "kill_all" | "keep_alive";

interface CustomPolicyState {
  preStartEmulator: boolean;
  preKillStale: boolean;
  preWaitSec: string;
  preLaunchCmd: string;
  postOnSuccess: CustomSuccessAction;
  postOnFailure: CustomFailureAction;
  postDelaySec: string;
  extraKillProcessesText: string;
}

const CUSTOM_SUCCESS_SELECT_OPTIONS: readonly OpticalSelectOption<CustomSuccessAction>[] = [
  { value: "close_all", label: "全关" },
  { value: "close_game_only", label: "仅关游戏" },
  { value: "keep_alive", label: "保持运行" },
];

const CUSTOM_FAILURE_SELECT_OPTIONS: readonly OpticalSelectOption<CustomFailureAction>[] = [
  { value: "kill_all", label: "全杀释放" },
  { value: "keep_alive", label: "保持现场" },
];

function createDefaultCustomPolicy(platform: GamePlatform): CustomPolicyState {
  return {
    preStartEmulator: platform === "emulator",
    preKillStale: false,
    preWaitSec: "15",
    preLaunchCmd: "",
    postOnSuccess: "close_all",
    postOnFailure: "kill_all",
    postDelaySec: "3",
    extraKillProcessesText: "",
  };
}

function readCustomPolicy(
  config: Record<string, unknown> | undefined,
  fallbackProcessNames: readonly string[]
): CustomPolicyState {
  const source = config ?? {};
  const extraRaw = source.extra_kill_processes;
  const extraList = Array.isArray(extraRaw)
    ? extraRaw.filter((item): item is string => typeof item === "string")
    : [];
  const extraNames = normalizeProcessNames(
    extraList.length > 0 ? extraList : fallbackProcessNames
  );
  const preWait =
    typeof source.pre_wait_sec === "number" || typeof source.pre_wait_sec === "string"
      ? String(source.pre_wait_sec)
      : "15";
  const postDelay =
    typeof source.post_delay_sec === "number" || typeof source.post_delay_sec === "string"
      ? String(source.post_delay_sec)
      : "3";
  const successRaw = typeof source.post_on_success === "string" ? source.post_on_success : "";
  const failRaw = typeof source.post_on_failure === "string" ? source.post_on_failure : "";
  const postOnSuccess: CustomSuccessAction =
    successRaw === "close_game_only" || successRaw === "keep_alive" || successRaw === "close_all"
      ? successRaw
      : "close_all";
  const postOnFailure: CustomFailureAction =
    failRaw === "keep_alive" || failRaw === "kill_all" ? failRaw : "kill_all";
  return {
    preStartEmulator:
      typeof source.pre_start_emulator === "boolean"
        ? source.pre_start_emulator
        : true,
    preKillStale: Boolean(source.pre_kill_stale),
    preWaitSec: preWait,
    preLaunchCmd: typeof source.pre_launch_cmd === "string" ? source.pre_launch_cmd : "",
    postOnSuccess,
    postOnFailure,
    postDelaySec: postDelay,
    extraKillProcessesText: extraNames.join(", "),
  };
}

function parseBoundedInt(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function buildGameIconPreviewUrl(params: {
  path?: string;
  package?: string;
  emu_dir?: string;
  size: number;
  v: number;
}): string {
  try {
    const mutable = apiClient as unknown as Record<string, unknown>;
    const fn = mutable.getGameIconUrl;
    if (typeof fn === "function") {
      return (fn as unknown as (input: typeof params) => string)(params);
    }
  } catch {
    // Isolated tests may mock api/client with a partial object.
  }
  return "";
}

function deriveExeProcessName(path: string): string {
  if (!path.toLowerCase().endsWith(".exe")) return "";
  const sepIdx = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return sepIdx >= 0 ? path.slice(sepIdx + 1).trim() : path.trim();
}

/**
 * Create / edit `GameEntry` portal modal for the tools workspace.
 * Rendered as a body portal sibling pair: frosted Z3.5 backdrop +
 * `.optical-dialog-layer` wrapping a borderless Z2 `bg-surface-2` surface.
 */
export function GameModal({
  open,
  initialGame,
  onSaved,
  onClose,
}: GameModalProps) {
  const titleId = useId();
  const descId = useId();
  const idPrefix = useId();
  const nameId = `${idPrefix}-name`;
  const execPathId = `${idPrefix}-exec-path`;
  const emuDirId = `${idPrefix}-emu-dir`;
  const emuIndexId = `${idPrefix}-emu-index`;
  const adbAddressId = `${idPrefix}-adb-address`;
  const androidPackageId = `${idPrefix}-android-package`;
  const processNamesId = `${idPrefix}-process-names`;

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);
  const packageSeqRef = useRef(0);
  const probeSeqRef = useRef(0);

  const optical = useOpticalContext();
  const setOverlayOpen = optical?.setOverlayOpen ?? setViewportOverlayState;
  const toast = useGabToast();
  const { refreshState, bumpGameIconRevision } = useGabStore();

  const isEdit = initialGame !== null;

  const [name, setName] = useState("");
  const [platform, setPlatform] = useState<GamePlatform>("emulator");
  const [gameExecPath, setGameExecPath] = useState("");
  const [emulatorDir, setEmulatorDir] = useState("");
  const [emulatorIndexText, setEmulatorIndexText] = useState("0");
  const [androidPackage, setAndroidPackage] = useState("");
  const [adbAddress, setAdbAddress] = useState("");
  const [processNamesText, setProcessNamesText] = useState("");
  const [processPolicy, setProcessPolicy] = useState<ProcessControlPolicy>("standard");
  const [customPolicy, setCustomPolicy] = useState<CustomPolicyState>(() =>
    createDefaultCustomPolicy("emulator")
  );
  const [windowDraft, setWindowDraft] = useState<WindowControlConfig | null>(null);
  const [policyExpanded, setPolicyExpanded] = useState(false);
  const [windowExpanded, setWindowExpanded] = useState(false);
  const [previewRev, setPreviewRev] = useState(0);
  const [iconLoadStatus, setIconLoadStatus] = useState<GameIconLoadStatus | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pickingExec, setPickingExec] = useState(false);
  const [pickingEmuDir, setPickingEmuDir] = useState(false);
  const [scanningPackages, setScanningPackages] = useState(false);
  const [packageResult, setPackageResult] = useState<EmulatorPackagesResponse | null>(null);
  const [packageError, setPackageError] = useState<string | null>(null);
  const [probingProcesses, setProbingProcesses] = useState(false);
  const [probeResult, setProbeResult] = useState<ProbeProcessesResponse | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  // Hydrate form state from `initialGame` (or fresh defaults) whenever opened.
  useEffect(() => {
    if (!open) return;
    const base = initialGame ?? createEmptyGame("emulator");
    const basePlatform: GamePlatform = base.platform === "pc" ? "pc" : "emulator";
    const indexValue = Number(base.emulator_index);
    setName(base.name ?? "");
    setPlatform(basePlatform);
    setGameExecPath(base.game_exec_path ?? "");
    setEmulatorDir(base.emulator_dir ?? "");
    setEmulatorIndexText(
      String(Number.isFinite(indexValue) ? Math.max(0, Math.trunc(indexValue)) : 0)
    );
    setAndroidPackage(base.android_package ?? "");
    setAdbAddress(base.adb_address ?? "");
    setProcessNamesText(normalizeProcessNames(base.game_process_names ?? []).join(", "));
    setProcessPolicy(base.process_policy ?? "standard");
    setCustomPolicy(
      readCustomPolicy(base.policy_custom_config, base.game_process_names ?? [])
    );
    setWindowDraft(initialGame?.window_control ?? null);
    setPolicyExpanded(false);
    setWindowExpanded(false);
    setPreviewRev(0);
    setIconLoadStatus(null);
    setError(null);
    setSaving(false);
    setPickingExec(false);
    setPickingEmuDir(false);
    setScanningPackages(false);
    setPackageResult(null);
    setPackageError(null);
    setProbingProcesses(false);
    setProbeResult(null);
    setProbeError(null);
    packageSeqRef.current += 1;
    probeSeqRef.current += 1;
  }, [open, initialGame]);

  // Auto-refresh the live icon extraction preview (debounced) when icon sources change.
  useEffect(() => {
    if (!open) return;
    setIconLoadStatus(null);
    const timer = window.setTimeout(() => {
      setPreviewRev((prev) => prev + 1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [open, gameExecPath, androidPackage, emulatorDir, platform]);

  // Settle the live icon preview hint even when the browser resolved the image
  // from cache before React's onLoad callback fired.
  useEffect(() => {
    if (!open) return;
    const hasSource = Boolean(gameExecPath.trim() || androidPackage.trim());
    if (!hasSource || iconLoadStatus !== null) return;
    const probe = () => {
      const img = previewBoxRef.current?.querySelector("img") ?? null;
      if (!img || !img.complete) return;
      setIconLoadStatus(img.naturalWidth > 0 ? "loaded" : "fallback");
    };
    const shortTimer = window.setTimeout(probe, 350);
    const longTimer = window.setTimeout(probe, 1200);
    return () => {
      window.clearTimeout(shortTimer);
      window.clearTimeout(longTimer);
    };
  }, [open, gameExecPath, androidPackage, iconLoadStatus, previewRev]);

  // Cancel in-flight scan/probe responses when the modal unmounts or closes.
  useEffect(() => {
    if (open) return;
    packageSeqRef.current += 1;
    probeSeqRef.current += 1;
  }, [open]);

  // Lock the optical viewport while the modal is visible.
  useEffect(() => {
    if (!open) return;
    setOverlayOpen(true);
    return () => {
      setOverlayOpen(false);
    };
  }, [open, setOverlayOpen]);

  // Escape closes the dialog unless a save request is in flight.
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (saving) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, saving, onClose]);

  // Move initial focus into the dialog.
  useEffect(() => {
    if (!open) return;
    const frame = window.requestAnimationFrame(() => {
      dialogRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  if (!open) return null;
  if (typeof document === "undefined") return null;

  const busy = saving;
  const normalizedProcesses = normalizeProcessNames(processNamesText);
  const processKeySet = new Set(normalizedProcesses.map((item) => item.toLowerCase()));
  const selectedPolicyDescription =
    PROCESS_POLICY_OPTIONS.find((option) => option.value === processPolicy)?.description ??
    "";
  const trimmedExecPath = gameExecPath.trim();
  const trimmedPackage = androidPackage.trim();
  const trimmedEmuDir = emulatorDir.trim();
  const hasIconSource = Boolean(trimmedExecPath || trimmedPackage);
  const previewUrl = hasIconSource
    ? buildGameIconPreviewUrl({
        path: trimmedExecPath || undefined,
        package: trimmedPackage || undefined,
        emu_dir: trimmedEmuDir || undefined,
        size: 64,
        v: previewRev,
      })
    : "";
  const iconPreviewHint = !hasIconSource
    ? "填入本地图标路径或关联 Android 包名后自动读取游戏图标"
    : iconLoadStatus === "loaded"
      ? "已从可执行文件/模拟器提取图标"
      : iconLoadStatus === "fallback"
        ? "未检测到图标，将使用默认徽标"
        : "正在提取图标…";
  const iconPreviewHintClass = !hasIconSource
    ? "text-ink-muted"
    : iconLoadStatus === "loaded"
      ? "text-status-success"
      : iconLoadStatus === "fallback"
        ? "text-status-warning"
        : "text-ink-muted";

  const scannedPackages = packageResult?.packages ?? [];
  const foregroundPackage = packageResult?.foreground ?? "";
  const orderedPackages = foregroundPackage
    ? [
        ...scannedPackages.filter((pkg) => pkg === foregroundPackage),
        ...scannedPackages.filter((pkg) => pkg !== foregroundPackage),
      ]
    : scannedPackages;
  const probeCandidates = probeResult?.candidates ?? [];

  const handleClose = () => {
    if (busy) return;
    onClose();
  };

  const handlePlatformChange = (next: GamePlatform) => {
    if (next !== platform) {
      // Reset platform-incompatible custom policy fields when switching PC <-> emulator.
      setCustomPolicy(createDefaultCustomPolicy(next));
    }
    setPlatform(next);
    setPackageResult(null);
    setPackageError(null);
    setProbeResult(null);
    setProbeError(null);
    if (error) setError(null);
  };

  const handlePickExecPath = async () => {
    if (busy || pickingExec) return;
    setPickingExec(true);
    setError(null);
    try {
      const response = await pickDialogPath({
        mode: "file",
        initial_dir: trimmedExecPath || trimmedEmuDir || undefined,
        title: "选择游戏可执行文件或快捷方式",
        filetypes: [
          ["可执行文件与图标", "*.exe;*.lnk;*.ico;*.png"],
          ["所有文件", "*.*"],
        ],
      });
      if (response.success && response.path) {
        const pickedPath = response.path;
        setGameExecPath(pickedPath);
        setIconLoadStatus(null);
        setPreviewRev((prev) => prev + 1);
        if (!processNamesText.trim()) {
          const exeName = deriveExeProcessName(pickedPath);
          if (exeName) setProcessNamesText(exeName);
        }
      } else if (response.error) {
        setError(response.error);
      }
    } catch (err: unknown) {
      setError(errorMessage(err, "选择文件失败"));
    } finally {
      setPickingExec(false);
    }
  };

  const handlePickEmulatorDir = async () => {
    if (busy || pickingEmuDir) return;
    setPickingEmuDir(true);
    setError(null);
    try {
      const response = await pickDialogPath({
        mode: "folder",
        initial_dir: emulatorDir.trim() || undefined,
        title: "选择模拟器安装目录",
      });
      if (response.success && response.path) {
        setEmulatorDir(response.path);
      } else if (response.error) {
        setError(response.error);
      }
    } catch (err: unknown) {
      setError(errorMessage(err, "选择目录失败"));
    } finally {
      setPickingEmuDir(false);
    }
  };

  const handleScanPackages = async () => {
    if (busy || scanningPackages) return;
    const emuDir = emulatorDir.trim();
    const adb = adbAddress.trim();
    if (!emuDir && !adb) {
      setPackageResult(null);
      setPackageError("请先填写模拟器安装目录或自定义 ADB 地址");
      return;
    }
    const seq = ++packageSeqRef.current;
    setScanningPackages(true);
    setPackageError(null);
    try {
      const response = await getEmulatorPackages({
        emu_dir: emuDir || undefined,
        index: parseEmulatorIndex(emulatorIndexText),
        adb_address: adb || undefined,
      });
      if (packageSeqRef.current !== seq) return;
      if (!response.success) {
        setPackageResult(null);
        setPackageError(response.error || "扫描包名失败");
        return;
      }
      setPackageResult(response);
    } catch (err: unknown) {
      if (packageSeqRef.current !== seq) return;
      setPackageResult(null);
      setPackageError(errorMessage(err, "扫描包名失败"));
    } finally {
      if (packageSeqRef.current === seq) {
        setScanningPackages(false);
      }
    }
  };

  const handleProbeProcesses = async () => {
    if (busy || probingProcesses) return;
    const seq = ++probeSeqRef.current;
    setProbingProcesses(true);
    setProbeError(null);
    try {
      const response = await probeGameProcesses({
        platform,
        exec_path: gameExecPath.trim(),
        emu_dir: emulatorDir.trim(),
      });
      if (probeSeqRef.current !== seq) return;
      if (!response.success) {
        setProbeResult(null);
        setProbeError(response.error || "探测候选进程失败");
        return;
      }
      setProbeResult(response);
    } catch (err: unknown) {
      if (probeSeqRef.current !== seq) return;
      setProbeResult(null);
      setProbeError(errorMessage(err, "探测候选进程失败"));
    } finally {
      if (probeSeqRef.current === seq) {
        setProbingProcesses(false);
      }
    }
  };

  const handleProcessNamesBlur = () => {
    const joined = normalizeProcessNames(processNamesText).join(", ");
    if (joined !== processNamesText) {
      setProcessNamesText(joined);
    }
  };

  const handleToggleProcess = (rawName: string) => {
    const cleaned = rawName.trim();
    if (!cleaned) return;
    const current = normalizeProcessNames(processNamesText);
    const exists = current.some((item) => item.toLowerCase() === cleaned.toLowerCase());
    const next = exists
      ? current.filter((item) => item.toLowerCase() !== cleaned.toLowerCase())
      : [...current, cleaned];
    setProcessNamesText(next.join(", "));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("请输入游戏名称");
      return;
    }

    const customPolicyConfig: Record<string, unknown> = {
      pre_start_emulator: customPolicy.preStartEmulator,
      pre_kill_stale: customPolicy.preKillStale,
      pre_wait_sec: parseBoundedInt(customPolicy.preWaitSec, 15, 0, 180),
      pre_launch_cmd: customPolicy.preLaunchCmd.trim(),
      post_on_success: customPolicy.postOnSuccess,
      post_on_failure: customPolicy.postOnFailure,
      post_delay_sec: parseBoundedInt(customPolicy.postDelaySec, 3, 0, 60),
      extra_kill_processes: normalizeProcessNames(customPolicy.extraKillProcessesText),
    };
    const base = initialGame
      ? { ...createEmptyGame(platform), ...initialGame }
      : createEmptyGame(platform);
    const payload: GameEntry = {
      ...base,
      id: initialGame?.id ?? base.id,
      name: trimmedName,
      platform,
      icon_key: initialGame?.icon_key ?? base.icon_key ?? "generic",
      game_exec_path: gameExecPath.trim(),
      emulator_dir: emulatorDir.trim(),
      emulator_index: parseEmulatorIndex(emulatorIndexText),
      android_package: androidPackage.trim(),
      adb_address: adbAddress.trim(),
      game_process_names: normalizeProcessNames(processNamesText),
      process_policy: processPolicy,
      policy_custom_config:
        processPolicy === "custom"
          ? customPolicyConfig
          : initialGame?.policy_custom_config ?? base.policy_custom_config ?? {},
      window_control:
        windowDraft ??
        initialGame?.window_control ??
        base.window_control ??
        createDefaultWindowControl(),
      enabled: base.enabled ?? true,
    };

    setSaving(true);
    setError(null);
    try {
      const response = await saveGame(payload);
      if (!response.success) {
        setError("保存游戏失败");
        return;
      }
      const savedGame = response.game ?? payload;
      if (typeof bumpGameIconRevision === "function") {
        bumpGameIconRevision();
      }
      await refreshState();
      toast({
        type: "success",
        title: isEdit ? "游戏已更新" : "游戏已创建",
        description: savedGame.name || savedGame.id,
      });
      onSaved?.(savedGame);
      onClose();
    } catch (err: unknown) {
      setError(errorMessage(err, "保存游戏失败"));
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <>
      <div
        className="optical-backdrop optical-backdrop-frosted gab-backdrop-enter"
        data-open="true"
        aria-hidden="true"
        onClick={handleClose}
      />
      <div className="optical-dialog-layer" data-open="true">
        <div
          ref={dialogRef}
          tabIndex={-1}
          className="gab-modal-enter flex max-h-[88vh] w-full max-w-[640px] flex-col overflow-hidden rounded-opt-xl bg-surface-2 shadow-[var(--gab-shadow-modal)] outline-none"
          data-open="true"
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={descId}
          aria-busy={busy || undefined}
        >
          <form
            onSubmit={handleSubmit}
            noValidate
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="flex shrink-0 items-start justify-between gap-3 bg-surface-2 px-5 py-4">
              <div className="min-w-0">
                <p className="gab-eyebrow">
                  {isEdit ? "EDIT GAME · 编辑游戏" : "NEW GAME · 新建游戏"}
                </p>
                <h2 id={titleId} className="mt-1 text-base font-medium text-ink-primary">
                  {isEdit ? "编辑游戏条目" : "新建游戏条目"}
                </h2>
                <p id={descId} className="mt-1 text-xs leading-5 text-ink-muted">
                  配置运行平台入口、模拟器实例与进程管控策略，脚本卡片将继承此处的游戏环境预设。
                </p>
              </div>
              <button
                type="button"
                onClick={handleClose}
                disabled={busy}
                aria-label="关闭弹窗"
                title="关闭"
                className="optical-btn-ghost inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-opt-md disabled:cursor-not-allowed"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <OpticalScrollArea
              className="min-h-0 flex-1"
              viewportClassName="h-full space-y-4 px-5 py-4"
              meltSurface="surface-2"
            >
              <div>
                <label htmlFor={nameId} className="gab-eyebrow">
                  游戏名称 (name)
                </label>
                <div className={`mt-1.5 ${INPUT_WRAPPER_CLASS}`}>
                  <input
                    id={nameId}
                    type="text"
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      if (error) setError(null);
                    }}
                    disabled={busy}
                    required
                    autoComplete="off"
                    placeholder="例如 命运-冠位指定 (FGO)"
                    className={INPUT_CLASS}
                  />
                </div>
              </div>

              <div>
                <span className="gab-eyebrow">游戏图标预览 (live extraction)</span>
                <div className="mt-1.5 flex items-center gap-3 rounded-opt-md bg-surface-1 p-2.5">
                  <div
                    ref={previewBoxRef}
                    id="modalGameIconPreview"
                    className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-opt-md bg-surface-3"
                  >
                    <GameIcon
                      game={{
                        name: name.trim() || undefined,
                        platform,
                        icon_key: initialGame?.icon_key ?? "generic",
                        game_exec_path: trimmedExecPath || undefined,
                        emulator_dir: trimmedEmuDir || undefined,
                        emulator_path: trimmedEmuDir || undefined,
                        android_package: trimmedPackage || undefined,
                        emulator_package: trimmedPackage || undefined,
                      }}
                      size={56}
                      revision={previewRev}
                      overrideUrl={previewUrl}
                      onLoadStatus={setIconLoadStatus}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className={`text-xs leading-4 ${iconPreviewHintClass}`}>
                      {iconPreviewHint}
                    </p>
                    <p className="mt-0.5 text-xs leading-4 text-ink-muted">
                      支持 .exe / .lnk / .ico / .png 路径或模拟器 Android 包名提取。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setIconLoadStatus(null);
                      setPreviewRev((prev) => prev + 1);
                    }}
                    disabled={busy}
                    className={NEUTRAL_BTN_CLASS}
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    刷新图标
                  </button>
                </div>
              </div>

              <div>
                <span className="gab-eyebrow">运行平台 (platform)</span>
                <div className="mt-1.5">
                  <OpticalSegmentedControl<GamePlatform>
                    options={PLATFORM_SEGMENT_OPTIONS}
                    value={platform}
                    onChange={handlePlatformChange}
                    ariaLabel="运行平台"
                  />
                </div>
                <p className="mt-1.5 text-xs leading-4 text-ink-muted">
                  {platform === "pc"
                    ? "直接启动 PC 游戏客户端并通过进程名联动监控与关闭。"
                    : "通过模拟器多开实例、ADB 地址与 Android 包名定位并管控手游。"}
                </p>
              </div>

              {platform === "pc" ? (
                <div>
                  <label htmlFor={execPathId} className="gab-eyebrow">
                    游戏可执行文件 (game_exec_path)
                  </label>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <div className={INPUT_WRAPPER_CLASS}>
                      <input
                        id={execPathId}
                        type="text"
                        value={gameExecPath}
                        onChange={(event) => {
                          setGameExecPath(event.target.value);
                          if (error) setError(null);
                        }}
                        disabled={busy}
                        spellCheck={false}
                        autoComplete="off"
                        placeholder="例如 D:\Games\MyGame\Game.exe 或相对路径"
                        className={INPUT_MONO_CLASS}
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void handlePickExecPath()}
                      disabled={busy || pickingExec}
                      className={NEUTRAL_BTN_CLASS}
                    >
                      <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      {pickingExec ? "选择中…" : "选择文件"}
                    </button>
                  </div>
                  <p className="mt-1.5 text-xs leading-4 text-ink-muted">
                    支持 .exe 主程序或启动器快捷方式；选择后可用于提取游戏图标与探测候选进程。
                  </p>
                </div>
              ) : (
                <>
                  <div>
                    <label htmlFor={execPathId} className="gab-eyebrow">
                      游戏图标 / 备用快捷方式路径 (game_exec_path)
                    </label>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <div className={INPUT_WRAPPER_CLASS}>
                        <input
                          id={execPathId}
                          type="text"
                          value={gameExecPath}
                          onChange={(event) => {
                            setGameExecPath(event.target.value);
                            if (error) setError(null);
                          }}
                          disabled={busy}
                          spellCheck={false}
                          autoComplete="off"
                          placeholder="选填，例如 D:\Icons\fgo.ico 或桌面快捷方式 (.lnk / .exe)"
                          className={INPUT_MONO_CLASS}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => void handlePickExecPath()}
                        disabled={busy || pickingExec}
                        className={NEUTRAL_BTN_CLASS}
                      >
                        <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        {pickingExec ? "选择中…" : "选择文件"}
                      </button>
                    </div>
                    <p className="mt-1.5 text-xs leading-4 text-ink-muted">
                      模拟器游戏将优先通过下方「模拟器目录 + 实例索引 + Android 包名」启动，此处仅用于读取游戏图标。
                    </p>
                  </div>

                  <div>
                    <label htmlFor={emuDirId} className="gab-eyebrow">
                      模拟器安装目录 (emulator_dir)
                    </label>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <div className={INPUT_WRAPPER_CLASS}>
                        <input
                          id={emuDirId}
                          type="text"
                          value={emulatorDir}
                          onChange={(event) => {
                            setEmulatorDir(event.target.value);
                            if (error) setError(null);
                          }}
                          disabled={busy}
                          spellCheck={false}
                          autoComplete="off"
                          placeholder="例如 C:\Program Files\BlueStacks_nxt"
                          className={INPUT_MONO_CLASS}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => void handlePickEmulatorDir()}
                        disabled={busy || pickingEmuDir}
                        className={NEUTRAL_BTN_CLASS}
                      >
                        <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                        {pickingEmuDir ? "选择中…" : "选择目录"}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-[140px_minmax(0,1fr)]">
                    <div>
                      <label htmlFor={emuIndexId} className="gab-eyebrow">
                        模拟器实例索引 (emulator_index)
                      </label>
                      <div className={`mt-1.5 ${INPUT_WRAPPER_CLASS}`}>
                        <input
                          id={emuIndexId}
                          type="number"
                          min={0}
                          step={1}
                          value={emulatorIndexText}
                          onChange={(event) => setEmulatorIndexText(event.target.value)}
                          onBlur={() =>
                            setEmulatorIndexText(
                              String(parseEmulatorIndex(emulatorIndexText))
                            )
                          }
                          disabled={busy}
                          className={`${INPUT_CLASS} optical-tabular font-mono`}
                        />
                      </div>
                    </div>
                    <div className="min-w-0">
                      <label htmlFor={adbAddressId} className="gab-eyebrow">
                        ADB 地址 (adb_address)
                      </label>
                      <div className={`mt-1.5 ${INPUT_WRAPPER_CLASS}`}>
                        <input
                          id={adbAddressId}
                          type="text"
                          value={adbAddress}
                          onChange={(event) => setAdbAddress(event.target.value)}
                          disabled={busy}
                          spellCheck={false}
                          autoComplete="off"
                          placeholder="可选，例如 127.0.0.1:16384"
                          className={INPUT_MONO_CLASS}
                        />
                      </div>
                    </div>
                  </div>

                  <div>
                    <label htmlFor={androidPackageId} className="gab-eyebrow">
                      Android 包名 (android_package)
                    </label>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <div className={INPUT_WRAPPER_CLASS}>
                        <input
                          id={androidPackageId}
                          type="text"
                          value={androidPackage}
                          onChange={(event) => setAndroidPackage(event.target.value)}
                          disabled={busy}
                          spellCheck={false}
                          autoComplete="off"
                          placeholder="例如 com.bilibili.fatego"
                          className={INPUT_MONO_CLASS}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleScanPackages()}
                        disabled={busy || scanningPackages}
                        className={NEUTRAL_BTN_CLASS}
                      >
                        {scanningPackages ? (
                          <RefreshCw
                            className="h-3.5 w-3.5 animate-spin"
                            aria-hidden="true"
                          />
                        ) : (
                          <Smartphone className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        {scanningPackages ? "扫描中…" : "扫描包名"}
                      </button>
                    </div>

                    {packageError ? (
                      <p
                        className="mt-1.5 text-xs leading-4 text-status-warning"
                        role="alert"
                      >
                        {packageError}
                      </p>
                    ) : null}

                    {packageResult ? (
                      <div className="mt-2.5 rounded-opt-md bg-surface-1 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="gab-badge gab-badge-gray gab-badge-sm">
                            发现 {scannedPackages.length} 个第三方应用包
                          </span>
                          {packageResult.adb_address ? (
                            <span
                              className="truncate font-mono text-xs text-ink-muted"
                              title={packageResult.adb_address}
                            >
                              {packageResult.adb_address}
                            </span>
                          ) : null}
                        </div>
                        {orderedPackages.length > 0 ? (
                          <div
                            className="mt-2 flex flex-wrap gap-1.5"
                            role="group"
                            aria-label="扫描到的 Android 包名"
                          >
                            {orderedPackages.map((pkg) => {
                              const isForeground = Boolean(
                                foregroundPackage && pkg === foregroundPackage
                              );
                              const isSelected = androidPackage.trim() === pkg;
                              return (
                                <button
                                  key={pkg}
                                  type="button"
                                  onClick={() => setAndroidPackage(pkg)}
                                  aria-pressed={isSelected}
                                  title={isForeground ? `${pkg}（当前前台）` : pkg}
                                  className={[
                                    "gab-badge max-w-full cursor-pointer transition-colors duration-150",
                                    isSelected || isForeground
                                      ? "gab-badge-blue"
                                      : "gab-badge-gray",
                                  ].join(" ")}
                                >
                                  <span className="truncate font-mono">{pkg}</span>
                                  {isForeground ? (
                                    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-accent-fg">
                                      <span
                                        className="h-1.5 w-1.5 rounded-opt-sm bg-accent-fg"
                                        aria-hidden="true"
                                      />
                                      当前前台
                                    </span>
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        ) : (
                          <p className="mt-1.5 text-xs leading-4 text-ink-muted">
                            未在模拟器
                            {packageResult.adb_address
                              ? ` (${packageResult.adb_address})`
                              : ""}
                            中发现第三方应用包名，请确认模拟器已启动并安装目标游戏。
                          </p>
                        )}
                      </div>
                    ) : null}
                  </div>
                </>
              )}

              <div>
                <label htmlFor={processNamesId} className="gab-eyebrow">
                  关联游戏进程名 (game_process_names)
                </label>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <div className={INPUT_WRAPPER_CLASS}>
                    <input
                      id={processNamesId}
                      type="text"
                      value={processNamesText}
                      onChange={(event) => setProcessNamesText(event.target.value)}
                      onBlur={handleProcessNamesBlur}
                      disabled={busy}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="多个进程名以英文逗号分隔，如 Game.exe, GameLauncher.exe"
                      className={INPUT_MONO_CLASS}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleProbeProcesses()}
                    disabled={busy || probingProcesses}
                    className={NEUTRAL_BTN_CLASS}
                  >
                    {probingProcesses ? (
                      <RefreshCw
                        className="h-3.5 w-3.5 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Search className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    {probingProcesses ? "探测中…" : "探测候选进程"}
                  </button>
                </div>
                <p className="mt-1.5 text-xs leading-4 text-ink-muted">
                  用于监控游戏进程存活与运行结束后清理；可在下方点击探测到的候选进程快速添加或移除。
                </p>

                {probeError ? (
                  <p
                    className="mt-1.5 text-xs leading-4 text-status-warning"
                    role="alert"
                  >
                    {probeError}
                  </p>
                ) : null}

                {probeResult ? (
                  <div className="mt-2.5 rounded-opt-md bg-surface-1 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="gab-badge gab-badge-gray gab-badge-sm">
                        检测到 {probeCandidates.length} 个候选宿主机进程
                        <span className="ml-1.5 font-normal text-ink-muted">
                          · 点击可添加或移除
                        </span>
                      </span>
                      {probeResult.driver ? (
                        <span className="truncate font-mono text-xs text-ink-muted">
                          驱动: {probeResult.driver}
                        </span>
                      ) : null}
                    </div>
                    {probeCandidates.length > 0 ? (
                      <div
                        className="mt-2 flex flex-wrap gap-1.5"
                        role="group"
                        aria-label="候选游戏进程"
                      >
                        {probeCandidates.map((candidate) => {
                          const isActive = processKeySet.has(
                            candidate.name.toLowerCase()
                          );
                          const titleParts = [
                            candidate.name,
                            candidate.label,
                            candidate.source,
                            candidate.pid ? `PID ${candidate.pid}` : "",
                            candidate.memory_mb ? `${candidate.memory_mb} MB` : "",
                          ].filter(Boolean);
                          return (
                            <button
                              key={candidate.name}
                              type="button"
                              onClick={() => handleToggleProcess(candidate.name)}
                              aria-pressed={isActive}
                              title={titleParts.join(" · ")}
                              className={[
                                "gab-badge max-w-full cursor-pointer transition-colors duration-150",
                                isActive ? "gab-badge-blue" : "gab-badge-gray",
                              ].join(" ")}
                            >
                              <span className="truncate font-mono">{candidate.name}</span>
                              {candidate.label && candidate.label !== candidate.name ? (
                                <span className="truncate text-xs text-ink-secondary">
                                  {candidate.label}
                                </span>
                              ) : null}
                              {candidate.running ? (
                                <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium">
                                  <span
                                    className="h-1.5 w-1.5 rounded-opt-sm bg-status-success"
                                    aria-hidden="true"
                                  />
                                  运行中
                                  {candidate.memory_mb > 0
                                    ? ` ${candidate.memory_mb}MB`
                                    : ""}
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="mt-1.5 text-xs leading-4 text-ink-muted">
                        未检测到候选进程，请先启动游戏或模拟器，填写路径后再试。
                      </p>
                    )}
                  </div>
                ) : null}
              </div>

              <ModalDisclosure
                title="默认启停策略（兜底）"
                hint="游戏级兜底默认值：当脚本卡片或流程未单独覆盖启停策略与进程清理规则时生效。"
                open={policyExpanded}
                onToggle={() => setPolicyExpanded((prev) => !prev)}
              >
                <div className="space-y-3">
                  <span className="gab-eyebrow">进程管控策略 (process_policy)</span>
                  <OpticalSelect<ProcessControlPolicy>
                    options={POLICY_SELECT_OPTIONS}
                    value={processPolicy}
                    onChange={setProcessPolicy}
                    ariaLabel="进程管控策略"
                    placeholder="选择进程管控策略"
                    disabled={busy}
                    size="md"
                    className="w-full"
                    triggerClassName="w-full"
                  />
                  {selectedPolicyDescription ? (
                    <p className="text-xs leading-4 text-ink-muted">
                      {selectedPolicyDescription}
                    </p>
                  ) : null}
                  {processPolicy === "custom" ? (
                    <div className="space-y-3 rounded-opt-md bg-surface-1 p-3">
                    <div className="flex flex-wrap gap-x-4 gap-y-2">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-ink-secondary">
                        <input
                          type="checkbox"
                          checked={customPolicy.preStartEmulator}
                          disabled={busy}
                          onChange={(event) =>
                            setCustomPolicy((prev) => ({
                              ...prev,
                              preStartEmulator: event.target.checked,
                            }))
                          }
                          aria-label="启动前拉起模拟器与游戏 (pre_start_emulator)"
                          className="h-3.5 w-3.5 accent-accent-fg disabled:cursor-not-allowed"
                        />
                        拉起模拟器与游戏 (pre_start_emulator)
                      </label>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-ink-secondary">
                        <input
                          type="checkbox"
                          checked={customPolicy.preKillStale}
                          disabled={busy}
                          onChange={(event) =>
                            setCustomPolicy((prev) => ({
                              ...prev,
                              preKillStale: event.target.checked,
                            }))
                          }
                          aria-label="启动前清理旧残留进程 (pre_kill_stale)"
                          className="h-3.5 w-3.5 accent-accent-fg disabled:cursor-not-allowed"
                        />
                        启动前清理旧残留进程 (pre_kill_stale)
                      </label>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor={`${idPrefix}-pre-wait`}
                          className="gab-eyebrow"
                        >
                          就绪缓冲（秒）(pre_wait_sec)
                        </label>
                        <div className={`mt-1.5 ${INPUT_WRAPPER_CLASS}`}>
                          <input
                            id={`${idPrefix}-pre-wait`}
                            type="number"
                            min={0}
                            max={180}
                            step={1}
                            value={customPolicy.preWaitSec}
                            disabled={busy}
                            onChange={(event) =>
                              setCustomPolicy((prev) => ({
                                ...prev,
                                preWaitSec: event.target.value,
                              }))
                            }
                            aria-label="就绪缓冲秒数 (pre_wait_sec)"
                            className={`${INPUT_CLASS} optical-tabular font-mono`}
                          />
                        </div>
                      </div>
                      <div>
                        <label
                          htmlFor={`${idPrefix}-pre-cmd`}
                          className="gab-eyebrow"
                        >
                          前置命令（可选）(pre_launch_cmd)
                        </label>
                        <div className={`mt-1.5 ${INPUT_WRAPPER_CLASS}`}>
                          <input
                            id={`${idPrefix}-pre-cmd`}
                            type="text"
                            value={customPolicy.preLaunchCmd}
                            disabled={busy}
                            spellCheck={false}
                            autoComplete="off"
                            placeholder="如前置初始化命令"
                            onChange={(event) =>
                              setCustomPolicy((prev) => ({
                                ...prev,
                                preLaunchCmd: event.target.value,
                              }))
                            }
                            aria-label="前置命令 (pre_launch_cmd)"
                            className={INPUT_MONO_CLASS}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <span className="gab-eyebrow">
                          最终成功 (post_on_success)
                        </span>
                        <OpticalSelect<CustomSuccessAction>
                          options={CUSTOM_SUCCESS_SELECT_OPTIONS}
                          value={customPolicy.postOnSuccess}
                          onChange={(value) =>
                            setCustomPolicy((prev) => ({
                              ...prev,
                              postOnSuccess: value,
                            }))
                          }
                          ariaLabel="最终成功 (post_on_success)"
                          disabled={busy}
                          size="md"
                          className="mt-1.5 w-full"
                          triggerClassName="w-full"
                        />
                      </div>
                      <div>
                        <span className="gab-eyebrow">
                          最终失败 / 卡死 (post_on_failure)
                        </span>
                        <OpticalSelect<CustomFailureAction>
                          options={CUSTOM_FAILURE_SELECT_OPTIONS}
                          value={customPolicy.postOnFailure}
                          onChange={(value) =>
                            setCustomPolicy((prev) => ({
                              ...prev,
                              postOnFailure: value,
                            }))
                          }
                          ariaLabel="最终失败 (post_on_failure)"
                          disabled={busy}
                          size="md"
                          className="mt-1.5 w-full"
                          triggerClassName="w-full"
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label
                          htmlFor={`${idPrefix}-post-delay`}
                          className="gab-eyebrow"
                        >
                          关前等待（秒）(post_delay_sec)
                        </label>
                        <div className={`mt-1.5 ${INPUT_WRAPPER_CLASS}`}>
                          <input
                            id={`${idPrefix}-post-delay`}
                            type="number"
                            min={0}
                            max={60}
                            step={1}
                            value={customPolicy.postDelaySec}
                            disabled={busy}
                            onChange={(event) =>
                              setCustomPolicy((prev) => ({
                                ...prev,
                                postDelaySec: event.target.value,
                              }))
                            }
                            aria-label="关前等待秒数 (post_delay_sec)"
                            className={`${INPUT_CLASS} optical-tabular font-mono`}
                          />
                        </div>
                      </div>
                      <div>
                        <label
                          htmlFor={`${idPrefix}-extra-procs`}
                          className="gab-eyebrow"
                        >
                          受控进程（逗号分隔）(extra_kill_processes)
                        </label>
                        <div className={`mt-1.5 ${INPUT_WRAPPER_CLASS}`}>
                          <input
                            id={`${idPrefix}-extra-procs`}
                            type="text"
                            value={customPolicy.extraKillProcessesText}
                            disabled={busy}
                            spellCheck={false}
                            autoComplete="off"
                            placeholder="如 dnplayer.exe, ZenlessZoneZero.exe"
                            onChange={(event) =>
                              setCustomPolicy((prev) => ({
                                ...prev,
                                extraKillProcessesText: event.target.value,
                              }))
                            }
                            aria-label="受控进程列表 (extra_kill_processes)"
                            className={INPUT_MONO_CLASS}
                          />
                        </div>
                      </div>
                    </div>
                    </div>
                  ) : null}
                  <p className="text-xs leading-4 text-ink-muted">
                    编辑已有游戏时会完整保留已有的自定义管控配置与窗口控制预设。
                  </p>
                </div>
              </ModalDisclosure>

              <ModalDisclosure
                title="默认窗口控制（兜底）"
                hint="游戏级兜底默认值：当脚本卡片或流程未单独覆盖窗口模式、分辨率与位置校准时生效。"
                open={windowExpanded}
                onToggle={() => setWindowExpanded((prev) => !prev)}
              >
                {initialGame ? (
                  <GameWindowPanel
                    game={initialGame}
                    open={windowExpanded}
                    embedded
                    windowControl={windowDraft}
                    saveLabel="保存默认窗口设置"
                    onSave={async (nextWin) => {
                      setWindowDraft(nextWin);
                      await saveGame({ ...initialGame, window_control: nextWin });
                      await refreshState();
                    }}
                  />
                ) : (
                  <p className="text-xs leading-5 text-ink-muted">
                    请先保存游戏条目，再为其配置游戏级默认窗口控制参数。
                  </p>
                )}
              </ModalDisclosure>
            </OpticalScrollArea>

            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 bg-surface-2 px-5 py-3.5">
              <span
                className="optical-field-error min-h-[16px] min-w-0 flex-1 text-xs leading-4"
                role={error ? "alert" : undefined}
              >
                {error ?? ""}
              </span>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={handleClose}
                  disabled={busy}
                  className="optical-btn-tonal inline-flex h-8 min-w-[72px] shrink-0 items-center justify-center whitespace-nowrap rounded-opt-md px-3.5 text-xs font-medium disabled:cursor-not-allowed"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="optical-btn-primary inline-flex h-8 min-w-[96px] shrink-0 items-center justify-center whitespace-nowrap rounded-opt-md px-3.5 text-xs font-medium disabled:cursor-not-allowed"
                >
                  {busy ? "保存中…" : isEdit ? "保存修改" : "创建游戏"}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </>,
    document.body
  );
}

export default GameModal;
